using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// A selected cloud directory can contain junctions and symlinks. Inspect entries
// without following their target, while allowing ordinary Cloud Files placeholders.
internal sealed class FolderPathAccess : IDisposable
{
    private readonly List<SafeFileHandle> directories = [];
    private const uint OpenReparsePoint = 0x00200000;
    private const uint BackupSemantics = 0x02000000;
    private const uint CloudTag = 0x9000001a;

    internal static FolderPathAccess DirectoryLease(string path)
    {
        var chain = new Stack<DirectoryInfo>();
        for (DirectoryInfo? entry = new(path); entry != null; entry = entry.Parent) chain.Push(entry);
        var lease = new FolderPathAccess();
        try
        {
            foreach (var entry in chain) lease.directories.Add(Pin(entry.FullName, directory: true));
            return lease;
        }
        catch { lease.Dispose(); throw; }
    }

    internal static SafeFileHandle PinChild(string path) => Pin(path, directory: false);

    internal static bool IsCloudChild(string path)
    {
        try { using var pin = PinChild(path); return true; }
        catch (FileNotFoundException) { return false; }
        catch (InvalidOperationException) { return false; }
    }

    public void Dispose()
    {
        for (int i = directories.Count - 1; i >= 0; i--) directories[i].Dispose();
        directories.Clear();
    }

    private static SafeFileHandle Pin(string path, bool directory)
    {
        // Excluding FILE_SHARE_DELETE keeps checked components in place until the caller finishes.
        var handle = CreateFileW(path, 1, FileShare.ReadWrite, IntPtr.Zero,
            FileMode.Open, BackupSemantics | OpenReparsePoint, IntPtr.Zero);
        try
        {
            if (handle.IsInvalid || !GetFileInformationByHandleEx(handle, 9, out var info, 8))
            {
                var error = Marshal.GetLastWin32Error();
                var message = new Win32Exception(error).Message;
                throw error switch
                {
                    2 => new FileNotFoundException(message, path),
                    3 => new DirectoryNotFoundException(message),
                    5 => new UnauthorizedAccessException(message),
                    _ => new IOException(message, unchecked((int)0x80070000) | error)
                };
            }
            bool isDirectory = (info.Attributes & FileAttributes.Directory) != 0;
            if (directory != isDirectory ||
                (info.Attributes & FileAttributes.ReparsePoint) != 0 && (info.Tag & ~0xf000u) != CloudTag)
                throw new InvalidOperationException("Выбери обычную папку и JSON-файл внутри неё. Переход по ссылкам недоступен.");
            return handle;
        }
        catch { handle.Dispose(); throw; }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AttributeTag { public FileAttributes Attributes; public uint Tag; }

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, FileShare share, IntPtr security,
        FileMode creation, uint flags, IntPtr template);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out AttributeTag info, uint size);
}
