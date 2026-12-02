[CmdletBinding()]
param(
    [int]$X = 0,
    [int]$Y = 0,
    [int]$Width = 2560,
    [int]$Height = 1440,
    [int]$TimeoutMs = 5000,
    [int]$IdlePauseMs = 100
)

$ErrorActionPreference = 'Stop'
$exe = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\.cache\dxgi-worker\native-dxgi-worker.exe'))
$expectedBytes = [int64]$Width * [int64]$Height * 4

function Read-ExactBytes {
    param(
        [IO.Stream]$Stream,
        [byte[]]$Buffer,
        [int]$Offset,
        [int]$Count,
        [int]$Timeout,
        [string]$Label
    )
    $remaining = $Count
    while ($remaining -gt 0) {
        $task = $Stream.ReadAsync($Buffer, $Offset, $remaining)
        $completed = $task.Wait($Timeout)
        if (-not $completed) { throw "$Label timed out after ${Timeout}ms" }
        $read = $task.GetAwaiter().GetResult()
        if ($read -le 0) { throw "$Label ended before $Count bytes were read" }
        $Offset += $read
        $remaining -= $read
    }
}

function New-ProtocolReader {
    param([IO.Stream]$Stream)
    return [pscustomobject]@{ Stream = $Stream; One = (New-Object byte[] 1); PendingRead = $null }
}

function Read-ProtocolByte {
    param(
        [object]$Reader,
        [int]$Timeout,
        [string]$Label,
        [switch]$AllowTimeout
    )
    if ($null -eq $Reader.PendingRead) { $Reader.PendingRead = $Reader.Stream.ReadAsync($Reader.One, 0, 1) }
    $completed = $Reader.PendingRead.Wait($Timeout)
    if (-not $completed) {
        if ($AllowTimeout) { return $null }
        throw "$Label timed out after ${Timeout}ms"
    }
    $read = $Reader.PendingRead.GetAwaiter().GetResult()
    $Reader.PendingRead = $null
    if ($read -le 0) { throw "$Label ended before a byte was read" }
    return [int]$Reader.One[0]
}

function Read-JsonLine {
    param(
        [object]$Reader,
        [int]$Timeout,
        [string]$Label
    )
    $bytes = New-Object Collections.Generic.List[byte]
    while ($true) {
        $value = Read-ProtocolByte -Reader $Reader -Timeout $Timeout -Label $Label
        if ($value -eq 10) { break }
        $null = $bytes.Add([byte]$value)
        if ($bytes.Count -gt 1048576) { throw "$Label exceeded the JSON header limit" }
    }
    $text = [Text.Encoding]::UTF8.GetString($bytes.ToArray())
    if ($text.EndsWith("`r")) { $text = $text.Substring(0, $text.Length - 1) }
    if ([string]::IsNullOrWhiteSpace($text)) { throw "$Label returned an empty JSON header" }
    try { return ($text | ConvertFrom-Json) } catch { throw "$Label returned invalid JSON: $($_.Exception.Message)" }
}

function Send-Request {
    param([Diagnostics.Process]$Process, [hashtable]$Request)
    $json = $Request | ConvertTo-Json -Compress
    $Process.StandardInput.WriteLine($json)
    $Process.StandardInput.Flush()
}

function Assert-ResponseId {
    param([object]$Response, [int]$Expected, [string]$Label)
    if ($null -eq $Response -or $null -eq $Response.id -or [int]$Response.id -ne $Expected) {
        throw "$Label returned unexpected id"
    }
    if ($null -ne $Response.error) { throw "$Label failed: $($Response.error)" }
}

function Get-PhysicalGeometry {
    param([object]$Init)
    $items = @()
    foreach ($output in @($Init.physicalOutputs)) {
        if ($null -eq $output.desktop) { throw 'init physical output has no desktop geometry' }
        $desktop = $output.desktop
        foreach ($name in @('left', 'top', 'right', 'bottom', 'width', 'height')) {
            $parsed = [int64]0
            if ($null -eq $desktop.$name -or -not [int64]::TryParse([string]$desktop.$name, [ref]$parsed)) {
                throw "init physical output has invalid desktop.$name"
            }
        }
        if ($null -eq $output.deviceName -or $null -eq $output.stagingWidth -or $null -eq $output.stagingHeight -or $output.physicalSizeVerified -ne $true) {
            throw 'init physical output failed physical size validation'
        }
        $items += [pscustomobject]@{
            deviceName = [string]$output.deviceName
            left = [int64]$desktop.left
            top = [int64]$desktop.top
            right = [int64]$desktop.right
            bottom = [int64]$desktop.bottom
            width = [int64]$desktop.width
            height = [int64]$desktop.height
            stagingWidth = [int64]$output.stagingWidth
            stagingHeight = [int64]$output.stagingHeight
        }
    }
    if ($items.Count -eq 0) { throw 'init returned no physical outputs' }
    $ordered = @($items | Sort-Object deviceName, left, top, right, bottom)
    return ($ordered | ConvertTo-Json -Compress)
}

function Assert-ReadyResponse {
    param([object]$Init, [int]$ExpectedId, [string]$Label)
    Assert-ResponseId -Response $Init -Expected $ExpectedId -Label $Label
    if ($Init.status -ne 'ready' -or $Init.backend -ne 'dxgi') { throw "$Label did not report ready DXGI status" }
    if ($Init.dpiAwareness -ne 'per-monitor-v2') { throw "$Label did not report per-monitor-v2 DPI awareness" }
    if ($Init.dpiScope -notin @('process', 'thread', 'already-effective')) { throw "$Label reported invalid DPI scope: $($Init.dpiScope)" }
    return (Get-PhysicalGeometry -Init $Init)
}

