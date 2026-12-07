using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Web;

internal static class YandexDesktopTest
{
    internal static async Task RunAsync(string root)
    {
        string profile = Directory.CreateDirectory(Path.Combine(root, "yandex-fixture")).FullName;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var browser = new HttpClient(new HttpClientHandler { UseProxy = false });
        var server = new MockServer();
        using var http = new HttpClient(server);
        Task<HttpResponseMessage>? callback = null;
        string expectedId = Guid.NewGuid().ToString("N");
        void Consent(string url)
        {
            var uri = new Uri(url);
            var query = HttpUtility.ParseQueryString(uri.Query);
            Check(uri.GetLeftPart(UriPartial.Path) == "https://oauth.yandex.ru/authorize");
            Check(query["client_id"]?.Length == 32 && query["scope"] == "cloud_api:disk.app_folder");
            Check(query["response_type"] == "code" && query["code_challenge_method"] == "S256");
            Check(query["state"]?.Length >= 40 && query["redirect_uri"] == "http://127.0.0.1:42813/");
            server.Challenge = query["code_challenge"];
            callback = browser.GetAsync(query["redirect_uri"] + "?state=" + query["state"] + "&code=fixture-code", timeout.Token);
        }
        var service = new YandexDesktopAuthorization(profile, http, Consent);
        async Task<JsonElement> Call(string action, bool refresh = false, bool resolveAccount = false) => JsonSerializer.SerializeToElement(
            await service.HandleAsync(action, JsonSerializer.SerializeToElement(new { refresh, resolveAccount }), timeout.Token));
        File.WriteAllText(Path.Combine(profile, "yandex-desktop.json"), JsonSerializer.Serialize(new { client_id = expectedId }));
        Check(!(await Call("yandexStatus")).GetProperty("connected").GetBoolean());
        Check((await Call("yandexSignIn")).GetProperty("account").GetString() == "test-account");
        using var reply = await callback!;
        reply.EnsureSuccessStatusCode();
        Check((await Call("yandexAccess")).GetProperty("accessToken").GetString() == "fixture-secret-token");
        string credentialFile = Path.Combine(profile, "yandex-connection.dat");
        Check(!Encoding.UTF8.GetString(File.ReadAllBytes(credentialFile)).Contains("fixture-secret-token"));
        server.ProfileAvailable = false;
        Check((await Call("yandexStatus", resolveAccount: true)).GetProperty("account").GetString() == "test-account");
        DesktopCredential.Write(credentialFile, new {
            ClientId = expectedId, Account = "42", Token = "fixture-secret-token", Expiry = DateTimeOffset.UtcNow.AddHours(1)
        });
        Check((await Call("yandexStatus")).GetProperty("account").ValueKind == JsonValueKind.Null);
        try { await Call("yandexStatus", resolveAccount: true); throw new Exception("Expected profile lookup to fail offline"); }
        catch (InvalidOperationException error) when (error.Message.Contains("имя аккаунта")) { }
        Check((await Call("yandexStatus")).GetProperty("connected").GetBoolean());
        server.ProfileAvailable = true;
        Check((await Call("yandexStatus", resolveAccount: true)).GetProperty("account").GetString() == "test-account");
        server.ProfileAvailable = false;
        Check((await Call("yandexStatus")).GetProperty("account").GetString() == "test-account");
        try { await Call("yandexAccess", refresh: true); throw new Exception("Expected reauthorization"); }
        catch (InvalidOperationException error) when (error.Message.Contains("ещё раз")) { }
        await Call("yandexSignOut");
        Check(!(await Call("yandexStatus")).GetProperty("connected").GetBoolean());
        Console.WriteLine("Windows Yandex PKCE, callback, app-folder scope, encrypted session, account and expiry passed.");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Unexpected Yandex OAuth request or result.");
    }

    private sealed class MockServer : HttpMessageHandler
    {
        internal string? Challenge;
        internal bool ProfileAvailable = true;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            string response;
            if (request.Method == HttpMethod.Post)
            {
                Check(request.RequestUri?.AbsoluteUri == "https://oauth.yandex.ru/token");
                var form = HttpUtility.ParseQueryString(await request.Content!.ReadAsStringAsync(token));
                Check(form["grant_type"] == "authorization_code" && form["code"] == "fixture-code" && form["client_secret"] == null);
                string hash = Convert.ToBase64String(SHA256.HashData(Encoding.ASCII.GetBytes(form["code_verifier"]!))).TrimEnd('=').Replace('+', '-').Replace('/', '_');
                Check(hash == Challenge);
                response = """{"access_token":"fixture-secret-token","refresh_token":"unused","token_type":"bearer","expires_in":3600,"scope":"cloud_api:disk.app_folder"}""";
            }
            else
            {
                Check(request.RequestUri?.AbsoluteUri == "https://login.yandex.ru/info?format=json");
                Check(request.Headers.Authorization?.ToString() == "OAuth fixture-secret-token");
                if (!ProfileAvailable) return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
                response = """{"id":"42","login":"test-account"}""";
            }
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(response) };
        }
    }
}
