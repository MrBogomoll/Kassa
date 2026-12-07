using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32;

internal static class InstallRegistration
{
    private const string Product = Setup.Product;
    private const string LegacyLink = "Список ниггадяев.lnk";
    private const string ProductKey = @"Software\Kassa";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Kassa";
    private const string DesktopPreference = "DesktopShortcut";
    private const string StartMenuPreference = "StartMenuShortcut";
    internal static string? AcceptedTerms => ProductValue("LicenseDigest") as string;

#if QA_INSTALLER
    private static string testRoot = null!;
    internal static void SetTestRoot(string root) => testRoot = root;
    private static string StateFile => Path.Combine(testRoot, "registration.json");
#endif

    internal static InstallOptions Read(string fallbackDirectory)
    {
        string? registered = RegisteredDirectory();
        string directory = registered ?? fallbackDirectory;
        if (registered == null && !File.Exists(Path.Combine(directory, ".kassa-install")))
            return new(directory, false, true);

        string application = Path.Combine(directory, "Kassa.exe");
        bool Preference(string name, bool desktop)
        {
            if (ProductValue(name) is int stored) return stored != 0;
            string path = ShortcutPath(desktop);
            return (File.Exists(path) && SamePath(ShortcutTarget(path), application)) ||
                (LegacyShortcut(path) is string legacy && SamePath(ShortcutTarget(legacy), application));
        }
        return new(directory, Preference(DesktopPreference, true), Preference(StartMenuPreference, false));
    }

    internal static void Save(InstallOptions options, string application, string uninstaller, string displayVersion)
    {
        var product = new Dictionary<string, object>
        {
            ["InstallLocation"] = options.Directory,
            ["DisplayVersion"] = displayVersion,
            ["LicenseDigest"] = LicenseBundle.Digest,
            [DesktopPreference] = options.DesktopShortcut ? 1 : 0,
            [StartMenuPreference] = options.StartMenuShortcut ? 1 : 0,
        };
        var uninstall = new Dictionary<string, object>
        {
            ["DisplayName"] = Product,
            ["DisplayVersion"] = displayVersion,
            ["InstallLocation"] = options.Directory,
            ["DisplayIcon"] = $"\"{application}\",0",
            ["UninstallString"] = $"\"{uninstaller}\" /UNINSTALL",
            ["QuietUninstallString"] = $"\"{uninstaller}\" /S /UNINSTALL",
            ["NoModify"] = 1,
            ["NoRepair"] = 1,
        };
        string? previous = RegisteredDirectory() is { } location ? Path.Combine(location, "Kassa.exe") : null;
        WithRollback(undo =>
        {
            SetShortcut(true, options.DesktopShortcut, application, previous, undo);
            SetShortcut(false, options.StartMenuShortcut, application, previous, undo);
#if QA_INSTALLER
            Directory.CreateDirectory(testRoot);
            var before = File.Exists(StateFile) ? File.ReadAllBytes(StateFile) : null;
            undo.Push(() => RestoreFile(StateFile, before));
            File.WriteAllBytes(StateFile, JsonSerializer.SerializeToUtf8Bytes(product));
#else
            SetValues(ProductKey, product, undo);
            SetValues(UninstallKey, uninstall, undo);
#endif
        });
    }

    internal static void Remove(string directory)
    {
        string application = Path.Combine(directory, "Kassa.exe");
        WithRollback(undo =>
        {
            SetShortcut(true, false, application, null, undo);
            SetShortcut(false, false, application, null, undo);
#if QA_INSTALLER
            if (SamePath(RegisteredDirectory(), directory)) File.Delete(StateFile);
#else
            RemoveKey(ProductKey, directory, undo);
            RemoveKey(UninstallKey, directory, undo);
#endif
        });
    }

    private static string? RegisteredDirectory()
    {
        if (ProductValue("InstallLocation") is string path && Path.IsPathFullyQualified(path))
            return Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
        return null;
    }

    private static object? ProductValue(string name)
    {
#if QA_INSTALLER
        if (!File.Exists(StateFile)) return null;
        using var json = JsonDocument.Parse(File.ReadAllBytes(StateFile));
        if (!json.RootElement.TryGetProperty(name, out var item)) return null;
        if (item.ValueKind == JsonValueKind.Number) return item.GetInt32();
        return item.GetString();
#else
        using var key = Registry.CurrentUser.OpenSubKey(ProductKey);
        return key?.GetValue(name);
#endif
    }

    private static string ShortcutPath(bool desktop)
    {
#if QA_INSTALLER
        var folder = Path.Combine(testRoot, desktop ? "Desktop" : "Programs");
#else
        var folder = Environment.GetFolderPath(desktop ? Environment.SpecialFolder.DesktopDirectory :
            Environment.SpecialFolder.Programs, Environment.SpecialFolderOption.DoNotVerify);
#endif
        if (!Path.IsPathFullyQualified(folder))
            throw new IOException("Windows не удалось определить папку для ярлыка.");
        return Path.Combine(folder, Product + ".lnk");
    }

    private static string? LegacyShortcut(string desired)
    {
        string folder = Path.GetDirectoryName(desired)!;
        if (!Directory.Exists(folder)) return null;
        return Directory.EnumerateFiles(folder, LegacyLink)
            .FirstOrDefault(candidate => Path.GetFileName(candidate) == LegacyLink);
    }

