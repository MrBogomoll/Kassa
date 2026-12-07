internal sealed record InstallOptions(string Directory, bool DesktopShortcut, bool StartMenuShortcut);

internal sealed class SetupWizard : Form
{
    private enum Page { Welcome, Destination, Shortcuts, Review, Installing, Complete, Failed }

    private readonly bool existing;
    private readonly string? installedDirectory;
    private readonly Func<string, string> validateDirectory;
    private readonly Action<InstallOptions, IProgress<(int Percent, string Text)>> install;

    private readonly Label heading = new() { AutoSize = true, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft };
    private readonly Panel content = new() { Dock = DockStyle.Fill, Padding = new Padding(24, 20, 24, 16) };
    private readonly Button back = WizardButton("Back", "< &Назад");
    private readonly Button next = WizardButton("Next", "&Далее >");
    private readonly Button cancel = WizardButton("Cancel", "Отмена");
    private readonly TextBox path = new() { Name = "InstallDirectory", Dock = DockStyle.Fill, AccessibleName = "Папка установки" };
    private readonly Label pathError = new() { Name = "DirectoryError", AutoSize = true, MaximumSize = new Size(480, 0) };
    private readonly CheckBox desktop = Check("DesktopShortcut", "На &рабочем столе");
    private readonly CheckBox startMenu = Check("StartMenuShortcut", "В меню «&Пуск»");
    private readonly CheckBox open = Check("Launch", "&Запустить приложение");
    private readonly Label summaryPath = Paragraph("");
    private readonly Label summaryShortcuts = Paragraph("");
    private readonly Label status = Paragraph("");
    private readonly Label failure = Paragraph("");
    private readonly ProgressBar progress = new() { Name = "InstallProgress", Dock = DockStyle.Top, Height = 20 };
    private readonly Dictionary<Page, Control> pages = new();
    private readonly Font headingFont;
    private readonly Icon? brandIcon;
    private readonly Bitmap? brandImage;
    private Page page;
    private bool confirmedClose;
    private Func<IWin32Window, bool>? confirmTerms;

    public static bool Run(string product, string version, InstallOptions defaults, bool existing,
        Func<string, string> validateDirectory, Action<InstallOptions, IProgress<(int Percent, string Text)>> install,
        out InstallOptions selected, out bool launch, Func<IWin32Window, bool>? confirmTerms = null)
    {
        using var wizard = new SetupWizard(product, version, defaults, existing, validateDirectory, install);
        wizard.confirmTerms = confirmTerms;
        wizard.ShowDialog();
        bool installed = wizard.page == Page.Complete;
        selected = wizard.Options;
        launch = installed && wizard.open.Checked;
        return installed;
    }

    private InstallOptions Options => new(path.Text, desktop.Checked, startMenu.Checked);

    private SetupWizard(string product, string version, InstallOptions defaults, bool existing,
        Func<string, string> validateDirectory, Action<InstallOptions, IProgress<(int Percent, string Text)>> install)
    {
        this.existing = existing;
        installedDirectory = existing ? defaults.Directory : null;
        this.validateDirectory = validateDirectory;
        this.install = install;
        Name = "SetupWizard";
        Text = "Установка — " + product;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(586, 365);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        headingFont = new Font(Font.FontFamily, 15, FontStyle.Bold);
        heading.Font = headingFont;
        heading.Name = "PageHeading";
        brandIcon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        if (brandIcon != null) { Icon = brandIcon; brandImage = brandIcon.ToBitmap(); }

        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 3, ColumnCount = 1, Margin = Padding.Empty };
        layout.ColumnStyles.Add(new(SizeType.Percent, 100));
        layout.RowStyles.Add(new(SizeType.Absolute, 72));
        layout.RowStyles.Add(new(SizeType.Percent, 100));
        layout.RowStyles.Add(new(SizeType.Absolute, 56));
        var header = new TableLayoutPanel
        {
            Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1,
            Margin = Padding.Empty, Padding = new Padding(24, 10, 24, 10), BackColor = SystemColors.Window,
            ForeColor = SystemColors.WindowText
        };
        header.ColumnStyles.Add(new(SizeType.Percent, 100));
        header.ColumnStyles.Add(new(SizeType.AutoSize));
        header.Controls.Add(heading, 0, 0);
        header.Controls.Add(new PictureBox
        {
            Image = brandImage, SizeMode = PictureBoxSizeMode.Zoom, Size = new Size(40, 40),
            Anchor = AnchorStyles.Right, Margin = new Padding(12, 0, 0, 0), TabStop = false
        }, 1, 0);
        layout.Controls.Add(header, 0, 0);
        content.Margin = Padding.Empty;
        content.BackColor = SystemColors.Window;
        content.ForeColor = SystemColors.WindowText;
        layout.Controls.Add(content, 0, 1);
        var footer = new FlowLayoutPanel
        {
            AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft,
            WrapContents = false, Margin = Padding.Empty, Padding = new Padding(12, 10, 16, 8)
        };
        footer.Controls.AddRange([cancel, next, back]);
        layout.Controls.Add(footer, 0, 2);
        Controls.Add(layout);

