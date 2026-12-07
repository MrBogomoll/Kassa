using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;

internal sealed class GoogleDesktopAuthorization(string profile, HttpClient? http = null)
{
    private const string DriveScope = "https://www.googleapis.com/auth/drive.file";
    private const string TokenEndpoint = "https://oauth2.googleapis.com/token";
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(35),
        MaxResponseContentBufferSize = 64 * 1024
    };
    private readonly string credentialFile = Path.Combine(profile, "google-connection.dat");
    private readonly HttpClient httpClient = http ?? Client;
    private readonly SemaphoreSlim gate = new(1, 1);
    private sealed record DesktopClient(string Id, string? Secret);
    private sealed record Connection(string ClientId, string RefreshToken, string Account);
    private sealed record Tokens(string Access, string? Refresh, DateTimeOffset Expires);
    private Connection? cachedConnection;
    private Tokens? cachedTokens;

    internal async Task<object?> HandleAsync(string action, JsonElement request, CancellationToken closing)
    {
        await gate.WaitAsync(closing);
        FileStream? guard = null;
        try
        {
            if (action != "googleStatus") guard = new PathPreference(credentialFile).Lock();
            if (action == "googleSignOut")
            {
                File.Delete(credentialFile);
                cachedConnection = null;
                cachedTokens = null;
                return null;
            }
            var client = LoadConfiguration();
            var saved = client == null ? null : LoadConnection(client.Id);
            if (action == "googleStatus")
                return new { configured = client != null, connected = saved != null, account = saved?.Account };
            if (client == null)
                throw new InvalidOperationException("Для входа на Windows подключите OAuth-клиент «Кассы» в Google Cloud.");
            if (action == "googleSignIn")
            {
                var tokens = await SignInAsync(client, closing);
                if (string.IsNullOrEmpty(tokens.Refresh))
                    throw new InvalidOperationException("Google не предоставил доступ для повторной синхронизации. Повторите вход.");
                var account = await ReadAccountAsync(tokens.Access, closing);
                Save(new Connection(client.Id, tokens.Refresh, account), tokens);
                return new { configured = true, connected = true, account };
            }
            if (saved == null) throw new InvalidOperationException("Сначала войдите в Google на этом устройстве.");
            bool refresh = request.TryGetProperty("refresh", out var force) && force.ValueKind == JsonValueKind.True;
            if (!refresh && saved == cachedConnection && cachedTokens?.Expires > DateTimeOffset.UtcNow.AddMinutes(1))
                return new { accessToken = cachedTokens.Access };

            var values = new Dictionary<string, string> { ["grant_type"] = "refresh_token", ["refresh_token"] = saved.RefreshToken };
            var fresh = await ExchangeAsync(client, values, closing);
            Save(saved with { RefreshToken = fresh.Refresh ?? saved.RefreshToken }, fresh);
            return new { accessToken = fresh.Access };
        }
        catch (ExpiredGrantException)
        {
            File.Delete(credentialFile);
            cachedConnection = null;
            cachedTokens = null;
            throw new InvalidOperationException("Доступ к Google Диску истёк. Войдите в Google ещё раз.");
        }
        catch (HttpRequestException error)
        {
            throw new InvalidOperationException("Не удалось связаться с Google. Проверьте интернет и повторите попытку.", error);
        }
        catch (OperationCanceledException error) when (!closing.IsCancellationRequested)
        {
            throw new InvalidOperationException("Время ожидания Google истекло. Попробуйте ещё раз.", error);
        }
        finally
        {
            guard?.Dispose();
            gate.Release();
        }
    }

    private DesktopClient? LoadConfiguration()
    {
        using var embedded = typeof(GoogleDesktopAuthorization).Assembly.GetManifestResourceStream("Kassa.google-desktop.json");
        var path = Path.Combine(profile, "google-desktop.json");
        using var config = embedded == null && File.Exists(path) ? File.OpenRead(path) : null;
        var stream = embedded ?? config;
        if (stream == null) return null;
        using var json = JsonDocument.Parse(stream);
        if (!json.RootElement.TryGetProperty("installed", out var installed)
            || Field(installed, "client_id") is not { } id || !id.EndsWith(".apps.googleusercontent.com", StringComparison.Ordinal))
            throw new InvalidOperationException("Для «Кассы» нужен JSON клиента Google с типом «Приложение для ПК».");
        return new(id, Field(installed, "client_secret"));
    }

    private Connection? LoadConnection(string id)
    {
        var saved = DesktopCredential.Read<Connection>(credentialFile);
        return saved?.ClientId == id && !string.IsNullOrEmpty(saved.RefreshToken) ? saved : null;
    }

    private void Save(Connection saved, Tokens tokens)
    {
        if (saved != cachedConnection)
            DesktopCredential.Write(credentialFile, saved);
        cachedConnection = saved;
        cachedTokens = tokens;
    }

    private async Task<Tokens> SignInAsync(DesktopClient client, CancellationToken closing)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(closing);
        timeout.CancelAfter(TimeSpan.FromMinutes(4));
        using var callback = new OAuthLoopback("Google");
        var (code, verifier) = await callback.AuthorizeAsync("https://accounts.google.com/o/oauth2/v2/auth", new()
        {
            ["client_id"] = client.Id, ["scope"] = DriveScope, ["access_type"] = "offline", ["prompt"] = "select_account consent"
        }, timeout.Token);
        return await ExchangeAsync(client, new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code", ["code"] = code,
            ["code_verifier"] = verifier, ["redirect_uri"] = callback.RedirectUri
        }, timeout.Token);
    }

    private sealed class ExpiredGrantException : Exception { }

    private async Task<Tokens> ExchangeAsync(DesktopClient client, Dictionary<string, string> form, CancellationToken token)
    {
        form["client_id"] = client.Id;
        if (!string.IsNullOrEmpty(client.Secret)) form["client_secret"] = client.Secret;
        using var content = new FormUrlEncodedContent(form);
        using var response = await httpClient.PostAsync(TokenEndpoint, content, token);
        if (response.StatusCode == HttpStatusCode.BadRequest)
        {
            using var error = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));
            if (form["grant_type"] == "refresh_token" && Field(error.RootElement, "error") == "invalid_grant")
                throw new ExpiredGrantException();
        }
        if (!response.IsSuccessStatusCode) throw new InvalidOperationException("Google отклонил запрос доступа. Проверьте настройки OAuth в Google Cloud и повторите вход.");
        using var json = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));
        var data = json.RootElement;
        if (Field(data, "access_token") is not { Length: > 0 } access || !string.Equals(Field(data, "token_type"), "Bearer", StringComparison.OrdinalIgnoreCase)
            || Field(data, "scope") is { } scope && !scope.Split(' ').Contains(DriveScope, StringComparer.Ordinal))
            throw new InvalidOperationException("Google не предоставил разрешение на файлы «Кассы». Повторите вход и подтвердите доступ.");
        var seconds = data.GetProperty("expires_in").GetInt32();
        return new(access, Field(data, "refresh_token"), DateTimeOffset.UtcNow.AddSeconds(seconds));
    }

    private async Task<string> ReadAccountAsync(string accessToken, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress%2CdisplayName)");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        using var response = await httpClient.SendAsync(request, token);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException("Google Диск недоступен для «Кассы». Проверьте, включён ли Google Drive API для этого OAuth-клиента.");
        using var json = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));
        var user = json.RootElement.GetProperty("user");
        return Field(user, "emailAddress") ?? Field(user, "displayName") ?? "";
    }

    private static string? Field(JsonElement data, string field) =>
        data.ValueKind == JsonValueKind.Object && data.TryGetProperty(field, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

}
