// SPDX-License-Identifier: AGPL-3.0-or-later
// SYNC Desktop — Custom Frameless WPF Installer & Uninstaller (Discord / JaxCore style)
// Compiles cleanly with Windows built-in .NET Framework 4.x csc.exe (zero external dependencies).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Microsoft.Win32;

[assembly: AssemblyTitle("SYNC Setup")]
[assembly: AssemblyDescription("SYNC Desktop Installer")]
[assembly: AssemblyCompany("GIGABOIZ")]
[assembly: AssemblyProduct("SYNC Desktop")]
[assembly: AssemblyCopyright("Copyright © 2026 GIGABOIZ")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace SyncInstaller
{
    public static class Program
    {
        public const string AppName = "SYNC";
        public const string AppVersion = "1.0.0";
        public const string Publisher = "GIGABOIZ";
        public const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\SYNC";
        public const string AppRegKey = @"Software\GIGABOIZ\SYNC";
        public const string RunRegKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string ProtocolRegKey = @"Software\Classes\sync";
        public static readonly byte[] Magic = Encoding.ASCII.GetBytes("SYNPKG01");

        [STAThread]
        public static int Main(string[] args)
        {
            bool isUninstall = false;
            bool isSilent = false;
            string customDir = null;

            foreach (var raw in args)
            {
                string a = raw.Trim();
                if (a.Equals("--uninstall", StringComparison.OrdinalIgnoreCase) || a.Equals("/uninstall", StringComparison.OrdinalIgnoreCase))
                    isUninstall = true;
                else if (a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("--silent", StringComparison.OrdinalIgnoreCase))
                    isSilent = true;
                else if (a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase))
                    customDir = a.Substring(3).Trim('"');
            }

            if (isSilent)
            {
                try
                {
                    if (isUninstall)
                    {
                        string dir = customDir ?? InstallerEngine.GetInstalledDir() ?? InstallerEngine.DefaultInstallDir;
                        InstallerEngine.Uninstall(dir, true);
                    }
                    else
                    {
                        string dir = customDir ?? InstallerEngine.DefaultInstallDir;
                        InstallerEngine.Install(dir, true, true, false, false, null, CancellationToken.None);
                    }
                    return 0;
                }
                catch (Exception ex)
                {
                    try { File.WriteAllText(System.IO.Path.Combine(System.IO.Path.GetTempPath(), "sync-setup-error.log"), ex.ToString()); } catch { }
                    return 1;
                }
            }

            var app = new Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            var window = new InstallerWindow(isUninstall, customDir);
            app.Run(window);
            return 0;
        }
    }

    public struct InstallProgress
    {
        public double Percent;
        public string Status;
        public string Detail;
    }

    public static class InstallerEngine
    {
        public static string DefaultInstallDir
        {
            get
            {
                return System.IO.Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Programs",
                    "SYNC");
            }
        }

        public static string GetInstalledDir()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(Program.AppRegKey))
                {
                    if (key != null)
                    {
                        var val = key.GetValue("InstallDir") as string;
                        if (!string.IsNullOrWhiteSpace(val)) return val;
                    }
                }
            }
            catch { }
            return null;
        }

        private static bool BytesEqual(byte[] a, byte[] b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++)
                if (a[i] != b[i]) return false;
            return true;
        }

        private static void KillRunningSync()
        {
            try
            {
                foreach (var p in Process.GetProcessesByName("SYNC"))
                {
                    try
                    {
                        if (!p.HasExited)
                        {
                            p.Kill();
                            p.WaitForExit(3000);
                        }
                    }
                    catch { }
                }
            }
            catch { }
        }

        private static void Report(Action<InstallProgress> cb, double pct, string status, string detail)
        {
            if (cb != null)
                cb(new InstallProgress { Percent = pct, Status = status, Detail = detail });
        }

        private static void VerifyPayloadTrailer(FileStream fs, out long payloadOffset, out long payloadLength, out byte[] expectedHash)
        {
            if (fs.Length < 48)
                throw new InvalidDataException("Installer package is incomplete or truncated.");

            fs.Seek(-48, SeekOrigin.End);
            byte[] trailer = new byte[48];
            int readTotal = 0;
            while (readTotal < 48)
            {
                int r = fs.Read(trailer, readTotal, 48 - readTotal);
                if (r <= 0) throw new EndOfStreamException("Unexpected end of installer package.");
                readTotal += r;
            }

            byte[] magic = new byte[8];
            Buffer.BlockCopy(trailer, 40, magic, 0, 8);
            if (!BytesEqual(magic, Program.Magic))
                throw new InvalidDataException("Installer payload signature missing (file may be corrupted).");

            payloadLength = BitConverter.ToInt64(trailer, 32);
            payloadOffset = fs.Length - 48 - payloadLength;
            if (payloadLength <= 0 || payloadOffset <= 0)
                throw new InvalidDataException("Installer payload size is invalid.");

            expectedHash = new byte[32];
            Buffer.BlockCopy(trailer, 0, expectedHash, 0, 32);
        }

        public static void Install(
            string installDir,
            bool desktopShortcut,
            bool startMenuShortcut,
            bool launchOnStartup,
            bool launchAfter,
            Action<InstallProgress> onProgress,
            CancellationToken ct)
        {
            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            Report(onProgress, 4, "Verifying installer integrity…", "Checking SHA-256 checksum");

            long payloadOffset;
            long payloadLength;
            byte[] expectedHash;

            using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                VerifyPayloadTrailer(fs, out payloadOffset, out payloadLength, out expectedHash);

                using (var sha = SHA256.Create())
                {
                    fs.Seek(payloadOffset, SeekOrigin.Begin);
                    byte[] buffer = new byte[1024 * 1024];
                    long remaining = payloadLength;
                    while (remaining > 0)
                    {
                        ct.ThrowIfCancellationRequested();
                        int toRead = (int)Math.Min(buffer.Length, remaining);
                        int r = fs.Read(buffer, 0, toRead);
                        if (r <= 0) throw new EndOfStreamException("Installer payload ended prematurely.");
                        sha.TransformBlock(buffer, 0, r, null, 0);
                        remaining -= r;
                        double done = (double)(payloadLength - remaining) / payloadLength;
                        Report(onProgress, 4 + done * 14, "Verifying installer integrity…", string.Format("{0:0}% verified", done * 100));
                    }
                    sha.TransformFinalBlock(new byte[0], 0, 0);
                    if (!BytesEqual(sha.Hash, expectedHash))
                        throw new InvalidDataException("Installer file is corrupted (SHA-256 mismatch). Please re-download SYNC Setup.");
                }

                Report(onProgress, 20, "Preparing install directory…", "Closing running SYNC processes");
                KillRunningSync();

                string fullDir = System.IO.Path.GetFullPath(installDir);
                Directory.CreateDirectory(fullDir);

                string tempZip = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "sync-pkg-" + Guid.NewGuid().ToString("N") + ".zip");
                try
                {
                    Report(onProgress, 24, "Unpacking SYNC payload…", string.Format("{0:0.0} MB compressed", payloadLength / 1048576.0));
                    fs.Seek(payloadOffset, SeekOrigin.Begin);
                    using (var outZip = new FileStream(tempZip, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        byte[] buffer = new byte[1024 * 1024];
                        long remaining = payloadLength;
                        while (remaining > 0)
                        {
                            ct.ThrowIfCancellationRequested();
                            int toRead = (int)Math.Min(buffer.Length, remaining);
                            int r = fs.Read(buffer, 0, toRead);
                            if (r <= 0) break;
                            outZip.Write(buffer, 0, r);
                            remaining -= r;
                        }
                    }

                    using (var archive = ZipFile.OpenRead(tempZip))
                    {
                        long totalBytes = 0;
                        foreach (var e in archive.Entries) totalBytes += e.Length;
                        long writtenBytes = 0;
                        string prefix = fullDir.EndsWith(System.IO.Path.DirectorySeparatorChar.ToString())
                            ? fullDir
                            : fullDir + System.IO.Path.DirectorySeparatorChar;

                        foreach (var entry in archive.Entries)
                        {
                            ct.ThrowIfCancellationRequested();
                            string destPath = System.IO.Path.GetFullPath(System.IO.Path.Combine(fullDir, entry.FullName));
                            if (!destPath.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && !destPath.Equals(fullDir, StringComparison.OrdinalIgnoreCase))
                                continue;

                            if (string.IsNullOrEmpty(entry.Name))
                            {
                                Directory.CreateDirectory(destPath);
                                continue;
                            }

                            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(destPath));
                            entry.ExtractToFile(destPath, true);
                            writtenBytes += entry.Length;

                            double frac = totalBytes > 0 ? (double)writtenBytes / totalBytes : 1.0;
                            Report(
                                onProgress,
                                28 + frac * 58,
                                "Installing SYNC Desktop…",
                                string.Format("{0:0.0} / {1:0.0} MB", writtenBytes / 1048576.0, totalBytes / 1048576.0));
                        }
                    }
                }
                finally
                {
                    try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
                }

                Report(onProgress, 88, "Verifying installed files…", "Checking SYNC.exe & resources");
                string syncExe = System.IO.Path.Combine(fullDir, "SYNC.exe");
                string appAsar = System.IO.Path.Combine(fullDir, "resources", "app.asar");
                VerifyInstalledBinary(syncExe);
                if (!File.Exists(appAsar) || new FileInfo(appAsar).Length < 1024)
                    throw new InvalidDataException("SYNC resources (app.asar) failed verification.");

                Report(onProgress, 93, "Creating shortcuts & registry…", "Configuring Windows integration");
                string uninstallerPath = System.IO.Path.Combine(fullDir, "Uninstall SYNC.exe");
                CopyUninstallerStub(exePath, uninstallerPath);

                if (desktopShortcut)
                {
                    string lnk = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "SYNC.lnk");
                    CreateShortcut(lnk, syncExe, fullDir, "SYNC — Fast, private communication");
                }
                if (startMenuShortcut)
                {
                    string startDir = Environment.GetFolderPath(Environment.SpecialFolder.StartMenu);
                    string lnk = System.IO.Path.Combine(startDir, "Programs", "SYNC.lnk");
                    Directory.CreateDirectory(System.IO.Path.GetDirectoryName(lnk));
                    CreateShortcut(lnk, syncExe, fullDir, "SYNC — Fast, private communication");
                }

                WriteRegistry(fullDir, syncExe, uninstallerPath, launchOnStartup);

                Report(onProgress, 100, launchAfter ? "Launching SYNC…" : "SYNC is installed!", "Ready to go");

                if (launchAfter)
                {
                    LaunchSyncClean(syncExe, fullDir);
                }
            }
        }

        private static void CopyUninstallerStub(string sourceExe, string destPath)
        {
            // Write only the WPF EXE stub (without the appended zip payload) so Uninstall SYNC.exe is tiny (~100 KB).
            using (var fs = new FileStream(sourceExe, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                long payloadOffset, payloadLength;
                byte[] expectedHash;
                VerifyPayloadTrailer(fs, out payloadOffset, out payloadLength, out expectedHash);
                fs.Seek(0, SeekOrigin.Begin);
                using (var outFs = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    byte[] buffer = new byte[65536];
                    long remaining = payloadOffset;
                    while (remaining > 0)
                    {
                        int r = fs.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                        if (r <= 0) break;
                        outFs.Write(buffer, 0, r);
                        remaining -= r;
                    }
                }
            }
        }

        private static void VerifyInstalledBinary(string syncExe)
        {
            if (!File.Exists(syncExe))
                throw new FileNotFoundException("SYNC.exe was not extracted properly.", syncExe);
            using (var fs = new FileStream(syncExe, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (fs.Length < 1024 * 1024)
                    throw new InvalidDataException("SYNC.exe size is unexpectedly small.");
                byte[] hdr = new byte[256];
                fs.Read(hdr, 0, hdr.Length);
                if (hdr[0] != 'M' || hdr[1] != 'Z')
                    throw new InvalidDataException("SYNC.exe header is invalid (not a valid Windows executable).");
                int peOff = BitConverter.ToInt32(hdr, 0x3C);
                if (peOff < 0 || peOff + 4 > fs.Length)
                    throw new InvalidDataException("SYNC.exe PE offset is invalid.");
                fs.Seek(peOff, SeekOrigin.Begin);
                byte[] pe = new byte[4];
                fs.Read(pe, 0, 4);
                if (pe[0] != 'P' || pe[1] != 'E' || pe[2] != 0 || pe[3] != 0)
                    throw new InvalidDataException("SYNC.exe PE signature is invalid.");
            }
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic shortcut = shell.CreateShortcut(shortcutPath);
            shortcut.TargetPath = targetPath;
            shortcut.WorkingDirectory = workingDir;
            shortcut.Description = description;
            shortcut.IconLocation = targetPath + ",0";
            shortcut.Save();
        }

        private static void WriteRegistry(string installDir, string syncExe, string uninstallerPath, bool launchOnStartup)
        {
            using (var key = Registry.CurrentUser.CreateSubKey(Program.AppRegKey))
            {
                key.SetValue("InstallDir", installDir);
                key.SetValue("Version", Program.AppVersion);
            }

            long sizeKb = 0;
            try
            {
                foreach (var file in Directory.GetFiles(installDir, "*", SearchOption.AllDirectories))
                    sizeKb += new FileInfo(file).Length / 1024;
            }
            catch { }

            using (var key = Registry.CurrentUser.CreateSubKey(Program.UninstallRegKey))
            {
                key.SetValue("DisplayName", Program.AppName);
                key.SetValue("DisplayVersion", Program.AppVersion);
                key.SetValue("Publisher", Program.Publisher);
                key.SetValue("DisplayIcon", syncExe + ",0");
                key.SetValue("InstallLocation", installDir);
                key.SetValue("UninstallString", "\"" + uninstallerPath + "\" --uninstall");
                key.SetValue("QuietUninstallString", "\"" + uninstallerPath + "\" --uninstall /S");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, sizeKb), RegistryValueKind.DWord);
            }

            using (var proto = Registry.CurrentUser.CreateSubKey(Program.ProtocolRegKey))
            {
                proto.SetValue("", "URL:SYNC Protocol");
                proto.SetValue("URL Protocol", "");
                using (var cmd = proto.CreateSubKey(@"shell\open\command"))
                    cmd.SetValue("", "\"" + syncExe + "\" \"%1\"");
            }

            using (var run = Registry.CurrentUser.CreateSubKey(Program.RunRegKey))
            {
                if (launchOnStartup)
                    run.SetValue(Program.AppName, "\"" + syncExe + "\"");
                else
                    run.DeleteValue(Program.AppName, false);
            }
        }

        public static void LaunchSyncClean(string syncExe, string workDir)
        {
            var psi = new ProcessStartInfo
            {
                FileName = syncExe,
                WorkingDirectory = workDir,
                UseShellExecute = false,
            };
            // Prevent inheriting ELECTRON_RUN_AS_NODE=1 from developer shells/IDEs
            psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            Process.Start(psi);
        }

        public static string NormalizeInstallPath(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath)) return DefaultInstallDir;
            string cleaned = System.IO.Path.GetFullPath(rawPath.Trim().Trim('"'));
            string root = System.IO.Path.GetPathRoot(cleaned);
            if (!string.IsNullOrEmpty(root) && cleaned.TrimEnd('\\').Equals(root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            {
                return System.IO.Path.Combine(root, "SYNC");
            }
            return cleaned;
        }

        public static bool IsSafeUninstallDir(string dir)
        {
            if (string.IsNullOrWhiteSpace(dir)) return false;
            try
            {
                string full = System.IO.Path.GetFullPath(dir).TrimEnd('\\');
                string root = (System.IO.Path.GetPathRoot(full) ?? "").TrimEnd('\\');
                if (string.Equals(full, root, StringComparison.OrdinalIgnoreCase)) return false;
                if (full.Length < 8) return false;
                return File.Exists(System.IO.Path.Combine(full, "SYNC.exe")) ||
                       File.Exists(System.IO.Path.Combine(full, "Uninstall SYNC.exe"));
            }
            catch { return false; }
        }

        public static string FormatFreeSpace(string dir)
        {
            try
            {
                string full = NormalizeInstallPath(dir);
                string root = System.IO.Path.GetPathRoot(full);
                if (string.IsNullOrEmpty(root)) return "";
                var drive = new DriveInfo(root);
                if (!drive.IsReady) return "";
                double gb = drive.AvailableFreeSpace / 1073741824.0;
                return string.Format("{0:0.0} GB free on {1}", gb, root.TrimEnd('\\'));
            }
            catch { return ""; }
        }

        public static void Uninstall(string installDir, bool removeFilesAsync)
        {
            KillRunningSync();
            try
            {
                string dLnk = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "SYNC.lnk");
                if (File.Exists(dLnk)) File.Delete(dLnk);
            }
            catch { }
            try
            {
                string sLnk = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs", "SYNC.lnk");
                if (File.Exists(sLnk)) File.Delete(sLnk);
            }
            catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.UninstallRegKey, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.AppRegKey, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.ProtocolRegKey, false); } catch { }
            try
            {
                using (var run = Registry.CurrentUser.OpenSubKey(Program.RunRegKey, true))
                    if (run != null) run.DeleteValue(Program.AppName, false);
            }
            catch { }

            if (Directory.Exists(installDir) && IsSafeUninstallDir(installDir))
            {
                string safeDir = System.IO.Path.GetFullPath(installDir);
                if (removeFilesAsync)
                {
                    string cmdArgs = "/c ping -n 2 127.0.0.1 >nul & rmdir /s /q \"" + safeDir + "\"";
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = cmdArgs,
                        WindowStyle = ProcessWindowStyle.Hidden,
                        CreateNoWindow = true,
                        UseShellExecute = false,
                    });
                }
                else
                {
                    Directory.Delete(safeDir, true);
                }
            }
        }
    }

    internal sealed class Win32WindowOwner : System.Windows.Forms.IWin32Window
    {
        public IntPtr Handle { get; private set; }
        public Win32WindowOwner(IntPtr handle) { Handle = handle; }
    }

    public class InstallerWindow : Window
    {
        private static readonly Color BgColor = Color.FromRgb(11, 13, 18);
        private static readonly Color CardBgColor = Color.FromRgb(19, 22, 30);
        private static readonly Color Yellow = Color.FromRgb(243, 179, 29);
        private static readonly Color YellowHover = Color.FromRgb(247, 195, 72);
        private static readonly Color Muted = Color.FromRgb(166, 173, 187);
        private static readonly Color BorderSubtle = Color.FromArgb(42, 255, 255, 255);

        private readonly bool _isUninstall;
        private TextBox _pathBox;
        private TextBlock _spaceText;
        private CheckBox _chkDesktop;
        private CheckBox _chkStartMenu;
        private CheckBox _chkStartup;
        private CheckBox _chkLaunchAfter;
        private Button _customizeToggle;
        private Border _optionsPanel;
        private StackPanel _readyPanel;
        private StackPanel _progressPanel;
        private StackPanel _donePanel;
        private TextBlock _statusText;
        private TextBlock _detailText;
        private TextBlock _percentText;
        private Border _progressFill;
        private Border _progressTrack;
        private TextBlock _errorText;
        private Button _installBtn;
        private Button _cancelInstallBtn;
        private Button _doneLaunchBtn;
        private CancellationTokenSource _cts;
        private string _installedExe;
        private string _installedDir;
        private bool _installing;

        public InstallerWindow(bool isUninstall, string initialDir)
        {
            _isUninstall = isUninstall;
            _installedDir = !string.IsNullOrWhiteSpace(initialDir)
                ? InstallerEngine.NormalizeInstallPath(initialDir)
                : (InstallerEngine.GetInstalledDir() ?? InstallerEngine.DefaultInstallDir);

            Title = isUninstall ? "Uninstall SYNC" : "SYNC Setup";
            Width = 468;
            SizeToContent = SizeToContent.Height;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;

            BuildUi();
        }

        private static bool IsInteractiveAncestor(DependencyObject source)
        {
            var cur = source;
            while (cur != null)
            {
                if (cur is ButtonBase || cur is TextBoxBase || cur is ToggleButton || cur is ScrollBar)
                    return true;
                cur = VisualTreeHelper.GetParent(cur);
            }
            return false;
        }

        private void TryDragWindow(object sender, MouseButtonEventArgs e)
        {
            if (e.ButtonState != MouseButtonState.Pressed) return;
            var dep = e.OriginalSource as DependencyObject;
            if (dep != null && IsInteractiveAncestor(dep)) return;
            try { DragMove(); } catch { }
        }

        private void UpdateFreeSpaceLabel()
        {
            if (_spaceText == null || _pathBox == null) return;
            string info = InstallerEngine.FormatFreeSpace(_pathBox.Text);
            _spaceText.Text = string.IsNullOrEmpty(info) ? "" : info;
        }

        private void BrowseForFolder()
        {
            try
            {
                string current = InstallerEngine.NormalizeInstallPath(_pathBox != null ? _pathBox.Text : _installedDir);
                string startDir = Directory.Exists(current) ? current : System.IO.Path.GetDirectoryName(current);
                if (string.IsNullOrEmpty(startDir) || !Directory.Exists(startDir))
                    startDir = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

                IntPtr hwnd = new WindowInteropHelper(this).EnsureHandle();
                using (var dlg = new System.Windows.Forms.FolderBrowserDialog())
                {
                    dlg.SelectedPath = startDir;
                    dlg.Description = "Choose where to install SYNC Desktop";
                    dlg.ShowNewFolderButton = true;
                    var result = dlg.ShowDialog(new Win32WindowOwner(hwnd));
                    if (result == System.Windows.Forms.DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                    {
                        string picked = dlg.SelectedPath.Trim().TrimEnd('\\');
                        string leaf = System.IO.Path.GetFileName(picked);
                        _pathBox.Text = string.Equals(leaf, "SYNC", StringComparison.OrdinalIgnoreCase)
                            ? picked
                            : System.IO.Path.Combine(picked, "SYNC");
                        _installedDir = _pathBox.Text;
                        UpdateFreeSpaceLabel();
                    }
                }
            }
            catch (Exception ex)
            {
                ShowError("Could not open folder picker: " + ex.Message);
            }
        }

        private void ShowError(string message)
        {
            if (_errorText == null) return;
            _errorText.Text = message;
            _errorText.Visibility = Visibility.Visible;
        }

        private ImageSource LoadEmbeddedLogo()
        {
            try
            {
                var asm = Assembly.GetExecutingAssembly();
                using (var s = asm.GetManifestResourceStream("sync-logo.png"))
                {
                    if (s == null) return null;
                    var bmp = new BitmapImage();
                    bmp.BeginInit();
                    bmp.CacheOption = BitmapCacheOption.OnLoad;
                    bmp.StreamSource = s;
                    bmp.EndInit();
                    bmp.Freeze();
                    return bmp;
                }
            }
            catch { return null; }
        }

        private void BuildUi()
        {
            var outer = new Border
            {
                Margin = new Thickness(16),
                CornerRadius = new CornerRadius(20),
                BorderThickness = new Thickness(1.5),
                BorderBrush = new SolidColorBrush(Color.FromArgb(140, 255, 230, 0)),
                Background = new RadialGradientBrush
                {
                    Center = new Point(0.5, 0.14),
                    GradientOrigin = new Point(0.5, 0.14),
                    RadiusX = 0.8,
                    RadiusY = 0.65,
                    GradientStops = new GradientStopCollection
                    {
                        new GradientStop(Color.FromArgb(255, 32, 28, 8), 0.0),
                        new GradientStop(BgColor, 0.55),
                        new GradientStop(Color.FromRgb(4, 4, 6), 1.0),
                    },
                },
                Effect = new DropShadowEffect
                {
                    BlurRadius = 28,
                    ShadowDepth = 8,
                    Opacity = 0.65,
                    Color = Colors.Black,
                },
            };

            outer.MouseLeftButtonDown += TryDragWindow;

            var rootGrid = new Grid();
            rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(38) });
            rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

            // Top bar
            var topBar = new DockPanel { Margin = new Thickness(16, 10, 12, 0), LastChildFill = false, Background = Brushes.Transparent };
            topBar.MouseLeftButtonDown += TryDragWindow;
            var badge = new TextBlock
            {
                Text = _isUninstall ? "SYNC UNINSTALLER" : "SYNC INSTALLER  •  v" + Program.AppVersion,
                FontSize = 10,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(Color.FromArgb(180, 255, 230, 0)),
                VerticalAlignment = VerticalAlignment.Center,
            };
            DockPanel.SetDock(badge, Dock.Left);
            topBar.Children.Add(badge);

            var closeBtn = MakeWindowBtn("✕", () =>
            {
                if (_installing && _cts != null) _cts.Cancel();
                Close();
            });
            var minBtn = MakeWindowBtn("—", () => { WindowState = WindowState.Minimized; });
            DockPanel.SetDock(closeBtn, Dock.Right);
            DockPanel.SetDock(minBtn, Dock.Right);
            topBar.Children.Add(closeBtn);
            topBar.Children.Add(minBtn);
            Grid.SetRow(topBar, 0);
            rootGrid.Children.Add(topBar);

            // Body
            var body = new StackPanel { Margin = new Thickness(28, 6, 28, 22), VerticalAlignment = VerticalAlignment.Center };
            Grid.SetRow(body, 1);

            // Pulsing SYNC logo hero
            var logoContainer = new Grid { Width = 86, Height = 86, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 14) };
            var pulseRing = new Border
            {
                CornerRadius = new CornerRadius(24),
                BorderThickness = new Thickness(2),
                BorderBrush = new SolidColorBrush(Yellow),
                Opacity = 0.45,
                RenderTransformOrigin = new Point(0.5, 0.5),
                RenderTransform = new ScaleTransform(1, 1),
            };
            var ringScale = (ScaleTransform)pulseRing.RenderTransform;
            var animScale = new DoubleAnimation(1.0, 1.13, TimeSpan.FromSeconds(1.8)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new SineEase() };
            var animOp = new DoubleAnimation(0.5, 0.08, TimeSpan.FromSeconds(1.8)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new SineEase() };
            ringScale.BeginAnimation(ScaleTransform.ScaleXProperty, animScale);
            ringScale.BeginAnimation(ScaleTransform.ScaleYProperty, animScale);
            pulseRing.BeginAnimation(OpacityProperty, animOp);

            var logoBox = new Border
            {
                CornerRadius = new CornerRadius(22),
                Background = Brushes.Black,
                BorderThickness = new Thickness(2),
                BorderBrush = new SolidColorBrush(Yellow),
            };
            var src = LoadEmbeddedLogo();
            if (src != null)
            {
                logoBox.Background = new ImageBrush(src) { Stretch = Stretch.UniformToFill };
            }
            else
            {
                logoBox.Child = new TextBlock
                {
                    Text = "S",
                    FontSize = 36,
                    FontWeight = FontWeights.Black,
                    Foreground = new SolidColorBrush(Yellow),
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center,
                };
            }
            logoContainer.Children.Add(pulseRing);
            logoContainer.Children.Add(logoBox);
            body.Children.Add(logoContainer);

            body.Children.Add(new TextBlock
            {
                Text = "SYNC",
                FontSize = 26,
                FontWeight = FontWeights.Black,
                Foreground = Brushes.White,
                HorizontalAlignment = HorizontalAlignment.Center,
            });
            body.Children.Add(new TextBlock
            {
                Text = _isUninstall ? "Remove SYNC Desktop from this PC?" : "Pure black. Yellow energy. Always synced.",
                FontSize = 12.5,
                Foreground = new SolidColorBrush(Muted),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 4, 0, 20),
            });

            if (_isUninstall)
            {
                BuildUninstallPanel(body);
            }
            else
            {
                BuildInstallPanels(body);
            }

            rootGrid.Children.Add(body);
            outer.Child = rootGrid;
            Content = outer;
        }

        private void BuildUninstallPanel(StackPanel body)
        {
            var btns = new Grid { Margin = new Thickness(0, 4, 0, 0) };
            btns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            btns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
            btns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            var cancel = MakeSecondaryButton("Cancel", () => Close());
            Grid.SetColumn(cancel, 0);
            btns.Children.Add(cancel);

            var confirm = MakePrimaryButton("Uninstall SYNC", () =>
            {
                try
                {
                    InstallerEngine.Uninstall(_installedDir, true);
                    Close();
                }
                catch (Exception ex)
                {
                    MessageBox.Show(ex.Message, "SYNC Uninstall Error", MessageBoxButton.OK, MessageBoxImage.Error);
                }
            });
            confirm.Background = new SolidColorBrush(Color.FromRgb(220, 38, 56));
            confirm.Foreground = Brushes.White;
            Grid.SetColumn(confirm, 2);
            btns.Children.Add(confirm);

            body.Children.Add(btns);
        }

        private void BuildInstallPanels(StackPanel body)
        {
            // Ready panel
            _readyPanel = new StackPanel();
            _installBtn = MakePrimaryButton("INSTALL SYNC", () => StartInstall());
            _readyPanel.Children.Add(_installBtn);

            _customizeToggle = new Button
            {
                Content = "Customize install location & shortcuts ▾",
                Height = 32,
                Background = Brushes.Transparent,
                Foreground = new SolidColorBrush(Muted),
                BorderThickness = new Thickness(0),
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                HorizontalAlignment = HorizontalAlignment.Center,
                Cursor = Cursors.Hand,
                Margin = new Thickness(0, 10, 0, 2),
                Padding = new Thickness(12, 0, 12, 0),
                Template = MakeFlatButtonTemplate(Color.FromArgb(24, 255, 255, 255), new CornerRadius(8)),
            };
            _customizeToggle.Click += (s, e) =>
            {
                bool show = _optionsPanel.Visibility != Visibility.Visible;
                _optionsPanel.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
                _customizeToggle.Content = show ? "Hide options ▴" : "Customize install location & shortcuts ▾";
                if (show) UpdateFreeSpaceLabel();
            };
            _readyPanel.Children.Add(_customizeToggle);

            _optionsPanel = new Border
            {
                Visibility = Visibility.Collapsed,
                Margin = new Thickness(0, 8, 0, 0),
                Padding = new Thickness(14),
                CornerRadius = new CornerRadius(12),
                Background = new SolidColorBrush(CardBgColor),
                BorderThickness = new Thickness(1),
                BorderBrush = new SolidColorBrush(BorderSubtle),
            };
            var optStack = new StackPanel();
            var labelRow = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
            var folderTitle = new TextBlock { Text = "INSTALL FOLDER", FontSize = 9.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(Yellow), VerticalAlignment = VerticalAlignment.Center };
            _spaceText = new TextBlock { Text = "", FontSize = 9.5, Foreground = new SolidColorBrush(Muted), VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(_spaceText, Dock.Right);
            labelRow.Children.Add(_spaceText);
            labelRow.Children.Add(folderTitle);
            optStack.Children.Add(labelRow);

            var pathRow = new Grid { Margin = new Thickness(0, 0, 0, 10) };
            pathRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pathRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
            pathRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            _pathBox = new TextBox
            {
                Text = _installedDir,
                Background = new SolidColorBrush(Color.FromRgb(22, 25, 34)),
                Foreground = Brushes.White,
                CaretBrush = new SolidColorBrush(Yellow),
                SelectionBrush = new SolidColorBrush(Color.FromArgb(120, 243, 179, 29)),
                BorderBrush = new SolidColorBrush(BorderSubtle),
                BorderThickness = new Thickness(1),
                Padding = new Thickness(9, 6, 9, 6),
                FontSize = 11.5,
                VerticalContentAlignment = VerticalAlignment.Center,
            };
            _pathBox.TextChanged += (s, e) => UpdateFreeSpaceLabel();
            Grid.SetColumn(_pathBox, 0);
            pathRow.Children.Add(_pathBox);

            var browse = MakeSecondaryButton("Browse…", () => BrowseForFolder());
            browse.Height = 32;
            browse.FontSize = 11.5;
            browse.Padding = new Thickness(12, 0, 12, 0);
            Grid.SetColumn(browse, 2);
            pathRow.Children.Add(browse);
            optStack.Children.Add(pathRow);

            _chkDesktop = MakeCheck("Create Desktop shortcut", true);
            _chkStartMenu = MakeCheck("Create Start Menu shortcut", true);
            _chkStartup = MakeCheck("Launch SYNC on Windows startup", false);
            _chkLaunchAfter = MakeCheck("Open SYNC automatically after installing", true);
            optStack.Children.Add(_chkDesktop);
            optStack.Children.Add(_chkStartMenu);
            optStack.Children.Add(_chkStartup);
            optStack.Children.Add(_chkLaunchAfter);
            _optionsPanel.Child = optStack;
            _readyPanel.Children.Add(_optionsPanel);

            _errorText = new TextBlock
            {
                Foreground = new SolidColorBrush(Color.FromRgb(255, 118, 128)),
                FontSize = 11.5,
                TextWrapping = TextWrapping.Wrap,
                TextAlignment = TextAlignment.Center,
                Margin = new Thickness(0, 10, 0, 0),
                Visibility = Visibility.Collapsed,
            };
            _readyPanel.Children.Add(_errorText);
            body.Children.Add(_readyPanel);

            // Progress panel
            _progressPanel = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 6, 0, 0) };
            var statusRow = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            _statusText = new TextBlock { Text = "Preparing…", FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = Brushes.White };
            _percentText = new TextBlock { Text = "0%", FontSize = 12, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(Yellow), HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(_percentText, Dock.Right);
            statusRow.Children.Add(_percentText);
            statusRow.Children.Add(_statusText);
            _progressPanel.Children.Add(statusRow);

            _progressTrack = new Border
            {
                Height = 8,
                CornerRadius = new CornerRadius(4),
                Background = new SolidColorBrush(Color.FromArgb(40, 255, 255, 255)),
                ClipToBounds = true,
            };
            _progressFill = new Border
            {
                Width = 0,
                Height = 8,
                CornerRadius = new CornerRadius(4),
                HorizontalAlignment = HorizontalAlignment.Left,
                Background = new SolidColorBrush(Yellow),
            };
            _progressTrack.Child = _progressFill;
            _progressPanel.Children.Add(_progressTrack);

            _detailText = new TextBlock
            {
                Text = "",
                FontSize = 11,
                Foreground = new SolidColorBrush(Muted),
                Margin = new Thickness(0, 8, 0, 14),
                HorizontalAlignment = HorizontalAlignment.Center,
            };
            _progressPanel.Children.Add(_detailText);

            _cancelInstallBtn = MakeSecondaryButton("Cancel", () =>
            {
                if (_cts != null) _cts.Cancel();
                _cancelInstallBtn.IsEnabled = false;
                _statusText.Text = "Cancelling…";
            });
            _cancelInstallBtn.Height = 36;
            _cancelInstallBtn.HorizontalAlignment = HorizontalAlignment.Center;
            _cancelInstallBtn.Padding = new Thickness(24, 0, 24, 0);
            _progressPanel.Children.Add(_cancelInstallBtn);
            body.Children.Add(_progressPanel);

            // Done panel
            _donePanel = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 6, 0, 0) };
            _donePanel.Children.Add(new TextBlock
            {
                Text = "SYNC Desktop is installed and verified!",
                FontSize = 13.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Yellow),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 0, 0, 14),
            });
            _doneLaunchBtn = MakePrimaryButton("LAUNCH SYNC", () =>
            {
                try
                {
                    if (!string.IsNullOrEmpty(_installedExe) && File.Exists(_installedExe))
                        InstallerEngine.LaunchSyncClean(_installedExe, _installedDir);
                }
                catch (Exception ex)
                {
                    MessageBox.Show("Could not launch SYNC: " + ex.Message, "SYNC Setup", MessageBoxButton.OK, MessageBoxImage.Warning);
                }
                Close();
            });
            _donePanel.Children.Add(_doneLaunchBtn);

            var doneActions = new Grid { Margin = new Thickness(0, 10, 0, 0) };
            doneActions.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            doneActions.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
            doneActions.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            var openFolderBtn = MakeSecondaryButton("Open Folder", () =>
            {
                try
                {
                    if (!string.IsNullOrEmpty(_installedDir) && Directory.Exists(_installedDir))
                        Process.Start("explorer.exe", "\"" + _installedDir + "\"");
                }
                catch { }
            });
            openFolderBtn.Height = 36;
            Grid.SetColumn(openFolderBtn, 0);
            doneActions.Children.Add(openFolderBtn);

            var finishBtn = MakeSecondaryButton("Close", () => Close());
            finishBtn.Height = 36;
            Grid.SetColumn(finishBtn, 2);
            doneActions.Children.Add(finishBtn);

            _donePanel.Children.Add(doneActions);
            body.Children.Add(_donePanel);

            // Footer hint
            body.Children.Add(new TextBlock
            {
                Text = "Verified SHA-256 payload • Clean uninstall • No bloatware",
                FontSize = 10,
                Foreground = new SolidColorBrush(Color.FromArgb(120, 255, 255, 255)),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 16, 0, 0),
            });
        }

        private void StartInstall()
        {
            if (_installing) return;
            string dir;
            try
            {
                dir = InstallerEngine.NormalizeInstallPath(_pathBox != null ? _pathBox.Text : InstallerEngine.DefaultInstallDir);
                if (_pathBox != null) _pathBox.Text = dir;
            }
            catch (Exception ex)
            {
                ShowError("Invalid install folder path: " + ex.Message);
                return;
            }

            _installing = true;
            _errorText.Visibility = Visibility.Collapsed;
            _readyPanel.Visibility = Visibility.Collapsed;
            _progressPanel.Visibility = Visibility.Visible;
            if (_cancelInstallBtn != null) _cancelInstallBtn.IsEnabled = true;

            bool desk = _chkDesktop != null && _chkDesktop.IsChecked == true;
            bool menu = _chkStartMenu != null && _chkStartMenu.IsChecked == true;
            bool startup = _chkStartup != null && _chkStartup.IsChecked == true;
            bool launchAfter = _chkLaunchAfter == null || _chkLaunchAfter.IsChecked == true;
            _installedDir = dir;
            _installedExe = System.IO.Path.Combine(dir, "SYNC.exe");
            _cts = new CancellationTokenSource();

            Task.Run(() =>
            {
                try
                {
                    InstallerEngine.Install(dir, desk, menu, startup, launchAfter, p =>
                    {
                        Dispatcher.BeginInvoke(new Action(() =>
                        {
                            _statusText.Text = p.Status;
                            _detailText.Text = p.Detail;
                            _percentText.Text = string.Format("{0:0}%", p.Percent);
                            double trackW = _progressTrack.ActualWidth > 0 ? _progressTrack.ActualWidth : 380;
                            _progressFill.Width = Math.Max(0, Math.Min(trackW, trackW * (p.Percent / 100.0)));
                        }));
                    }, _cts.Token);

                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _installing = false;
                        _progressPanel.Visibility = Visibility.Collapsed;
                        _donePanel.Visibility = Visibility.Visible;
                    }));
                }
                catch (OperationCanceledException)
                {
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _installing = false;
                        _progressPanel.Visibility = Visibility.Collapsed;
                        _readyPanel.Visibility = Visibility.Visible;
                        ShowError("Installation cancelled.");
                    }));
                }
                catch (Exception ex)
                {
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _installing = false;
                        _progressPanel.Visibility = Visibility.Collapsed;
                        _readyPanel.Visibility = Visibility.Visible;
                        ShowError(ex.Message);
                    }));
                }
            });
        }

        private Button MakeWindowBtn(string label, Action onClick)
        {
            var btn = new Button
            {
                Content = label,
                Width = 30,
                Height = 26,
                Background = Brushes.Transparent,
                Foreground = new SolidColorBrush(Muted),
                BorderThickness = new Thickness(0),
                FontSize = 12,
                Cursor = Cursors.Hand,
                Template = MakeFlatButtonTemplate(Color.FromArgb(40, 255, 255, 255), new CornerRadius(6)),
            };
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private Button MakePrimaryButton(string text, Action onClick)
        {
            var btn = new Button
            {
                Content = text,
                Height = 46,
                Background = new SolidColorBrush(Yellow),
                Foreground = Brushes.Black,
                BorderThickness = new Thickness(0),
                FontSize = 13.5,
                FontWeight = FontWeights.Black,
                Cursor = Cursors.Hand,
                Template = MakeFlatButtonTemplate(YellowHover, new CornerRadius(12)),
            };
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private Button MakeSecondaryButton(string text, Action onClick)
        {
            var btn = new Button
            {
                Content = text,
                Height = 44,
                Background = new SolidColorBrush(Color.FromRgb(26, 26, 32)),
                Foreground = Brushes.White,
                BorderThickness = new Thickness(1),
                BorderBrush = new SolidColorBrush(BorderSubtle),
                FontSize = 12.5,
                FontWeight = FontWeights.SemiBold,
                Cursor = Cursors.Hand,
                Template = MakeFlatButtonTemplate(Color.FromRgb(42, 42, 52), new CornerRadius(10)),
            };
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private CheckBox MakeCheck(string text, bool isChecked)
        {
            var tpl = new ControlTemplate(typeof(CheckBox));
            var panel = new FrameworkElementFactory(typeof(StackPanel));
            panel.SetValue(StackPanel.OrientationProperty, Orientation.Horizontal);
            panel.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);

            var box = new FrameworkElementFactory(typeof(Border));
            box.Name = "chkBox";
            box.SetValue(Border.WidthProperty, 16.0);
            box.SetValue(Border.HeightProperty, 16.0);
            box.SetValue(Border.CornerRadiusProperty, new CornerRadius(4));
            box.SetValue(Border.BorderThicknessProperty, new Thickness(1.2));
            box.SetValue(Border.BorderBrushProperty, new SolidColorBrush(Color.FromArgb(95, 255, 255, 255)));
            box.SetValue(Border.BackgroundProperty, new SolidColorBrush(Color.FromRgb(22, 25, 34)));
            box.SetValue(FrameworkElement.MarginProperty, new Thickness(0, 0, 9, 0));

            var mark = new FrameworkElementFactory(typeof(TextBlock));
            mark.Name = "chkMark";
            mark.SetValue(TextBlock.TextProperty, "✓");
            mark.SetValue(TextBlock.FontSizeProperty, 11.0);
            mark.SetValue(TextBlock.FontWeightProperty, FontWeights.Black);
            mark.SetValue(TextBlock.ForegroundProperty, Brushes.Black);
            mark.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            mark.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            mark.SetValue(UIElement.VisibilityProperty, Visibility.Collapsed);
            box.AppendChild(mark);

            var label = new FrameworkElementFactory(typeof(ContentPresenter));
            label.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);

            panel.AppendChild(box);
            panel.AppendChild(label);
            tpl.VisualTree = panel;

            var checkedTrigger = new Trigger { Property = ToggleButton.IsCheckedProperty, Value = true };
            checkedTrigger.Setters.Add(new Setter(Border.BackgroundProperty, new SolidColorBrush(Yellow), "chkBox"));
            checkedTrigger.Setters.Add(new Setter(Border.BorderBrushProperty, new SolidColorBrush(Yellow), "chkBox"));
            checkedTrigger.Setters.Add(new Setter(UIElement.VisibilityProperty, Visibility.Visible, "chkMark"));
            tpl.Triggers.Add(checkedTrigger);

            return new CheckBox
            {
                Content = text,
                IsChecked = isChecked,
                Foreground = new SolidColorBrush(Color.FromRgb(230, 232, 238)),
                FontSize = 11.5,
                Margin = new Thickness(0, 4, 0, 4),
                Cursor = Cursors.Hand,
                Template = tpl,
            };
        }

        private ControlTemplate MakeFlatButtonTemplate(Color hoverBg, CornerRadius radius)
        {
            var tpl = new ControlTemplate(typeof(Button));
            var border = new FrameworkElementFactory(typeof(Border));
            border.Name = "bd";
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            border.SetValue(Border.CornerRadiusProperty, radius);

            var content = new FrameworkElementFactory(typeof(ContentPresenter));
            content.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
            content.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(content);
            tpl.VisualTree = border;

            var trigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            trigger.Setters.Add(new Setter(Border.BackgroundProperty, new SolidColorBrush(hoverBg), "bd"));
            tpl.Triggers.Add(trigger);
            return tpl;
        }
    }
}
