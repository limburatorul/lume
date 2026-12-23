// breakaway.exe <program> [args...]: starts the program outside the Microsoft Store package's container.
// Inside it, whatever Lume starts would write its AppData into Lume's private, virtualized copy (and lose it
// when Lume is uninstalled). Desktop app breakaway, as Uproot's Store copy does it (Uninstaller.Start).
// scripts/msix.mjs compiles it with the csc.exe every Windows has and puts it beside Lume.exe; only the Store
// build calls it (executor.ts, run). The show state Lume asked for (windowsHide) is passed on.
using System;
using System.Runtime.InteropServices;

static class Breakaway
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int cb; public IntPtr reserved, desktop, title; // IntPtr: as strings the marshaller would free memory it does not own
        public int x, y, xSize, ySize, xCountChars, yCountChars, fillAttribute, flags;
        public short showWindow, reserved2; public IntPtr reserved3, stdInput, stdOutput, stdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx { public StartupInfo info; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr process, thread; public int processId, threadId; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern void GetStartupInfo(out StartupInfo info);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string application, System.Text.StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes,
        bool inheritHandles, uint flags, IntPtr environment, string folder, ref StartupInfoEx info, out ProcessInformation started);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static int Main()
    {
        // The rest of our own command line is the program's, quoted exactly as Node quoted it for us.
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string rest = end <= 0 || end >= line.Length ? "" : line.Substring(end).TrimStart();
        if (rest.Length == 0) return 2;

        StartupInfo own;
        GetStartupInfo(out own);
        var info = new StartupInfoEx();
        info.info.cb = Marshal.SizeOf(typeof(StartupInfoEx));
        info.info.flags = own.flags & 0x1; // STARTF_USESHOWWINDOW
        info.info.showWindow = own.showWindow;

        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        info.attributes = Marshal.AllocHGlobal(size);
        IntPtr policy = Marshal.AllocHGlobal(sizeof(int));
        // PROCESS_CREATION_DESKTOP_APP_BREAKAWAY_ENABLE_PROCESS_TREE. Measured 27.11.2026 in a registered package: 0x01
        // puts the program and its children outside; 0x04 (BREAKAWAY_OVERRIDE) left their AppData writes virtualized.
        Marshal.WriteInt32(policy, 0x01);
        if (!InitializeProcThreadAttributeList(info.attributes, 1, 0, ref size) ||
            !UpdateProcThreadAttribute(info.attributes, 0, (IntPtr)0x00020012 /* PROC_THREAD_ATTRIBUTE_DESKTOP_APP_POLICY */, policy, (IntPtr)sizeof(int), IntPtr.Zero, IntPtr.Zero))
            return Marshal.GetLastWin32Error();
        ProcessInformation started;
        if (!CreateProcess(null, new System.Text.StringBuilder(rest), IntPtr.Zero, IntPtr.Zero, false,
                0x00080000 /* EXTENDED_STARTUPINFO_PRESENT */, IntPtr.Zero, Environment.CurrentDirectory, ref info, out started))
            return Marshal.GetLastWin32Error();
        CloseHandle(started.thread);
        CloseHandle(started.process);
        return 0;
    }
}
