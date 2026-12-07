using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal sealed class SyncListBinding
{
    private static readonly Regex CustomId = new(@"\Alist-[0-9a-f]{32}\z", RegexOptions.CultureInvariant);
    internal static bool IsCustomId(string id) => CustomId.IsMatch(id);
    private readonly string profile;
    private readonly string? listId;
    private readonly PathPreference defaultLink;
    internal PathPreference Link { get; }

    internal SyncListBinding(string profile, JsonElement request)
    {
        this.profile = profile;
        if (request.TryGetProperty("listId", out var value))
        {
            var id = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
            if (id != "default")
                listId = id != null && CustomId.IsMatch(id) ? id : throw new InvalidOperationException("Некорректный список.");
        }
        defaultLink = new PathPreference(Path.Combine(profile, "sync-link.txt"));
        Link = listId == null ? defaultLink : new PathPreference(Path.Combine(profile, "sync-" + listId + ".txt"));
    }

    internal string Id => listId ?? "default";
    internal string IdentityKey(string path) => listId == null ? Path.GetFullPath(path) : listId + "\0" + Path.GetFullPath(path);

    internal void Choose(string? path, Action<string> validate) => Change(check => Link.Choose(path, check), validate);
    internal void Step(string? direction, Action<string> validate) => Change(check => Link.Step(direction, check), validate);

    private void Change(Action<Action<string>> change, Action<string> validate)
    {
        // Every scope takes the original lock first, including existing installations using the default link.
        // PathPreference itself takes the lock for the selected scope.
        using var catalog = listId == null ? null : defaultLink.Lock();
        change(path => { EnsureExclusive(path); validate(path); });
    }

    internal object Use(Func<string, object> action)
    {
        using var catalog = listId == null ? null : defaultLink.Lock();
        using var selected = Link.Lock();
        var path = Link.Current ?? throw new InvalidOperationException("Выбери общий файл.");
        EnsureExclusive(path);
        return action(path);
    }

    private void EnsureExclusive(string path)
    {
        (ulong Volume, Guid Id)? fileId = null;
        foreach (var other in OtherLinks())
        {
            if (other.Current is not string candidate) continue;
            if (StringComparer.OrdinalIgnoreCase.Equals(Path.GetFullPath(candidate), Path.GetFullPath(path)) ||
                ((fileId ??= ReadFileId(path)) is not null && fileId == ReadFileId(candidate)))
                throw new InvalidOperationException("Этот файл уже связан с другим списком. Выбери отдельный файл.");
        }
    }

    private IEnumerable<PathPreference> OtherLinks()
    {
        if (listId != null) yield return defaultLink;
        foreach (var name in Directory.EnumerateFiles(profile, "sync-list-*.txt"))
        {
            var id = Path.GetFileNameWithoutExtension(name)["sync-".Length..];
            if (id != listId && CustomId.IsMatch(id)) yield return new PathPreference(name);
        }
    }

    // Detect aliases, junctions and hard links to the same file when supported by the volume.
    private static (ulong Volume, Guid Id)? ReadFileId(string path)
    {
        try
        {
            using var handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return GetFileInformationByHandleEx(handle, 18, out var info, (uint)Marshal.SizeOf<FileIdInfo>()) &&
                info.Id != Guid.Empty ? (info.Volume, info.Id) : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileIdInfo { public ulong Volume; public Guid Id; }

    [DllImport("kernel32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int infoClass, out FileIdInfo info, uint size);
}
