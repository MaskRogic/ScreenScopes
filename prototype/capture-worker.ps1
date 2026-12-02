$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -Path (Join-Path $PSScriptRoot 'Desktop.cs')
$stdout = [Console]::OpenStandardOutput()
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Send-Json($value) {
    $line = (($value | ConvertTo-Json -Depth 8 -Compress) + "`n")
    $bytes = $utf8.GetBytes($line)
    $stdout.Write($bytes,0,$bytes.Length)
    $stdout.Flush()
}
function Helper-Metrics {
    $process = [Diagnostics.Process]::GetCurrentProcess()
    $process.Refresh()
    return @{ helperPid=$process.Id; helperCpuMs=$process.TotalProcessorTime.TotalMilliseconds; helperWorkingSetMB=($process.WorkingSet64 / 1MB) }
}
while ($null -ne ($requestLine = [Console]::ReadLine())) {
    try {
        $request = $requestLine | ConvertFrom-Json
        if ($request.op -eq 'monitors') {
            Send-Json (@{id=$request.id; monitors=@([ScopesDesktop]::Monitors()); helper=(Helper-Metrics)})
        } elseif ($request.op -eq 'position') {
            [ScopesDesktop]::PositionWindow([long]$request.handle,$request.x,$request.y,$request.width,$request.height)
            Send-Json (@{id=$request.id; success=$true; helper=(Helper-Metrics)})
        } elseif ($request.op -eq 'zorder') {
            $zorder = [ScopesDesktop]::SetTopmost([long]$request.handle,[bool]$request.topmost)
            Send-Json (@{id=$request.id; zorder=$zorder; helper=(Helper-Metrics)})
        } elseif ($request.op -eq 'window-state') {
            if ($null -eq $request.handle) { throw 'Invalid window-state request schema' }
            $windowState = [ScopesDesktop]::QueryWindowState([long]$request.handle)
            Send-Json (@{id=$request.id; windowState=$windowState; helper=(Helper-Metrics)})
        } elseif ($request.op -eq 'window-geometry' -or $request.op -eq 'window-move') {
            $windowHandle = 0L
            if ($request.handle -isnot [string] -or -not [long]::TryParse($request.handle,[ref]$windowHandle) -or $windowHandle -le 0) { throw 'Invalid window geometry handle' }
            if ($request.op -eq 'window-move') {
                foreach ($axis in @('x','y')) {
                    $coordinate = $request.$axis
                    if (($coordinate -isnot [int] -and $coordinate -isnot [long]) -or $coordinate -lt [int]::MinValue -or $coordinate -gt [int]::MaxValue) { throw 'Invalid window move coordinate' }
                }
                $geometry = [ScopesDesktop]::MoveWindowClient($windowHandle,[int]$request.x,[int]$request.y)
            } else { $geometry = [ScopesDesktop]::QueryWindowGeometry($windowHandle) }
            Send-Json (@{id=$request.id; windowGeometry=$geometry; helper=(Helper-Metrics)})
        } elseif ($request.op -eq 'display-affinity') {
            if ($null -eq $request.handle -or $null -eq $request.excludeFromCapture -or $request.excludeFromCapture -isnot [bool]) { throw 'Invalid display-affinity request schema' }
            $displayAffinity = [ScopesDesktop]::VerifyDisplayAffinity([long]$request.handle,[bool]$request.excludeFromCapture)
            Send-Json (@{id=$request.id; displayAffinity=$displayAffinity; helper=(Helper-Metrics)})
        } elseif ($request.op -eq 'capture') {
            $capture = [ScopesDesktop]::Capture($request.x,$request.y,$request.width,$request.height)
            $capturedMonitors = @()
            if ($request.includeMonitors) { $capturedMonitors = @([ScopesDesktop]::Monitors()) }
            Send-Json (@{id=$request.id; kind='binary'; byteLength=$capture.bytes.Length; captureMs=$capture.captureMs; monitors=$capturedMonitors; segments=@(); helper=(Helper-Metrics)})
            $stdout.Write($capture.bytes,0,$capture.bytes.Length)
            $stdout.Flush()
        } else { throw 'Unknown capture operation' }
    } catch {
        Send-Json (@{id=$request.id; error=$_.Exception.Message})
    }
}
