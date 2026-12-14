#ifndef SATLOOT_WINDOW_DOCKING_H
#define SATLOOT_WINDOW_DOCKING_H
#include <windows.h>
// WS_CAPTION is a mask (WS_BORDER | WS_DLGFRAME), not a single flag.
// A border or a tool/menu resize frame does not make a Chrome bubble a
// browser surface. Native bubbles must keep Chrome's own bounds and owner.
static BOOL IsDockableBrowserSurface(DWORD style, DWORD ex_style) {
    if ((style & WS_CHILD) || (ex_style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE))) return FALSE;
    return (style & WS_CAPTION) == WS_CAPTION || (style & WS_THICKFRAME) != 0;
}
BOOL AttachDockedWindow(HWND window, HWND anchor, DWORD anchor_pid);
HWND ActivationOwner(HWND anchor);
#endif
