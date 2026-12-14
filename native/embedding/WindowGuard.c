// Local, thread-specific window guard for the Chrome process created by our
// host. Chrome keeps its original top-level HWND and activation semantics.
// The host docks that window for both viewing and automation. No global hooks,
// keyboard forwarding, synthetic activation or desktop input is used.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dwmapi.h>
#include <stdlib.h>
#include <wchar.h>
#include "WindowDocking.h"
#ifndef WM_POINTERDOWN
#define WM_POINTERDOWN 0x0246
#endif

static HINSTANCE module;
typedef struct {DWORD thread;HANDLE object;HHOOK cbt,call,get;} GuardEntry;
static GuardEntry installed[128];
static unsigned installed_count;
static DWORD guard_error, guard_stage;
static HWND parent;
static DWORD parent_pid;
static DWORD thread_state = TLS_OUT_OF_INDEXES;
static const wchar_t marker[] = L"SATLOOT.Native.Container";
static const wchar_t managed[] = L"SATLOOT.Native.Managed";
static const wchar_t cloaked[] = L"SATLOOT.Native.Cloaked";

static BOOL config(void) {
    wchar_t value[64]; DWORD pid = 0;
    if (!parent) {
        if (!GetEnvironmentVariableW(L"SATLOOT_NATIVE_PARENT", value, 64)) return FALSE;
        parent = (HWND)(ULONG_PTR)_wcstoui64(value, NULL, 10);
        if (!GetEnvironmentVariableW(L"SATLOOT_NATIVE_PARENT_PID", value, 64)) return FALSE;
        parent_pid = wcstoul(value, NULL, 10);
    }
    return IsWindow(parent) && GetPropW(parent, marker) == (HANDLE)1 &&
        GetWindowThreadProcessId(parent, &pid) && pid == parent_pid;
}

static BOOL belongs(HWND hwnd) {
    DWORD pid = 0; GetWindowThreadProcessId(hwnd, &pid);
    return pid == GetCurrentProcessId();
}

static BOOL browser_class(HWND hwnd) {
    wchar_t cls[128]; GetClassNameW(hwnd, cls, 128);
    return wcsncmp(cls, L"Chrome_WidgetWin_", 17) == 0 || wcscmp(cls, L"#32770") == 0;
}

static BOOL is_auxiliary(HWND hwnd) {
    wchar_t cls[128];GetClassNameW(hwnd,cls,128);
    return !wcscmp(cls,L"UAC_InputIndicatorOverlayWnd") || !wcscmp(cls,L"UAC Input Indicator");
}

static BOOL manual_visible(void) {
    HWND root=GetAncestor(parent,GA_ROOT);
    return GetPropW(parent,L"SATLOOT.Native.Visible") && IsWindowVisible(parent) &&
        !IsIconic(root) && !GetPropW(parent,L"SATLOOT.Native.Busy");
}

static void note_input(void) {
    if(!manual_visible()||!GetPropW(parent,L"SATLOOT.Native.Shared"))return;
    ULONG_PTR sequence=(ULONG_PTR)GetPropW(parent,L"SATLOOT.Native.InputSequence");
    SetPropW(parent,L"SATLOOT.Native.InputSequence",(HANDLE)(sequence+1));
    SetPropW(parent,L"SATLOOT.Native.InputTick",(HANDLE)(ULONG_PTR)GetTickCount64());
}

static BOOL input_message(UINT message) {
    return message==WM_KEYDOWN||message==WM_SYSKEYDOWN||message==WM_LBUTTONDOWN||message==WM_LBUTTONUP||
        message==WM_RBUTTONDOWN||message==WM_MBUTTONDOWN||message==WM_XBUTTONDOWN||
        message==WM_MOUSEWHEEL||message==WM_MOUSEHWHEEL||message==WM_POINTERDOWN||
        message==WM_NCLBUTTONDOWN||message==WM_NCRBUTTONDOWN;
}

