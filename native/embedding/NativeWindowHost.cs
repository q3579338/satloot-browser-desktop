using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Original native Chrome, shared with background page automation when requested.
internal static class NativeWindowHost {
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    [STAThread] static int Main(string[] args) {
        NativeMethods.ProcessInfo chrome=new NativeMethods.ProcessInfo();
        Form parent=null;NativeHostBridge bridge=null;BrowserRelaunch relaunch=null;bool guard=false,qa=false;
        try {
            string desktop=NativeMethods.DesktopName();
            qa=desktop.StartsWith("SATLOOT-Native-QA-",StringComparison.Ordinal);
            bool attached=!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SATLOOT_NATIVE_UI_PARENT"));
            bool uncontrolled=Environment.GetEnvironmentVariable("SATLOOT_NATIVE_UNCONTROLLED")=="1";
            if(!qa&&!attached)throw new InvalidOperationException("An authenticated SATLOOT parent is required");
            string dataArg=Array.Find(args,a=>a.StartsWith("--user-data-dir="));
            if(dataArg==null||(!uncontrolled&&!Array.Exists(args,a=>a=="--remote-debugging-pipe")))throw new InvalidOperationException("Persistent profile configuration required");
            if(uncontrolled&&Array.Exists(args,a=>a.StartsWith("--remote-debugging")||a=="--enable-automation"||a.StartsWith("--disable-blink-features")))throw new InvalidOperationException("Manual browsing must not enable automation");
            string folder=Path.GetFullPath(dataArg.Substring(16));
            if(!Directory.Exists(folder))throw new InvalidOperationException("Profile directory missing");
            if(qa&&!File.Exists(Path.Combine(folder,".satloot-test")))throw new InvalidOperationException("QA profile marker required");
            NativeMethods.SetProcessDpiAwarenessContext(new IntPtr(-4));
            parent=new Form{Text="SATLOOT Chrome",Width=1280,Height=800,ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.None};
            IntPtr handle=parent.Handle;
            NativeMethods.SetProp(handle,"SATLOOT.Native.Container",new IntPtr(1));
            if(Environment.GetEnvironmentVariable("SATLOOT_NATIVE_SHARED")=="1")NativeMethods.SetProp(handle,"SATLOOT.Native.Shared",new IntPtr(1));
            WindowLayout.SetVisibleIntent(handle,false);
            NativeMethods.SetProp(handle,"SATLOOT.Native.Busy",new IntPtr(1));
            bridge=new NativeHostBridge(handle);
            Environment.SetEnvironmentVariable("SATLOOT_NATIVE_PARENT",handle.ToInt64().ToString());
            Environment.SetEnvironmentVariable("SATLOOT_NATIVE_PARENT_PID",Process.GetCurrentProcess().Id.ToString());
            NativeMethods.Startup startup;NativeMethods.GetStartupInfo(out startup);
            if(!uncontrolled&&(startup.reservedSize==0||startup.reservedData==IntPtr.Zero))throw new InvalidOperationException("Private pipe inheritance unavailable");
            if(uncontrolled){startup.reservedSize=0;startup.reservedData=IntPtr.Zero;startup.flags&=~0x100;}
            startup.cb=Marshal.SizeOf(typeof(NativeMethods.Startup));startup.flags|=0x81;startup.show=0;
            var engine=Environment.GetEnvironmentVariable("SATLOOT_BROWSER_ENGINE")??"google-chrome";
            if(engine!="google-chrome"&&engine!="satloot-chromium"&&engine!="brave")throw new InvalidOperationException("Unsupported pinned browser engine");
            var exe=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..","..","vendor",engine,engine=="brave"?"brave.exe":"chrome.exe"));
            if(!File.Exists(exe))throw new FileNotFoundException("The pinned browser runtime is missing");
            var cmd=new StringBuilder(NativeMethods.Quote(exe));
            foreach(var arg in args){if(arg=="about:blank"&&!uncontrolled)continue;cmd.Append(' ').Append(NativeMethods.Quote(arg));}if(!uncontrolled)cmd.Append(" --no-startup-window");
            if(uncontrolled&&engine=="google-chrome")relaunch=new BrowserRelaunch(exe,folder);
            if(!NativeMethods.CreateProcess(exe,cmd,IntPtr.Zero,IntPtr.Zero,!uncontrolled,4|0x08000000,IntPtr.Zero,Path.GetDirectoryName(exe),ref startup,out chrome))throw new Win32Exception(Marshal.GetLastWin32Error());
            try {if(relaunch!=null)relaunch.Track(chrome.process);}
            catch {NativeMethods.TerminateProcess(chrome.process,80);throw;} // Launch is still suspended.
            NativeMethods.SetProp(handle,"SATLOOT.Native.BrowserPid",new IntPtr(chrome.pid));
            if(NativeMethods.ResumeThread(chrome.thread)==0xffffffff)throw new Win32Exception(Marshal.GetLastWin32Error());
            DateTime guardDeadline=DateTime.UtcNow.AddSeconds(5);int attempts=0;
            while(!guard&&DateTime.UtcNow<guardDeadline){attempts++;guard=NativeMethods.InstallWindowGuard(chrome.tid,chrome.pid);if(!guard){Application.DoEvents();System.Threading.Thread.Sleep(20);}}
            if(!guard)throw new Win32Exception((int)NativeMethods.WindowGuardError(),"Thread-specific window guard failed");
            if(uncontrolled) {
                // Wait until Chrome's main message loop/single-instance server
                // can accept an ordinary URL request before spawning a client.
                using(var process=Process.GetProcessById((int)chrome.pid)) {
                    if(!process.WaitForInputIdle(10000))throw new TimeoutException("Manual Chrome startup is not ready");
                }
            }
            bridge.GuardReady=true;
            bool closeRequested=false;uint closeSentTo=0;
            if(uncontrolled) {
                bridge.OpenUrl=delegate(string url,bool restore) {
                    if(NativeMethods.WaitForSingleObject(chrome.process,0)==0)throw new InvalidOperationException("Manual Chrome has exited");
                    if(!String.IsNullOrEmpty(url)) {
                        Uri target;if(url.Length>4096||!Uri.TryCreate(url,UriKind.Absolute,out target)||!String.IsNullOrEmpty(target.UserInfo)
                            ||!(target.Scheme=="https"||target.Scheme=="http"||url=="chrome://newtab/"||url.StartsWith("chrome://extensions/")))
                            throw new InvalidOperationException("Unsupported manual browser address");
                    }
                    // Chrome's ordinary single-instance command opens a native tab.
                    // The original guarded browser owns it; no CDP or page script.
                    var openArgs=new StringBuilder(NativeMethods.Quote(dataArg));
                    if(restore)openArgs.Append(" --restore-last-session");
                    if(!String.IsNullOrEmpty(url))openArgs.Append(' ').Append(NativeMethods.Quote(url));
                    var info=new ProcessStartInfo(exe,openArgs.ToString()){UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,WorkingDirectory=Path.GetDirectoryName(exe)};
                    using(var forwarded=Process.Start(info)){}
                    return new{ok=true,accepted=true};
                };
                bridge.CloseBrowser=delegate {closeRequested=true;WindowLayout.RequestClose(handle,chrome.pid);if(WindowLayout.HasMain(handle))closeSentTo=chrome.pid;};
            }
            var guardedThreads=new HashSet<uint>();guardedThreads.Add(chrome.tid);
            DateTime deadline=DateTime.UtcNow.AddSeconds(120),nextStatus=DateTime.MinValue,nextProbe=DateTime.MinValue,exitObserved=DateTime.MinValue;
            int restartCount=0;
            while(true) {
                bool exited=NativeMethods.WaitForSingleObject(chrome.process,20)==0;
                DateTime now=DateTime.UtcNow;
                if(relaunch!=null&&(exited||now>=nextProbe)) {
                    nextProbe=now.AddMilliseconds(45);
                    NativeMethods.ProcessInfo next;
                    if(relaunch.TryFind(chrome.pid,out next)) {
                        // Keep the authenticated layout channel, but hide the
                        // old surface while the successor gains a guarded HWND.
                        bridge.BeginRelaunch();
                        NativeMethods.RemoveProp(handle,"SATLOOT.Native.Primary");
                        NativeMethods.RemoveProp(handle,"SATLOOT.Native.ActivationOwner");
                        NativeMethods.RemoveProp(handle,"SATLOOT.Native.ActivationWindow");
                        NativeMethods.RemoveProp(handle,"SATLOOT.Native.ActivationTick");
                        NativeMethods.CloseHandle(chrome.process);
                        if(chrome.thread!=IntPtr.Zero)NativeMethods.CloseHandle(chrome.thread);
                        chrome=next;
                        NativeMethods.SetProp(handle,"SATLOOT.Native.BrowserPid",new IntPtr(chrome.pid));
                        NativeMethods.SetProp(handle,"SATLOOT.Native.Rebinding",new IntPtr(1));
                        guardedThreads.Clear();
                        if(NativeMethods.InstallWindowGuard(chrome.tid,chrome.pid))guardedThreads.Add(chrome.tid);
                        WindowLayout.RebindExistingWindows(chrome.pid);
                        bridge.GuardReady=guardedThreads.Count>0||WindowLayout.HasMain(handle);
                        restartCount++;exited=false;exitObserved=DateTime.MinValue;nextStatus=DateTime.MinValue;
                    }
                }
                if(exited) {
                    if(relaunch==null)break;
                    if(exitObserved==DateTime.MinValue)exitObserved=now;
                    if(now-exitObserved>=TimeSpan.FromMilliseconds(500))break;
                    Application.DoEvents();bridge.Drain();System.Threading.Thread.Sleep(20);continue;
                }
                Application.DoEvents();bridge.Drain();
                if(closeRequested&&closeSentTo!=chrome.pid&&WindowLayout.HasMain(handle)){WindowLayout.RequestClose(handle,chrome.pid);closeSentTo=chrome.pid;}
                // A transient popup/cloak failure is a recoverable display
                // failure. Keep the pipe and ordinary close path responsive.
                try {WindowLayout.Sync(handle,chrome.pid);}catch(Exception error){bridge.FailVisibility(error);}
                if(DateTime.UtcNow<nextStatus)continue;nextStatus=DateTime.UtcNow.AddMilliseconds(120);
                var inventory=WindowInventory.Read(handle,chrome.pid,chrome.tid,guardedThreads);
                if(inventory.failure!=null)throw new InvalidOperationException(inventory.failure);
                if(WindowLayout.HasMain(handle))NativeMethods.RemoveProp(handle,"SATLOOT.Native.Rebinding");
                if(guardedThreads.Count>0)bridge.GuardReady=true;
                if(qa)File.WriteAllText(Path.Combine(folder,"native-host-status.json"),Json.Serialize(new{desktop,chromePid=chrome.pid,hostPid=Process.GetCurrentProcess().Id,container=handle.ToInt64(),guardReady=bridge.GuardReady,guardAttempts=attempts,guardedThreads,restartCount,parentHidden=!NativeMethods.IsWindowVisible(handle),visibilityError=WindowLayout.LastError,fallbackHidden=WindowLayout.FallbackCount,foreground=NativeMethods.GetForegroundWindow().ToInt64(),outsideVisible=inventory.outsideVisible,windows=inventory.windows,at=DateTime.UtcNow.ToString("o")}),new UTF8Encoding(false));
                if(inventory.outsideVisible>0)bridge.FailVisibility(new InvalidOperationException("Chrome window escaped its container"));
                if(qa&&DateTime.UtcNow>deadline)throw new TimeoutException("QA host deadline");
            }
            uint result;NativeMethods.GetExitCodeProcess(chrome.process,out result);return (int)result;
        }catch(Exception error){
            Console.Error.WriteLine("SATLOOT_NATIVE_FAILED: "+error.Message);
            if(parent!=null)WindowLayout.Hide(parent.Handle);
            // Formal profiles are never force-killed. Ordinary WM_CLOSE keeps
            // the process guarded while Chrome and extensions finish saving.
            if(chrome.process!=IntPtr.Zero){
                if(qa){NativeMethods.TerminateProcess(chrome.process,80);NativeMethods.WaitForSingleObject(chrome.process,10000);}
                else{WindowLayout.RequestClose(parent==null?IntPtr.Zero:parent.Handle,chrome.pid);while(NativeMethods.WaitForSingleObject(chrome.process,100)!=0){Application.DoEvents();try{if(bridge!=null)bridge.Drain();}catch{}if(parent!=null)WindowLayout.Hide(parent.Handle);}}
            }
            return 80;
        }finally{if(bridge!=null)bridge.Dispose();if(guard)NativeMethods.RemoveWindowGuard();if(chrome.thread!=IntPtr.Zero)NativeMethods.CloseHandle(chrome.thread);if(chrome.process!=IntPtr.Zero)NativeMethods.CloseHandle(chrome.process);if(relaunch!=null)relaunch.Dispose();if(parent!=null)parent.Dispose();}
    }
}
