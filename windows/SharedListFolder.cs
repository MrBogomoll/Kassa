using System.Text.Json;
using System.Text.RegularExpressions;

internal sealed partial class KassaWindow
{
    private async Task<object?> ChooseListFolder(JsonElement request)
    {
        var provider = CloudFolder.Find(request.GetProperty("provider").GetString());
        using var picker = new FolderBrowserDialog
        {
            Description = $"Выбери общую папку списков в {provider.Name}",
            UseDescriptionForTitle = true,
            InitialDirectory = provider.Directory ?? "",
            ShowNewFolderButton = true
        };
        if (picker.ShowDialog(this) != DialogResult.OK) return null;
        await ChangeSyncFile(() => _listFolder.Choose(picker.SelectedPath));
        return _listFolder.Info();
    }

    private async Task<object?> RunFolderAction(string action, JsonElement request)
    {
        await _sync.WaitAsync();
        try { return await Task.Run(() => _listFolder.Handle(action, request)); }
        finally { _sync.Release(); }
    }

    internal sealed class SharedListFolder(string profile)
    {
        private readonly PathPreference location = new(Path.Combine(profile, "lists-folder.txt"));
        private readonly string writerFile = Path.Combine(profile, "folder-writer.txt");
        internal sealed record Binding(string label, string key, string writer);
        internal sealed record Entry(string name, string @ref);
        private static readonly Regex DeviceName = new(
            @"\A(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|\z)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        private static string FolderKey(string path) =>
            Hash(Utf8.GetBytes(Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)).ToUpperInvariant()));

        private string Writer()
        {
            try
            {
                var id = File.ReadAllText(writerFile);
                if (id.Length == 32 && id.All(c => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return id;
                throw new InvalidOperationException("Не удалось прочитать идентификатор устройства для синхронизации папки.");
            }
            catch (FileNotFoundException)
            {
                var id = Guid.NewGuid().ToString("N");
                AtomicWrite(writerFile, Utf8.GetBytes(id), overwrite: false);
                return id;
            }
        }

        internal Binding? Info()
        {
            using var guard = location.Lock();
            if (location.Current is not { } path) return null;
            return new(new DirectoryInfo(path).Name, FolderKey(path), Writer());
        }

        internal void Choose(string? path) =>
            location.Choose(path == null ? null : Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)), CheckDirectory);

        private static void CheckDirectory(string path)
        {
            using var guard = FolderPathAccess.DirectoryLease(path);
        }

        internal object? Handle(string action, JsonElement request)
        {
            switch (action)
            {
                case "folderInfo": return Info();
                case "folderUnlink": Choose(null); return null;
                case "folderStep":
                    location.Step(request.GetProperty("direction").GetString(), CheckDirectory);
                    return Info();
                case "folderHistory":
                    using (location.Lock()) return location.Status();
            }
            // Use the same per-profile lock for selection changes and snapshot writes in every process.
            using var guard = location.Lock();
            string path = location.Current ?? throw new InvalidOperationException("Подключи папку списков.");
            if (request.GetProperty("key").GetString() != FolderKey(path))
                throw new InvalidOperationException("Выбрана другая папка списков. Повтори синхронизацию.");
            using var directories = FolderPathAccess.DirectoryLease(path);
            switch (action)
            {
                case "folderScan": return new { files = Scan(path) };
                case "folderRead":
                    var name = request.GetProperty("ref").GetString();
                    if (name == null || !IsChildName(name))
                        throw new InvalidOperationException("Выбери JSON-файл внутри папки списков.");
                    using (var pin = FolderPathAccess.PinChild(Path.Combine(path, name)))
                    using (var file = OpenSyncFile(Path.Combine(path, name)))
                    {
                        if (request.TryGetProperty("ifHash", out var cached) && cached.ValueKind == JsonValueKind.String)
                        {
                            string? previous = cached.GetString();
                            if (InspectFile(file, true) == previous) return new { unchanged = true, hash = previous };
                            file.Position = 0;
                        }
                        var bytes = ReadSnapshot(file);
                        return new { text = Utf8.GetString(bytes), hash = Hash(bytes) };
                    }
                case "folderWrite": return Write(path, request);
                default: throw new InvalidOperationException("Неизвестное действие с папкой.");
            }
        }

        private static bool IsChildName(string name) =>
            name.EndsWith(".json", StringComparison.OrdinalIgnoreCase) &&
            name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && !DeviceName.IsMatch(name);

        private static List<Entry> Scan(string path)
        {
            var files = new List<Entry>();
            foreach (var file in new DirectoryInfo(path).EnumerateFileSystemInfos("*.json"))
            {
                if ((file.Attributes & FileAttributes.Directory) != 0 || !IsChildName(file.Name)) continue;
                if ((file.Attributes & FileAttributes.ReparsePoint) != 0 && !FolderPathAccess.IsCloudChild(file.FullName)) continue;
                files.Add(new(file.Name, file.Name));
            }
            return files;
        }

        private object Write(string folder, JsonElement request)
        {
            var listId = request.GetProperty("listId").GetString();
            var bytes = ValidateText(request);
            if (CloudListId(bytes) != listId) throw new InvalidOperationException("Данные принадлежат другому списку.");
            string? expected = request.GetProperty("expectedHash").GetString();
            string path = Path.Combine(folder, $"Kassa-{listId}-{Writer()}.json");
            var hash = Hash(bytes);
            bool exists;
            try
            {
                using var pin = FolderPathAccess.PinChild(path);
                using var file = OpenSyncFile(path);
                var existing = ReadSnapshot(file);
                var current = Hash(existing);
                if (current == hash) return new { hash };
                if (current != expected) return new { changed = true };
                if (CloudListId(existing) != listId)
                    throw new InvalidOperationException("Файл в папке принадлежит другому списку.");
                exists = true;
            }
            catch (FileNotFoundException)
            {
                if (expected != null) return new { changed = true };
                exists = false;
            }
            try { AtomicWrite(path, bytes, overwrite: exists); }
            catch (IOException error) when (!exists && (error.HResult & 0xffff) is 80 or 183) { return new { changed = true }; }
            return new { hash };
        }
    }
}
