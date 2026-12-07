using System.Security.Cryptography;
using System.Text.Json;

internal static class DesktopCredential
{
    internal static T? Read<T>(string path) where T : class
    {
        byte[] plain;
        try { plain = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser); }
        catch (FileNotFoundException) { return null; }
        catch (CryptographicException) { return null; }
        try { return JsonSerializer.Deserialize<T>(plain); }
        catch (JsonException) { return null; }
        finally { CryptographicOperations.ZeroMemory(plain); }
    }

    internal static void Write<T>(string path, T credential)
    {
        byte[] plain = JsonSerializer.SerializeToUtf8Bytes(credential);
        try { KassaWindow.AtomicWrite(path, ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser)); }
        finally { CryptographicOperations.ZeroMemory(plain); }
    }
}
