using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.Win32;

internal sealed partial class KassaUpdates(string profile)
{
    private const long MaximumSetupBytes = 512 * 1024 * 1024;
    private const string LegacyProduct = "Список Ниггадяев";
    private const string FormerSetupDescription = "Установщик «Список Ниггадяев»";
    private const string LegacySetupDescription = "Установщик списка ниггадяев";
    private static readonly Guid DownloadsId = new("374DE290-123F-4565-9164-39C4925E467B");
    private static readonly Regex SetupName = new(
        @"\AKassa-(?<base>[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5})(?:_b\.(?<beta>[1-9][0-9]{0,4}))?-Windows-x64-Setup\.exe\z",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private string CacheFolder => Path.Combine(profile, "update-cache");
    public string SourceSetting => Path.Combine(profile, "update-source.txt");

    public string Source
    {
        get
        {
            if (File.Exists(SourceSetting))
            {
                var path = File.ReadAllText(SourceSetting);
                if (Path.IsPathFullyQualified(path)) return path;
            }

            var result = SHGetKnownFolderPath(DownloadsId, 0, IntPtr.Zero, out var value);
            try
            {
                if (result == 0 && Marshal.PtrToStringUni(value) is { Length: > 0 } downloads) return downloads;
            }
            finally
            {
                Marshal.FreeCoTaskMem(value);
            }

            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        }
    }

    public static bool Installed
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Kassa");
            if (key?.GetValue("InstallLocation") is not string path || !Path.IsPathFullyQualified(path)) return false;
            return String.Equals(Path.Combine(Path.GetFullPath(path), "Kassa.exe"), Environment.ProcessPath,
                StringComparison.OrdinalIgnoreCase);
        }
    }

    public async Task<UpdateResult> CheckAsync(Form owner, Version currentVersion)
    {
        if (!Installed) throw new InvalidOperationException("Сначала установи приложение из установщика Windows.");
        var source = Source;
        var found = await Task.Run(() => LocateSetup(source, currentVersion));
        if (found is null) return new UpdateResult("current");
        if (owner.IsDisposed) return new UpdateResult("cancelled");

        var setup = found;
        Directory.CreateDirectory(CacheFolder);
        var stagedFile = Path.Combine(CacheFolder, Guid.NewGuid().ToString("N") + ".exe");
        var started = false;
        try
        {
            // Copy via Windows so the downloaded file's zone information accompanies the executable.
            await Task.Run(() =>
            {
                using var original = new FileStream(setup.Path, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (original.Length <= 0 || original.Length > MaximumSetupBytes)
                    throw new InvalidOperationException("Размер установщика изменился во время проверки.");
                File.Copy(setup.Path, stagedFile);
            });
            using var lease = new FileStream(stagedFile, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (lease.Length <= 0 || lease.Length > MaximumSetupBytes || !MatchesProduct(stagedFile, setup.Version))
                throw new InvalidOperationException("Установщик изменился во время проверки. Проверь файл и повтори попытку.");
            if (owner.IsDisposed) return new UpdateResult("cancelled");

            var choice = MessageBox.Show(owner,
                $"Найдена версия {setup.DisplayVersion}.\n{setup.Path}\n\nУстановить обновление и перезапустить приложение?",
                "Обновление «Касса»", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (choice != DialogResult.Yes) return new UpdateResult("cancelled", setup.DisplayVersion);

            StartInstaller(stagedFile);
            started = true;
            return new UpdateResult("started", setup.DisplayVersion);
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        {
            return new UpdateResult("cancelled", setup.DisplayVersion);
        }
        finally
        {
            if (!started) DeleteCachedFile(stagedFile);
        }
    }

    private void StartInstaller(string stagedFile)
    {
        var startInfo = new ProcessStartInfo(stagedFile) { UseShellExecute = true, WorkingDirectory = CacheFolder };
        startInfo.ArgumentList.Add("/S");
        startInfo.ArgumentList.Add("/KASSAUPDATE");
        startInfo.ArgumentList.Add("/KASSAPID=" + Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));
        using var installer = Process.Start(startInfo)
            ?? throw new InvalidOperationException("Не удалось запустить установщик.");
    }

    public void CleanCache()
    {
        if (!Directory.Exists(CacheFolder)) return;
        try
        {
            foreach (var file in Directory.EnumerateFiles(CacheFolder, "*.exe"))
            {
                if (!Guid.TryParseExact(Path.GetFileNameWithoutExtension(file), "N", out _)) continue;
                // Keep recently started installers available until their setup process has exited.
                if (File.GetCreationTimeUtc(file) < DateTime.UtcNow.AddDays(-1)) DeleteCachedFile(file);
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    internal static SetupCandidate? LocateSetup(string source, Version current)
    {
        if (!Directory.Exists(source))
            throw new InvalidOperationException("Папка с обновлениями недоступна. Выбери папку с установщиками.");

        var candidates = Directory.EnumerateFiles(source, "Kassa-*-Windows-x64-Setup.exe")
            .Select(ParseSetup)
            .OfType<SetupCandidate>()
            .Where(item => item.Version > current)
            .OrderByDescending(item => item.Version)
            .ToArray();

        foreach (var candidate in candidates)
        {
            try
            {
                var size = new FileInfo(candidate.Path).Length;
                if (size > 0 && size <= MaximumSetupBytes && MatchesProduct(candidate.Path, candidate.Version))
                    return candidate;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or Win32Exception) { }
        }

        if (candidates.Length != 0)
            throw new InvalidOperationException("Найден файл новой версии, но его не удалось проверить. Проверь установщик в выбранной папке.");

        return null;
    }

    private static SetupCandidate? ParseSetup(string path)
    {
        var match = SetupName.Match(Path.GetFileName(path));
        if (!match.Success) return null;
        var baseVersion = match.Groups["base"].Value;
        var beta = match.Groups["beta"].Value;
        if (!Version.TryParse(baseVersion + "." + (beta.Length == 0 ? "0" : beta), out var version) ||
            Math.Max(Math.Max(version.Major, version.Minor), Math.Max(version.Build, version.Revision)) > UInt16.MaxValue)
            return null;

        var display = beta.Length == 0 ? baseVersion : baseVersion + "_b." + beta;
        return new SetupCandidate(path, version, display);
    }

    private static bool MatchesProduct(string path, Version version)
    {
        var info = FileVersionInfo.GetVersionInfo(path);
        var matchesIdentity = (String.Equals(info.ProductName, "Касса", StringComparison.OrdinalIgnoreCase) &&
                               String.Equals(info.FileDescription, "Установщик «Касса»", StringComparison.OrdinalIgnoreCase)) ||
            (String.Equals(info.ProductName, LegacyProduct, StringComparison.OrdinalIgnoreCase) &&
             (String.Equals(info.FileDescription, FormerSetupDescription, StringComparison.OrdinalIgnoreCase) ||
              String.Equals(info.FileDescription, LegacySetupDescription, StringComparison.OrdinalIgnoreCase)));
        return matchesIdentity &&
            info.FileMajorPart == version.Major && info.FileMinorPart == version.Minor &&
            info.FileBuildPart == version.Build && info.FilePrivatePart == version.Revision;
    }

    private static void DeleteCachedFile(string path)
    {
        try { File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    [DllImport("shell32.dll", ExactSpelling = true)]
    private static extern int SHGetKnownFolderPath(in Guid folderId, uint flags, IntPtr token, out IntPtr path);

    internal sealed record SetupCandidate(string Path, Version Version, string DisplayVersion);
    public sealed record UpdateResult(
        [property: JsonPropertyName("status")] string Status,
        [property: JsonPropertyName("version")] string? Version = null);
}
