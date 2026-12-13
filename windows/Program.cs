using System.Buffers;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new KassaWindow());
    }
}

internal sealed partial class KassaWindow : Form
{
    private const int FileLimit = 16 * 1024 * 1024;
    private const uint DwmCaptionColor = 35;
    private const uint DwmCaptionTextColor = 36;
    private const int DwmDefaultColor = -1;
    private const string Origin = "https://kassa.local/index.html";
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private readonly string _profile = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KassaLedger");
    private readonly WebView2 _view = new() { Dock = DockStyle.Fill };
    private readonly SemaphoreSlim _sync = new(1, 1);
    private readonly SemaphoreSlim _update = new(1, 1);
    private readonly CancellationTokenSource _closing = new();
    private readonly KassaUpdates _updates;
    private readonly PathPreference _sourceFolder;
    private readonly SharedListFolder _listFolder;
    private readonly GoogleDesktopAuthorization _google;
    private readonly YandexDesktopAuthorization _yandex;

    public KassaWindow()
    {
        _updates = new KassaUpdates(_profile);
        _sourceFolder = new PathPreference(_updates.SourceSetting);
        _listFolder = new SharedListFolder(_profile);
        _google = new GoogleDesktopAuthorization(_profile);
        _yandex = new YandexDesktopAuthorization(_profile);
        Icon = new Icon(typeof(KassaWindow), "fox.ico");
        Text = "Касса";
        MinimumSize = new Size(420, 520);
        Size = new Size(1320, 900);
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(_view);
        Shown += async (_, _) => await StartAsync();
        FormClosed += (_, _) => _closing.Cancel();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyCaptionColors();
    }

    protected override void OnSystemColorsChanged(EventArgs e)
    {
        base.OnSystemColorsChanged(e);
        if (IsHandleCreated) ApplyCaptionColors();
    }

