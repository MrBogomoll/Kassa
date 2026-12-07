using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Web;

// The redirect is bound before launching the system browser and cannot be reached over the LAN.
internal sealed class OAuthLoopback : IDisposable
{
    private readonly TcpListener listener;
    private readonly string provider;
    internal string RedirectUri { get; }

    internal OAuthLoopback(string provider, int port = 0)
    {
        this.provider = provider;
        listener = new TcpListener(IPAddress.Loopback, port);
        listener.ExclusiveAddressUse = true;
        try { listener.Start(); }
        catch (SocketException error)
        {
            listener.Stop();
            throw new InvalidOperationException($"Не удалось открыть локальный порт для входа в {provider}. Закройте другое окно входа и повторите попытку.", error);
        }
        RedirectUri = $"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/";
    }

    internal async Task<(string code, string verifier)> AuthorizeAsync(string endpoint, Dictionary<string, string> parameters, CancellationToken token, Action<string>? launch = null)
    {
        static string Encode(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        string verifier = Encode(RandomNumberGenerator.GetBytes(48));
        string state = Encode(RandomNumberGenerator.GetBytes(32));
        parameters["response_type"] = "code";
        parameters["redirect_uri"] = RedirectUri;
        parameters["state"] = state;
        parameters["code_challenge_method"] = "S256";
        parameters["code_challenge"] = Encode(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));
        using var query = new FormUrlEncodedContent(parameters);
        string url = endpoint + "?" + await query.ReadAsStringAsync(token);
        try
        {
            if (launch == null) { using var browser = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true }); }
            else launch(url);
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            throw new InvalidOperationException($"Не удалось открыть системный браузер для входа в {provider}. Проверьте браузер по умолчанию в Windows.", error);
        }
        return (await ReceiveAsync(state, token), verifier);
    }

    internal async Task<string> ReceiveAsync(string state, CancellationToken token)
    {
        while (true)
        {
            using var client = await listener.AcceptTcpClientAsync(token);
            using var stream = client.GetStream();
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            deadline.CancelAfter(TimeSpan.FromSeconds(3));
            try
            {
                string? target = await ReadTargetAsync(stream, deadline.Token);
                if (target == null || !target.StartsWith("/?", StringComparison.Ordinal)) continue;
                var query = HttpUtility.ParseQueryString(target[2..]);
                if (!CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(state), Encoding.UTF8.GetBytes(query["state"] ?? ""))) continue;
                bool accepted = string.IsNullOrEmpty(query["error"]) && !string.IsNullOrEmpty(query["code"]);
                string message = accepted ? "Вернитесь в приложение «Касса», чтобы завершить вход." : $"{provider} не предоставил доступ. Вернитесь в приложение «Касса».";
                var body = Encoding.UTF8.GetBytes(message);
                var header = Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {body.Length}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n");
                // A tab can close immediately after navigating to the callback.
                try
                {
                    await stream.WriteAsync(header, deadline.Token);
                    await stream.WriteAsync(body, deadline.Token);
                }
                catch (IOException) { }
                catch (OperationCanceledException) when (!token.IsCancellationRequested) { }
                if (!accepted) throw new InvalidOperationException($"Вход в {provider} отменён или доступ не предоставлен.");
                return query["code"]!;
            }
            catch (IOException) { }
            catch (OperationCanceledException) when (!token.IsCancellationRequested) { }
        }
    }

    private static async Task<string?> ReadTargetAsync(NetworkStream input, CancellationToken token)
    {
        var buffer = new byte[16 * 1024];
        int used = 0;
        while (used < buffer.Length)
        {
            int size = await input.ReadAsync(buffer.AsMemory(used), token);
            if (size == 0) return null;
            used += size;
            if (buffer.AsSpan(0, used).IndexOf("\r\n\r\n"u8) < 0) continue;
            int end = buffer.AsSpan(0, used).IndexOf("\r\n"u8);
            var parts = Encoding.ASCII.GetString(buffer, 0, end).Split(' ');
            return parts.Length == 3 && parts[0] == "GET" && parts[2] == "HTTP/1.1" ? parts[1] : null;
        }
        return null;
    }

    public void Dispose() => listener.Stop();
}
