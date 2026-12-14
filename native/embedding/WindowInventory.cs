using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;

// Read-only evidence for our own QA browser. Window styles, desktop ownership,
// and DWM cloaking are separate facts; none alone proves native user interaction.
internal static class WindowInventory {
    internal sealed class Snapshot {
        public readonly List<object> windows=new List<object>();
        public int outsideVisible;
        public int outsideStyledVisible;
        public string failure;
    }
    internal static Snapshot Read(IntPtr container,uint browserPid,uint mainThread,HashSet<uint> guarded) {
        var result=new Snapshot();var seen=new HashSet<IntPtr>();
        NativeMethods.WindowEnum visit=delegate(IntPtr hwnd,IntPtr unused) {
            uint pid;uint tid=NativeMethods.GetWindowThreadProcessId(hwnd,out pid);
            if(pid!=browserPid||!seen.Add(hwnd))return true;
            if(!NativeMethods.IsThreadGuarded(tid)) {
                if(!NativeMethods.InstallWindowGuard(tid,browserPid)) {
                    result.failure="Chrome GUI thread guard failed: "+NativeMethods.WindowGuardError();return false;
                }
                guarded.Add(tid);
            }
            var cls=new StringBuilder(128);NativeMethods.GetClassName(hwnd,cls,128);
            var parent=NativeMethods.GetParent(hwnd);
            bool visible=NativeMethods.IsWindowVisible(hwnd);
            bool managed=NativeMethods.GetProp(hwnd,"SATLOOT.Native.Managed")!=IntPtr.Zero;
            NativeMethods.Rect rect;bool rectOk=NativeMethods.GetWindowRect(hwnd,out rect);
            bool zeroAreaIme=cls.ToString()=="UAC_InputIndicatorOverlayWnd"&&rectOk&&rect.right==rect.left&&rect.bottom==rect.top;
            IntPtr root=NativeMethods.GetAncestor(container,2);
            bool isChild=NativeMethods.IsChild(container,hwnd);
            IntPtr activationOwner=WindowLayout.ActivationOwner(container);
            bool docked=managed&&(WindowLayout.OwnedBy(hwnd,root)||(activationOwner!=IntPtr.Zero&&WindowLayout.OwnedBy(hwnd,activationOwner)));
            bool contained=isChild||docked;
            uint cloak;int cloakResult=NativeMethods.DwmGetWindowAttribute(hwnd,14,out cloak,4);
            bool auxiliary=cls.ToString()=="UAC_InputIndicatorOverlayWnd"||cls.ToString()=="UAC Input Indicator";
            bool appCloaked=(managed||auxiliary)&&NativeMethods.GetProp(hwnd,"SATLOOT.Native.Cloaked")!=IntPtr.Zero&&cloakResult==0&&(cloak&1)!=0;
            // Only our own successful application cloak (bit 1) qualifies;
            // a private desktop/shell cloak (bit 2) never excuses an escape.
            if(visible&&!contained&&!zeroAreaIme){result.outsideStyledVisible++;if(!appCloaked)result.outsideVisible++;}
            result.windows.Add(new {
                hwnd=hwnd.ToInt64(),parent=parent.ToInt64(),owner=NativeMethods.GetWindow(hwnd,4).ToInt64(),tid,mainThread,visible,managed,contained,isChild,docked,zeroAreaIme,main=NativeMethods.GetProp(hwnd,"SATLOOT.Native.Main")!=IntPtr.Zero,
                cls=cls.ToString(),style=NativeMethods.GetWindowLongPtr(hwnd,-16).ToInt64(),
                exStyle=NativeMethods.GetWindowLongPtr(hwnd,-20).ToInt64(),
                rectOk,rect=new{rect.left,rect.top,rect.right,rect.bottom},
                dwmCloakKnown=cloakResult==0,dwmCloak=cloak,cloakResult,appCloaked
            });
            return true;
        };
        if(!NativeMethods.EnumDesktopWindows(NativeMethods.GetThreadDesktop(NativeMethods.GetCurrentThreadId()),visit,IntPtr.Zero)&&result.failure==null)
            result.failure="Cannot verify desktop windows: "+Marshal.GetLastWin32Error();
        NativeMethods.EnumChildWindows(container,visit,IntPtr.Zero);
        guarded.RemoveWhere(tid=>!NativeMethods.IsThreadGuarded(tid));
        return result;
    }
}
