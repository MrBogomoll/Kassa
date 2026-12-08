using System.ComponentModel;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

internal sealed partial class KassaUpdates
{
    private static readonly HttpClient ReleaseClient = new(new HttpClientHandler { AllowAutoRedirect = false })
    {
        Timeout = Timeout.InfiniteTimeSpan,
        MaxResponseContentBufferSize = 2 * 1024 * 1024
    };
    private static readonly Regex RepositoryName = new(
        @"\A[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}\z", RegexOptions.CultureInvariant);
    private static readonly Regex StableTag = new(
        @"\Av?(?<base>(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4}))\z", RegexOptions.CultureInvariant);
    private static readonly Regex Digest = new(@"\Asha256:[0-9A-Fa-f]{64}\z", RegexOptions.CultureInvariant);

    internal sealed record StablePackage(string DisplayVersion, Version Version, Uri Url, long Size, string Hash);

    public async Task<UpdateResult> InstallStableAsync(string? expectedTag, Version current, CancellationToken closing, Action<int> progress)
    {
        using var resource = typeof(KassaUpdates).Assembly.GetManifestResourceStream("Kassa.release-repository");
        using var reader = resource is null ? null : new StreamReader(resource);
        var repository = reader?.ReadToEnd().Trim() ?? "";
        if (repository.Length == 0) throw new InvalidOperationException("Репозиторий обновлений пока не подключён.");
        if (!RepositoryName.IsMatch(repository) || repository.Split('/')[1] is "." or "..")
            throw new InvalidOperationException("Адрес репозитория обновлений указан неверно.");
        if (!Installed) throw new InvalidOperationException("Сначала установите приложение через установщик Windows.");
        if (expectedTag is null || !StableTag.IsMatch(expectedTag))
            throw new InvalidOperationException("Некорректный номер стабильной версии.");

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(closing);
        timeout.CancelAfter(TimeSpan.FromMinutes(20));
        var token = timeout.Token;
        var stagedFile = Path.Combine(CacheFolder, Guid.NewGuid().ToString("N") + ".exe");
        bool started = false;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"https://api.github.com/repos/{repository}/releases/latest");
            request.Headers.UserAgent.ParseAdd("Kassa-Updater/1");
            request.Headers.Accept.ParseAdd("application/vnd.github+json");
            request.Headers.Add("X-GitHub-Api-Version", "2022-11-28");
            request.Headers.CacheControl = new() { NoCache = true };
            using var response = await ReleaseClient.SendAsync(request, token);
            response.EnsureSuccessStatusCode();
            using var release = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));
            var package = ReadPackage(release.RootElement, repository, expectedTag, current);
            Directory.CreateDirectory(CacheFolder);
            await DownloadPackageAsync(ReleaseClient, package, stagedFile, token, progress);
            // Preserve Windows' Internet-zone handling when starting the downloaded file.
            await File.WriteAllTextAsync(stagedFile + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", token);
            using var lease = new FileStream(stagedFile, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            await VerifyContentAsync(lease, package, token);
            if (!MatchesProduct(stagedFile, package.Version))
                throw new InvalidOperationException("Загруженный файл не совпадает с установщиком выбранной версии.");
            token.ThrowIfCancellationRequested();
            StartInstaller(stagedFile);
            started = true;
            return new UpdateResult("started", package.DisplayVersion);
        }
        catch (OperationCanceledException) when (closing.IsCancellationRequested) { return new UpdateResult("cancelled"); }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223) { return new UpdateResult("cancelled"); }
        catch (OperationCanceledException error)
        {
            throw new InvalidOperationException("Время загрузки истекло. Проверьте соединение и повторите попытку.", error);
        }
        catch (HttpRequestException error)
        {
            throw new InvalidOperationException("Не удалось получить обновление с GitHub. Проверьте соединение и повторите проверку.", error);
        }
        catch (JsonException error)
        {
            throw new InvalidOperationException("GitHub вернул некорректное описание обновления.", error);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new InvalidOperationException("Загрузка прервалась. Проверьте соединение и свободное место на диске.", error);
        }
        finally
        {
            if (!started) DeleteCachedFile(stagedFile);
        }
    }

    internal static StablePackage ReadPackage(JsonElement release, string repository, string expectedTag, Version current)
    {
        static string? Field(JsonElement obj, string name) =>
            obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var item) && item.ValueKind == JsonValueKind.String
                ? item.GetString() : null;
        static bool IsFalse(JsonElement obj, string name) =>
            obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var item) && item.ValueKind == JsonValueKind.False;

        var tag = Field(release, "tag_name");
        if (tag != expectedTag || !IsFalse(release, "draft") || !IsFalse(release, "prerelease"))
            throw new InvalidOperationException("Стабильный выпуск изменился. Проверьте обновления ещё раз.");
        var match = StableTag.Match(tag!);
        var display = match.Groups["base"].Value;
        if (!match.Success || !Version.TryParse(display + ".0", out var version) ||
            Math.Max(version.Major, Math.Max(version.Minor, version.Build)) > ushort.MaxValue)
            throw new InvalidOperationException("В выпуске указан некорректный номер версии.");
        var currentBase = new Version(current.Major, current.Minor, current.Build, 0);
        if (version <= currentBase)
            throw new InvalidOperationException("Подходящего обновления стабильной версии нет.");

        var name = $"Kassa-{display}-Windows-x64-Setup.exe";
        var address = $"https://github.com/{repository}/releases/download/{tag}/{name}";
        if (release.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
        {
            var matches = assets.EnumerateArray().Where(a => Field(a, "name") == name).Take(2).ToArray();
            if (matches.Length == 1)
            {
                var asset = matches[0];
                var hash = Field(asset, "digest") ?? "";
                if (Field(asset, "state") == "uploaded" && Field(asset, "browser_download_url") == address &&
                    asset.TryGetProperty("size", out var bytes) && bytes.ValueKind == JsonValueKind.Number &&
                    bytes.TryGetInt64(out long size) && size is > 0 and <= MaximumSetupBytes && Digest.IsMatch(hash))
                    return new StablePackage(display, version, new Uri(address), size, hash[7..]);
            }
        }
        throw new InvalidOperationException("В выпуске нет подходящего проверяемого установщика Windows.");
    }

    internal static async Task DownloadPackageAsync(HttpClient client, StablePackage package, string destination, CancellationToken token, Action<int>? progress = null)
    {
        var url = package.Url;
        for (int attempt = 0; attempt < 6; attempt++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.UserAgent.ParseAdd("Kassa-Updater/1");
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
            if (response.StatusCode is HttpStatusCode.MovedPermanently or HttpStatusCode.Found or HttpStatusCode.SeeOther
                or HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect)
            {
                var redirect = response.Headers.Location;
                if (redirect is null || !Uri.TryCreate(url, redirect, out var next) || next.Scheme != Uri.UriSchemeHttps ||
                    !next.IsDefaultPort || next.UserInfo.Length != 0 ||
                    (next.Host != "github.com" && !next.Host.EndsWith(".githubusercontent.com", StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("GitHub вернул недопустимый адрес загрузки.");
                url = next;
                continue;
            }
            response.EnsureSuccessStatusCode();
            if (response.StatusCode != HttpStatusCode.OK ||
                response.Content.Headers.ContentLength is long length && length != package.Size)
                throw new InvalidOperationException("Размер загружаемого файла отличается от размера в выпуске.");
            using var input = await response.Content.ReadAsStreamAsync(token);
            using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true);
            var buffer = new byte[81920];
            long total = 0;
            int lastPercent = 0;
            int read;
            while ((read = await input.ReadAsync(buffer, token)) != 0)
            {
                total += read;
                if (total > package.Size) throw new InvalidOperationException("Загружено больше данных, чем указано в выпуске.");
                await output.WriteAsync(buffer.AsMemory(0, read), token);
                int percent = (int)(total * 100 / package.Size);
                if (percent != lastPercent)
                {
                    lastPercent = percent;
                    progress?.Invoke(percent);
                }
            }
            if (total != package.Size) throw new InvalidOperationException("Загрузка установщика прервалась. Повторите попытку.");
            return;
        }
        throw new InvalidOperationException("Слишком много перенаправлений при загрузке.");
    }

    internal static async Task VerifyContentAsync(Stream contents, StablePackage package, CancellationToken token)
    {
        if (contents.Length != package.Size ||
            !CryptographicOperations.FixedTimeEquals(await SHA256.HashDataAsync(contents, token), Convert.FromHexString(package.Hash)))
            throw new InvalidOperationException("Контрольная сумма установщика не совпадает с данными выпуска. Повторите загрузку.");
    }
}
