using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

// Minimize the caller's initialized manager to the taskbar without
// activation. No foreground/focus restoration or synthetic input is permitted.
internal static class QuietStartup {
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd,int command);
    static bool Owned(IntPtr hwnd,uint expected) {
        uint actual;return IsWindow(hwnd)&&GetWindowThreadProcessId(hwnd,out actual)!=0&&actual==expected;
    }
    static int Main(string[] args) {
        long handle;uint pid;
        if(args.Length!=2||!Int64.TryParse(args[0],out handle)||handle==0||!UInt32.TryParse(args[1],out pid)||pid==0)return 2;
        var hwnd=new IntPtr(handle);
        if(!Owned(hwnd,pid))return 3;
        // The caller only reaches this helper for the first hidden-to-visible
        // transition. Electron has initialized its content using showInactive;
        // repeated launches are filtered by that caller before any show call.
        // SW_MINIMIZE (6) activates another window; SW_SHOWMINNOACTIVE (7) does not.
        if(!ShowWindowAsync(hwnd,7))return 4;
        var wait=Stopwatch.StartNew();
        while(wait.ElapsedMilliseconds<4000) {
            if(!Owned(hwnd,pid))return 3;
            if(IsWindowVisible(hwnd)&&IsIconic(hwnd))return 0;
            Thread.Sleep(20);
        }
        return 5;
    }
}