static LRESULT CALLBACK queued_message(int code, WPARAM wp, LPARAM lp) {
    if(code>=0&&wp==PM_REMOVE&&config()) {
        MSG *message=(MSG*)lp;
        if(message->hwnd&&belongs(message->hwnd)&&(input_message(message->message)||
            (message->message==WM_MOUSEMOVE&&(message->wParam&(MK_LBUTTON|MK_RBUTTON|MK_MBUTTON|MK_XBUTTON1|MK_XBUTTON2)))))note_input();
    }
    return CallNextHookEx(NULL,code,wp,lp);
}

static void cloak_window(HWND hwnd, BOOL hide) {
    // Internal/transition WidgetWin_0 HWNDs may have no DWM surface yet. They
    // cannot be displayed while invisible; their show notification is checked
    // again below before accepting a visible native root.
    if(!IsWindowVisible(hwnd)&&!GetPropW(hwnd,L"SATLOOT.Native.Main"))return;
    BOOL applied=GetPropW(hwnd,cloaked)!=NULL;
    DWORD actual=0;
    if(hide==applied && SUCCEEDED(DwmGetWindowAttribute(hwnd,DWMWA_CLOAKED,&actual,sizeof(actual))) &&
        ((actual&DWM_CLOAKED_APP)!=0)==hide)return;
    HRESULT result=DwmSetWindowAttribute(hwnd,DWMWA_CLOAK,&hide,sizeof(hide));
    if(SUCCEEDED(result)) {
        if(hide)SetPropW(hwnd,cloaked,(HANDLE)1);else RemovePropW(hwnd,cloaked);
        RemovePropW(hwnd,L"SATLOOT.Native.VisibilityError");
    } else SetPropW(hwnd,L"SATLOOT.Native.VisibilityError",(HANDLE)(LONG_PTR)result);
}

static void control_auxiliary_visibility(HWND hwnd) {
    if(!is_auxiliary(hwnd))return;
    HWND foreground=GetForegroundWindow();DWORD foreground_pid=0;
    GetWindowThreadProcessId(foreground,&foreground_pid);
    cloak_window(hwnd,!manual_visible() || (foreground!=GetAncestor(parent,GA_ROOT)&&foreground_pid!=GetCurrentProcessId()));
}

static void dock(HWND hwnd) {
    if(thread_state==TLS_OUT_OF_INDEXES || TlsGetValue(thread_state) || !belongs(hwnd) || !browser_class(hwnd))return;
    // Chrome's genuine children (renderer/accessibility HWNDs) remain its own.
    if((GetWindowLongPtrW(hwnd,GWL_STYLE)&WS_CHILD)||GetParent(hwnd)==HWND_MESSAGE) {
        RemovePropW(hwnd,managed);return;
    }
    if(!TlsSetValue(thread_state,(LPVOID)1))return;
    SetPropW(hwnd,managed,(HANDLE)1);
    HWND root=GetAncestor(parent,GA_ROOT);
    wchar_t window_class[128];GetClassNameW(hwnd,window_class,128);
    // Also classify a window that was created before the successor's hook
    // could receive HCBT_CREATEWND. Only the selected browser PID can claim it.
    if(GetPropW(parent,L"SATLOOT.Native.Rebinding") && !GetPropW(parent,L"SATLOOT.Native.Primary") &&
        (DWORD)(ULONG_PTR)GetPropW(parent,L"SATLOOT.Native.BrowserPid")==GetCurrentProcessId() &&
        !wcscmp(window_class,L"Chrome_WidgetWin_1") &&
        IsDockableBrowserSurface((DWORD)GetWindowLongPtrW(hwnd,GWL_STYLE),(DWORD)GetWindowLongPtrW(hwnd,GWL_EXSTYLE))) {
        if(ActivationOwner(parent)) {
            SetPropW(hwnd,L"SATLOOT.Native.Main",(HANDLE)1);
            SetPropW(parent,L"SATLOOT.Native.Primary",hwnd);
        }
    }
    if(!GetPropW(hwnd,L"SATLOOT.Native.Main") && !wcscmp(window_class,L"Chrome_WidgetWin_1") &&
        IsDockableBrowserSurface((DWORD)GetWindowLongPtrW(hwnd,GWL_STYLE),(DWORD)GetWindowLongPtrW(hwnd,GWL_EXSTYLE)))SetPropW(hwnd,L"SATLOOT.Native.Surface",(HANDLE)1);
    if(GetPropW(hwnd,L"SATLOOT.Native.Main")||GetPropW(hwnd,L"SATLOOT.Native.Surface")) {
        if(!AttachDockedWindow(hwnd,parent,parent_pid)) {
            SetPropW(hwnd,L"SATLOOT.Native.DockingError",(HANDLE)1);
            cloak_window(hwnd,TRUE);TlsSetValue(thread_state,NULL);return;
        }
        // GWLP_HWNDPARENT changes the owner of a top-level window. SetParent
        // and WS_CHILD would skip Chromium's WM_ACTIVATE processing.
        HWND owner=ActivationOwner(parent);
        if(!owner){cloak_window(hwnd,TRUE);TlsSetValue(thread_state,NULL);return;}
        if(GetPropW(hwnd,L"SATLOOT.Native.Main")&&GetWindow(hwnd,GW_OWNER)!=owner)SetWindowLongPtrW(hwnd,GWLP_HWNDPARENT,(LONG_PTR)owner);
        else if(!GetWindow(hwnd,GW_OWNER))SetWindowLongPtrW(hwnd,GWLP_HWNDPARENT,(LONG_PTR)GetPropW(parent,L"SATLOOT.Native.Primary"));
        LONG_PTR style=GetWindowLongPtrW(hwnd,GWL_EXSTYLE),next=style&~(WS_EX_APPWINDOW|WS_EX_TOPMOST);
        if(next!=style)SetWindowLongPtrW(hwnd,GWL_EXSTYLE,next);
    } else if(!GetWindow(hwnd,GW_OWNER)) {
        HWND primary=(HWND)GetPropW(parent,L"SATLOOT.Native.Primary");
        // Some Chrome roots are created before its first browser window or
        // clear an owner during their initialization. Complete only that
        // missing link; never flatten Chrome's existing native popup chain.
        if(primary&&primary!=hwnd)SetWindowLongPtrW(hwnd,GWLP_HWNDPARENT,(LONG_PTR)primary);
    }
    cloak_window(hwnd,!manual_visible());
    TlsSetValue(thread_state,NULL);
}

