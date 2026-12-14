// SATLOOT's local desktop launcher. Automatic work never switches desktops or
// sends OS input. Explicit human entry uses the authenticated DesktopControl.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Web.Script.Serialization;

internal static class DesktopHost {
    const uint DESKTOP_ACCESS = 0x000F00FF; // Deliberately excludes SWITCHDESKTOP.
    const uint SUSPENDED = 4, NO_WINDOW = 0x08000000;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string Stage="startup";
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int cb; public IntPtr reserved, desktop, title;
        public int x,y,xsize,ysize,xchars,ychars,fill,flags;
        public short show, reservedSize; public IntPtr reservedData, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {public IntPtr process,thread;public uint pid,tid;}
    [StructLayout(LayoutKind.Sequential)] struct Security {public int length;public IntPtr descriptor;public int inherit;}
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public long processTime,jobTime;public uint flags;public UIntPtr minWorking,maxWorking;
        public uint active;public UIntPtr affinity;public uint priority,scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct Io {public ulong rOps,wOps,oOps,rBytes,wBytes,oBytes;}
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public Limits basic; public Io io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob;
    }
    delegate bool WindowEnum(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,ref Security security);
    [DllImport("user32.dll",SetLastError=true)] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr GetThreadDesktop(uint tid);
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder buffer,int length,out int needed);
    [DllImport("user32.dll",SetLastError=true)] static extern bool EnumDesktopWindows(IntPtr desktop,WindowEnum callback,IntPtr state);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern void GetStartupInfo(out Startup startup);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string exe,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out ProcessInfo info);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll",EntryPoint="SetLastError")] static extern void ClearNativeError(uint error);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,ref ExtendedLimits limits,uint size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int info,IntPtr data,uint size,out uint returned);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl,uint revision,out IntPtr descriptor,out uint size);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);

    static string Name(IntPtr handle) {
        if(handle==IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        int needed;var text=new StringBuilder(512);
        if(!GetUserObjectInformation(handle,2,text,text.Capacity*2,out needed)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return text.ToString();
    }
    static string InputDesktop() {
        var h=OpenInputDesktop(0,false,0x41);
        try{return Name(h);}finally{if(h!=IntPtr.Zero)CloseDesktop(h);}
    }
    static string Quote(string value) {
        var result=new StringBuilder("\""); int slashes=0;
        foreach(char c in value) {
            if(c=='\\'){slashes++;continue;}
            if(c=='"'){result.Append('\\',slashes*2+1);result.Append(c);slashes=0;continue;}
            result.Append('\\',slashes);slashes=0;result.Append(c);
        }
        result.Append('\\',slashes*2);return result.Append('"').ToString();
    }
    static IntPtr Job() {
        var job=CreateJobObject(IntPtr.Zero,null);
        if(job==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
        var limits=new ExtendedLimits();limits.basic.flags=0x2000; // KILL_ON_JOB_CLOSE
        if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(limits))){CloseHandle(job);throw new Win32Exception(Marshal.GetLastWin32Error());}
        return job;
    }
    static ProcessInfo Launch(string exe,string[] args,string desktop,IntPtr job,bool pipes) {
        Stage=pipes?"chrome-startup-info":"probe-startup-info";
        Startup startup;
        if(pipes) {
            // Preserve Node/CRT's existing inherited fd table, including the
            // Playwright-owned fd3/fd4 pipe. Never publish a debugging port.
            GetStartupInfo(out startup);
            if(startup.reservedSize==0||startup.reservedData==IntPtr.Zero)throw new InvalidOperationException("Private browser pipe handles are unavailable");
        } else startup=new Startup();
        startup.cb=Marshal.SizeOf(typeof(Startup));
        // GetStartupInfo returns borrowed OS-owned pointers. Keep them opaque;
        // an out-marshalled string would attempt to free memory we do not own.
        var desktopPointer=Marshal.StringToHGlobalUni("WinSta0\\"+desktop);startup.desktop=desktopPointer;
        startup.flags|=0x81;startup.show=1; // Normal window on private desktop, no busy cursor.
        var command=new StringBuilder(Quote(exe));foreach(var arg in args)command.Append(' ').Append(Quote(arg));
        ProcessInfo info;
        Stage=pipes?"chrome-create-process":"probe-create-process";
        try{if(!CreateProcess(exe,command,IntPtr.Zero,IntPtr.Zero,pipes,SUSPENDED|NO_WINDOW,IntPtr.Zero,Path.GetDirectoryName(exe),ref startup,out info))throw new Win32Exception(Marshal.GetLastWin32Error());}
        finally{Marshal.FreeHGlobal(desktopPointer);}
        try {
            Stage=pipes?"chrome-assign-job":"probe-assign-job";
            if(!AssignProcessToJobObject(job,info.process))throw new Win32Exception(Marshal.GetLastWin32Error());
            Stage=pipes?"chrome-resume":"probe-resume";
            if(ResumeThread(info.thread)==0xFFFFFFFF)throw new Win32Exception(Marshal.GetLastWin32Error());
            return info;
        }catch{TerminateProcess(info.process,71);CloseHandle(info.thread);CloseHandle(info.process);throw;}
    }
    static void Probe(string desktop,IntPtr job) {
        var info=Launch(Process.GetCurrentProcess().MainModule.FileName,new[]{"--desktop-probe",desktop},desktop,job,false);
        try {
            uint code;
            if(WaitForSingleObject(info.process,8000)!=0||!GetExitCodeProcess(info.process,out code)||code!=0){TerminateProcess(info.process,72);throw new InvalidOperationException("The isolated desktop probe failed");}
        }finally{CloseHandle(info.thread);CloseHandle(info.process);}
    }
    static HashSet<uint> ProcessIds(IntPtr job) {
        var data=Marshal.AllocHGlobal(65536);
        try {
            uint returned;if(!QueryInformationJobObject(job,3,data,65536,out returned))throw new Win32Exception(Marshal.GetLastWin32Error());
            int count=Marshal.ReadInt32(data,4);if(count<0||count>4096)throw new InvalidOperationException("Invalid process inventory");
            var ids=new HashSet<uint>();for(int i=0;i<count;i++)ids.Add((uint)Marshal.ReadIntPtr(data,8+i*IntPtr.Size).ToInt64());return ids;
        }finally{Marshal.FreeHGlobal(data);}
    }
    static int WindowsOn(IntPtr desktop,HashSet<uint> ids) {
        int count=0;WindowEnum callback=delegate(IntPtr hwnd,IntPtr unused){uint pid;GetWindowThreadProcessId(hwnd,out pid);if(ids.Contains(pid))count++;return true;};
        // An empty new desktop can return FALSE without setting LastError.
        // Clear stale errors first; genuine access/handle errors still fail.
        ClearNativeError(0);bool enumerated=EnumDesktopWindows(desktop,callback,IntPtr.Zero);int error=Marshal.GetLastWin32Error();
        if(!enumerated&&error!=0)throw new Win32Exception(error);return count;
    }
    static void Status(string file,object value) {
        if(file==null)return;var tmp=file+".tmp";File.WriteAllText(tmp,Json.Serialize(value),new UTF8Encoding(false));
        if(File.Exists(file))File.Replace(tmp,file,null);else File.Move(tmp,file);
    }
    static int Main(string[] args) {
        SetErrorMode(0x0001|0x0002|0x8000);
        if(args.Length==2&&args[0]=="--desktop-probe") {
            try{return Name(GetThreadDesktop(GetCurrentThreadId()))==args[1]&&Name(GetProcessWindowStation())=="WinSta0"&&InputDesktop()!=args[1]?0:73;}catch{return 74;}
        }
        IntPtr desktop=IntPtr.Zero,descriptor=IntPtr.Zero,job=IntPtr.Zero,originalInput=IntPtr.Zero;
        ProcessInfo child=new ProcessInfo();string statusFile=null,desktopName=null;DesktopControl control=null;
        try {
            bool selfTest=args.Length==1&&args[0]=="--self-test";
            if(!selfTest&&Array.Exists(args,a=>a.StartsWith("--headless")||a.StartsWith("--remote-debugging-port")||a=="--no-sandbox"))throw new InvalidOperationException("Unsupported launch flags");
            if(Name(GetProcessWindowStation())!="WinSta0")throw new InvalidOperationException("Interactive Windows session is unavailable");
            originalInput=OpenInputDesktop(0,false,0x41);var inputBefore=Name(originalInput);desktopName="SATLOOT-"+Guid.NewGuid().ToString("N");
            uint size;var sid=WindowsIdentity.GetCurrent().User.Value;
            if(!ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;GA;;;"+sid+")(A;;GA;;;SY)",1,out descriptor,out size))throw new Win32Exception(Marshal.GetLastWin32Error());
            var security=new Security{length=Marshal.SizeOf(typeof(Security)),descriptor=descriptor};
            desktop=CreateDesktop(desktopName,IntPtr.Zero,IntPtr.Zero,0,DESKTOP_ACCESS,ref security);
            if(desktop==IntPtr.Zero||Name(desktop)!=desktopName||inputBefore==desktopName)throw new InvalidOperationException("Independent desktop creation failed");
            job=Job();Probe(desktopName,job);
            if(InputDesktop()!=inputBefore)throw new InvalidOperationException("Input desktop changed during the isolation probe");
            if(selfTest){Stage="selftest-empty-desktop-windows";var emptyCount=WindowsOn(desktop,new HashSet<uint>());Console.WriteLine(Json.Serialize(new{ok=true,probePassed=true,browserLaunched=false,inputDesktopUnchanged=true,desktop=desktopName,desktopAccess=DESKTOP_ACCESS,privateAcl=true,jobCleanup=true,emptyDesktopWindows=emptyCount}));return 0;}
            control=new DesktopControl(desktopName,inputBefore,Environment.GetEnvironmentVariable("SATLOOT_PROFILE_LABEL"));
            // The capability belongs to the Node environment helper and this
            // host only; do not inherit it into Chrome or renderer processes.
            Environment.SetEnvironmentVariable("SATLOOT_DESKTOP_PIPE",null);Environment.SetEnvironmentVariable("SATLOOT_DESKTOP_TOKEN",null);
            var userArg=Array.Find(args,a=>a.StartsWith("--user-data-dir="));
            if(userArg==null||!Array.Exists(args,a=>a=="--remote-debugging-pipe"))throw new InvalidOperationException("Persistent directory and private pipe are required");
            var folder=userArg.Substring("--user-data-dir=".Length);
            if(!Path.IsPathRooted(folder)||!Directory.Exists(folder))throw new InvalidOperationException("Invalid persistent directory");
            statusFile=Path.Combine(folder,".satloot-desktop-status.json");
            var engine=Environment.GetEnvironmentVariable("SATLOOT_BROWSER_ENGINE")??"google-chrome";
            if(engine!="google-chrome"&&engine!="satloot-chromium"&&engine!="brave")throw new InvalidOperationException("Unsupported pinned browser engine");
            var exe=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..","vendor",engine,engine=="brave"?"brave.exe":"chrome.exe"));
            if(!File.Exists(exe))throw new FileNotFoundException("The pinned browser runtime is missing");
            child=Launch(exe,args,desktopName,job,true);
            var started=DateTime.UtcNow;
            while(true) {
                control.Drain();
                Stage="job-process-inventory";var ids=ProcessIds(job);
                Stage="isolated-desktop-windows";int nativeWindows=WindowsOn(desktop,ids);int visibleDesktopWindows=0;
                Stage="input-desktop-open";
                var input=OpenInputDesktop(0,false,0x41);
                string inputName;
                // Lock/UAC can make the secure input desktop unreadable. The
                // original user desktop remains guarded; do not kill saved
                // browser sessions merely because Windows locked the screen.
                if(input==IntPtr.Zero){inputName="unavailable";visibleDesktopWindows=-1;}
                else try{inputName=Name(input);Stage="input-desktop-windows";visibleDesktopWindows=WindowsOn(input,ids);}finally{CloseDesktop(input);}
                Stage="original-desktop-windows";
                var originalDesktopWindows=WindowsOn(originalInput,ids);
                if(inputName==desktopName&&!control.Active||visibleDesktopWindows>0&&inputName!=desktopName||originalDesktopWindows!=0)throw new InvalidOperationException("Browser desktop isolation check failed");
                long workingSet=0;double cpuMs=0;
                foreach(var pid in ids){try{using(var process=Process.GetProcessById((int)pid)){workingSet+=process.WorkingSet64;cpuMs+=process.TotalProcessorTime.TotalMilliseconds;}}catch{}}
                Status(statusFile,new{ok=true,mode="enhanced",engine=engine,headless=false,desktop=desktopName,chromePid=child.pid,hostPid=Process.GetCurrentProcess().Id,processIds=ids,probePassed=true,humanControl=control.Status(),inputDesktopBefore=inputBefore,inputDesktop=inputName,defaultDesktopWindowCount=originalDesktopWindows,inputDesktopWindowCount=visibleDesktopWindows,isolatedWindowCount=nativeWindows,workingSetBytes=workingSet,cpuMs=cpuMs,startedAt=started.ToString("o"),at=DateTime.UtcNow.ToString("o")});
                if(WaitForSingleObject(child.process,500)==0)break;
            }
            uint result;GetExitCodeProcess(child.process,out result);return (int)result;
        } catch(Exception error) {
            Console.Error.WriteLine("SATLOOT_ISOLATION_FAILED ["+Stage+"]: "+error.Message+(error is Win32Exception?" (Win32 "+((Win32Exception)error).NativeErrorCode+")":""));
            try{Status(statusFile,new{ok=false,mode="enhanced",desktop=desktopName,error="Independent background Chrome could not continue",at=DateTime.UtcNow.ToString("o")});}catch{}
            return 70;
        } finally {
            if(control!=null)control.Dispose();
            if(job!=IntPtr.Zero)CloseHandle(job);
            if(child.thread!=IntPtr.Zero)CloseHandle(child.thread);
            if(child.process!=IntPtr.Zero)CloseHandle(child.process);
            if(desktop!=IntPtr.Zero)CloseDesktop(desktop);
            if(originalInput!=IntPtr.Zero)CloseDesktop(originalInput);
            if(descriptor!=IntPtr.Zero)LocalFree(descriptor);
        }
    }
}
