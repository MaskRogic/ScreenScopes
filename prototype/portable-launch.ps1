param(
    [switch]$NonInteractive
)
$ErrorActionPreference = 'Stop'
$root = $null
$stdoutLog = $null
$stderrLog = $null
function Show-LaunchFailure([string]$Message) {
    if ($NonInteractive -or $env:SCREENSCOPES_NONINTERACTIVE -eq '1') { Write-Host $Message; return }
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        [System.Windows.Forms.MessageBox]::Show($Message, 'Screen Scopes launch failed', 'OK', 'Error') | Out-Null
    } catch { Write-Host $Message }
}
try {
    $root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $logRoot = Join-Path $root '.cache'
    try {
        if (Test-Path -LiteralPath $logRoot -PathType Leaf) { throw 'Portable log path is not a directory.' }
        New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    } catch {
        $fallbackRoot = if ($env:TEMP) { $env:TEMP } else { [IO.Path]::GetTempPath() }
        $logRoot = Join-Path $fallbackRoot 'ScreenScopes'
        New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    }
    $stdoutLog = Join-Path $logRoot ("portable-launch-{0}.stdout.log" -f $PID)
    $stderrLog = Join-Path $logRoot ("portable-launch-{0}.stderr.log" -f $PID)
    $electronCandidates = @(
        (Join-Path $root 'electron.exe'),
        (Join-Path $root 'runtime\electron.exe'),
        (Join-Path $root 'node_modules\electron\dist\electron.exe')
    )
    $electron = $electronCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $electron) { throw 'Electron runtime electron.exe was not found in the portable directory.' }
    $entry = Join-Path $root 'prototype\main.cjs'
    if (-not (Test-Path -LiteralPath $entry)) { throw 'Screen Scopes application entry was not found.' }
    $electronArgs = @('"' + $entry + '"') + $args
    $savedRunAsNode = $env:ELECTRON_RUN_AS_NODE
    $savedNoAttachConsole = $env:ELECTRON_NO_ATTACH_CONSOLE
    try {
        Push-Location $root
        Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        Remove-Item Env:ELECTRON_NO_ATTACH_CONSOLE -ErrorAction SilentlyContinue
        $process = Start-Process -FilePath $electron -ArgumentList $electronArgs -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog
        $exitCode = $process.ExitCode
        if ($null -eq $exitCode) { $exitCode = 1 }
    }
finally {
    if ($null -eq $savedRunAsNode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue } else { $env:ELECTRON_RUN_AS_NODE = $savedRunAsNode }
    if ($null -eq $savedNoAttachConsole) { Remove-Item Env:ELECTRON_NO_ATTACH_CONSOLE -ErrorAction SilentlyContinue } else { $env:ELECTRON_NO_ATTACH_CONSOLE = $savedNoAttachConsole }
    Pop-Location
}
    foreach ($log in @($stdoutLog, $stderrLog)) {
        if (Test-Path -LiteralPath $log) {
            $text = [IO.File]::ReadAllText($log, [Text.Encoding]::UTF8)
            if ($text) { Write-Host -NoNewline $text }
        }
    }
} catch {
    $message = $_.Exception.Message
    if ($stderrLog) {
        try { Add-Content -LiteralPath $stderrLog -Value $message -Encoding utf8 } catch { Write-Host "Could not write launch log: $($_.Exception.Message)" }
    }
    $logHint = if ($stderrLog) { "`r`nLog: $stderrLog" } else { '' }
    Show-LaunchFailure "Screen Scopes could not start.`r`n$message$logHint"
    exit 1
}
exit $exitCode
