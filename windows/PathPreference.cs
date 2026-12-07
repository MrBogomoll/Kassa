using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

internal sealed class PathPreference(string settingFile)
{
    private const int MaxSteps = 20;
    private string HistoryFile => settingFile + ".history.json";
    private static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    private sealed record Timeline(string?[] Paths, int Index);
    // Both sides of the last change are kept. The legacy setting file selects the
    // committed side even if the app exits between the two atomic file writes.
    private sealed record Journal(Timeline Before, Timeline After);
    internal sealed record Availability(
        [property: JsonPropertyName("undo")] bool Undo,
        [property: JsonPropertyName("redo")] bool Redo);

    public string? Current
    {
        get
        {
            try
            {
                var path = File.ReadAllText(settingFile).Trim();
                return Path.IsPathFullyQualified(path) ? path : null;
            }
            catch (FileNotFoundException) { return null; }
        }
    }

    public Availability Status()
    {
        var state = Load();
        return new(state.Index > 0, state.Index + 1 < state.Paths.Length);
    }

    public FileStream Lock()
    {
        try { return new FileStream(settingFile + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException error) when ((error.HResult & 0xFFFF) == 32)
        {
            throw new InvalidOperationException("Настройка сейчас используется. Повтори действие после синхронизации.", error);
        }
    }

    public void Choose(string? path, Action<string> validate)
    {
        using var guard = Lock();
        var before = Load();
        if (path is not null) path = Path.GetFullPath(path);
        if (Paths.Equals(path, before.Paths[before.Index])) return;
        var entries = before.Paths.Take(before.Index + 1).TakeLast(MaxSteps).Append(path).ToArray();
        Commit(before, new Timeline(entries, entries.Length - 1), validate);
    }

    public void Step(string? direction, Action<string> validate)
    {
        using var guard = Lock();
        var before = Load();
        int next = direction switch
        {
            "undo" => before.Index - 1, "redo" => before.Index + 1,
            _ => throw new InvalidOperationException("Неизвестное действие с историей настроек.")
        };
        if (next < 0 || next >= before.Paths.Length)
            throw new InvalidOperationException("Для этой настройки больше нет доступных изменений.");
        Commit(before, before with { Index = next }, validate);
    }

    private void Commit(Timeline before, Timeline after, Action<string> validate)
    {
        string? path = after.Paths[after.Index];
        if (path is not null) validate(path);
        KassaWindow.AtomicWrite(HistoryFile, JsonSerializer.SerializeToUtf8Bytes(new Journal(before, after)));
        if (path is null) File.Delete(settingFile);
        else KassaWindow.AtomicWrite(settingFile, Encoding.UTF8.GetBytes(path));
    }

    private Timeline Load()
    {
        var current = Current;
        try
        {
            var journal = JsonSerializer.Deserialize<Journal>(File.ReadAllBytes(HistoryFile));
            if (Matches(journal?.After, current)) return journal!.After;
            if (Matches(journal?.Before, current)) return journal!.Before;
        }
        catch (FileNotFoundException) { }
        catch (JsonException) { }
        return new Timeline([current], 0);
    }

    private static bool Matches(Timeline? state, string? current) =>
        state?.Paths is { Length: > 0 and <= MaxSteps + 1 } entries &&
        state.Index >= 0 && state.Index < entries.Length && Paths.Equals(current, entries[state.Index]) &&
        entries.All(p => p is null || Path.IsPathFullyQualified(p));
}
