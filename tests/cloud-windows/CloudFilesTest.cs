using System.Text;
using System.Text.Json;

var directory = Directory.CreateTempSubdirectory("kassa-cloud-test-").FullName;
try
{
    const string id = "list-0123456789abcdef0123456789abcdef";
    var named = new SyncListBinding(directory, JsonSerializer.SerializeToElement(new { listId = id }));
    var legacy = new SyncListBinding(directory, JsonSerializer.SerializeToElement(new { listId = "default" }));
    var path = Path.Combine(directory, "общий.json");
    var data = JsonSerializer.SerializeToUtf8Bytes(new {
        format = "kassa-ledger", schema = 4, list = new { id, name = "Test" }, events = new object[0]
    });
    KassaWindow.CreateCloudBinding(path, data, named);
    Assert(named.Link.Current == path);
    var (choice, text) = KassaWindow.ReadCloudChoice(path);
    Assert(text == Encoding.UTF8.GetString(data));
    KassaWindow.BindCloudChoice(choice, named);
    Reject(() => KassaWindow.BindCloudChoice(choice, legacy));
    Reject(() => KassaWindow.BindCloudChoice(choice with { Deadline = Environment.TickCount64 - 1 }, named));
    Assert(legacy.Link.Current == null);

    var stale = Encoding.UTF8.GetBytes(text + "\n");
    Reject(() => KassaWindow.CreateCloudBinding(path, stale, named));
    Assert(File.ReadAllBytes(path).SequenceEqual(data));
    File.WriteAllBytes(path, stale);
    Reject(() => KassaWindow.BindCloudChoice(choice, named));
    var newFile = Path.Combine(directory, "second.json");
    Reject(() => KassaWindow.CreateCloudBinding(newFile, data, legacy));
    Assert(!File.Exists(newFile));
    Assert(named.Link.Current == path);

    var oldData = "\uFEFF{\"format\":\"kassa-ledger\",\"schema\":1,\"events\":[]}"u8.ToArray();
    KassaWindow.CreateCloudBinding(newFile, oldData, legacy);
    Assert(legacy.Link.Current == newFile);
    Assert(KassaWindow.ReadCloudChoice(newFile).Choice.ListId == "default");
    Reject(() => KassaWindow.CloudListId("{\"schema\":4}"u8.ToArray()));
    Console.WriteLine("Windows cloud create, pick, bind, collision, stale ticket, scope and legacy format passed.");

    TestFolder(directory, data, id);
    await GoogleDesktopTest.RunAsync(directory);
    await YandexDesktopTest.RunAsync(directory);
}
finally { Directory.Delete(directory, recursive: true); }

static void Assert(bool success)
{
    if (!success) throw new Exception("Unexpected cloud test result.");
}

static void Reject(Action action)
{
    try { action(); }
    catch (InvalidOperationException) { return; }
    throw new Exception("The operation should have been rejected.");
}

static void TestFolder(string root, byte[] data, string listId)
{
    var profile = Directory.CreateDirectory(Path.Combine(root, "profile")).FullName;
    var folder = Directory.CreateDirectory(Path.Combine(root, "folder")).FullName;
    var nested = Directory.CreateDirectory(Path.Combine(folder, "nested")).FullName;
    File.WriteAllBytes(Path.Combine(nested, "out-of-scope.json"), data);
    File.WriteAllBytes(Path.Combine(folder, "старый экспорт.json"), data);
    File.WriteAllText(Path.Combine(folder, "не JSON.txt"), "test");

    var service = new KassaWindow.SharedListFolder(profile);
    JsonElement Call(string action, object request) => JsonSerializer.SerializeToElement(
        service.Handle(action, JsonSerializer.SerializeToElement(request)));
    Assert(service.Info() == null);
    service.Choose(folder);
    var selected = service.Info()!;
    string key = selected.key;
    Assert(selected.label == "folder" && key.Length == 64 && selected.writer.Length == 32);
    Assert(new KassaWindow.SharedListFolder(profile).Info() == selected);
    var files = Call("folderScan", new { key }).GetProperty("files");
    Assert(files.GetArrayLength() == 1 && files[0].GetProperty("name").GetString() == "старый экспорт.json");
    string reference = files[0].GetProperty("ref").GetString()!;
    var read = Call("folderRead", new { key, @ref = reference });
    string original = Encoding.UTF8.GetString(data), hash = read.GetProperty("hash").GetString()!;
    Assert(read.GetProperty("text").GetString() == original);
    Assert(Call("folderRead", new { key, @ref = reference, ifHash = hash }).GetProperty("unchanged").GetBoolean());
    foreach (string invalid in new[] { @"..\folder\старый экспорт.json", @"c:\file.json", "CON.json", "x.json:alt.json" })
        Reject(() => Call("folderRead", new { key, @ref = invalid }));
    Reject(() => Call("folderScan", new { key = "stale" }));

    JsonElement Write(string text, string? expectedHash) =>
        Call("folderWrite", new { key, listId, text, expectedHash });
    Assert(Write(original, null).GetProperty("hash").GetString() == hash);
    string own = Path.Combine(folder, $"Kassa-{listId}-{selected.writer}.json");
    Assert(File.ReadAllBytes(own).SequenceEqual(data));
    Assert(Write(original, null).GetProperty("hash").GetString() == hash);
    Assert(Write(original + "\n", null).GetProperty("changed").GetBoolean());
    Assert(Write(original + "\n", "old").GetProperty("changed").GetBoolean());
    Assert(Write(original + "\n", hash).GetProperty("hash").GetString() != hash);
    Assert(File.ReadAllText(own) == original + "\n");
    Reject(() => Call("folderWrite", new { key, listId = "default", text = original, expectedHash = (string?)null }));
    File.WriteAllText(own, "broken");
    string badHash = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData("broken"u8));
    Reject(() => Write(original, badHash));
    Assert(File.ReadAllText(own) == "broken");
    Assert(File.ReadAllText(Path.Combine(folder, "старый экспорт.json")) == original);

    // Multiple processes on the same installation serialize any CAS using a profile lock.
    var settings = new PathPreference(Path.Combine(profile, "lists-folder.txt"));
    using (settings.Lock()) Reject(() => Write(original, null));
    service.Choose(null);
    Assert(Call("folderHistory", new {}).GetProperty("undo").GetBoolean());
    Reject(() => Call("folderScan", new { key }));
    Assert(Call("folderStep", new { direction = "undo" }).GetProperty("key").GetString() == key);
    Assert(Call("folderStep", new { direction = "redo" }).ValueKind == JsonValueKind.Null);
    Assert(File.Exists(own));
    Console.WriteLine("Folder history, scan, scoped paths, device id, cache, CAS and preservation passed.");
}