static LRESULT CALLBACK cbt(int code, WPARAM wp, LPARAM lp) {
    if (code < 0) return CallNextHookEx(NULL, code, wp, lp);
    HWND hwnd = (HWND)wp;
    if (!config()) return (code == HCBT_CREATEWND || code == HCBT_ACTIVATE || code == HCBT_SETFOCUS) ? 1 : CallNextHookEx(NULL, code, wp, lp);
    if (code == HCBT_CREATEWND && belongs(hwnd)) {
        CBT_CREATEWNDW *info = (CBT_CREATEWNDW*)lp;
        CREATESTRUCTW *cs = info->lpcs;
        if (!(cs->style & WS_CHILD) && cs->hwndParent != HWND_MESSAGE && browser_class(hwnd)) {
            // Keep Chrome top-level, including its normal focus and IME path.
            // Browser and framed login windows stay inside this environment.
            // Compact menus/bubbles keep Chrome's original dimensions/owner.
            wchar_t cls[128];GetClassNameW(hwnd,cls,128);
            if(!GetPropW(parent,L"SATLOOT.Native.Primary") &&
                (DWORD)(ULONG_PTR)GetPropW(parent,L"SATLOOT.Native.BrowserPid")==GetCurrentProcessId() &&
                wcscmp(cls,L"Chrome_WidgetWin_1")==0 && IsDockableBrowserSurface(cs->style,cs->dwExStyle)) {
                RECT area;GetWindowRect(parent,&area);
                cs->hwndParent=ActivationOwner(parent);
                if(!cs->hwndParent)return 1;
                cs->dwExStyle &= ~(WS_EX_APPWINDOW | WS_EX_TOPMOST);
                cs->x=area.left;cs->y=area.top;cs->cx=area.right-area.left;cs->cy=area.bottom-area.top;
                SetPropW(hwnd,L"SATLOOT.Native.Main",(HANDLE)1);
                SetPropW(parent,L"SATLOOT.Native.Primary",hwnd);
            } else {
                if(!wcscmp(cls,L"Chrome_WidgetWin_1")&&IsDockableBrowserSurface(cs->style,cs->dwExStyle)) {
                    RECT area;GetWindowRect(parent,&area);
                    cs->x=area.left;cs->y=area.top;cs->cx=area.right-area.left;cs->cy=area.bottom-area.top;
                    cs->dwExStyle &= ~(WS_EX_APPWINDOW|WS_EX_TOPMOST);
                    SetPropW(hwnd,L"SATLOOT.Native.Surface",(HANDLE)1);
                }
                // An unowned secondary Chrome root belongs to this environment,
                // while an existing native popup owner must never be replaced.
                if(!cs->hwndParent)cs->hwndParent=(HWND)GetPropW(parent,L"SATLOOT.Native.Primary");
            }
            SetPropW(hwnd, managed, (HANDLE)1);
        }
    }
    if(code==HCBT_MOVESIZE && (GetPropW(hwnd,L"SATLOOT.Native.Main")||GetPropW(hwnd,L"SATLOOT.Native.Surface"))) {
        // The SATLOOT layout owns the dock rectangle. Reject only unsolicited
        // moves/resizes of the main browser, not its keyboard/mouse events.
        RECT expected;GetWindowRect(parent,&expected);RECT *next=(RECT*)lp;
        if(next->left!=expected.left||next->top!=expected.top||next->right!=expected.right||next->bottom!=expected.bottom)return 1;
    }
    if (code == HCBT_ACTIVATE || code == HCBT_SETFOCUS) {
        // Clearing focus is part of Chrome's normal omnibox/tab/menu lifecycle.
        // SetFocus changes a thread's focus; it is not SetForegroundWindow.
        if (code == HCBT_SETFOCUS && !hwnd) return CallNextHookEx(NULL,code,wp,lp);
        HWND root = GetAncestor(parent, GA_ROOT);
        if (!manual_visible()) return 1;
        // Visible AI pages cannot pull focus out of another application. A real
        // mouse activation first records intent; normal Chrome menus/IME retain
        // their own focus while this environment is already foreground.
        HWND foreground=GetForegroundWindow();DWORD foreground_pid=0;
        GetWindowThreadProcessId(foreground,&foreground_pid);
        if(foreground!=root&&foreground_pid!=GetCurrentProcessId()) {
            // Apply to manual and automated windows alike. A recent keystroke
            // is not permission for a delayed popup to activate another app.
            // Only this window's immediate native mouse activation can enter.
            ULONGLONG tick=(ULONGLONG)(ULONG_PTR)GetPropW(parent,L"SATLOOT.Native.ActivationTick");
            HWND intent=(HWND)GetPropW(parent,L"SATLOOT.Native.ActivationWindow");
            if(code!=HCBT_ACTIVATE||!tick||GetTickCount64()-tick>200||intent!=GetAncestor(hwnd,GA_ROOT))return 1;
            RemovePropW(parent,L"SATLOOT.Native.ActivationTick");
            RemovePropW(parent,L"SATLOOT.Native.ActivationWindow");
        }
        HWND target=GetAncestor(hwnd,GA_ROOT);
        if (hwnd!=root && hwnd!=parent && !(belongs(target)&&GetPropW(target,managed)) && !IsChild(parent,hwnd))return 1;
    }
    if (code == HCBT_DESTROYWND) {RemovePropW(hwnd,managed);if(GetPropW(parent,L"SATLOOT.Native.Primary")==hwnd)RemovePropW(parent,L"SATLOOT.Native.Primary");}
    return CallNextHookEx(NULL, code, wp, lp);
}