function Assert-NoActiveOutput {
    param([object]$Reader, [int]$Milliseconds, [string]$Label)
    $steps = [Math]::Max(1, [Math]::Ceiling($Milliseconds / 20))
    for ($i = 0; $i -lt $steps; $i++) {
        $value = Read-ProtocolByte -Reader $Reader -Timeout 20 -Label $Label -AllowTimeout
        if ($null -ne $value) { throw "$Label produced unsolicited output" }
        Start-Sleep -Milliseconds 20
    }
    $value = Read-ProtocolByte -Reader $Reader -Timeout 20 -Label $Label -AllowTimeout
    if ($null -ne $value) { throw "$Label produced unsolicited output" }
}

function Invoke-Worker {
    param([string]$Label)
    $process = $null
    try {
        $start = [Diagnostics.ProcessStartInfo]::new()
        $start.FileName = $exe
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardInput = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $process = [Diagnostics.Process]::Start($start)
        $stdout = $process.StandardOutput.BaseStream
        $reader = New-ProtocolReader -Stream $stdout
        $initId = 1
        Send-Request -Process $process -Request @{ id = $initId; op = 'init'; x = $X; y = $Y; width = $Width; height = $Height }
        $init = Read-JsonLine -Reader $reader -Timeout $TimeoutMs -Label "$Label init"
        $geometry = Assert-ReadyResponse -Init $init -ExpectedId $initId -Label "$Label init"

        $captureReports = @()
        for ($captureIndex = 0; $captureIndex -lt 2; $captureIndex++) {
            if ($captureIndex -eq 1) { Assert-NoActiveOutput -Reader $reader -Milliseconds $IdlePauseMs -Label "$Label between captures" }
            $captureId = 2 + $captureIndex
            Send-Request -Process $process -Request @{ id = $captureId; op = 'capture' }
            $header = Read-JsonLine -Reader $reader -Timeout $TimeoutMs -Label "$Label capture $($captureIndex + 1)"
            Assert-ResponseId -Response $header -Expected $captureId -Label "$Label capture $($captureIndex + 1)"
            if ($header.kind -ne 'binary') { throw "$Label capture $($captureIndex + 1) did not return a binary header" }
            if ($null -eq $header.byteLength -or [int64]$header.byteLength -ne $expectedBytes) {
                throw "$Label capture $($captureIndex + 1) byte length $($header.byteLength) != $expectedBytes"
            }
            if ($null -eq $header.fresh -or ($header.fresh -isnot [bool])) { throw "$Label capture $($captureIndex + 1) missing fresh flag" }
            if ([int64]$header.byteLength -gt [int32]::MaxValue) { throw "$Label capture payload is too large" }
            $payload = New-Object byte[] ([int64]$header.byteLength)
            Read-ExactBytes -Stream $stdout -Buffer $payload -Offset 0 -Count ([int]$header.byteLength) -Timeout $TimeoutMs -Label "$Label capture $($captureIndex + 1) payload"
            $captureReports += [pscustomobject]@{ index = $captureIndex + 1; byteLength = [int64]$header.byteLength; fresh = [bool]$header.fresh }
            $payload = $null
        }

        $closeId = 4
        Send-Request -Process $process -Request @{ id = $closeId; op = 'close' }
        $close = Read-JsonLine -Reader $reader -Timeout $TimeoutMs -Label "$Label close"
        Assert-ResponseId -Response $close -Expected $closeId -Label "$Label close"
        if ($close.status -ne 'closed') { throw "$Label close did not report closed status" }
        $waited = $process.WaitForExit($TimeoutMs)
        if (-not $waited) { throw "$Label worker did not exit within ${TimeoutMs}ms" }
        if ($process.ExitCode -ne 0) { throw "$Label worker exited with code $($process.ExitCode)" }
        return [pscustomobject]@{ label = $Label; init = [pscustomobject]@{ status = $init.status; backend = $init.backend; dpiAwareness = $init.dpiAwareness; dpiScope = $init.dpiScope; physicalOutputs = @($init.physicalOutputs); geometry = $geometry }; captures = @($captureReports); close = $close.status; exitCode = [int]$process.ExitCode }
    } finally {
        if ($process -and -not $process.HasExited) {
            try { $process.Kill() } catch { }
            try { $null = $process.WaitForExit(1000) } catch { }
        }
        if ($process) { $process.Dispose() }
    }
}

$runs = @()
$passed = $false
$errorMessage = $null
try {
    if (-not (Test-Path -LiteralPath $exe)) { throw "Worker not found: $exe. Run build-resident-worker.ps1 first." }
    if ($Width -lt 1 -or $Height -lt 1 -or $TimeoutMs -lt 1 -or $IdlePauseMs -lt 0) { throw 'invalid dimensions or timeout' }
    if ($expectedBytes -gt [int32]::MaxValue) { throw 'capture payload exceeds PowerShell byte-array limit' }
    $first = Invoke-Worker -Label 'first'
    $runs += $first
    $second = Invoke-Worker -Label 'restart'
    $runs += $second
    if ($first.init.geometry -ne $second.init.geometry) { throw 'restart physicalOutputs geometry changed' }
    if ($first.init.dpiAwareness -ne 'per-monitor-v2' -or $second.init.dpiAwareness -ne 'per-monitor-v2') { throw 'restart DPI awareness validation failed' }
    $passed = $true
} catch {
    $errorMessage = $_.Exception.Message
}

$report = [pscustomobject]@{
    status = if ($passed) { 'ok' } else { 'failed' }
    passed = $passed
    expectedBytes = $expectedBytes
    runs = @($runs)
    pixelsPersisted = $false
    error = $errorMessage
}
$report | ConvertTo-Json -Depth 12
if (-not $passed) { exit 1 }
