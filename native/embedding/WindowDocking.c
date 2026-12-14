// Geometry handling runs on Chrome's own UI thread. Keyboard, activation,
// client input, rendering and native extension popups remain Chrome's own.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
#include "WindowDocking.h"

typedef struct { HWND anchor; DWORD anchor_pid; BOOL updating; } DockState;
static const wchar_t attached[] = L"SATLOOT.Native.Docking";
static const UINT_PTR subclass_id = 0x53415444;

// Chrome stays top-level for native input, but must not be the manager's last
// active popup: Windows taskbar activation must first enter the manager thread.
HWND ActivationOwner(HWND anchor) {
    HWND owner=(HWND)GetPropW(anchor,L"SATLOOT.Native.ActivationOwner");
    DWORD pid=0;if(owner&&IsWindow(owner)&&GetWindowThreadProcessId(owner,&pid)&&pid==GetCurrentProcessId()&&
        GetPropW(owner,L"SATLOOT.Native.OwnerAnchor")==anchor)return owner;
    const wchar_t *name=L"SATLOOT.Native.ActivationOwner";
    WNDCLASSEXW wc={0};wc.cbSize=sizeof(wc);wc.lpfnWndProc=DefWindowProcW;wc.hInstance=GetModuleHandleW(NULL);wc.lpszClassName=name;
    if(!RegisterClassExW(&wc)&&GetLastError()!=ERROR_CLASS_ALREADY_EXISTS)return NULL;
    owner=CreateWindowExW(WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE,name,L"",WS_POPUP,0,0,0,0,NULL,NULL,wc.hInstance,NULL);
    if(!owner)return NULL;
    if(!SetPropW(owner,L"SATLOOT.Native.OwnerAnchor",anchor)||!SetPropW(anchor,L"SATLOOT.Native.ActivationOwner",owner)){
        DestroyWindow(owner);return NULL;
    }
    return owner;
}

static BOOL valid(DockState *state) {
    DWORD pid=0;
    return state && IsWindow(state->anchor) && GetPropW(state->anchor,L"SATLOOT.Native.Container")== (HANDLE)1 &&
        GetWindowThreadProcessId(state->anchor,&pid) && pid==state->anchor_pid;
}

static void maintain_owner(HWND hwnd,DockState *state) {
    if(state->updating || !valid(state))return;
    state->updating=TRUE;
    HWND root=ActivationOwner(state->anchor);
    if(!root){state->updating=FALSE;return;}
    if(GetPropW(hwnd,L"SATLOOT.Native.Main")&&GetWindow(hwnd,GW_OWNER)!=root)SetWindowLongPtrW(hwnd,GWLP_HWNDPARENT,(LONG_PTR)root);
    else if(!GetWindow(hwnd,GW_OWNER))SetWindowLongPtrW(hwnd,GWLP_HWNDPARENT,(LONG_PTR)GetPropW(state->anchor,L"SATLOOT.Native.Primary"));
    LONG_PTR style=GetWindowLongPtrW(hwnd,GWL_EXSTYLE),next=style&~(WS_EX_APPWINDOW|WS_EX_TOPMOST);
    if(next!=style)SetWindowLongPtrW(hwnd,GWL_EXSTYLE,next);
    state->updating=FALSE;
}

static BOOL drag_hit(LRESULT hit) {
    return hit==HTCAPTION || (hit>=HTLEFT && hit<=HTBOTTOMRIGHT);
}

static LRESULT CALLBACK dock_proc(HWND hwnd,UINT message,WPARAM wp,LPARAM lp,UINT_PTR id,DWORD_PTR reference) {
    DockState *state=(DockState*)reference;
    if(message==WM_NCDESTROY) {
        RemoveWindowSubclass(hwnd,dock_proc,id);
        RemovePropW(hwnd,attached);
        LRESULT result=DefSubclassProc(hwnd,message,wp,lp);
        HeapFree(GetProcessHeap(),0,state);
        return result;
    }
    if(!valid(state))return DefSubclassProc(hwnd,message,wp,lp);
    if(message==WM_NCHITTEST) {
        LRESULT hit=DefSubclassProc(hwnd,message,wp,lp);
        return drag_hit(hit)?HTCLIENT:hit;
    }
    if((message==WM_NCLBUTTONDOWN || message==WM_NCLBUTTONDBLCLK) && drag_hit((LRESULT)wp))return 0;
    if(message==WM_SYSCOMMAND) {
        UINT command=(UINT)wp&0xfff0;
        if(command==SC_MOVE || command==SC_SIZE)return 0;
        // The manual browser belongs to the SATLOOT workspace. Window controls
        // therefore minimize/maximize that workspace, not a detached Chrome.
        if(command==SC_MINIMIZE || command==SC_MAXIMIZE || command==SC_RESTORE) {
            PostMessageW(GetAncestor(state->anchor,GA_ROOT),message,wp,lp);
            return 0;
        }
    }
    if(message==WM_WINDOWPOSCHANGING && lp) {
        // Let Chrome perform its normal sizing work first. Then constrain the
        // documented mutable WINDOWPOS before Windows applies any displacement.
        // WH_CBT alone does not intercept all SetWindowPos-based moves.
        LRESULT result=DefSubclassProc(hwnd,message,wp,lp);
        RECT area,current;
        if(valid(state) && !IsIconic(GetAncestor(state->anchor,GA_ROOT)) &&
            GetWindowRect(state->anchor,&area) && area.right>area.left && area.bottom>area.top) {
            WINDOWPOS *next=(WINDOWPOS*)lp;
            next->x=area.left;next->y=area.top;next->cx=area.right-area.left;next->cy=area.bottom-area.top;
            if(GetWindowRect(hwnd,&current)) {
                if(current.left==area.left && current.top==area.top)next->flags|=SWP_NOMOVE;
                else next->flags&=~SWP_NOMOVE;
                if(current.right-current.left==next->cx && current.bottom-current.top==next->cy)next->flags|=SWP_NOSIZE;
                else next->flags&=~SWP_NOSIZE;
            }
        }
        maintain_owner(hwnd,state);
        return result;
    }
    LRESULT result=DefSubclassProc(hwnd,message,wp,lp);
    if(message==WM_WINDOWPOSCHANGED || message==WM_SHOWWINDOW || message==WM_NULL)maintain_owner(hwnd,state);
    return result;
}

BOOL AttachDockedWindow(HWND hwnd,HWND anchor,DWORD anchor_pid) {
    DWORD pid=0;
    if(GetWindowThreadProcessId(hwnd,&pid)!=GetCurrentThreadId() || pid!=GetCurrentProcessId())return FALSE;
    if(GetPropW(hwnd,attached))return TRUE;
    DockState *state=(DockState*)HeapAlloc(GetProcessHeap(),HEAP_ZERO_MEMORY,sizeof(DockState));
    if(!state)return FALSE;
    state->anchor=anchor;state->anchor_pid=anchor_pid;
    if(!valid(state) || !SetWindowSubclass(hwnd,dock_proc,subclass_id,(DWORD_PTR)state)) {
        HeapFree(GetProcessHeap(),0,state);return FALSE;
    }
    SetPropW(hwnd,attached,(HANDLE)1);
    maintain_owner(hwnd,state);
    return TRUE;
}
