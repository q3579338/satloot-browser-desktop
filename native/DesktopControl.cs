using System;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Only the trusted manager's explicit human-entry action can activate this
// desktop. Ordinary launch, status and QA preparation never call SwitchDesktop.
// The original browser process and all its windows stay on their own desktop.
internal sealed class DesktopControl : IDisposable {
    internal sealed class Message { public string id,token,action; public long expiresAt; }
    sealed class Pending { internal Message request;internal object result;internal readonly ManualResetEvent done=new ManualResetEvent(false); }
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr OpenDesktop(string name,uint flags,bool inherit,uint access);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SwitchDesktop(IntPtr desktop);
    [DllImport("user32.dll",SetLastError=true)] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder text,int length,out int needed);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd,int id);
    readonly string desktopName,originalName,name,token,label;
    readonly ConcurrentQueue<Pending> pending=new ConcurrentQueue<Pending>();
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    readonly object sync=new object();
    NamedPipeServerStream server;ReturnBar bar;Thread barThread;ManualResetEvent barReady=new ManualResetEvent(false);Exception barError;
    volatile bool closed,active;long generation;string since,lastError;int switches;
    internal bool Active {get{return active;}}
    internal DesktopControl(string desktop,string original,string profileLabel) {
        desktopName=desktop;originalName=original;label=String.IsNullOrEmpty(profileLabel)?"SATLOOT":profileLabel;
        name=Environment.GetEnvironmentVariable("SATLOOT_DESKTOP_PIPE");token=Environment.GetEnvironmentVariable("SATLOOT_DESKTOP_TOKEN");
        if(String.IsNullOrEmpty(name)&&String.IsNullOrEmpty(token))return;
        if(name==null||!System.Text.RegularExpressions.Regex.IsMatch(name,@"^satloot-desktop-[a-f0-9]{32}$")||token==null||!System.Text.RegularExpressions.Regex.IsMatch(token,@"^[a-f0-9]{64}$"))throw new InvalidOperationException("Invalid human desktop channel");
        new Thread(Serve){IsBackground=true,Name="SATLOOT local desktop channel"}.Start();
    }
    static long Milliseconds(){return (long)(DateTime.UtcNow-new DateTime(1970,1,1)).TotalMilliseconds;}
    static bool Equal(string a,string b){if(a==null||b==null||a.Length!=b.Length)return false;int n=0;for(int i=0;i<a.Length;i++)n|=a[i]^b[i];return n==0;}
    static string InputName(){var h=OpenInputDesktop(0,false,0x41);if(h==IntPtr.Zero)return null;try{var b=new StringBuilder(512);int needed;return GetUserObjectInformation(h,2,b,b.Capacity*2,out needed)?b.ToString():null;}finally{CloseDesktop(h);}}
    internal object Status(){lock(sync)return new{ok=true,available=name!=null,active,generation,since,lastError,returnBarReady=bar!=null&&!bar.IsDisposed,switches};}
    internal void Drain(){Pending p;while(pending.TryDequeue(out p)){try{
        if(p.request.expiresAt<=Milliseconds()||p.request.expiresAt>Milliseconds()+15000)throw new InvalidOperationException("Expired desktop action");
        if(p.request.action=="status")p.result=Status();
        else if(p.request.action=="prepare"){PrepareBar();p.result=Status();}
        else if(p.request.action=="enter"){Enter();p.result=Status();}
        else if(p.request.action=="leave"){Leave();p.result=Status();}
        else throw new InvalidOperationException("Unsupported desktop action");
    }catch(Exception e){p.result=new{ok=false,error=e.Message};}finally{p.done.Set();}}
        // A human may return using Windows' own facilities. Do not continue AI
        // while a lock/UAC desktop is active or its identity is unavailable.
        if(active&&InputName()==originalName){active=false;generation++;}
    }
    void PrepareBar(){
        if(bar!=null&&!bar.IsDisposed)return;
        barReady.Reset();barError=null;
        barThread=new Thread(delegate(){IntPtr h=IntPtr.Zero;try{
            h=OpenDesktop(desktopName,0,false,0x000F01FF);if(h==IntPtr.Zero||!SetThreadDesktop(h))throw new Win32Exception(Marshal.GetLastWin32Error());
            bar=new ReturnBar(label,delegate(){try{Leave();}catch(Exception e){bar.ShowError(e.Message);}});
            bar.Shown+=delegate{barReady.Set();};Application.Run(bar);
        }catch(Exception e){barError=e;barReady.Set();}finally{if(h!=IntPtr.Zero)CloseDesktop(h);}}){IsBackground=true,Name="SATLOOT private native return bar"};
        // STA initialization can create an OLE helper HWND before this thread
        // reaches SetThreadDesktop (ERROR_BUSY). This button-only return bar
        // uses no OLE, clipboard, dialogs or drag/drop; connect a clean MTA
        // thread to its desktop before constructing any Windows Forms object.
        barThread.SetApartmentState(ApartmentState.MTA);barThread.Start();
        if(!barReady.WaitOne(4000)||barError!=null||bar==null||bar.IsDisposed)throw new InvalidOperationException("Native return bar is not ready: "+(barError==null?"UI preparation timeout":barError.GetType().Name+": "+barError.Message),barError);
    }
    void Enter(){lock(sync){
        if(active)return;
        if(InputName()!=originalName)throw new InvalidOperationException("Return to the SATLOOT desktop before entering this environment");
        PrepareBar();var h=OpenDesktop(desktopName,0,false,0x0101);if(h==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
        try{if(!SwitchDesktop(h))throw new Win32Exception(Marshal.GetLastWin32Error());active=true;switches++;generation++;since=DateTime.UtcNow.ToString("o");lastError=null;}finally{CloseDesktop(h);}
    }}
    void Leave(){lock(sync){
        if(!active)return;
        string current=InputName();if(current!=desktopName&&current!=originalName)throw new InvalidOperationException("Windows is locked or a secure desktop is active; unlock Windows before returning");
        if(current==desktopName){var h=OpenDesktop(originalName,0,false,0x0101);if(h==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());try{if(!SwitchDesktop(h))throw new Win32Exception(Marshal.GetLastWin32Error());switches++;}finally{CloseDesktop(h);}}
        active=false;generation++;lastError=null;
    }}
    void Serve(){while(!closed)try{
        var security=new PipeSecurity();security.SetAccessRuleProtection(true,false);security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
        using(var pipe=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,4096,4096,security)){
            server=pipe;while(!closed){pipe.WaitForConnection();if(closed)return;
                using(var reader=new StreamReader(pipe,new UTF8Encoding(false),false,1024,true))using(var writer=new StreamWriter(pipe,new UTF8Encoding(false),1024,true){AutoFlush=true}){
                    while(!closed){var line=new StringBuilder();int c;while((c=reader.Read())>=0&&c!=10){if(line.Length>2048)throw new InvalidDataException("Desktop message too large");line.Append((char)c);}if(c<0)break;
                        Message m=json.Deserialize<Message>(line.ToString());if(m==null||!Equal(m.token,token))throw new UnauthorizedAccessException();
                        var item=new Pending{request=m};pending.Enqueue(item);if(!item.done.WaitOne(6000))throw new TimeoutException("Desktop response deadline");writer.WriteLine(json.Serialize(new{id=m.id,result=item.result}));}
                }if(pipe.IsConnected)pipe.Disconnect();
            }
        }
    }catch{if(!closed)Thread.Sleep(30);}}
    public void Dispose(){
        // If Windows locks during a human session, keep its original browser
        // and return bar alive until returning is possible. Never destroy the
        // only return route underneath an active/secure input desktop.
        while(active){try{Leave();}catch{Thread.Sleep(150);}}
        closed=true;if(server!=null)server.Dispose();if(bar!=null&&!bar.IsDisposed)try{bar.BeginInvoke(new Action(()=>bar.Close()));}catch{}if(barThread!=null)barThread.Join(1200);barReady.Dispose();
    }
    sealed class ReturnBar:Form {
        readonly Label message;readonly Action leave;
        internal ReturnBar(string label,Action onLeave){leave=onLeave;Text="SATLOOT 原生接手";Width=540;Height=88;TopMost=true;ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;FormBorderStyle=FormBorderStyle.FixedToolWindow;BackColor=Color.FromArgb(246,244,251);AutoScaleMode=AutoScaleMode.Dpi;
            var area=Screen.PrimaryScreen.WorkingArea;Location=new Point(Math.Max(area.Left,area.Right-Width-16),Math.Max(area.Top,area.Bottom-Height-16));
            message=new Label{Text=label+" · 原生手动操作，AI 已暂停",AutoSize=false,Left=12,Top=9,Width=500,Height=20};Controls.Add(message);
            var button=new Button{Text="处理好了，返回 SATLOOT 继续 AI  (Ctrl+Alt+F12)",Left=12,Top=33,Width=500,Height=29};button.Click+=delegate{leave();};Controls.Add(button);
        }
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override void OnHandleCreated(EventArgs e){base.OnHandleCreated(e);RegisterHotKey(Handle,19,0x0003,0x7b);}
        protected override void WndProc(ref System.Windows.Forms.Message m){if(m.Msg==0x0312&&m.WParam.ToInt32()==19){leave();return;}base.WndProc(ref m);}
        protected override void OnFormClosing(FormClosingEventArgs e){try{leave();}catch(Exception error){ShowError(error.Message);e.Cancel=true;}base.OnFormClosing(e);}
        protected override void OnHandleDestroyed(EventArgs e){UnregisterHotKey(Handle,19);base.OnHandleDestroyed(e);}
        internal void ShowError(string text){message.Text=text;}
    }
}
