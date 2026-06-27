using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Threading;

internal static class HourlyOrderReportLauncher
{
    private const int Port = 18791;
    private const string AppUrl = "http://127.0.0.1:18791/";

    private static void Main()
    {
        string appDir = AppDomain.CurrentDomain.BaseDirectory;
        string nodePath = Path.Combine(appDir, "runtime", "node.exe");
        string serverPath = Path.Combine(appDir, "src", "server.js");

        if (!File.Exists(nodePath))
        {
            ShowError("缺少运行文件：runtime\\node.exe");
            return;
        }

        if (!File.Exists(serverPath))
        {
            ShowError("缺少应用文件：src\\server.js");
            return;
        }

        if (!IsPortOpen())
        {
            var startInfo = new ProcessStartInfo
            {
                FileName = nodePath,
                Arguments = "\"src\\server.js\"",
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            Process.Start(startInfo);
            Thread.Sleep(1600);
        }

        Process.Start(new ProcessStartInfo
        {
            FileName = AppUrl,
            UseShellExecute = true
        });
    }

    private static bool IsPortOpen()
    {
        try
        {
            using (var client = new TcpClient())
            {
                var result = client.BeginConnect("127.0.0.1", Port, null, null);
                bool success = result.AsyncWaitHandle.WaitOne(TimeSpan.FromMilliseconds(300));
                if (!success) return false;
                client.EndConnect(result);
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static void ShowError(string message)
    {
        Process.Start(new ProcessStartInfo
        {
            FileName = "cmd.exe",
            Arguments = "/c echo " + message + " & pause",
            UseShellExecute = true
        });
    }
}
