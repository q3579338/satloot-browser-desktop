using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// Authenticated local layout channel. No page contents, credentials, desktop
// input or arbitrary window handles are accepted by this channel.
internal sealed class NativeHostBridge : IDisposable {
    internal sealed class Message {
        public string id,token,action,url;
        public double x,y,width,height;
        public bool visible,restore;
    }
    sealed class Pending {internal Message message;internal object result;internal DateTime deadline=DateTime.UtcNow.AddSeconds(4);internal ManualResetEvent done=new ManualResetEvent(false);}
    readonly IntPtr container,parent;
    readonly uint parentPid;
    readonly string token,name;
    readonly ConcurrentQueue<Pending> queue=new ConcurrentQueue<Pending>();
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    volatile bool closed;
    NamedPipeServerStream server;
    bool visible;
    bool recoveryRequired;
    string layoutError;
    int lastX,lastY,lastWidth,lastHeight;
    internal bool GuardReady;
    internal Func<string,bool,object> OpenUrl;
    internal Action CloseBrowser;
    internal bool Manual {get{return parent!=IntPtr.Zero;}}
    internal void BeginRelaunch() {
        GuardReady=false;visible=false;recoveryRequired=false;layoutError=null;
        WindowLayout.SetVisibleIntent(container,false);
        NativeMethods.SetProp(container,"SATLOOT.Native.Busy",new IntPtr(1));
        NativeMethods.ShowWindow(container,0);
    }
    internal void FailVisibility(Exception error) {
        visible=false;recoveryRequired=true;layoutError="原生窗口显示未完成，请重新连接显示。";
        WindowLayout.RecordFailure(error);WindowLayout.Hide(container);
    }
    internal NativeHostBridge(IntPtr container) {
        this.container=container;
        string handle=Environment.GetEnvironmentVariable("SATLOOT_NATIVE_UI_PARENT");
        if(String.IsNullOrEmpty(handle))return;
        if(Environment.GetEnvironmentVariable("SATLOOT_NATIVE_MANUAL")!="1")throw new InvalidOperationException("Native UI is manual-only");
        parent=new IntPtr(Int64.Parse(handle));parentPid=UInt32.Parse(Environment.GetEnvironmentVariable("SATLOOT_NATIVE_UI_PID"));
        uint actual;uint thread=NativeMethods.GetWindowThreadProcessId(parent,out actual);
        if(thread==0||actual!=parentPid||NativeMethods.DesktopName(thread)!=NativeMethods.DesktopName())throw new InvalidOperationException("Native parent identity/desktop mismatch");
        string process=Process.GetProcessById((int)parentPid).ProcessName;
        if(process!="electron"&&process!="SATLOOT Browser")throw new InvalidOperationException("Native parent is not SATLOOT");
        name=Environment.GetEnvironmentVariable("SATLOOT_NATIVE_PIPE");token=Environment.GetEnvironmentVariable("SATLOOT_NATIVE_TOKEN");
        if(name==null||!System.Text.RegularExpressions.Regex.IsMatch(name,@"^satloot-native-[a-f0-9]{32}$")||token==null||token.Length!=64)throw new InvalidOperationException("Native local channel configuration missing");
        long style=NativeMethods.GetWindowLongPtr(container,-16).ToInt64();
        NativeMethods.SetWindowLongPtr(container,-16,new IntPtr((style&~0x80cf0000L)|0x46000000L));
        NativeMethods.SetParent(container,parent);
        if(NativeMethods.GetParent(container)!=parent)throw new InvalidOperationException("Native container attachment failed");
        var worker=new Thread(Serve){IsBackground=true,Name="SATLOOT native layout"};worker.Start();
    }
    static bool Equal(string a,string b) {
        if(a==null||b==null||a.Length!=b.Length)return false;
        int diff=0;for(int i=0;i<a.Length;i++)diff|=a[i]^b[i];return diff==0;
    }
    void Serve() {
        // Keep the pipe object alive between requests. Disposing and recreating
        // it per response exposed a short ENOENT gap to the next layout call.
        while(!closed)try {
            var security=new PipeSecurity();security.SetAccessRuleProtection(true,false);
            security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
            using(var pipe=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,4096,4096,security)) {
                server=pipe;
                while(!closed) {
                    try {
                        pipe.WaitForConnection();if(closed)return;
                        using(var reader=new StreamReader(pipe,new UTF8Encoding(false),false,1024,true))
                        using(var writer=new StreamWriter(pipe,new UTF8Encoding(false),1024,true){AutoFlush=true}) {
                            // Keep the connection through the response and next
                            // request. Disconnecting after WriteLine can race a
                            // client read/reconnect and produce EPIPE.
                            while(!closed) {
                                var line=new StringBuilder();int c;
                                while((c=reader.Read())>=0&&c!=10){if(line.Length>=8192)throw new InvalidDataException("Native request too large");line.Append((char)c);}
                                if(c<0)break;
                                Message request=json.Deserialize<Message>(line.ToString());
                                if(request==null||!Equal(request.token,token))throw new UnauthorizedAccessException();
                                var pending=new Pending{message=request};queue.Enqueue(pending);
                                if(!pending.done.WaitOne(5000))throw new TimeoutException("Native UI did not respond");
                                writer.WriteLine(json.Serialize(new{id=request.id,result=pending.result}));
                                pending.done.Dispose();
                            }
                        }
                    } catch {if(closed)return;}
                    finally {if(pipe.IsConnected)pipe.Disconnect();}
                }
            }
        }catch{if(!closed)Thread.Sleep(20);}finally{server=null;}
    }
    internal void Drain() {
        if(!Manual)return;
        uint pid;if(NativeMethods.GetWindowThreadProcessId(parent,out pid)==0||pid!=parentPid)throw new InvalidOperationException("SATLOOT parent closed");
        Pending request;
        while(queue.TryDequeue(out request)) {
            try {if(DateTime.UtcNow>request.deadline)throw new TimeoutException("Expired native command");request.result=Apply(request.message);}catch(Exception e){request.result=new{ok=false,error=e.Message};}
            finally{request.done.Set();}
        }
    }
    object Apply(Message m) {
        if(m.action=="status")return new{ok=true,visible,recoveryRequired,layoutError,guardReady=GuardReady,browserWindowReady=WindowLayout.HasMain(container),modalOpen=WindowLayout.HasModal(container),visibilityError=WindowLayout.LastError,fallbackHidden=WindowLayout.FallbackCount,container=container.ToInt64(),parent=parent.ToInt64(),mainWindow=WindowLayout.Main(container).ToInt64(),activationOwner=WindowLayout.ActivationOwner(container).ToInt64(),taskbarTarget=NativeMethods.GetLastActivePopup(parent).ToInt64(),sharedView=NativeMethods.GetProp(container,"SATLOOT.Native.Shared")!=IntPtr.Zero,activitySequence=NativeMethods.GetProp(container,"SATLOOT.Native.InputSequence").ToInt64(),activityAgeMs=NativeMethods.GetProp(container,"SATLOOT.Native.InputTick")==IntPtr.Zero?-1L:(long)(NativeMethods.GetTickCount64()-(ulong)NativeMethods.GetProp(container,"SATLOOT.Native.InputTick").ToInt64())};
        if(m.action=="open") {
            if(!GuardReady||OpenUrl==null)throw new InvalidOperationException("Manual browser is not ready");
            return OpenUrl(m.url,m.restore);
        }
        if(m.action=="close") {
            if(CloseBrowser==null)throw new InvalidOperationException("Manual browser close is unavailable");
            visible=false;recoveryRequired=false;layoutError=null;WindowLayout.Hide(container);CloseBrowser();return new{ok=true,closing=true};
        }
        // Losing Electron focus can mean focus moved into docked Chrome.
        // Do not hide a visible manual browser on that signal.
        if(m.action=="inactive")return new{ok=true,visible};
        if(m.action!="layout"&&m.action!="hide")throw new InvalidOperationException("Unsupported native command");
        if(m.action=="hide"||!m.visible) {visible=false;recoveryRequired=false;layoutError=null;WindowLayout.Hide(container);return new{ok=true,visible,visibilityError=WindowLayout.LastError,fallbackHidden=WindowLayout.FallbackCount};}
        foreach(double number in new[]{m.x,m.y,m.width,m.height})if(Double.IsNaN(number)||Double.IsInfinity(number)||number<0||number>20000)throw new InvalidOperationException("Invalid native bounds");
        NativeMethods.Rect client;if(!NativeMethods.GetClientRect(parent,out client))throw new InvalidOperationException("Native parent bounds unavailable");
        double scale=NativeMethods.GetDpiForWindow(parent)/96.0;
        int x=(int)Math.Round(m.x*scale),y=(int)Math.Round(m.y*scale),w=(int)Math.Round(m.width*scale),h=(int)Math.Round(m.height*scale);
        w=Math.Min(w,client.right-x);h=Math.Min(h,client.bottom-y);
        if(w<100||h<100)throw new InvalidOperationException("Native area too small");
        // A visible empty child HWND would cover the manager's recovery text.
        // Keep the surface hidden until Chrome has an actual main window.
        if(!WindowLayout.HasMain(container)){visible=false;WindowLayout.Hide(container);return new{ok=true,visible,browserWindowReady=false};}
        // Focus/scroll notifications often repeat identical bounds. Do not
        // cloak a focused browser just because the renderer reports them.
        if(visible&&WindowLayout.ManualVisible(container)&&x==lastX&&y==lastY&&w==lastWidth&&h==lastHeight)
            return new{ok=true,visible,browserWindowReady=true,bounds=new{x,y,width=w,height=h},scale};
        uint browserPid;NativeMethods.GetWindowThreadProcessId(WindowLayout.Main(container),out browserPid);
        try {
            // Geometry updates are not visibility transitions. Keeping the
            // current environment visible avoids DWM cloak flashes and keeps
            // the native focus/selection intact while the workspace resizes.
            bool showing=!visible||!WindowLayout.ManualVisible(container);
            if(!NativeMethods.SetWindowPos(container,IntPtr.Zero,x,y,w,h,0x0014|0x0040))throw new InvalidOperationException("Native layout failed");
            if(showing)WindowLayout.Sync(container,browserPid);
            NativeMethods.RemoveProp(container,"SATLOOT.Native.Busy");
            WindowLayout.SetVisibleIntent(container,true);
            WindowLayout.RestoreFallback(container);
            WindowLayout.Sync(container,browserPid);
        } catch(Exception error) {
            // Hidden intent stays latched until a later explicit show request.
            // The regular reconciliation loop must never resurrect this window.
            FailVisibility(error);
            throw;
        }
        lastX=x;lastY=y;lastWidth=w;lastHeight=h;
        recoveryRequired=false;layoutError=null;WindowLayout.LastError=null;
        visible=true;return new{ok=true,visible,browserWindowReady=WindowLayout.HasMain(container),bounds=new{x,y,width=w,height=h},scale};
    }
    public void Dispose(){closed=true;if(server!=null)server.Dispose();WindowLayout.Hide(container);}
}