    private static void SetShortcut(bool desktop, bool enabled, string application, string? previous, Stack<Action> undo)
    {
        string path = ShortcutPath(desktop);
        // An in-place overwrite on Windows preserves the old shortcut's display spelling.
        if (LegacyShortcut(path) is string legacy)
        {
            string? target = ShortcutTarget(legacy);
            if (SamePath(target, application) || SamePath(target, previous))
            {
                var legacyBytes = File.ReadAllBytes(legacy);
                File.Delete(legacy);
                undo.Push(() => RestoreFile(legacy, legacyBytes));
            }
        }
        bool exists = File.Exists(path);
        if (exists)
        {
            string? target = ShortcutTarget(path);
            if (!SamePath(target, application) && !SamePath(target, previous))
            {
                if (enabled)
                    throw new IOException($"Имя занято другим ярлыком. Снимите соответствующий флажок или переименуйте ярлык и повторите установку.\n\n{path}");
                return;
            }
            if (enabled && SamePath(target, application)) return;
        }
        else if (!enabled) return;

        var before = exists ? File.ReadAllBytes(path) : null;
        if (!enabled)
        {
            File.Delete(path);
        }
        else
        {
            var folder = Path.GetDirectoryName(path)!;
            Directory.CreateDirectory(folder);
            var staged = Path.Combine(folder, $".kassa-{Guid.NewGuid():N}.lnk");
            try
            {
                WithShortcut(staged, link =>
                {
                    link.TargetPath = application;
                    link.WorkingDirectory = Path.GetDirectoryName(application);
                    link.IconLocation = application + ",0";
                    link.Description = Product;
                    link.Save();
                });
                File.Move(staged, path, overwrite: exists);
            }
            finally { File.Delete(staged); }
        }
        undo.Push(() => RestoreFile(path, before));
    }

    private static string? ShortcutTarget(string path)
    {
        string? target = null;
        // A damaged shortcut belongs to somebody else until we can identify its target.
        try { WithShortcut(path, link => target = (string)link.TargetPath); }
        catch (COMException) { }
        return target;
    }

    private static void WithShortcut(string path, Action<dynamic> action)
    {
        var type = Type.GetTypeFromProgID("WScript.Shell") ??
            throw new InvalidOperationException("Служба ярлыков Windows недоступна.");
        dynamic shell = Activator.CreateInstance(type)!;
        try
        {
            dynamic link = shell.CreateShortcut(path);
            try { action(link); }
            finally { Marshal.ReleaseComObject(link); }
        }
        finally { Marshal.ReleaseComObject(shell); }
    }

    private static bool SamePath(string? first, string? second) =>
        first != null && second != null && Path.IsPathFullyQualified(first) && Path.IsPathFullyQualified(second) &&
        string.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(first)),
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(second)), StringComparison.OrdinalIgnoreCase);

    private static void RestoreFile(string path, byte[]? content)
    {
        if (content == null) File.Delete(path);
        else File.WriteAllBytes(path, content);
    }

    private static void WithRollback(Action<Stack<Action>> change)
    {
        var undo = new Stack<Action>();
        try { change(undo); }
        catch (Exception failure)
        {
            var errors = new List<Exception> { failure };
            foreach (var action in undo)
            {
                try { action(); }
                catch (Exception restoreFailure) { errors.Add(restoreFailure); }
            }
            if (errors.Count > 1)
                throw new AggregateException($"Не удалось восстановить параметры после ошибки установки. {failure.Message}", errors);
            throw;
        }
    }

#if !QA_INSTALLER
    private static void SetValues(string path, Dictionary<string, object> values, Stack<Action> undo)
    {
        using var existing = Registry.CurrentUser.OpenSubKey(path, writable: true);
        using var key = existing == null ? Registry.CurrentUser.CreateSubKey(path) : null;
        var target = existing ?? key!;
        if (existing == null) undo.Push(() => DeleteIfEmpty(path));
        foreach (var (name, value) in values)
        {
            var old = target.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
            var kind = old == null ? RegistryValueKind.None : target.GetValueKind(name);
            target.SetValue(name, value);
            undo.Push(() =>
            {
                using var restored = Registry.CurrentUser.CreateSubKey(path);
                if (old == null) restored.DeleteValue(name, throwOnMissingValue: false);
                else restored.SetValue(name, old, kind);
            });
        }
    }

    private static void RemoveKey(string path, string directory, Stack<Action> undo)
    {
        using (var key = Registry.CurrentUser.OpenSubKey(path, writable: true))
        {
            if (!SamePath(key?.GetValue("InstallLocation") as string, directory)) return;
            string[] names = path == ProductKey
                ? ["InstallLocation", "DisplayVersion", DesktopPreference, StartMenuPreference, "LicenseDigest"]
                : ["DisplayName", "DisplayVersion", "InstallLocation", "DisplayIcon", "UninstallString", "QuietUninstallString", "NoModify", "NoRepair"];
            foreach (var name in names)
            {
                if (key!.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) is not { } old) continue;
                var kind = key.GetValueKind(name);
                key.DeleteValue(name);
                undo.Push(() =>
                {
                    using var restored = Registry.CurrentUser.CreateSubKey(path);
                    restored.SetValue(name, old, kind);
                });
            }
        }
        DeleteIfEmpty(path);
    }

    private static void DeleteIfEmpty(string path)
    {
        using (var key = Registry.CurrentUser.OpenSubKey(path))
        {
            if (key == null || key.ValueCount != 0 || key.SubKeyCount != 0) return;
        }
        Registry.CurrentUser.DeleteSubKey(path, throwOnMissingSubKey: false);
    }
#endif
}
