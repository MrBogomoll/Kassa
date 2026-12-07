using System.Text.Json;

internal sealed partial class KassaWindow
{
    private const string JsonFilter = "Списки Кассы (*.json)|*.json";
    internal sealed record CloudChoice(string Ticket, string Path, string Hash, string ListId, long Deadline);
    private CloudChoice? _cloudChoice;
    private bool _cloudPickerOpen;

    private async Task<object?> CreateCloudFile(JsonElement request, SyncListBinding list)
    {
        var provider = CloudFolder.Find(request.GetProperty("provider").GetString());
        var bytes = ValidateText(request);
        var filename = Path.GetFileName(request.GetProperty("filename").GetString()) ?? "";
        if (filename.Length is 0 or > 180 || filename.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            !filename.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            filename = "Kassa.json";
        using var picker = new SaveFileDialog
        {
            Title = $"Создай новый файл в папке {provider.Name}",
            Filter = JsonFilter, DefaultExt = "json", InitialDirectory = provider.Directory ?? "",
            FileName = filename, OverwritePrompt = false, RestoreDirectory = true
        };
        if (!ShowCloudPicker(picker)) return null;
        var path = picker.FileName;
        RequireJsonPath(path);
        await ChangeSyncFile(() => CreateCloudBinding(path, bytes, list));
        return LinkInfo(list);
    }

    internal static void CreateCloudBinding(string path, byte[] bytes, SyncListBinding list)
    {
        if (CloudListId(bytes) != list.Id)
            throw new InvalidOperationException("Данные принадлежат другому списку.");
        try { AtomicWrite(path, bytes, overwrite: false); }
        catch (IOException error) when ((error.HResult & 0xffff) is 80 or 183 || File.Exists(path))
        {
            throw new InvalidOperationException("Файл с таким именем уже существует. Открой его или выбери другое имя.", error);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new InvalidOperationException("Не удалось создать файл. Проверь, доступна ли выбранная папка облачного клиента для записи.", error);
        }
        try { BindCloudSnapshot(path, Hash(bytes), list); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            throw new InvalidOperationException($"Файл «{Path.GetFileName(path)}» создан. Подключи его через открытие существующего списка. {FriendlyError(error)}", error);
        }
    }

    private async Task<object?> PickCloudFile(JsonElement request)
    {
        var provider = CloudFolder.Find(request.GetProperty("provider").GetString());
        using var picker = new OpenFileDialog
        {
            Title = $"Открой файл списка в папке {provider.Name}",
            Filter = JsonFilter, InitialDirectory = provider.Directory ?? "", CheckFileExists = true, RestoreDirectory = true
        };
        if (!ShowCloudPicker(picker)) return null;
        var path = picker.FileName;
        RequireJsonPath(path);
        var (choice, text) = await Task.Run(() => ReadCloudChoice(path));
        _cloudChoice = choice;
        return new { ticket = choice.Ticket, text, label = Path.GetFileName(path) };
    }

    private bool ShowCloudPicker(FileDialog picker)
    {
        if (_cloudPickerOpen) throw new InvalidOperationException("Заверши выбор файла.");
        _cloudPickerOpen = true;
        _cloudChoice = null;
        try { return picker.ShowDialog(this) == DialogResult.OK; }
        finally { _cloudPickerOpen = false; }
    }

    private static void RequireJsonPath(string path)
    {
        if (!Path.GetExtension(path).Equals(".json", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Выбери файл списка с расширением .json.");
    }

    internal static (CloudChoice Choice, string Text) ReadCloudChoice(string path)
    {
        using var stream = OpenSyncFile(path);
        var bytes = ReadSnapshot(stream);
        var choice = new CloudChoice(Guid.NewGuid().ToString("N"), path, Hash(bytes), CloudListId(bytes),
            Environment.TickCount64 + 10 * 60_000);
        return (choice, Utf8.GetString(bytes));
    }

    private async Task<object?> BindCloudFile(JsonElement request, SyncListBinding list)
    {
        var choice = _cloudChoice;
        var ticket = request.GetProperty("ticket").GetString();
        if (choice == null || choice.Ticket != ticket)
            throw new InvalidOperationException("Выбери файл облачного списка ещё раз.");
        _cloudChoice = null;
        await ChangeSyncFile(() => BindCloudChoice(choice, list));
        return LinkInfo(list);
    }

    internal static void BindCloudChoice(CloudChoice choice, SyncListBinding list)
    {
        if (Environment.TickCount64 >= choice.Deadline)
            throw new InvalidOperationException("Выбери файл облачного списка ещё раз.");
        if (list.Id != choice.ListId) throw new InvalidOperationException("Выбран файл другого списка.");
        BindCloudSnapshot(choice.Path, choice.Hash, list);
    }

    private static void BindCloudSnapshot(string path, string hash, SyncListBinding list)
    {
        // Keep the selected revision stable while committing the binding, including when relinking the same path.
        using var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read);
        if (InspectFile(file, true) != hash)
            throw new InvalidOperationException("Файл изменился после выбора. Открой его ещё раз.");
        list.Choose(path, _ => { });
    }

    internal static string CloudListId(byte[] bytes)
    {
        ReadOnlyMemory<byte> json = bytes;
        if (json.Span.StartsWith("\uFEFF"u8)) json = json[3..];
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object &&
                root.TryGetProperty("format", out var format) && format.ValueKind == JsonValueKind.String &&
                format.GetString() == "kassa-ledger" && root.TryGetProperty("schema", out var version) &&
                version.ValueKind == JsonValueKind.Number && version.TryGetInt32(out var schema) && schema is >= 1 and <= 4 &&
                root.TryGetProperty("events", out var events) && events.ValueKind == JsonValueKind.Array)
            {
                if (!root.TryGetProperty("list", out var list) && schema < 4) return "default";
                if (list.ValueKind == JsonValueKind.Object && list.TryGetProperty("id", out var id) &&
                    id.ValueKind == JsonValueKind.String && id.GetString() is string value &&
                    (schema == 4 ? SyncListBinding.IsCustomId(value) : value == "default")) return value;
            }
        }
        catch (JsonException) { }
        throw new InvalidOperationException("Выбери копию списка, созданную в Кассе.");
    }
}
