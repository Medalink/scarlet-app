# Prints, as JSON, the app's window on the desktop that e2e/hidden-desktop.ps1 made for it: whether a top-level window
# of the process is shown, and its rectangle in physical pixels.
#
#   pwsh -NoProfile -File e2e/window-state.ps1 -AppPid <pid>
#
# {"shown":true,"rect":[left,top,right,bottom]}, or {"shown":false,"rect":null} when every top-level window of the
# process is hidden.
param([Parameter(Mandatory)][int] $AppPid)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WindowState
{
    delegate bool EnumProc(IntPtr window, IntPtr parameter);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenDesktopW(string name, int flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desktop, EnumProc callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);

    public static string Of(string desktopName, uint pid)
    {
        SetProcessDPIAware();
        IntPtr desktop = OpenDesktopW(desktopName, 0, false, 0x10000000);
        if (desktop == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "the app's desktop did not open");
        RECT best = new RECT();
        long area = 0;
        EnumDesktopWindows(desktop, (window, parameter) =>
        {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            RECT r;
            if (owner == pid && IsWindowVisible(window) && GetWindowRect(window, out r))
            {
                long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
                if (a > area) { area = a; best = r; }
            }
            return true;
        }, IntPtr.Zero);
        CloseDesktop(desktop);
        if (area == 0) return "{\"shown\":false,\"rect\":null}";
        return "{\"shown\":true,\"rect\":[" + best.Left + "," + best.Top + "," + best.Right + "," + best.Bottom + "]}";
    }
}
'@

$launcher = (Get-CimInstance Win32_Process -Filter "ProcessId = $AppPid").ParentProcessId
[WindowState]::Of("scarlet-e2e-$launcher", [uint32] $AppPid)
