using System.Security;
using System.Security.Principal;
using Microsoft.Win32;

internal static class CloudFolder
{
    internal static (string Name, string? Directory) Find(string? provider)
    {
        var name = provider switch
        {
            "yandex" => "Яндекс Диск",
            "google" => "Google Диск",
            "onedrive" => "OneDrive",
            _ => throw new InvalidOperationException("Выбери облачный сервис.")
        };
        try
        {
            string? path = provider switch
            {
                "onedrive" => LocalFolder(Environment.GetEnvironmentVariable("OneDriveConsumer"))
                    ?? LocalFolder(Environment.GetEnvironmentVariable("OneDrive")),
                "yandex" => YandexFolder(),
                _ => GoogleFolder()
            };
            return (name, path ?? RegisteredFolder(provider!));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or SecurityException)
        {
            return (name, null);
        }
    }

    private static string? LocalFolder(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) ||
            Path.GetPathRoot(path) is not { Length: 3 } root || !char.IsAsciiLetter(root[0]) ||
            new DriveInfo(root).DriveType != DriveType.Fixed) return null;
        return Directory.Exists(path) ? path : null;
    }

    private static string? RegisteredFolder(string provider)
    {
        const string registryPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager";
        using var manager = Registry.LocalMachine.OpenSubKey(registryPath);
        using var identity = WindowsIdentity.GetCurrent();
        if (manager is null || identity.User?.Value is not { } sid) return null;
        foreach (var key in manager.GetSubKeyNames())
        {
            var client = key.Split('!', 2)[0].Replace(".", "").ToLowerInvariant();
            bool matches = provider switch
            {
                "onedrive" => client == "onedrive",
                "google" => client is "googledrive" or "googledrivefs",
                _ => client == "yandexdisk"
            };
            if (!matches) continue;
            using var roots = manager.OpenSubKey(key + @"\UserSyncRoots");
            if (LocalFolder(roots?.GetValue(sid) as string) is { } path) return path;
        }
        return null;
    }

    private static string? YandexFolder()
    {
        using var vendor = Registry.CurrentUser.OpenSubKey(@"Software\Yandex");
        if (vendor is null) return null;
        foreach (var name in vendor.GetSubKeyNames())
        {
            if (!name.StartsWith("Yandex.Disk", StringComparison.OrdinalIgnoreCase)) continue;
            using var disk = vendor.OpenSubKey(name);
            if (LocalFolder(disk?.GetValue("RootFolder") as string) is { } path) return path;
        }
        return null;
    }

    private static string? GoogleFolder()
    {
        foreach (var drive in DriveInfo.GetDrives())
        {
            try
            {
                if (drive.DriveType != DriveType.Fixed ||
                    !drive.VolumeLabel.Equals("Google Drive", StringComparison.OrdinalIgnoreCase)) continue;
                foreach (var name in new[] { "My Drive", "Мой диск" })
                    if (LocalFolder(Path.Combine(drive.Name, name)) is { } path) return path;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return null;
    }
}
