using System.Text.Json;

internal static class UpdateOrder
{
    private static void CheckStable(string installed, string release, bool available)
    {
        const string repository = "example/app";
        string tag = "v" + release;
        string filename = $"Kassa-{release}-Windows-x64-Setup.exe";
        var metadata = JsonSerializer.SerializeToElement(new
        {
            tag_name = tag, draft = false, prerelease = false,
            assets = new[] { new {
                name = filename, state = "uploaded", size = 123,
                digest = "sha256:" + new string('0', 64),
                browser_download_url = $"https://github.com/{repository}/releases/download/{tag}/{filename}"
            } }
        });
        try
        {
            var package = KassaUpdates.ReadPackage(metadata, repository, tag, Version.Parse(installed));
            if (!available || package.DisplayVersion != release)
                throw new Exception($"Unexpected package for {installed} → {release}.");
        }
        catch (InvalidOperationException) when (!available) { }
    }

    private static void CheckInstall(string installed, string package, bool downgrade)
    {
        if (Setup.IsDowngrade(Version.Parse(installed), Version.Parse(package)) != downgrade)
            throw new Exception($"Incorrect installer order for {installed} → {package}.");
    }

    public static void Main()
    {
        CheckStable("0.1.0.2", "0.1.0", false);
        CheckStable("0.1.0.0", "0.1.0", false);
        CheckStable("0.2.0.1", "0.1.99", false);
        CheckStable("0.1.0.99", "0.1.1", true);
        CheckStable("0.9.9.99", "0.10.0", true);
        CheckStable("0.9.9.99", "1.0.0", true);
        CheckInstall("0.1.0.2", "0.1.0.0", true);
        CheckInstall("0.1.0.2", "0.1.0.1", true);
        CheckInstall("0.1.0.2", "0.1.0.2", false);
        CheckInstall("0.1.0.1", "0.1.0.2", false);
        CheckInstall("0.1.0.2", "0.1.1.0", false);
        Console.WriteLine("Windows stable and local package order checks passed.");
    }
}
