using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;

internal sealed class YandexDesktopAuthorization(string profile, HttpClient? testingClient = null, Action<string>? launch = null)
{
    private const string Scope = "cloud_api:disk.app_folder";
    private const int CallbackPort = 42813;
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(35), MaxResponseContentBufferSize = 64 * 1024
    };
    private readonly string file = Path.Combine(profile, "yandex-connection.dat");
    private readonly HttpClient http = testingClient ?? Client;
    private readonly SemaphoreSlim gate = new(1, 1);
    private sealed record Connection(string ClientId, string? Account, string Token, DateTimeOffset Expiry, bool HasProfileName = false);

    internal async Task<object?> HandleAsync(string action, JsonElement request, CancellationToken closing)
    {
        await gate.WaitAsync(closing);
        try
        {
            bool status = action == "yandexStatus";
            bool resolveAccount = status && request.TryGetProperty("resolveAccount", out var resolve) && resolve.ValueKind == JsonValueKind.True;
            using var guard = status && !resolveAccount ? null : new PathPreference(file).Lock();
            if (action == "yandexSignOut")
            {
                File.Delete(file);
                return null;
            }
            string? id = ClientId();
            var stored = DesktopCredential.Read<Connection>(file);
            bool connected = id != null && stored?.ClientId == id && stored.Expiry > DateTimeOffset.UtcNow && !string.IsNullOrWhiteSpace(stored.Token);
            if (status)
            {
                string? account = connected ? stored!.Account : null;
                // Earlier versions stored the numeric user ID when the profile had no name.
                if (account != null && !stored!.HasProfileName && account.All(char.IsAsciiDigit)) account = null;
                if (connected && resolveAccount && string.IsNullOrWhiteSpace(account))
                {
                    account = await ReadAccountAsync(stored!.Token, closing);
                    if (account != null) DesktopCredential.Write(file, stored with { Account = account, HasProfileName = true });
                }
                return new { configured = id != null, connected, account };
            }
            if (id == null) throw new InvalidOperationException("Для входа на Windows настройте OAuth-клиент Яндекса для «Кассы».");
            if (action == "yandexSignIn")
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(closing);
                timeout.CancelAfter(TimeSpan.FromMinutes(4));
                var signedIn = await SignInAsync(id, timeout.Token);
                DesktopCredential.Write(file, signedIn);
                return new { configured = true, connected = true, account = signedIn.Account };
            }
            // An installed public client exchanges a PKCE code without the secret needed for the refresh grant.
            if (!connected || request.TryGetProperty("refresh", out var force) && force.ValueKind == JsonValueKind.True)
            {
                File.Delete(file);
                throw new InvalidOperationException("Для синхронизации войдите в Яндекс ещё раз.");
            }
            return new { accessToken = stored!.Token };
        }
        catch (OperationCanceledException error) when (!closing.IsCancellationRequested)
        {
            throw new InvalidOperationException("Время ожидания Яндекса истекло. Попробуйте ещё раз.", error);
        }
        catch (HttpRequestException error)
        {
            throw new InvalidOperationException("Не удалось связаться с Яндексом. Проверьте интернет и повторите попытку.", error);
        }
        finally { gate.Release(); }
    }

    private string? ClientId()
    {
        using var embedded = typeof(YandexDesktopAuthorization).Assembly.GetManifestResourceStream("Kassa.yandex-desktop.json");
        var path = Path.Combine(profile, "yandex-desktop.json");
        using var config = embedded == null && File.Exists(path) ? File.OpenRead(path) : null;
        var stream = embedded ?? config;
        if (stream == null) return null;
        using var data = JsonDocument.Parse(stream);
        if (Text(data.RootElement, "client_id") is not { Length: 32 } id || !id.All(char.IsAsciiHexDigit))
            throw new InvalidOperationException("В конфигурации Windows нужен публичный Client ID приложения «Касса» из Яндекс OAuth.");
        return id;
    }

    private async Task<Connection> SignInAsync(string id, CancellationToken token)
    {
        using var callback = new OAuthLoopback("Яндекс", CallbackPort);
        var (code, verifier) = await callback.AuthorizeAsync("https://oauth.yandex.ru/authorize", new()
        {
            ["client_id"] = id, ["scope"] = Scope, ["force_confirm"] = "yes"
        }, token, launch);
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["client_id"] = id, ["grant_type"] = "authorization_code", ["code"] = code, ["code_verifier"] = verifier
        });
        using var swap = await http.PostAsync("https://oauth.yandex.ru/token", form, token);
        if (!swap.IsSuccessStatusCode) throw new InvalidOperationException("Яндекс отклонил вход. Проверьте регистрацию приложения и повторите попытку.");
        using var json = JsonDocument.Parse(await swap.Content.ReadAsByteArrayAsync(token));
        var data = json.RootElement;
        if (Text(data, "access_token") is not { Length: > 0 } access ||
            !string.Equals(Text(data, "token_type"), "Bearer", StringComparison.OrdinalIgnoreCase) ||
            Text(data, "scope") is { Length: > 0 } scope && !scope.Split(' ').Contains(Scope, StringComparer.Ordinal))
            throw new InvalidOperationException("Яндекс не предоставил доступ к папке приложения на Диске. Повторите вход.");
        var now = DateTimeOffset.UtcNow;
        var expiry = DateTimeOffset.MaxValue;
        if (data.TryGetProperty("expires_in", out var seconds))
        {
            if (!seconds.TryGetInt64(out long value) || value <= 0)
                throw new InvalidOperationException("Яндекс вернул недействительный срок доступа.");
            if (value < (expiry - now).TotalSeconds) expiry = now.AddSeconds(value);
        }
        var account = await ReadAccountAsync(access, token);
        return new(id, account, access, expiry, HasProfileName: account != null);
    }

    private async Task<string?> ReadAccountAsync(string access, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "https://login.yandex.ru/info?format=json");
        request.Headers.Authorization = new AuthenticationHeaderValue("OAuth", access);
        using var response = await http.SendAsync(request, token);
        if (!response.IsSuccessStatusCode) throw new InvalidOperationException("Не удалось получить имя аккаунта Яндекса. Попробуйте ещё раз.");
        using var user = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));
        if (Text(user.RootElement, "login")?.Trim() is { Length: > 0 } login) return login;
        if (Text(user.RootElement, "display_name")?.Trim() is { Length: > 0 } displayName) return displayName;
        if (string.IsNullOrWhiteSpace(Text(user.RootElement, "id"))) throw new InvalidOperationException("Яндекс не подтвердил аккаунт.");
        return null;
    }

    private static string? Text(JsonElement data, string name) =>
        data.ValueKind == JsonValueKind.Object && data.TryGetProperty(name, out var field) && field.ValueKind == JsonValueKind.String ? field.GetString() : null;
}