        path.Text = defaults.Directory;
        desktop.Checked = defaults.DesktopShortcut;
        startMenu.Checked = defaults.StartMenuShortcut;
        open.Checked = true;
        pathError.ForeColor = SystemInformation.HighContrast ? SystemColors.WindowText : Color.Firebrick;
        path.TextChanged += (_, _) => pathError.Text = "";

        AddPage(Page.Welcome, Paragraph($"«{product}»  ·  Версия {version}"),
            Paragraph(existing ? "Мастер обновит приложение для текущего пользователя Windows. Вы сможете изменить папку установки и ярлыки."
                               : "Мастер установит приложение для текущего пользователя Windows. Вы сможете выбрать папку установки и ярлыки."));
        var browse = WizardButton("Browse", "&Обзор…");
        browse.Click += (_, _) => BrowseDirectory();
        var folderRow = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
        folderRow.ColumnStyles.Add(new(SizeType.Percent, 100));
        folderRow.ColumnStyles.Add(new(SizeType.AutoSize));
        path.Margin = new Padding(0, 4, 6, 3);
        folderRow.Controls.Add(path, 0, 0);
        folderRow.Controls.Add(browse, 1, 0);
        AddPage(Page.Destination, Paragraph(existing ? "Выбрана текущая папка установки. При выборе другой папки мастер перенесёт в неё приложение."
            : "Выберите папку, в которую будет установлено приложение."), folderRow, pathError);
        AddPage(Page.Shortcuts, Paragraph("Где создать ярлыки для запуска приложения?"), desktop, startMenu);
        AddPage(Page.Review, Paragraph("Папка установки"), summaryPath, Paragraph("Ярлыки"), summaryShortcuts);
        AddPage(Page.Installing, status, progress);
        AddPage(Page.Complete, Paragraph($"Приложение «{product}» установлено. Нажмите «Готово», чтобы закрыть мастер."), open);
        AddPage(Page.Failed, failure);
        summaryPath.Name = "SummaryDirectory";
        summaryShortcuts.Name = "SummaryShortcuts";
        status.Name = "InstallStatus";
        failure.Name = "InstallError";
        back.Click += (_, _) => ShowPage(page == Page.Failed ? Page.Review : (Page)((int)page - 1));
        next.Click += async (_, _) => await AdvanceAsync();
        cancel.Click += (_, _) => Close();
        CancelButton = cancel;
        AcceptButton = next;
        ShowPage(Page.Welcome);
    }

    private static CheckBox Check(string name, string text) => new()
    {
        Name = name, Text = text, AutoSize = true, UseVisualStyleBackColor = true, Margin = new Padding(0, 3, 0, 6)
    };

    private static Label Paragraph(string text) => new()
    {
        Text = text, AutoSize = true, UseMnemonic = false, Dock = DockStyle.Top, Margin = new Padding(0, 0, 0, 12)
    };

    private static Button WizardButton(string name, string text) => new()
    {
        Name = name, Text = text, AutoSize = true, MinimumSize = new Size(92, 28), UseVisualStyleBackColor = true
    };

    private void AddPage(Page step, params Control[] children)
    {
        var panel = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = children.Length + 1,
            Name = step + "Page", Visible = false, AutoScroll = true };
        panel.ColumnStyles.Add(new(SizeType.Percent, 100));
        for (int i = 0; i < children.Length; i++)
        {
            panel.RowStyles.Add(new(SizeType.AutoSize));
            panel.Controls.Add(children[i], 0, i);
        }
        panel.RowStyles.Add(new(SizeType.Percent, 100));
        pages.Add(step, panel);
        content.Controls.Add(panel);
    }

    private void ShowPage(Page target)
    {
        pages[page].Visible = false;
        page = target;
        heading.Text = target switch
        {
            Page.Welcome => existing ? "Мастер обновления" : "Мастер установки",
            Page.Destination => "Папка установки",
            Page.Shortcuts => "Ярлыки приложения",
            Page.Review => "Всё готово к установке",
            Page.Installing => "Установка приложения",
            Page.Complete => "Установка завершена",
            _ => "Установку не удалось завершить"
        };
        if (target == Page.Review)
        {
            summaryPath.Text = path.Text;
            summaryShortcuts.Text = (desktop.Checked, startMenu.Checked) switch
            {
                (true, true) => "Рабочий стол и меню «Пуск»",
                (true, false) => "Рабочий стол",
                (false, true) => "Меню «Пуск»",
                _ => "Не создавать"
            };
        }
        pages[target].Visible = true;
        pages[target].BringToFront();
        back.Visible = target is not (Page.Welcome or Page.Complete);
        back.Enabled = target != Page.Installing;
        cancel.Visible = target != Page.Complete;
        cancel.Enabled = target != Page.Installing;
        next.Enabled = target != Page.Installing;
        next.Text = target switch
        {
            Page.Review or Page.Installing => "&Установить",
            Page.Complete => "&Готово",
            Page.Failed => "&Повторить",
            _ => "&Далее >"
        };
        if (target == Page.Destination) path.Select();
        else if (target == Page.Shortcuts) desktop.Select();
        else if (next.Enabled) next.Select();
    }

    private void BrowseDirectory()
    {
        using var picker = new FolderBrowserDialog
        {
            Description = "Выберите папку установки", UseDescriptionForTitle = true,
            SelectedPath = System.IO.Directory.Exists(path.Text) ? path.Text : ""
        };
        if (picker.ShowDialog(this) != DialogResult.OK) return;
        path.Text = picker.SelectedPath;
        try { path.Text = SuggestDirectory(picker.SelectedPath, installedDirectory); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            pathError.Text = "Не удалось открыть выбранную папку. " + error.Message;
        }
    }

    internal static string SuggestDirectory(string selection, string? installedDirectory)
    {
        string folder = Path.TrimEndingDirectorySeparator(Path.GetFullPath(selection));
        if (string.Equals(Path.GetFileName(folder), "Kassa", StringComparison.OrdinalIgnoreCase) ||
            (installedDirectory != null && string.Equals(folder, Path.TrimEndingDirectorySeparator(Path.GetFullPath(installedDirectory)),
                StringComparison.OrdinalIgnoreCase)))
            return folder;
        if (folder == Path.GetPathRoot(folder) ||
            (System.IO.Directory.Exists(folder) && System.IO.Directory.EnumerateFileSystemEntries(folder).Any()))
            return Path.Combine(folder, "Kassa");
        return folder;
    }

    private async Task AdvanceAsync()
    {
        switch (page)
        {
            case Page.Welcome:
                if (confirmTerms?.Invoke(this) == false) return;
                ShowPage(Page.Destination);
                break;
            case Page.Destination:
                try { path.Text = validateDirectory(path.Text); }
                catch (Exception error)
                {
                    pathError.Text = error.Message;
                    path.Select();
                    return;
                }
                ShowPage(Page.Shortcuts);
                break;
            case Page.Shortcuts:
                ShowPage(Page.Review);
                break;
            case Page.Review:
            case Page.Failed:
                var options = Options;
                status.Text = "Подготовка к установке…";
                progress.Value = 0;
                ShowPage(Page.Installing);
                var updates = new Progress<(int Percent, string Text)>(item =>
                {
                    if (page != Page.Installing) return;
                    progress.Value = Math.Clamp(item.Percent, 0, 100);
                    status.Text = item.Text;
                });
                try
                {
                    await Task.Run(() => install(options, updates));
                    ShowPage(Page.Complete);
                }
                catch (Exception error)
                {
                    failure.Text = error.Message;
                    ShowPage(Page.Failed);
                }
                break;
            case Page.Complete:
                Close();
                break;
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (page == Page.Installing) e.Cancel = true;
        else if (!confirmedClose && page is not (Page.Complete or Page.Failed))
        {
            confirmedClose = MessageBox.Show(this, "Выйти из мастера установки?", Text,
                MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
            e.Cancel = !confirmedClose;
        }
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing) { headingFont.Dispose(); brandImage?.Dispose(); brandIcon?.Dispose(); }
    }
}