static LRESULT CALLBACK call(int code, WPARAM wp, LPARAM lp) {
    if (code >= 0 && config()) {
        CWPSTRUCT *message = (CWPSTRUCT*)lp;
        HWND hwnd = message->hwnd;
        if(message->message==WM_MOUSEACTIVATE&&belongs(hwnd)) {
            if(manual_visible()) {
                SetPropW(parent,L"SATLOOT.Native.ActivationWindow",GetAncestor(hwnd,GA_ROOT));
                SetPropW(parent,L"SATLOOT.Native.ActivationTick",(HANDLE)(ULONG_PTR)GetTickCount64());
            }
            note_input();
        }
        if(belongs(hwnd))control_auxiliary_visibility(hwnd);
        if ((message->message==WM_CREATE || message->message==WM_WINDOWPOSCHANGING ||message->message==WM_WINDOWPOSCHANGED ||
             message->message==WM_NULL) && belongs(hwnd) && browser_class(hwnd)) {
            // Cloak before first display until the manual area is ready. Never
            // rewrite CWPSTRUCT, forward keys, or fake WM_ACTIVATE/WM_SETFOCUS.
            dock(hwnd);
        }
    }
    return CallNextHookEx(NULL, code, wp, lp);
}

static void prune_guards(void) {
    for(unsigned i=0;i<installed_count;) {
        if(WaitForSingleObject(installed[i].object,0)==WAIT_OBJECT_0) {
            UnhookWindowsHookEx(installed[i].get);UnhookWindowsHookEx(installed[i].call);UnhookWindowsHookEx(installed[i].cbt);
            CloseHandle(installed[i].object);installed[i]=installed[--installed_count];
        } else i++;
    }
}

