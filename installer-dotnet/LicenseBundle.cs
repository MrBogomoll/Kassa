using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;

internal static class LicenseBundle
{
    internal const string InstalledName = "Kassa-Licenses.txt";
    private const string SmartScreen = "Приложение включает Microsoft Defender SmartScreen. Эта служба собирает сведения о пользователях и передаёт их в Microsoft.";
    private const string Privacy = "https://aka.ms/privacy";
    private const string SmartScreenInfo = "https://learn.microsoft.com/en-us/microsoft-edge/privacy-whitepaper#smartscreen";
    private static readonly Dictionary<string, string> Documents = ReadDocuments();
    internal static readonly byte[] Text = Encoding.UTF8.GetBytes(SmartScreen + "\r\n" + Privacy + "\r\n" + SmartScreenInfo + "\r\n\r\n" + string.Join("\r\n\r\n", Documents
        .Select(pair => pair.Key + "\r\n\r\n" + pair.Value)));
    internal static readonly string Digest = Convert.ToHexStringLower(SHA256.HashData(Text));

    private static Dictionary<string, string> ReadDocuments()
    {
        var assembly = typeof(LicenseBundle).Assembly;
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var resource in assembly.GetManifestResourceNames().Where(name => name.StartsWith("Terms.", StringComparison.Ordinal))
                     .Order(StringComparer.Ordinal))
        {
            using var stream = assembly.GetManifestResourceStream(resource)!;
            using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
            result.Add(resource["Terms.".Length..], reader.ReadToEnd());
        }
        return result;
    }

    internal static bool Ask(IWin32Window? owner)
    {
        using var form = new Form
        {
            Text = "Лицензионные условия — " + Setup.Product, StartPosition = owner is null
                ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent,
            ClientSize = new Size(660, 480), MinimumSize = new Size(460, 340),
            MinimizeBox = false, MaximizeBox = false, AutoScaleMode = AutoScaleMode.Dpi
        };
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(12), ColumnCount = 1, RowCount = 6 };
        layout.ColumnStyles.Add(new(SizeType.Percent, 100));
        layout.RowStyles.Add(new(SizeType.AutoSize));
        layout.RowStyles.Add(new(SizeType.AutoSize));
        layout.RowStyles.Add(new(SizeType.AutoSize));
        layout.RowStyles.Add(new(SizeType.AutoSize));
        layout.RowStyles.Add(new(SizeType.Percent, 100));
        layout.RowStyles.Add(new(SizeType.AutoSize));
        var list = new ComboBox { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList, AccessibleName = "Документ" };
        var text = new TextBox
        {
            Dock = DockStyle.Fill, ReadOnly = true, Multiline = true, ScrollBars = ScrollBars.Vertical,
            MaxLength = 0, AccessibleName = "Текст условий"
        };
        foreach (var name in Documents.Keys) list.Items.Add(name);
        list.SelectedIndexChanged += (_, _) => { text.Text = Documents[(string)list.SelectedItem!]; text.Select(0, 0); };
        list.SelectedIndex = list.FindStringExact("microsoft-dotnet-library-terms.txt");
        if (list.SelectedIndex < 0) list.SelectedIndex = 0;
        var accept = new Button { AutoSize = true, Text = "Принимаю условия", DialogResult = DialogResult.OK };
        var cancel = new Button { AutoSize = true, Text = "Отмена", DialogResult = DialogResult.Cancel };
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft };
        buttons.Controls.AddRange([cancel, accept]);
        layout.Controls.Add(new Label { AutoSize = true, Text = "Для установки ознакомьтесь с условиями приложения и его компонентов." }, 0, 0);
        layout.Controls.Add(new Label { AutoSize = true, Dock = DockStyle.Fill, Text = SmartScreen }, 0, 1);
        var links = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = Padding.Empty };
        links.Controls.Add(Link("Конфиденциальность Microsoft", Privacy));
        links.Controls.Add(Link("Как работает SmartScreen", SmartScreenInfo));
        layout.Controls.Add(links, 0, 2);
        layout.Controls.Add(list, 0, 3);
        layout.Controls.Add(text, 0, 4);
        layout.Controls.Add(buttons, 0, 5);
        form.Controls.Add(layout);
        form.CancelButton = cancel;
        return form.ShowDialog(owner) == DialogResult.OK;
    }

    private static LinkLabel Link(string title, string url)
    {
        var link = new LinkLabel { AutoSize = true, Text = title, Margin = new Padding(0, 3, 12, 6) };
        link.LinkClicked += (_, _) =>
        {
            try { using var browser = Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { MessageBox.Show(link, url, title); }
        };
        return link;
    }
}
