using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;

internal static class GoogleDesktopTest
{
    internal static async Task RunAsync(string directory)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using (var receiver = new OAuthLoopback("Google"))
        using (var browser = new HttpClient(new HttpClientHandler { UseProxy = false }))
        {
            var pending = receiver.ReceiveAsync("fixture-state", timeout.Token);
            using var response = await browser.GetAsync(receiver.RedirectUri + "?state=fixture-state&code=a%2Bb", timeout.Token);
            response.EnsureSuccessStatusCode();
            Check(await pending == "a+b");
        }

        var profile = Directory.CreateDirectory(Path.Combine(directory, "google-test")).FullName;
        var handler = new TokenReply();
        using var http = new HttpClient(handler);
        var service = new GoogleDesktopAuthorization(profile, http);
        async Task<JsonElement> Call(string action, bool refresh = false) => JsonSerializer.SerializeToElement(
            await service.HandleAsync(action, JsonSerializer.SerializeToElement(new { refresh }), timeout.Token));
        // A release built with its real packaged client uses that client instead of this fixture.
        if (!(await Call("googleStatus")).GetProperty("configured").GetBoolean())
        {
            const string clientId = "fixture.apps.googleusercontent.com";
            File.WriteAllText(Path.Combine(profile, "google-desktop.json"), JsonSerializer.Serialize(new { installed = new { client_id = clientId } }));
            Check(!(await Call("googleStatus")).GetProperty("connected").GetBoolean());
            var saved = JsonSerializer.SerializeToUtf8Bytes(new { ClientId = clientId, RefreshToken = "fixture-refresh", Account = "tester@example.invalid" });
            string credential = Path.Combine(profile, "google-connection.dat");
            File.WriteAllBytes(credential, ProtectedData.Protect(saved, null, DataProtectionScope.CurrentUser));
            Check((await Call("googleStatus")).GetProperty("connected").GetBoolean());
            Check((await Call("googleAccess")).GetProperty("accessToken").GetString() == "fixture-access");
            await Call("googleAccess");
            Check(handler.Count == 1);
            handler.Expired = true;
            try { await Call("googleAccess", refresh: true); throw new Exception("Expected invalid_grant"); }
            catch (InvalidOperationException error) when (error.Message.Contains("истёк")) { }
            Check(!File.Exists(credential));
            Check(!(await Call("googleStatus")).GetProperty("connected").GetBoolean());
            await Call("googleSignOut");
        }
        Console.WriteLine("Windows Google loopback, connection, encrypted credential, refresh and expiry passed.");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Unexpected Google authorization result.");
    }

    private sealed class TokenReply : HttpMessageHandler
    {
        internal int Count;
        internal bool Expired;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Check(request.Method == HttpMethod.Post && request.RequestUri?.AbsoluteUri == "https://oauth2.googleapis.com/token");
            Check((await request.Content!.ReadAsStringAsync(token)).Contains("refresh_token=fixture-refresh"));
            Count++;
            return new HttpResponseMessage(Expired ? HttpStatusCode.BadRequest : HttpStatusCode.OK)
            {
                Content = new StringContent(Expired ? """{"error":"invalid_grant"}""" : """{"access_token":"fixture-access","token_type":"Bearer","expires_in":3600}""")
            };
        }
    }
}
