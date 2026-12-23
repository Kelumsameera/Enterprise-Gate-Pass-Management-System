// The Windows app: one window that shows the web app of this system. It stores no records itself.
// Compiled by apps/build.ps1 with the C# 5 compiler that is part of Windows, so keep to C# 5.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program {
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("shell32.dll")] static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string id);

  [STAThread]
  static void Main() {
    bool first;
    using (new Mutex(true, "Local\\GatePassApp", out first)) {
      if (!first) { ShowOther(); return; }
      SetCurrentProcessExplicitAppUserModelID("SmartInnovate.GatePass");
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      Application.Run(new MainWindow());
    }
  }
  static void ShowOther() {
    int me = Process.GetCurrentProcess().Id;
    foreach (Process p in Process.GetProcessesByName(Process.GetCurrentProcess().ProcessName)) {
      if (p.Id == me || p.MainWindowHandle == IntPtr.Zero) continue;
      if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9);
      SetForegroundWindow(p.MainWindowHandle);
    }
  }
}

class MainWindow : Form {
  static readonly Uri Home = new Uri(ServerAddress.Value);
  readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
  readonly TableLayoutPanel problem = new TableLayoutPanel { Dock = DockStyle.Fill, Visible = false, BackColor = Color.White, ColumnCount = 1, RowCount = 4 };

  public MainWindow() {
    Text = "Gate Pass";
    Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    AutoScaleMode = AutoScaleMode.Dpi;
    MinimumSize = new Size(420, 520);
    Rectangle area = Screen.PrimaryScreen.WorkingArea;
    ClientSize = new Size(Math.Min(1360, area.Width * 9 / 10), Math.Min(860, area.Height * 9 / 10));
    StartPosition = FormStartPosition.CenterScreen;

    Label text = new Label { Text = "The Gate Pass server cannot be reached.\nCheck the network connection, then try again.\n\nසේවාදායකයට සම්බන්ධ විය නොහැක.\nජාල සම්බන්ධතාව පරීක්ෂා කර නැවත උත්සාහ කරන්න.", AutoSize = true, Anchor = AnchorStyles.None, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Segoe UI", 12) };
    Button again = new Button { Text = "Try again / නැවත උත්සාහ කරන්න", AutoSize = true, Padding = new Padding(14, 6, 14, 6), Margin = new Padding(20), Anchor = AnchorStyles.None, Font = new Font("Segoe UI", 11) };
    again.Click += delegate { problem.Visible = false; web.Visible = true; web.CoreWebView2.Navigate(Home.AbsoluteUri); };
    problem.RowStyles.Add(new RowStyle(SizeType.Percent, 50)); problem.RowStyles.Add(new RowStyle(SizeType.AutoSize)); problem.RowStyles.Add(new RowStyle(SizeType.AutoSize)); problem.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
    problem.Controls.Add(text, 0, 1); problem.Controls.Add(again, 0, 2);
    Controls.Add(web); Controls.Add(problem);
    Load += Start;
  }

  static bool Ours(string address) {
    Uri u;
    return Uri.TryCreate(address, UriKind.Absolute, out u) && u.Scheme == Home.Scheme && u.Authority == Home.Authority;
  }
  /** Other web addresses open in the person's own browser. Anything that is not a web address is ignored. */
  static void OpenOutside(string address) {
    Uri u;
    if (Uri.TryCreate(address, UriKind.Absolute, out u) && (u.Scheme == "https" || u.Scheme == "http" || u.Scheme == "mailto")) Process.Start(u.AbsoluteUri);
  }

  async void Start(object sender, EventArgs e) {
    try {
      string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GatePass");
      await web.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, data, null));
    } catch (WebView2RuntimeNotFoundException) {
      if (MessageBox.Show("This computer needs the free \"Microsoft Edge WebView2 Runtime\". Open the Microsoft download page now?", Text, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes) Process.Start("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
      Close(); return;
    } catch (Exception x) { MessageBox.Show("Gate Pass could not start.\n\n" + x.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); Close(); return; }

    CoreWebView2 core = web.CoreWebView2;
    core.Settings.UserAgent += " GatePassWindows/" + Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
    core.Settings.AreDevToolsEnabled = false;
    core.Settings.IsStatusBarEnabled = false;
    core.Settings.IsPasswordAutosaveEnabled = false;
    core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs a) { if (!Ours(a.Uri)) { a.Cancel = true; OpenOutside(a.Uri); } };
    core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs a) { if (!Ours(a.Uri)) { a.Handled = true; OpenOutside(a.Uri); } };
    core.PermissionRequested += delegate(object s, CoreWebView2PermissionRequestedEventArgs a) {
      // The gate screen reads QR codes with the camera. Nothing else is needed.
      bool camera = a.PermissionKind == CoreWebView2PermissionKind.Camera && Ours(a.Uri);
      a.State = camera ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
    };
    core.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs a) {
      CoreWebView2WebErrorStatus w = a.WebErrorStatus;
      if (a.IsSuccess || a.HttpStatusCode != 0 || w == CoreWebView2WebErrorStatus.OperationCanceled || w == CoreWebView2WebErrorStatus.ConnectionAborted) return;
      web.Visible = false; problem.Visible = true;
    };
    core.Navigate(Home.AbsoluteUri);
  }
}
