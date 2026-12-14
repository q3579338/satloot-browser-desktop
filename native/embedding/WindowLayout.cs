using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

// Chrome keeps its top-level HWND. This module handles display geometry and
// visibility only, never keyboard forwarding or synthetic focus/activation.
internal static class WindowLayout {
    const string VisibleIntent="SATLOOT.Native.Visible",FallbackHidden="SATLOOT.Native.FallbackHidden";
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd,int command);
    internal static string LastError;
    internal static int FallbackCount;
    internal static void RecordFailure(Exception error) {LastError=error.Message;}
    internal static void SetVisibleIntent(IntPtr container,bool visible) {
        if(visible)NativeMethods.SetProp(container,VisibleIntent,new IntPtr(1));
        else NativeMethods.RemoveProp(container,VisibleIntent);
    }
    internal static uint BrowserPid(IntPtr container) {
        uint pid=(uint)NativeMethods.GetProp(container,"SATLOOT.Native.BrowserPid").ToInt64();
        if(pid==0)NativeMethods.GetWindowThreadProcessId(Main(container),out pid);
        return pid;
    }
    internal static IntPtr Main(IntPtr container) {return NativeMethods.GetProp(container,"SATLOOT.Native.Primary");}
    internal static IntPtr ActivationOwner(IntPtr container) {
        IntPtr owner=NativeMethods.GetProp(container,"SATLOOT.Native.ActivationOwner");uint pid;
        if(owner==IntPtr.Zero||NativeMethods.GetWindowThreadProcessId(owner,out pid)==0||pid!=BrowserPid(container)||
            NativeMethods.GetProp(owner,"SATLOOT.Native.OwnerAnchor")!=container||NativeMethods.IsWindowVisible(owner))return IntPtr.Zero;
        long style=NativeMethods.GetWindowLongPtr(owner,-20).ToInt64();
        return (style&0x08000080L)==0x08000080L?owner:IntPtr.Zero;
    }
    internal static bool HasMain(IntPtr container) {
        IntPtr main=Main(container);
        return main!=IntPtr.Zero && NativeMethods.GetProp(main,"SATLOOT.Native.Main")!=IntPtr.Zero
            && (NativeMethods.GetWindowLongPtr(main,-16).ToInt64()&0x40000000L)==0
            && ActivationOwner(container)!=IntPtr.Zero && NativeMethods.GetWindow(main,4)==ActivationOwner(container);
    }
    internal static bool OwnedBy(IntPtr hwnd,IntPtr root) {
        for(int i=0;i<32&&hwnd!=IntPtr.Zero;i++) {if(hwnd==root)return true;hwnd=NativeMethods.GetWindow(hwnd,4);}
        return false;
    }
    internal static bool ManualVisible(IntPtr container) {
        return NativeMethods.IsWindowVisible(container)&&!NativeMethods.IsIconic(NativeMethods.GetAncestor(container,2))
            &&NativeMethods.GetProp(container,VisibleIntent)!=IntPtr.Zero
            &&NativeMethods.GetProp(container,"SATLOOT.Native.Busy")==IntPtr.Zero;
    }
    internal static bool HasModal(IntPtr container) {
        uint browserPid=BrowserPid(container);
        bool found=false;if(browserPid==0)return false;
        Visit(browserPid,delegate(IntPtr hwnd){
            if(NativeMethods.GetProp(hwnd,"SATLOOT.Native.Main")!=IntPtr.Zero||!NativeMethods.IsWindowVisible(hwnd))return;
            var cls=new StringBuilder(128);NativeMethods.GetClassName(hwnd,cls,128);
            if(cls.ToString()=="#32770"||NativeMethods.GetProp(hwnd,"SATLOOT.Native.Surface")!=IntPtr.Zero)found=true;
        });
        return found;
    }
    internal static void Cloak(IntPtr hwnd,bool hidden,bool volatileVisibility=false) {
        // Hidden auxiliary roots do not always have a DWM surface. The Chrome
        // hook rechecks their own show event; they are not a visibility leak.
        if(!NativeMethods.IsWindowVisible(hwnd)&&NativeMethods.GetProp(hwnd,"SATLOOT.Native.Main")==IntPtr.Zero)return;
        bool applied=NativeMethods.GetProp(hwnd,"SATLOOT.Native.Cloaked")!=IntPtr.Zero;
        uint actual;int query=NativeMethods.DwmGetWindowAttribute(hwnd,14,out actual,4);
        if(applied==hidden&&query==0&&((actual&1)!=0)==hidden)return;
        // DWM application cloak belongs to the window's process. Wake its
        // already installed thread-specific hook with WM_NULL; that hook reads
        // the authenticated anchor state and applies cloak inside Chrome.
        // No window input, activation or focus messages are synthesized.
        IntPtr result;bool sent=NativeMethods.SendMessageTimeout(hwnd,0,IntPtr.Zero,IntPtr.Zero,0x22,hidden?150u:1000u,out result)!=IntPtr.Zero;
        uint pid;if(NativeMethods.GetWindowThreadProcessId(hwnd,out pid)==0)return; // Closed during the request.
        uint cloak;int hr=NativeMethods.DwmGetWindowAttribute(hwnd,14,out cloak,4);
        // The input-indicator rule also depends on the current foreground
        // window, which may change during this call. Its Chrome-thread decision
        // is authoritative; don't crash the browser on an ordinary focus race.
        if(!sent||hr!=0||(!volatileVisibility&&((cloak&1)!=0)!=hidden)) {
            var cls=new StringBuilder(128);NativeMethods.GetClassName(hwnd,cls,128);
            long error=NativeMethods.GetProp(hwnd,"SATLOOT.Native.VisibilityError").ToInt64();
            if(!NativeMethods.IsWindowVisible(hwnd)&&NativeMethods.GetProp(hwnd,"SATLOOT.Native.Main")==IntPtr.Zero)return;
            throw new InvalidOperationException("Native visibility failed ("+cls+", HWND "+hwnd.ToInt64()+", HRESULT "+error.ToString("X8")+", query "+hr.ToString("X8")+", style "+NativeMethods.GetWindowLongPtr(hwnd,-16).ToInt64().ToString("X")+", owner "+NativeMethods.GetWindow(hwnd,4).ToInt64()+")");
        }
    }
    internal static void Hide(IntPtr container) {
        // This intent survives a failed cloak and is shared with Chrome's hook.
        // Hide the anchor before any cross-process call can fail or time out.
        SetVisibleIntent(container,false);
        NativeMethods.SetProp(container,"SATLOOT.Native.Busy",new IntPtr(1));
        NativeMethods.ShowWindow(container,0);
        HideWindows(BrowserPid(container));
    }
    static void HideWindows(uint browserPid) {
        if(browserPid==0)return;
        Visit(browserPid,delegate(IntPtr hwnd){
            if(NativeMethods.GetProp(hwnd,FallbackHidden)!=IntPtr.Zero&&!NativeMethods.IsWindowVisible(hwnd))return;
            try {Cloak(hwnd,true);}
            catch(Exception error) {
                RecordFailure(error);
                // A blocked Chrome UI thread must not block all other roots.
                // Queue a hide only for this authenticated browser's own HWND.
                // Remember exactly which windows may be restored on explicit show.
                if(NativeMethods.IsWindowVisible(hwnd)) {
                    if(NativeMethods.GetProp(hwnd,FallbackHidden)==IntPtr.Zero)FallbackCount++;
                    NativeMethods.SetProp(hwnd,FallbackHidden,new IntPtr(1));
                    ShowWindowAsync(hwnd,0);
                }
            }
        },true,true);
    }
    internal static void RestoreFallback(IntPtr container) {
        if(!ManualVisible(container))return;
        Visit(BrowserPid(container),delegate(IntPtr hwnd){
            if(NativeMethods.GetProp(hwnd,FallbackHidden)==IntPtr.Zero)return;
            // SW_SHOWNA preserves placement and never activates the browser.
            if(ShowWindowAsync(hwnd,8))NativeMethods.RemoveProp(hwnd,FallbackHidden);
        },false,true);
    }
    internal static void RebindExistingWindows(uint pid) {
        Visit(pid,delegate(IntPtr hwnd){
            uint actual;uint thread=NativeMethods.GetWindowThreadProcessId(hwnd,out actual);
            if(thread==0||actual!=pid||!NativeMethods.InstallWindowGuard(thread,pid))return;
            // A window may already exist before startup identity is available.
            // Wake its own guarded thread so it assigns native ownership itself.
            IntPtr ignored;
            NativeMethods.SendMessageTimeout(hwnd,0,IntPtr.Zero,IntPtr.Zero,0x22,150,out ignored);
        },false,true);
    }
    static int OwnerDepth(IntPtr hwnd) {
        int depth=0;
        for(;depth<32&&hwnd!=IntPtr.Zero;depth++)hwnd=NativeMethods.GetWindow(hwnd,4);
        return depth;
    }
    internal static void Visit(uint browserPid,Action<IntPtr> action,bool deepestFirst=false,bool includeUnmanaged=false) {
        var windows=new List<IntPtr>();
        NativeMethods.WindowEnum visit=delegate(IntPtr hwnd,IntPtr unused){
            uint pid;NativeMethods.GetWindowThreadProcessId(hwnd,out pid);
            var cls=new StringBuilder(128);if(includeUnmanaged)NativeMethods.GetClassName(hwnd,cls,128);
            bool relevant=NativeMethods.GetProp(hwnd,"SATLOOT.Native.Managed")!=IntPtr.Zero
                ||(includeUnmanaged&&(cls.ToString().StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal)||cls.ToString()=="#32770"
                    ||cls.ToString()=="UAC_InputIndicatorOverlayWnd"||cls.ToString()=="UAC Input Indicator"));
            if(pid==browserPid&&relevant
                &&(NativeMethods.GetWindowLongPtr(hwnd,-16).ToInt64()&0x40000000L)==0
                &&NativeMethods.GetParent(hwnd)!=new IntPtr(-3))windows.Add(hwnd);
            return true;
        };
        NativeMethods.EnumDesktopWindows(NativeMethods.GetThreadDesktop(NativeMethods.GetCurrentThreadId()),visit,IntPtr.Zero);
        // DWM cannot uncloak a popup while its owner is still cloaked. Restore
        // owner-first, and hide popup-first. Z-order enumeration is the reverse
        // of the restore order and must not define lifecycle ordering.
        windows.Sort((a,b)=>OwnerDepth(a).CompareTo(OwnerDepth(b))*(deepestFirst?-1:1));
        foreach(IntPtr hwnd in windows) {
            uint pid;NativeMethods.GetWindowThreadProcessId(hwnd,out pid);
            if(pid==browserPid)action(hwnd);
        }
    }
    internal static void Sync(IntPtr container,uint browserPid) {
        NativeMethods.Rect area;if(!NativeMethods.GetWindowRect(container,out area))return;
        IntPtr root=NativeMethods.GetAncestor(container,2);
        bool hidden=!ManualVisible(container);
        if(hidden){HideWindows(browserPid);return;}
        Visit(browserPid,delegate(IntPtr hwnd){
            var cls=new StringBuilder(128);NativeMethods.GetClassName(hwnd,cls,128);
            if(cls.ToString()=="UAC_InputIndicatorOverlayWnd"||cls.ToString()=="UAC Input Indicator")return;
            if(NativeMethods.GetProp(hwnd,"SATLOOT.Native.Main")!=IntPtr.Zero||NativeMethods.GetProp(hwnd,"SATLOOT.Native.Surface")!=IntPtr.Zero) {
                NativeMethods.Rect rect;if(NativeMethods.GetWindowRect(hwnd,out rect)&&
                    (rect.left!=area.left||rect.top!=area.top||rect.right!=area.right||rect.bottom!=area.bottom)) {
                    if(!NativeMethods.SetWindowPos(hwnd,IntPtr.Zero,area.left,area.top,area.right-area.left,area.bottom-area.top,0x0214))
                        throw new InvalidOperationException("Native Chrome docking failed");
                }
            }
            // Keep native popup ownership. Hide this environment's roots before
            // showing another environment or a SATLOOT modal.
            Cloak(hwnd,hidden);
        },false,true);
        NativeMethods.WindowEnum auxiliary=delegate(IntPtr hwnd,IntPtr unused){
            uint pid;NativeMethods.GetWindowThreadProcessId(hwnd,out pid);if(pid!=browserPid)return true;
            var cls=new StringBuilder(128);NativeMethods.GetClassName(hwnd,cls,128);
            if(cls.ToString()=="UAC_InputIndicatorOverlayWnd"||cls.ToString()=="UAC Input Indicator") {
                uint foregroundPid;NativeMethods.GetWindowThreadProcessId(NativeMethods.GetForegroundWindow(),out foregroundPid);
                Cloak(hwnd,hidden||(NativeMethods.GetForegroundWindow()!=root&&foregroundPid!=browserPid),true);
            }
            return true;
        };
        NativeMethods.EnumDesktopWindows(NativeMethods.GetThreadDesktop(NativeMethods.GetCurrentThreadId()),auxiliary,IntPtr.Zero);
        SyncZOrder(container,browserPid);
    }
    static void SyncZOrder(IntPtr container,uint browserPid) {
        if(!ManualVisible(container)||!HasMain(container))return;
        IntPtr root=NativeMethods.GetAncestor(container,2),main=Main(container);
        if(NativeMethods.GetWindow(root,3)==main)return;
        IntPtr before=NativeMethods.GetWindow(root,3);
        for(int i=0;i<128&&before!=IntPtr.Zero;i++){
            uint pid;NativeMethods.GetWindowThreadProcessId(before,out pid);
            if(pid!=browserPid)break;before=NativeMethods.GetWindow(before,3);
        }
        // An insert-after topmost HWND would promote Chrome. HWND_TOP stays
        // at the normal-window boundary; never use HWND_TOPMOST or activation.
        if(before!=IntPtr.Zero&&(NativeMethods.GetWindowLongPtr(before,-20).ToInt64()&8)!=0)before=IntPtr.Zero;
        Visit(browserPid,delegate(IntPtr hwnd){
            if(!NativeMethods.IsWindowVisible(hwnd)||hwnd==ActivationOwner(container))return;
            // Directly above the manager, below unrelated windows above it.
            if(!NativeMethods.SetWindowPos(hwnd,before,0,0,0,0,0x0213))LastError="Native Z-order synchronization deferred";
        });
    }
    internal static void RequestClose(IntPtr container,uint browserPid) {
        // Native secondary browser/extension roots can outlive the first
        // browser. Request ordinary close on every managed Chrome root, never
        // on unrelated processes and never force-terminate a formal profile.
        Visit(browserPid,delegate(IntPtr hwnd){
            var cls=new StringBuilder(128);NativeMethods.GetClassName(hwnd,cls,128);
            if(cls.ToString()=="Chrome_WidgetWin_1")NativeMethods.PostMessage(hwnd,0x0010,IntPtr.Zero,IntPtr.Zero);
        },false,true);
    }
}
