using System;
using System.Text;
using System.IO;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Threading;
using System.Text.RegularExpressions;

// Select only an explicitly configured extension directory in the private
// Chrome job's folder picker. No foreground APIs, keyboard or mouse input.
class ExtensionFolder {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct STARTUP{public int cb;public string reserved,desktop,title;public int x,y,xSize,ySize,xChars,yChars,fill,flags;public short show,reservedSize;public IntPtr reservedPtr,stdin,stdout,stderr;}
 [StructLayout(LayoutKind.Sequential)]struct PROC{public IntPtr process,thread;public uint pid,tid;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr p,IntPtr t,bool inherit,uint flags,IntPtr env,string cwd,ref STARTUP si,out PROC pi);
 [DllImport("kernel32.dll")]static extern IntPtr GetStdHandle(int id);
 [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll")]static extern bool GetExitCodeProcess(IntPtr h,out uint code);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
 delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr OpenDesktop(string n,uint f,bool i,uint a);
 [DllImport("user32.dll")]static extern bool CloseDesktop(IntPtr h);
 [DllImport("user32.dll")]static extern IntPtr OpenInputDesktop(uint f,bool i,uint a);
 [DllImport("user32.dll")]static extern IntPtr GetThreadDesktop(uint t);
 [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool GetUserObjectInformation(IntPtr h,int n,StringBuilder b,int size,out int needed);
 [DllImport("user32.dll")]static extern bool EnumDesktopWindows(IntPtr d,EnumProc e,IntPtr p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 class Status{public bool ok;public string desktop;public int chromePid,hostPid;public uint[] processIds;public int inputDesktopWindowCount,defaultDesktopWindowCount;public DateTime at;}
 static JavaScriptSerializer Json=new JavaScriptSerializer();
 static string statusPath,chromePath,hostPath,desktop;
 static HashSet<uint> allowed=new HashSet<uint>();
 static bool Same(string a,string b){return String.Equals(Path.GetFullPath(a),Path.GetFullPath(b),StringComparison.OrdinalIgnoreCase);}
 static string Name(IntPtr h){var b=new StringBuilder(256);int n;if(h==IntPtr.Zero||!GetUserObjectInformation(h,2,b,512,out n))throw new Exception("Desktop metadata unavailable");return b.ToString();}
 static string Class(IntPtr h){var b=new StringBuilder(256);GetClassName(h,b,256);return b.ToString();}
 static bool ProcessMatches(int pid,string exe){try{using(var p=Process.GetProcessById(pid))return Same(p.MainModule.FileName,exe);}catch{return false;}}
 static Status Refresh(){
  Status s=Json.Deserialize<Status>(File.ReadAllText(statusPath));
  if(!s.ok||!Regex.IsMatch(s.desktop??"","^SATLOOT-[a-f0-9]{32}$")||DateTime.UtcNow-s.at.ToUniversalTime()>TimeSpan.FromSeconds(5)||s.inputDesktopWindowCount!=0||s.defaultDesktopWindowCount!=0||!ProcessMatches(s.hostPid,hostPath)||!ProcessMatches(s.chromePid,chromePath))throw new Exception("Private Chrome status unavailable");
  if(desktop!=null&&desktop!=s.desktop)throw new Exception("Private Chrome instance changed");
  desktop=s.desktop;allowed=new HashSet<uint>(s.processIds??new uint[0]);if(!allowed.Contains((uint)s.chromePid))throw new Exception("Private Chrome job mismatch");return s;
 }
 static bool OwnChrome(uint pid){return allowed.Contains(pid)&&ProcessMatches((int)pid,chromePath);}
 static void Verify(IntPtr h){Refresh();uint pid;uint thread=GetWindowThreadProcessId(h,out pid);if(!OwnChrome(pid)||Class(h)!="#32770"||Name(GetThreadDesktop(thread))!=desktop)throw new Exception("Private folder dialog identity mismatch");using(var input=new DesktopHandle(OpenInputDesktop(0,false,0x41))){if(Name(input.Handle)==desktop)throw new Exception("Private desktop became interactive");}}
 sealed class DesktopHandle:IDisposable{public IntPtr Handle;public DesktopHandle(IntPtr h){Handle=h;}public void Dispose(){if(Handle!=IntPtr.Zero)CloseDesktop(Handle);}}
 static string Quote(string s){if(s.Contains("\"")||s.EndsWith("\\"))throw new Exception("Invalid path argument");return "\""+s+"\"";}
 [STAThread]static int Main(string[] args){try{
  Console.OutputEncoding=new UTF8Encoding(false);
  if(args.Length!=2&&args.Length!=3)throw new Exception("Expected profile and extension directory");
  string profile=Path.GetFullPath(args[0]),directory=Path.GetFullPath(args[1]);
  string folder=Directory.GetParent(Directory.GetParent(profile).FullName).FullName;
  if(!Same(profile,Path.Combine(folder,"browser","chromium"))||!Same(Directory.GetParent(directory).FullName,Path.Combine(folder,"extensions"))||!Regex.IsMatch(Path.GetFileName(directory),"^[a-f0-9-]{36}$")||!File.Exists(Path.Combine(directory,"manifest.json")))throw new Exception("Configured extension directory required");
  for(string p=directory;!Same(p,folder);p=Directory.GetParent(p).FullName)if((File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)throw new Exception("Linked extension directory is not allowed");
  statusPath=Path.Combine(profile,".satloot-desktop-status.json");
  var engine=Environment.GetEnvironmentVariable("SATLOOT_BROWSER_ENGINE")??"google-chrome";
  if(engine!="google-chrome"&&engine!="satloot-chromium"&&engine!="brave")throw new Exception("Unsupported pinned browser engine");
  chromePath=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..","vendor",engine,engine=="brave"?"brave.exe":"chrome.exe"));
  hostPath=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"desktop-host.exe");
  Refresh();
  using(var input=new DesktopHandle(OpenInputDesktop(0,false,0x41)))if(Name(input.Handle)==desktop)throw new Exception("Target must be a private desktop");
  bool worker=args.Length==3&&args[2]=="worker";
  if(!worker){
   string exe=Process.GetCurrentProcess().MainModule.FileName;
   var command=new StringBuilder(Quote(exe)+" "+Quote(profile)+" "+Quote(directory)+" worker");
   var startup=new STARTUP{cb=Marshal.SizeOf(typeof(STARTUP)),desktop="WinSta0\\"+desktop,flags=0x100,stdin=GetStdHandle(-10),stdout=GetStdHandle(-11),stderr=GetStdHandle(-12)};PROC launched;
   if(!CreateProcess(exe,command,IntPtr.Zero,IntPtr.Zero,true,0,IntPtr.Zero,null,ref startup,out launched))throw new Exception("Unable to start private directory selector");
   try{if(WaitForSingleObject(launched.process,14000)!=0)throw new Exception("Private directory selector timed out");uint code;GetExitCodeProcess(launched.process,out code);return (int)code;}finally{CloseHandle(launched.thread);CloseHandle(launched.process);}
  }
  if(Name(GetThreadDesktop(GetCurrentThreadId()))!=desktop)throw new Exception("Directory selector is not on its private desktop");
  using(var target=new DesktopHandle(OpenDesktop(desktop,0,false,0x43))){
   if(target.Handle==IntPtr.Zero)throw new Exception("Private desktop unavailable");
   IntPtr dialog=IntPtr.Zero;DateTime until=DateTime.UtcNow.AddSeconds(10);
   while(DateTime.UtcNow<until&&dialog==IntPtr.Zero){Refresh();var matches=new List<IntPtr>();EnumDesktopWindows(target.Handle,(h,p)=>{uint pid;GetWindowThreadProcessId(h,out pid);if(OwnChrome(pid)&&Class(h)=="#32770")matches.Add(h);return true;},IntPtr.Zero);if(matches.Count>1)throw new Exception("More than one private dialog is open");if(matches.Count==1)dialog=matches[0];else Thread.Sleep(100);}
   if(dialog==IntPtr.Zero)throw new Exception("Private folder dialog not found");Verify(dialog);
   var root=AutomationElement.FromHandle(dialog);AutomationElement edit=null,button=null;
   foreach(AutomationElement element in root.FindAll(TreeScope.Descendants,Condition.TrueCondition)){
    var c=element.Current;object pattern;
    if(c.ControlType==ControlType.Edit&&c.AutomationId=="1152"&&element.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)&&!((ValuePattern)pattern).Current.IsReadOnly)edit=element;
    if(c.ControlType==ControlType.Button&&c.AutomationId=="1"&&element.TryGetCurrentPattern(InvokePattern.Pattern,out pattern))button=element;
   }
   if(edit==null||button==null)throw new Exception("Expected folder picker controls unavailable");
   Verify(dialog);((ValuePattern)edit.GetCurrentPattern(ValuePattern.Pattern)).SetValue(directory);
   if(((ValuePattern)edit.GetCurrentPattern(ValuePattern.Pattern)).Current.Value!=directory)throw new Exception("Configured directory was not selected");
   Verify(dialog);((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
  }
  Console.WriteLine("{\"selected\":true,\"privateDesktop\":true,\"systemInput\":false}");return 0;
 }catch(Exception e){Console.WriteLine(Json.Serialize(new{error=e.Message,systemInput=false}));return 1;}}
}
