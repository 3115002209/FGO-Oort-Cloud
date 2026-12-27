using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("FGO: Oort Cloud")]
[assembly: AssemblyDescription("FGO: Oort Cloud")]
[assembly: AssemblyProduct("FGO: Oort Cloud")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("1.0.0")]

internal static class Program
{
    private const string Title = "FGO: Oort Cloud";
    private const string AppId = "Local.FGO.NewEra";
    private const string Instance = @"Local\FGO.NewEra.GUI";

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string id);

    // Follow the Windows CRT rules, including empty args, literal quotes and
    // backslashes immediately before a quote or the end of the argument.
    private static void AppendArgument(StringBuilder line, string value)
    {
        line.Append(" \"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\')
            {
                ++slashes;
                continue;
            }
            line.Append('\\', c == '"' ? 2 * slashes + 1 : slashes);
            line.Append(c);
            slashes = 0;
        }
        line.Append('\\', 2 * slashes);
        line.Append('"');
    }

    // Copy bytes unchanged. Flush each write so a client can read a reply
    // while it is still keeping its request pipe open.
    private static Thread Pump(Stream source, Stream destination, bool closeInput)
    {
        Thread thread = new Thread(delegate()
        {
            try
            {
                byte[] chunk = new byte[16384];
                int size;
                while ((size = source.Read(chunk, 0, chunk.Length)) > 0)
                {
                    destination.Write(chunk, 0, size);
                    destination.Flush();
                }
            }
            catch (IOException) { }  // the remote pipe has been closed
            catch (ObjectDisposedException) { }
            finally
            {
                if (closeInput)
                {
                    try { destination.Close(); }
                    catch (IOException) { }
                }
            }
        });
        thread.IsBackground = true;
        thread.Start();
        return thread;
    }

    private static int Run(string[] args, bool stdio)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string exe = Path.Combine(root, "runtime", stdio ? "python.exe" : "pythonw.exe");
        string script = Path.Combine(root, "Start.py");
        foreach (string file in new string[] { exe, script })
            if (!File.Exists(file))
                throw new FileNotFoundException("缺少启动文件，请检查程序目录是否完整。\r\n" + file);
        StringBuilder line = new StringBuilder("-I -S -B -X utf8 Start.py");
        foreach (string arg in args)
            AppendArgument(line, arg);

        var start = new ProcessStartInfo(exe, line.ToString())
        {
            UseShellExecute = false,
            WorkingDirectory = root,
            CreateNoWindow = true,
            RedirectStandardInput = stdio,
            RedirectStandardOutput = stdio,
            RedirectStandardError = stdio
        };
        using (Process child = Process.Start(start))
        {
            if (child == null) throw new InvalidOperationException("无法启动本地 Python 运行时。");
            if (stdio)
            {
                Thread output = Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput(), false);
                Thread errors = Pump(child.StandardError.BaseStream, Console.OpenStandardError(), false);
                Pump(Console.OpenStandardInput(), child.StandardInput.BaseStream, true);
                child.WaitForExit();
                output.Join();
                errors.Join();
            }
            else
            {
                child.WaitForExit();
            }
            return child.ExitCode;
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        bool stdio = Array.IndexOf(args, "--mcp") >= 0 || Array.IndexOf(args, "--self-test") >= 0;
        try
        {
            SetCurrentProcessExplicitAppUserModelID(AppId);
            if (stdio) return Run(args, true);
            bool first;
            using (var mutex = new Mutex(true, Instance, out first))
            {
                if (!first) return 0;
                try
                {
                    int exit = Run(args, false);
                    if (exit != 0)
                        MessageBox.Show("程序意外退出，退出码为 " + exit + "。请检查启动日志。",
                            Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return exit;
                }
                finally { mutex.ReleaseMutex(); }
            }
        }
        catch (Exception ex)
        {
            if (stdio)
            {
                byte[] message = Encoding.UTF8.GetBytes(Title + " - " + ex.Message + "\n");
                try { Console.OpenStandardError().Write(message, 0, message.Length); }
                catch (IOException) { }
            }
            else MessageBox.Show(ex.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
