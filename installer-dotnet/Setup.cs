using System.Diagnostics;
using System.Reflection;
using Microsoft.Win32;

internal static class Setup
{
    internal const string Product = "Список Ниггадяев";
    private const string Installer = "Установщик «" + Product + "»";
    private const string RuntimeKey = @"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    private const string Marker = ".kassa-install";
    private const string MovingApp = ".kassa-moving-app.exe";
    private const string MovingUninstaller = ".kassa-moving-uninstall.exe";
    private const string MovingNotices = ".kassa-moving-licenses.txt";
    private static readonly string SetupPath = Environment.ProcessPath!;
    private static readonly string DisplayVersion = Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion;
    private static readonly Version PackageVersion = Assembly.GetExecutingAssembly().GetName().Version!;
    private static readonly string LocalData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
#if QA_INSTALLER
    private static readonly string QaRoot = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "KassaInstallerTests"));
    private static string? qaState;
#endif

    [STAThread]
    public static int Main(string[] args)
    {
        bool quiet = Has(args, "/S");
        bool update = Has(args, "/KASSAUPDATE");
        try
        {
            if (!Environment.Is64BitOperatingSystem)
                throw new InvalidOperationException("Для установки требуется 64-разрядная Windows.");
            string fallback = Path.Combine(LocalData, "Programs", "Kassa");
#if QA_INSTALLER
            fallback = QaPath(Value(args, "/KASSAQADIR=") ?? throw new ArgumentException("Укажи тестовую папку."));
            qaState = QaPath(Value(args, "/KASSAQASTATE=") ?? fallback + ".state");
            if (Overlaps(fallback, qaState))
                throw new ArgumentException("Тестовая регистрация должна храниться отдельно.");
            InstallRegistration.SetTestRoot(qaState);
            quiet = !Has(args, "/KASSAQAWIZARD");
#endif
            if (!quiet) ApplicationConfiguration.Initialize();
            using var mutex = new Mutex(false, @"Local\Kassa.Install.v1");
            bool acquired;
            try { acquired = mutex.WaitOne(TimeSpan.FromSeconds(20)); }
            catch (AbandonedMutexException) { acquired = true; }
            if (!acquired)
                throw new InvalidOperationException("Установка или удаление уже выполняется.");

            try
            {
                var defaults = InstallRegistration.Read(fallback);
                string registered = CanonicalPath(defaults.Directory);
                bool existing = IsManaged(registered);
                var removing = Has(args, "/UNINSTALL") || SamePath(SetupPath, Path.Combine(registered, "Uninstall.exe"));
                if (removing)
                {
                    try
                    {
                        if (!existing) throw MissingInstall();
                        if (quiet || Confirm("Удалить приложение? База кассы и настройки сохранятся."))
                            Uninstall(registered, args, !quiet);
                        return 0;
                    }
                    finally { CleanHelperAfterExit(); }
                }
                if (update && !existing) throw MissingInstall();
                if (existing)
                {
                    RestoreRetiredFile(registered, "Kassa.exe", MovingApp);
                    RestoreRetiredFile(registered, "Uninstall.exe", MovingUninstaller);
                    RestoreRetiredFile(registered, LicenseBundle.InstalledName, MovingNotices);
                }

                string Validate(string value)
                {
                    string directory = CanonicalPath(value);
                    if (existing && !SamePath(directory, registered) && (update || Overlaps(directory, registered)))
                        throw new InvalidOperationException(update ? "Обновление выполняется в папке установленной программы."
                            : "Выбери папку отдельно от текущей папки программы.");
                    if (File.Exists(directory))
                        throw new InvalidOperationException("По этому пути находится файл. Выбери папку.");
                    if (Directory.Exists(directory) && Directory.EnumerateFileSystemEntries(directory).Any() &&
                        !(SamePath(directory, registered) && IsManaged(directory)))
                        throw new InvalidOperationException("Выбери пустую или новую папку для установки.");
                    return directory;
                }
                if (!update)
                {
                    defaults = new InstallOptions(Value(args, "/DIR=") ?? defaults.Directory,
                        Choice(args, "/DESKTOP=", defaults.DesktopShortcut),
                        Choice(args, "/STARTMENU=", defaults.StartMenuShortcut));
                }
                void Perform(InstallOptions options, IProgress<(int Percent, string Text)>? progress)
                {
                    try
                    {
                        Install(options with { Directory = Validate(options.Directory) }, existing ? registered : null, args, progress);
                    }
                    catch (UnauthorizedAccessException error)
                    {
                        throw new IOException("Недостаточно прав для записи. Выберите доступную папку, например в своём профиле Windows, и проверьте доступ к выбранным папкам ярлыков.", error);
                    }
                }

                bool launch = update;
                var selected = defaults;
                bool accepted = existing && InstallRegistration.AcceptedTerms == LicenseBundle.Digest;
                bool ConfirmTerms(IWin32Window? owner) => accepted || (accepted = LicenseBundle.Ask(owner));
                if (quiet)
                {
                    if (!accepted && !Has(args, "/ACCEPTLICENSE"))
                    {
                        if (!update || !Environment.UserInteractive)
                            throw new InvalidOperationException("Для тихой установки сначала ознакомьтесь с условиями и передайте /ACCEPTLICENSE.");
                        if (!ConfirmTerms(null))
                        {
#if !QA_INSTALLER
                            var oldApplication = Path.Combine(registered, "Kassa.exe");
                            WaitForExit(args, oldApplication);
                            using var old = Start(oldApplication, registered);
#endif
                            return 2;
                        }
                    }
                    Perform(defaults, null);
                }
                else if (!SetupWizard.Run(Product, DisplayVersion, defaults, existing, Validate, Perform,
                             out selected, out launch, ConfirmTerms))
                    return 0;
#if !QA_INSTALLER
                if (launch)
                    using (Start(Path.Combine(selected.Directory, "Kassa.exe"), selected.Directory)) { }
#endif
                return 0;
            }
            finally { mutex.ReleaseMutex(); }
        }
        catch (Exception error)
        {
#if QA_INSTALLER
            Console.Error.WriteLine(error);
#else
            if (!quiet || update || Has(args, "/KASSAUNINSTALLUI"))
                MessageBox.Show(error.Message, Installer, MessageBoxButtons.OK, MessageBoxIcon.Error);
#endif
            return 1;
        }
    }

    private static string CanonicalPath(string value)
    {
        value = value.Trim();
        if (!Path.IsPathFullyQualified(value) || value.StartsWith(@"\\?\") || value.StartsWith(@"\\.\"))
            throw new InvalidOperationException("Укажи полный путь к папке установки.");
        var directory = Path.TrimEndingDirectorySeparator(Path.GetFullPath(value));
        string root = Path.GetPathRoot(directory)!;
        var components = directory[root.Length..].Split(Path.DirectorySeparatorChar);
        if (SamePath(root, directory) || components.Any(part => part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            part.EndsWith(' ') || part.EndsWith('.')))
            throw new InvalidOperationException("Укажи отдельную папку с допустимым именем.");
        if (Overlaps(directory, Path.Combine(LocalData, "KassaLedger")))
            throw new InvalidOperationException("Выбери папку отдельно от данных кассы.");
        for (var item = new DirectoryInfo(directory); item is not null; item = item.Parent)
        {
            if (item.LinkTarget is not null)
                throw new InvalidOperationException("Выбери папку, путь к которой не содержит ссылок на другие папки.");
        }
#if QA_INSTALLER
        directory = QaPath(directory);
        if (qaState is not null && Overlaps(directory, qaState)) throw new ArgumentException("Тестовая регистрация должна храниться отдельно.");
#endif
        return directory;
    }

    private static bool SamePath(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    private static bool Overlaps(string a, string b) => SamePath(a, b) ||
        a.StartsWith(b + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
        b.StartsWith(a + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);

#if QA_INSTALLER
    private static string QaPath(string directory)
    {
        string full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        if (!full.StartsWith(QaRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Путь находится вне тестовой области.");
        return full;
    }
#endif

    private static bool Choice(string[] args, string name, bool fallback) => Value(args, name) switch
    {
        null => fallback, "1" => true, "0" => false, _ => throw new ArgumentException("Для параметра ярлыка укажи 1 или 0.")
    };

    private static bool IsManaged(string directory)
    {
        var marker = new FileInfo(Path.Combine(directory, Marker));
        return marker.Exists && marker.Length <= 40 && marker.LinkTarget is null &&
            File.ReadAllText(marker.FullName) == "KassaDesktop";
    }

    private static InvalidOperationException MissingInstall() =>
        new("Установленная версия не найдена. Запусти установщик вручную.");

    private static void Install(InstallOptions options, string? oldDirectory, string[] args, IProgress<(int Percent, string Text)>? progress)
    {
        string directory = options.Directory;
        bool moving = oldDirectory is not null && !SamePath(directory, oldDirectory);
        string application = Path.Combine(directory, "Kassa.exe");
        string uninstaller = Path.Combine(directory, "Uninstall.exe");
        string pending = Path.Combine(directory, ".kassa-next.exe");
        string previous = Path.Combine(directory, ".kassa-previous.exe");
        string uninstallCopy = Path.Combine(directory, ".kassa-uninstall-next.exe");
        string uninstallPrevious = Path.Combine(directory, ".kassa-uninstall-previous.exe");
        string notices = Path.Combine(directory, LicenseBundle.InstalledName);
        string noticesNext = Path.Combine(directory, ".kassa-licenses-next.txt");
        string noticesPrevious = Path.Combine(directory, ".kassa-licenses-previous.txt");
        string marker = Path.Combine(directory, Marker);

        progress?.Report((5, "Проверка установленной версии…"));
        if (oldDirectory is not null)
        {
            string oldApplication = Path.Combine(oldDirectory, "Kassa.exe");
            if (File.Exists(oldApplication) && IsDowngrade(CurrentVersion(oldApplication), PackageVersion))
                throw new InvalidOperationException("Уже установлена более новая версия приложения.");
            WaitForExit(args, oldApplication);
            CheckNotRunning(oldApplication);
        }
        progress?.Report((12, "Проверка Microsoft Edge WebView2 Runtime…"));
#if !QA_INSTALLER
        EnsureWebView();
#endif
        bool managed = IsManaged(directory);
        bool newDirectory = !Directory.Exists(directory);
        Directory.CreateDirectory(directory);
        bool ownedNotices = InstallRegistration.AcceptedTerms != null;
        bool markerCreated = false, appSwapped = false, uninstallerSwapped = false, noticesSwapped = false, committed = false;
        try
        {
            if (!managed)
            {
                if (Directory.EnumerateFileSystemEntries(directory).Any())
                    throw new InvalidOperationException("Выбери пустую или новую папку для установки.");
                using var owner = new FileStream(marker, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                markerCreated = true;
                owner.Write("KassaDesktop"u8);
            }
            RestorePrevious(application, previous);
            RestorePrevious(uninstaller, uninstallPrevious);
            if (File.Exists(notices) && !ownedNotices)
                throw new IOException("Файл " + LicenseBundle.InstalledName + " в папке установки уже занят. Переименуйте его и повторите установку.");
            RestorePrevious(notices, noticesPrevious);
            progress?.Report((24, "Копирование файлов приложения…"));
            WritePayload("Kassa.exe", pending);
            if (CurrentVersion(pending) != PackageVersion)
                throw new InvalidOperationException("Версия файла приложения не совпадает с версией установщика.");
            progress?.Report((60, "Подготовка программы удаления…"));
            File.Copy(SetupPath, uninstallCopy, overwrite: true);
            File.WriteAllBytes(noticesNext, LicenseBundle.Text);
            progress?.Report((78, "Установка приложения…"));
            Replace(pending, application, previous);
            appSwapped = true;
            Replace(uninstallCopy, uninstaller, uninstallPrevious);
            uninstallerSwapped = true;
            Replace(noticesNext, notices, noticesPrevious);
            noticesSwapped = true;
            if (moving)
            {
                RetireFile(oldDirectory!, "Kassa.exe", MovingApp);
                RetireFile(oldDirectory!, "Uninstall.exe", MovingUninstaller);
                if (ownedNotices) RetireFile(oldDirectory!, LicenseBundle.InstalledName, MovingNotices);
            }
            progress?.Report((90, "Регистрация приложения и настройка ярлыков…"));
            InstallRegistration.Save(options, application, uninstaller, DisplayVersion);
            committed = true;
        }
        finally
        {
            if (!committed)
            {
                if (moving)
                {
                    RestoreRetiredFile(oldDirectory!, "Kassa.exe", MovingApp);
                    RestoreRetiredFile(oldDirectory!, "Uninstall.exe", MovingUninstaller);
                    RestoreRetiredFile(oldDirectory!, LicenseBundle.InstalledName, MovingNotices);
                }
                if (uninstallerSwapped) UndoReplace(uninstaller, uninstallPrevious);
                if (noticesSwapped) UndoReplace(notices, noticesPrevious);
                if (appSwapped) UndoReplace(application, previous);
                if (markerCreated) File.Delete(marker);
            }
            else
            {
                File.Delete(previous);
                File.Delete(uninstallPrevious);
                File.Delete(noticesPrevious);
            }
            File.Delete(pending);
            File.Delete(uninstallCopy);
            File.Delete(noticesNext);
            if (!committed && newDirectory) RemoveIfEmpty(directory);
        }
        if (moving) CleanRetiredDirectory(oldDirectory!);
        progress?.Report((100, "Установка завершена."));
    }

    private static void CheckNotRunning(string file)
    {
        if (!File.Exists(file)) return;
        try { using var check = new FileStream(file, FileMode.Open, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException error) when ((error.HResult & 0xFFFF) is 32 or 33 or 1224)
        { throw new IOException("Закрой приложение и повтори установку.", error); }
    }

    private static void RestorePrevious(string target, string backup)
    {
        if (!File.Exists(target) && File.Exists(backup)) File.Move(backup, target);
        else File.Delete(backup);
    }

    private static void UndoReplace(string target, string backup)
    {
        if (File.Exists(backup)) File.Move(backup, target, overwrite: true);
        else File.Delete(target);
    }

    private static void RetireFile(string directory, string name, string holding)
    {
        string file = Path.Combine(directory, name);
        if (File.Exists(file)) File.Move(file, Path.Combine(directory, holding));
    }

    private static void RestoreRetiredFile(string directory, string name, string holding)
    {
        string file = Path.Combine(directory, name);
        string backup = Path.Combine(directory, holding);
        if (!File.Exists(file) && File.Exists(backup)) File.Move(backup, file);
    }

    private static void CleanRetiredDirectory(string directory)
    {
        foreach (var name in new[] { MovingApp, MovingUninstaller, MovingNotices, ".kassa-licenses-next.txt", ".kassa-licenses-previous.txt", ".kassa-next.exe", ".kassa-previous.exe",
            ".kassa-uninstall-next.exe", ".kassa-uninstall-previous.exe", Marker })
            File.Delete(Path.Combine(directory, name));
        RemoveIfEmpty(directory);
    }

    private static void RemoveIfEmpty(string directory)
    {
        if (!Directory.EnumerateFileSystemEntries(directory).Any()) Directory.Delete(directory);
    }

    private static void Replace(string pending, string target, string backup)
    {
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                if (File.Exists(target))
                    File.Replace(pending, target, backup, ignoreMetadataErrors: true);
                else
                    File.Move(pending, target);
                return;
            }
            catch (IOException error) when ((error.HResult & 0xFFFF) is 32 or 33 or 1224 && attempt < 39)
            {
                Thread.Sleep(250);
            }
        }
    }

    private static void WaitForExit(string[] args, string file)
    {
        if (!int.TryParse(Value(args, "/KASSAPID="), out int pid) || pid <= 0)
            return;
        try
        {
            using var process = Process.GetProcessById(pid);
            var actual = process.MainModule?.FileName;
            if (String.Equals(actual, file, StringComparison.OrdinalIgnoreCase))
                _ = process.WaitForExit(15000);
        }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
    }

    private static void Uninstall(string directory, string[] args, bool interactive)
    {
        string application = Path.Combine(directory, "Kassa.exe");
        string uninstaller = Path.Combine(directory, "Uninstall.exe");
        RestoreRetiredFile(directory, "Kassa.exe", MovingApp);
        RestoreRetiredFile(directory, "Uninstall.exe", MovingUninstaller);
        CheckNotRunning(application);

        if (SamePath(SetupPath, uninstaller))
        {
            string staging = Temporary("uninstall");
            string helper = Path.Combine(staging, "Uninstall.exe");
            Directory.CreateDirectory(staging);
            try
            {
                File.Copy(SetupPath, helper);
                var arguments = new List<string> { "/S", "/UNINSTALL", "/KASSAPID=" + Environment.ProcessId };
                if (interactive) arguments.Add("/KASSAUNINSTALLUI");
#if QA_INSTALLER
                arguments.Add("/KASSAQADIR=" + directory);
                arguments.Add("/KASSAQASTATE=" + qaState);
#endif
                using (Start(helper, staging, arguments.ToArray())) { }
            }
            catch
            {
                File.Delete(helper);
                RemoveIfEmpty(staging);
                throw;
            }
            return;
        }
        WaitForExit(args, uninstaller);
        try
        {
            RetireFile(directory, "Kassa.exe", MovingApp);
            RetireFile(directory, "Uninstall.exe", MovingUninstaller);
            if (InstallRegistration.AcceptedTerms is not null) RetireFile(directory, LicenseBundle.InstalledName, MovingNotices);
            InstallRegistration.Remove(directory);
        }
        catch
        {
            RestoreRetiredFile(directory, "Uninstall.exe", MovingUninstaller);
            RestoreRetiredFile(directory, "Kassa.exe", MovingApp);
            RestoreRetiredFile(directory, LicenseBundle.InstalledName, MovingNotices);
            throw;
        }
        CleanRetiredDirectory(directory);
#if !QA_INSTALLER
        if (interactive || Has(args, "/KASSAUNINSTALLUI"))
            MessageBox.Show("Приложение удалено. Данные кассы сохранены.", Product,
                MessageBoxButtons.OK, MessageBoxIcon.Information);
#endif
    }

    private static void CleanHelperAfterExit()
    {
        string folder = Path.GetDirectoryName(SetupPath)!;
        const string prefix = "Kassa-uninstall-";
        string name = Path.GetFileName(folder);
        if (!SamePath(Path.GetFileName(SetupPath), "Uninstall.exe") ||
            !name.StartsWith(prefix, StringComparison.Ordinal) || !Guid.TryParseExact(name[prefix.Length..], "N", out _) ||
            !SamePath(Path.GetDirectoryName(folder)!, Path.TrimEndingDirectorySeparator(Path.GetTempPath())))
            return;

        // The helper image stays mapped until this process terminates. A separate built-in
        // process waits for the image to unlock and removes this one file and its empty folder.
        const string cleanup = """
            $ErrorActionPreference = 'Stop'
            $folder = $env:KASSA_SETUP_CLEANUP_FOLDER
            $parent = [System.IO.Path]::GetDirectoryName($folder)
            if ([System.IO.Path]::GetFileName($folder) -notmatch '^Kassa-uninstall-[0-9a-f]{32}$' -or
                $parent -ne [System.IO.Path]::GetTempPath().TrimEnd('\')) { exit 1 }
            $owner = Get-Process -Id ([int]$env:KASSA_SETUP_CLEANUP_PID) -ErrorAction SilentlyContinue
            if ($null -ne $owner) { $owner.WaitForExit() }
            $image = [System.IO.Path]::Combine($folder,'Uninstall.exe')
            for ($i = 0; $i -lt 50; $i++) {
                try {
                    [System.IO.File]::Delete($image)
                    [System.IO.Directory]::Delete($folder)
                    exit 0
                } catch [System.IO.IOException] { Start-Sleep -Milliseconds 200 }
            }
            """;
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,
            "WindowsPowerShell", "v1.0", "powershell.exe"))
        {
            UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
            WorkingDirectory = Path.GetTempPath()
        };
        info.Environment["KASSA_SETUP_CLEANUP_FOLDER"] = folder;
        info.Environment["KASSA_SETUP_CLEANUP_PID"] = Environment.ProcessId.ToString();
        foreach (var arg in new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cleanup })
            info.ArgumentList.Add(arg);
        using var cleaner = Process.Start(info);
    }

    private static void EnsureWebView()
    {
        if (RuntimePresent())
            return;
        var folder = Temporary("runtime");
        Directory.CreateDirectory(folder);
        var bootstrapper = Path.Combine(folder, "WebView2.exe");
        try
        {
            WritePayload("WebView2.exe", bootstrapper);
            using var setup = Start(bootstrapper, folder, "/silent", "/install");
            if (!setup.WaitForExit((int)TimeSpan.FromMinutes(8).TotalMilliseconds))
                throw new InvalidOperationException("Установка WebView2 занимает слишком много времени.");
            if (!RuntimePresent())
                throw new InvalidOperationException("Для работы приложения нужен Microsoft Edge WebView2 Runtime. Проверь подключение к интернету и повтори установку.");
        }
        finally
        {
            try
            {
                File.Delete(bootstrapper);
                Directory.Delete(folder);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static bool RuntimePresent()
    {
        foreach (var hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
        foreach (var view in new[] { RegistryView.Registry32, RegistryView.Registry64 })
        {
            using var baseKey = RegistryKey.OpenBaseKey(hive, view);
            using var client = baseKey.OpenSubKey(RuntimeKey);
            if (client?.GetValue("pv") is string version && Version.TryParse(version, out var parsed) && parsed.Major > 0)
                return true;
        }
        return false;
    }

    private static void WritePayload(string resource, string file)
    {
        using var input = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource)
            ?? throw new InvalidOperationException("В установщике отсутствует необходимый файл.");
        using var output = new FileStream(file, FileMode.Create, FileAccess.Write, FileShare.None);
        input.CopyTo(output);
        output.Flush(flushToDisk: true);
    }

    private static Process Start(string file, string folder, params string[] args)
    {
        var info = new ProcessStartInfo(file) { UseShellExecute = false, WorkingDirectory = folder };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        return Process.Start(info) ?? throw new InvalidOperationException("Не удалось запустить приложение.");
    }

    private static bool Has(string[] args, string name) =>
        args.Any(arg => arg.Equals(name, StringComparison.OrdinalIgnoreCase));

    private static string? Value(string[] args, string prefix) =>
        args.FirstOrDefault(arg => arg.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))?[prefix.Length..];

    internal static bool IsDowngrade(Version installed, Version package)
    {
        int baseOrder = new Version(installed.Major, installed.Minor, installed.Build)
            .CompareTo(new Version(package.Major, package.Minor, package.Build));
        if (baseOrder != 0) return baseOrder > 0;
        // A stable release can replace a local beta of the same base.
        return package.Revision > 0 && installed.Revision > package.Revision;
    }

    private static Version CurrentVersion(string path)
    {
        var version = FileVersionInfo.GetVersionInfo(path);
        return new Version(version.FileMajorPart, version.FileMinorPart, version.FileBuildPart, version.FilePrivatePart);
    }

    private static string Temporary(string purpose) => Path.Combine(Path.GetTempPath(), $"Kassa-{purpose}-{Guid.NewGuid():N}");

    private static bool Confirm(string message) =>
        MessageBox.Show(message, Installer, MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes;

}
