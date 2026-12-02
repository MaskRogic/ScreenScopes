# Regression check: the actual CMD entry must show an existing hidden prototype window.
param([Parameter(Mandatory=$true)][uint32]$PrototypeProcessId)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class ScopesLaunchCheck {
    public class Entry { public long handle;public uint pid;public bool visible;public string title; }
    delegate bool Callback(IntPtr handle,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback,IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle,out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr handle,StringBuilder text,int count);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle,int command);
    public static Entry[] ForProcess(uint processId) {
        var result=new List<Entry>();
        EnumWindows(delegate(IntPtr handle,IntPtr data){
            uint pid;GetWindowThreadProcessId(handle,out pid);
            if(pid==processId){var text=new StringBuilder(512);GetWindowText(handle,text,512);result.Add(new Entry{handle=handle.ToInt64(),pid=pid,visible=IsWindowVisible(handle),title=text.ToString()});}
            return true;
        },IntPtr.Zero);return result.ToArray();
    }
}
'@
$mainWindow = [ScopesLaunchCheck]::ForProcess($PrototypeProcessId) | Where-Object { $_.title -match '^\u5c4f\u5e55\u793a\u6ce2\u5668' } | Select-Object -First 1
if (-not $mainWindow) { throw 'No scopes window in the specified prototype process.' }
[ScopesLaunchCheck]::ShowWindow([IntPtr]$mainWindow.handle,0) | Out-Null
if (([ScopesLaunchCheck]::ForProcess($PrototypeProcessId) | Where-Object handle -eq $mainWindow.handle).visible) { throw 'Could not hide the window for reproduction.' }
Push-Location (Split-Path -Parent $PSScriptRoot)
try { & cmd.exe /d /c RunPrototype.cmd; if ($LASTEXITCODE -ne 0) { throw 'CMD launcher failed.' } }
finally { Pop-Location }
$watch = [Diagnostics.Stopwatch]::StartNew()
do {
    $after = [ScopesLaunchCheck]::ForProcess($PrototypeProcessId) | Where-Object handle -eq $mainWindow.handle
    if ($after.visible) { break }
    Start-Sleep -Milliseconds 100
} while ($watch.ElapsedMilliseconds -lt 5000)
if (-not $after.visible) { throw 'Launch failure: CMD did not show the hidden scopes window.' }
[pscustomobject]@{process=$PrototypeProcessId;hiddenBeforeLaunch=$true;visibleAfterLaunch=$after.visible;title=$after.title} | ConvertTo-Json