    private void ApplyCaptionColors()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)) return;

        var highContrast = SystemInformation.HighContrast;
        var caption = highContrast ? DwmDefaultColor : ColorTranslator.ToWin32(Color.FromArgb(213, 229, 224));
        var text = highContrast ? DwmDefaultColor : ColorTranslator.ToWin32(Color.FromArgb(23, 47, 50));
        if (DwmSetWindowAttribute(Handle, DwmCaptionColor, ref caption, sizeof(int)) == 0)
            _ = DwmSetWindowAttribute(Handle, DwmCaptionTextColor, ref text, sizeof(int));
    }

    [DllImport("dwmapi.dll", ExactSpelling = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, uint attribute, ref int value, uint size);

    private async Task StartAsync()
    {
        try
        {
            Directory.CreateDirectory(_profile);
            _updates.CleanCache();
            var assets = Path.Combine(_profile, "assets");
            Directory.CreateDirectory(assets);
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Kassa.index.html")
                ?? throw new InvalidOperationException("Не найдены файлы приложения."))
            using (var data = new MemoryStream())
            {
                stream.CopyTo(data);
                AtomicWrite(Path.Combine(assets, "index.html"), data.ToArray());
            }
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: Path.Combine(_profile, "webview"));
            await _view.EnsureCoreWebView2Async(environment);
            var browser = _view.CoreWebView2;
            browser.Settings.AreDevToolsEnabled = false;
            browser.Settings.AreDefaultContextMenusEnabled = false;
            browser.Settings.IsStatusBarEnabled = false;
            browser.SetVirtualHostNameToFolderMapping("kassa.local", assets, CoreWebView2HostResourceAccessKind.Deny);
            browser.NavigationStarting += (_, args) => { args.Cancel = !String.Equals(args.Uri, Origin, StringComparison.Ordinal); };
            browser.NewWindowRequested += (_, args) => { args.Handled = true; };
            browser.WebMessageReceived += OnMessage;
            browser.Navigate(Origin);
        }
        catch (Exception error)
        {
            MessageBox.Show(this, "Не удалось запустить приложение.\n" + error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private async void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!String.Equals(args.Source, Origin, StringComparison.Ordinal)) return;
        string? id = null;
        try
        {
            using var request = JsonDocument.Parse(args.WebMessageAsJson);
            var root = request.RootElement;
            id = root.GetProperty("id").GetString();
            if (String.IsNullOrEmpty(id) || id.Length > 80) return;
            var result = await HandleAsync(root.GetProperty("action").GetString(), root);
            try
            {
                Reply(new { id, ok = true, data = result });
            }
            finally
            {
                if (result is KassaUpdates.UpdateResult { Status: "started" } && !IsDisposed)
                    BeginInvoke(new Action(Close));
            }
        }
        catch (Exception error)
        {
            if (id is not null) Reply(new { id, ok = false, error = FriendlyError(error) });
        }
    }

    private void Reply(object payload)
    {
        if (!IsDisposed && _view.CoreWebView2 is { } browser && browser.Source == Origin)
            browser.PostWebMessageAsJson(JsonSerializer.Serialize(payload));
    }

    private async Task<object?> HandleAsync(string? action, JsonElement root)
    {
        SyncListBinding SelectedList() => new(_profile, root);
        switch (action)
        {
            case "googleStatus":
            case "googleSignIn":
            case "googleAccess":
            case "googleSignOut":
                return await _google.HandleAsync(action, root, _closing.Token);
            case "yandexStatus":
            case "yandexSignIn":
            case "yandexAccess":
            case "yandexSignOut":
                return await _yandex.HandleAsync(action, root, _closing.Token);
            case "updateInfo":
                return UpdateInfo();
            case "preferenceHistory":
                return PreferenceHistory(SelectedList());
            case "stepPreference":
                var historyList = SelectedList();
                var direction = root.GetProperty("direction").GetString();
                switch (root.GetProperty("setting").GetString())
                {
                    case "sync": await ChangeSyncFile(() => historyList.Step(direction, ValidateSyncFile)); break;
                    case "source": ChangeUpdateFolder(() => _sourceFolder.Step(direction, ValidateFolder)); break;
                    default: throw new InvalidOperationException("Неизвестная настройка.");
                }
                return PreferenceHistory(historyList);
            case "chooseUpdateSource":
                using (var picker = new FolderBrowserDialog
                {
                    Description = "Выбери папку с установщиками",
                    UseDescriptionForTitle = true,
                    InitialDirectory = _updates.Source,
                    ShowNewFolderButton = false,
                })
                {
                    if (picker.ShowDialog(this) != DialogResult.OK) return null;
                    if (!String.Equals(picker.SelectedPath, _updates.Source, StringComparison.OrdinalIgnoreCase))
                        ChangeUpdateFolder(() => _sourceFolder.Choose(picker.SelectedPath, ValidateFolder));
                    return UpdateInfo();
                }
            case "checkUpdate":
            case "installStableUpdate":
                if (!_update.Wait(0)) throw new InvalidOperationException("Проверка обновлений уже идёт.");
                try
                {
                    var version = Assembly.GetExecutingAssembly().GetName().Version
                        ?? throw new InvalidOperationException("Не удалось определить версию приложения.");
                    if (action == "installStableUpdate")
                        return await _updates.InstallStableAsync(root.GetProperty("tag").GetString(), version, _closing.Token,
                            percent => Reply(new { type = "updateProgress", percent }));
                    return await _updates.CheckAsync(this, version);
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    throw new InvalidOperationException("Не удалось прочитать папку или скопировать установщик. Проверь доступ к файлу.", error);
                }
                finally { _update.Release(); }
            case "cloudCreate":
                return await CreateCloudFile(root, SelectedList());
            case "folderChoose":
                return await ChooseListFolder(root);
            case "folderInfo":
            case "folderUnlink":
            case "folderStep":
            case "folderHistory":
            case "folderScan":
            case "folderRead":
            case "folderWrite":
                return await RunFolderAction(action, root);
            case "cloudPick":
                return await PickCloudFile(root);
            case "cloudBind":
                return await BindCloudFile(root, SelectedList());
            case "cloudCancel":
                if (_cloudChoice?.Ticket == root.GetProperty("ticket").GetString()) _cloudChoice = null;
                return null;
            case "syncInfo":
                return LinkInfo(SelectedList());
            case "linkSync":
                var pickerList = SelectedList();
                using (var picker = new OpenFileDialog
                {
                    Title = "Выбери общий файл списка",
                    Filter = "Копия данных (*.json)|*.json",
                    CheckFileExists = true,
                    Multiselect = false
                })
                {
                    if (picker.ShowDialog(this) != DialogResult.OK) return null;
                    var selected = picker.FileName;
                    await ChangeSyncFile(() => pickerList.Choose(selected, ValidateSyncFile));
                    return LinkInfo(pickerList);
                }
            case "unlinkSync":
                var unlinkList = SelectedList();
                await ChangeSyncFile(() => unlinkList.Choose(null, ValidateSyncFile));
                return null;
            case "exportXlsx":
                var workbookName = Path.GetFileName(root.GetProperty("filename").GetString()) ?? "";
                if (workbookName.Length is 0 or > 180 || workbookName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    !Path.GetExtension(workbookName).Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
                    workbookName = "Касса.xlsx";
                using (var picker = new SaveFileDialog
                {
                    Title = "Сохранить отчёт Excel",
                    Filter = "Книга Excel (*.xlsx)|*.xlsx",
                    DefaultExt = "xlsx",
                    FileName = workbookName,
                    RestoreDirectory = true
                })
                {
                    if (picker.ShowDialog(this) != DialogResult.OK) return false;
                    var target = picker.FileName;
                    if (!Path.GetExtension(target).Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("Сохрани отчёт с расширением .xlsx.");
                    await Task.Run(() => AtomicWrite(target, ValidateXlsx(root)));
                    return true;
                }
            case "export":
                using (var picker = new SaveFileDialog
                {
                    Title = "Сохранить копию данных",
                    Filter = "Копия данных (*.json)|*.json",
                    DefaultExt = "json",
                    FileName = Path.GetFileName(root.GetProperty("filename").GetString()) ?? "Kassa.json"
                })
                {
                    if (picker.ShowDialog(this) != DialogResult.OK) return false;
                    var bytes = ValidateText(root);
                    var target = picker.FileName ?? throw new InvalidOperationException("Выбери имя файла копии.");
                    await Task.Run(() => AtomicWrite(target, bytes));
                    return true;
                }
            case "readSync":
                var readList = SelectedList();
                var ifHash = root.TryGetProperty("ifHash", out var cached) && cached.ValueKind == JsonValueKind.String
                    ? cached.GetString() : null;
                return await WithSync(readList, path => ReadSync(path, ifHash, readList));
            case "writeSync":
                var writeList = SelectedList();
                var hash = root.GetProperty("hash").GetString();
                return await WithSync(writeList, path =>
                {
                    var prefix = FileIdentity(writeList, path) + ":";
                    if (hash?.StartsWith(prefix, StringComparison.Ordinal) != true)
                        throw new InvalidOperationException("Выбран другой общий файл. Повтори синхронизацию.");
                    using (var old = OpenSyncFile(path))
                        if (prefix + InspectFile(old, true) != hash) return new { changed = true };
                    AtomicWrite(path, ValidateText(root));
                    return new { changed = false };
                });
            default:
                throw new InvalidOperationException("Неизвестное действие.");
        }
    }

    private static object? LinkInfo(SyncListBinding list) => list.Link.Current is string path ? new { label = Path.GetFileName(path) } : null;

    private object UpdateInfo() => new { source = _updates.Source, installed = KassaUpdates.Installed };

    private object PreferenceHistory(SyncListBinding list) => new { sync = list.Link.Status(), source = _sourceFolder.Status() };

    private async Task ChangeSyncFile(Action change)
    {
        if (!_sync.Wait(0)) throw new InvalidOperationException("Дождись завершения синхронизации.");
        try { await Task.Run(change); }
        finally { _sync.Release(); }
    }

    private void ChangeUpdateFolder(Action change)
    {
        if (!_update.Wait(0)) throw new InvalidOperationException("Дождись завершения проверки обновлений.");
        try { change(); }
        finally { _update.Release(); }
    }

    private static void ValidateFolder(string path)
    {
        if (!Directory.Exists(path)) throw new InvalidOperationException("Папка обновлений сейчас недоступна.");
    }

    private static void ValidateSyncFile(string path)
    {
        using var stream = OpenSyncFile(path);
        InspectFile(stream, false);
    }

    private async Task<object> WithSync(SyncListBinding list, Func<string, object> callback)
    {
        await _sync.WaitAsync();
        try
        {
            return await Task.Run(() => list.Use(callback));
        }
        finally { _sync.Release(); }
    }

    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    private static string FileIdentity(SyncListBinding list, string path) => Hash(Utf8.GetBytes(list.IdentityKey(path)));

    private static byte[] ValidateText(JsonElement root)
    {
        var text = root.GetProperty("text").GetString() ?? "";
        if (text.Length > FileLimit || Utf8.GetByteCount(text) > FileLimit)
            throw new InvalidOperationException("Копия превышает 16 МБ.");
        return Utf8.GetBytes(text);
    }

    private static byte[] ValidateXlsx(JsonElement root)
    {
        if (!root.TryGetProperty("base64", out var encoded) || encoded.ValueKind != JsonValueKind.String ||
            !encoded.TryGetBytesFromBase64(out var bytes) || !bytes.AsSpan().StartsWith("PK\x03\x04"u8))
            throw new InvalidOperationException("Не удалось прочитать данные книги Excel.");
        if (bytes.Length > FileLimit) throw new InvalidOperationException("Отчёт Excel превышает 16 МБ.");
        return bytes;
    }

    private static FileStream OpenSyncFile(string path) => new(path, FileMode.Open, FileAccess.Read,
        FileShare.ReadWrite | FileShare.Delete, 4096, FileOptions.SequentialScan);

    private static int CheckedLength(FileStream stream)
    {
        var length = stream.Length;
        if (length > FileLimit) throw new InvalidOperationException("Копия превышает 16 МБ.");
        return (int)length;
    }

    private static string? InspectFile(FileStream stream, bool computeHash)
    {
        int remaining = CheckedLength(stream);
        using var digest = computeHash ? IncrementalHash.CreateHash(HashAlgorithmName.SHA256) : null;
        byte[] buffer = ArrayPool<byte>.Shared.Rent(65536);
        try
        {
            while (remaining > 0)
            {
                var block = buffer.AsSpan(0, Math.Min(remaining, buffer.Length));
                stream.ReadExactly(block);
                digest?.AppendData(block);
                remaining -= block.Length;
            }
            if (stream.ReadByte() != -1) throw new IOException("Файл изменился во время чтения.");
            return digest == null ? null : Convert.ToHexStringLower(digest.GetHashAndReset());
        }
        finally { ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }
    }

    private static object ReadSync(string path, string? ifHash, SyncListBinding list)
    {
        using var stream = OpenSyncFile(path);
        var prefix = FileIdentity(list, path) + ":";
        if (ifHash?.StartsWith(prefix, StringComparison.Ordinal) == true)
        {
            if (prefix + InspectFile(stream, true) == ifHash) return new { unchanged = true, hash = ifHash };
            stream.Position = 0;
        }
        var bytes = ReadSnapshot(stream);
        return new { text = Utf8.GetString(bytes), hash = prefix + Hash(bytes) };
    }

    private static byte[] ReadSnapshot(FileStream stream)
    {
        var bytes = new byte[CheckedLength(stream)];
        stream.ReadExactly(bytes);
        if (stream.ReadByte() != -1) throw new IOException("Файл изменился во время чтения.");
        return bytes;
    }

    internal static void AtomicWrite(string path, byte[] bytes, bool overwrite = true)
    {
        var temporary = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(path))!, ".kassa-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temporary, path, overwrite);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    private static string FriendlyError(Exception error) => error switch
    {
        UnauthorizedAccessException => "Нет доступа к файлу. Проверь разрешения облака.",
        IOException => "Не удалось прочитать или записать файл. Проверь, что он скачан и доступен.",
        _ => error.Message
    };
}