__declspec(dllexport) BOOL IsThreadGuarded(DWORD thread) {
    prune_guards();
    for(unsigned i=0;i<installed_count;i++)if(installed[i].thread==thread)return TRUE;
    return FALSE;
}

__declspec(dllexport) BOOL InstallWindowGuard(DWORD thread,DWORD expected_pid) {
    // A zero thread would affect unrelated applications and is never accepted.
    if(!thread||!expected_pid){guard_error=ERROR_INVALID_PARAMETER;return FALSE;}
    prune_guards();
    for(unsigned i=0;i<installed_count;i++)if(installed[i].thread==thread)return TRUE;
    if(installed_count>=128){guard_error=ERROR_TOO_MANY_TCBS;return FALSE;}
    HANDLE object=OpenThread(SYNCHRONIZE|THREAD_QUERY_LIMITED_INFORMATION,FALSE,thread);
    if(!object){guard_error=GetLastError();return FALSE;}
    if(GetProcessIdOfThread(object)!=expected_pid){CloseHandle(object);guard_error=ERROR_ACCESS_DENIED;return FALSE;}
    guard_error=0;guard_stage=1;
    HHOOK cbt_hook = SetWindowsHookExW(WH_CBT, cbt, module, thread);
    if (!cbt_hook) {guard_error=GetLastError();CloseHandle(object);return FALSE;}
    guard_stage=2;
    HHOOK call_hook = SetWindowsHookExW(WH_CALLWNDPROC, call, module, thread);
    if (!call_hook) {guard_error=GetLastError();UnhookWindowsHookEx(cbt_hook);CloseHandle(object);SetLastError(guard_error);return FALSE;}
    HHOOK get_hook=SetWindowsHookExW(WH_GETMESSAGE,queued_message,module,thread);
    if(!get_hook){guard_error=GetLastError();UnhookWindowsHookEx(call_hook);UnhookWindowsHookEx(cbt_hook);CloseHandle(object);SetLastError(guard_error);return FALSE;}
    guard_stage=0;
    installed[installed_count++]=(GuardEntry){thread,object,cbt_hook,call_hook,get_hook};
    return TRUE;
}
__declspec(dllexport) DWORD WindowGuardError(void){return guard_error;}
__declspec(dllexport) DWORD WindowGuardStage(void){return guard_stage;}

__declspec(dllexport) void RemoveWindowGuard(void) {
    for(unsigned i=0;i<installed_count;i++){UnhookWindowsHookEx(installed[i].get);UnhookWindowsHookEx(installed[i].call);UnhookWindowsHookEx(installed[i].cbt);CloseHandle(installed[i].object);}
    installed_count=0;
}

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved) {
    if (reason == DLL_PROCESS_ATTACH) {
        module=instance;thread_state=TlsAlloc();
        if(thread_state==TLS_OUT_OF_INDEXES)return FALSE;
        DisableThreadLibraryCalls(instance);
    } else if(reason==DLL_PROCESS_DETACH&&thread_state!=TLS_OUT_OF_INDEXES)TlsFree(thread_state);
    return TRUE;
}
