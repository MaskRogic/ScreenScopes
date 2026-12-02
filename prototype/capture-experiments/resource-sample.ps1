[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [int[]] $TargetPid,
    [ValidateRange(1, 86400)]
    [int] $DurationSec = 10,
    [ValidateRange(1, 60)]
    [int] $IntervalSec = 1,
    [int] $UnrealPid = 0,
    [switch] $IncludeDescendants,
    [string] $OutputPath = '.cache/verification/resource-sample.json'
)

$ErrorActionPreference = 'Stop'
$logicalCores = [Environment]::ProcessorCount
$rootIds = @($TargetPid | Sort-Object -Unique)
$ids = [System.Collections.Generic.List[int]]::new()
foreach ($id in $rootIds) { [void] $ids.Add($id) }
if ($UnrealPid -gt 0 -and -not ($ids -contains $UnrealPid)) { [void] $ids.Add($UnrealPid) }

function Get-DescendantIds {
    param([int[]] $Roots)
    $found = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($root in $Roots) { [void] $found.Add($root) }
    try {
        $children = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId)
        $changed = $true
        while ($changed) {
            $changed = $false
            foreach ($child in $children) {
                if ($found.Contains([int] $child.ParentProcessId) -and $found.Add([int] $child.ProcessId)) { $changed = $true }
            }
        }
    } catch { }
    return @($found)
}

function Get-ProcessSnapshot {
    param([int] $ProcessId)
    try {
        $process = Get-Process -Id $ProcessId -ErrorAction Stop
        $process.Refresh()
        return [ordered]@{
            pid = $ProcessId
            name = $process.ProcessName
            exists = $true
            cpuTotalMs = $process.TotalProcessorTime.TotalMilliseconds
            workingSetMB = $process.WorkingSet64 / 1MB
        }
    } catch {
        return [ordered]@{ pid = $ProcessId; name = $null; exists = $false; cpuTotalMs = $null; workingSetMB = $null }
    }
}

function Get-GpuEngineByPid {
    $values = @{}
    try {
        $counterSamples = @(Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction Stop).CounterSamples
        foreach ($counter in $counterSamples) {
            if ($counter.InstanceName -match 'pid_(\d+)_') {
                $counterPid = [int] $Matches[1]
                if ($ids -contains $counterPid) {
                    $key = [string] $counterPid
                    if (-not $values.ContainsKey($key)) { $values[$key] = 0.0 }
                    $values[$key] += [double] $counter.CookedValue
                }
            }
        }
        return [ordered]@{ available = $true; values = $values; error = $null }
    } catch {
        return [ordered]@{ available = $false; values = @{}; error = $_.Exception.Message }
    }
}

function Get-Statistics {
    param([object[]] $Values)
    $numbers = @($Values | Where-Object { $null -ne $_ } | ForEach-Object { [double] $_ })
    if ($numbers.Count -eq 0) { return [ordered]@{ count = 0; mean = $null; max = $null; p95 = $null } }
    $sorted = @($numbers | Sort-Object)
    $rank = [Math]::Min($sorted.Count - 1, [Math]::Ceiling($sorted.Count * 0.95) - 1)
    return [ordered]@{
        count = $sorted.Count
        mean = ($sorted | Measure-Object -Average).Average
        max = ($sorted | Measure-Object -Maximum).Maximum
        p95 = $sorted[$rank]
    }
}

$stopwatch = [Diagnostics.Stopwatch]::StartNew()
$previous = @{}
$samples = [System.Collections.Generic.List[object]]::new()
$sampleIndex = 0
$gpuCounterAvailable = $null
$gpuCounterErrors = [System.Collections.Generic.List[string]]::new()
$startedAt = (Get-Date).ToUniversalTime()

while ($sampleIndex -eq 0 -or $stopwatch.Elapsed.TotalSeconds -lt $DurationSec) {
    if ($IncludeDescendants) {
        foreach ($id in (Get-DescendantIds -Roots $rootIds)) {
            if (-not ($ids -contains $id)) { [void] $ids.Add($id) }
        }
    }
    $sampleElapsed = $stopwatch.Elapsed.TotalSeconds
    $sampleTime = (Get-Date).ToUniversalTime()
    $gpu = Get-GpuEngineByPid
    if ($null -eq $gpuCounterAvailable) { $gpuCounterAvailable = $gpu.available }
    if ($gpu.error -and -not ($gpuCounterErrors -contains $gpu.error)) { $gpuCounterErrors.Add($gpu.error) }
    $processes = [System.Collections.Generic.List[object]]::new()
    foreach ($id in @($ids)) {
        $current = Get-ProcessSnapshot -ProcessId $id
        $record = [ordered]@{
            pid = $id
            name = $current.name
            exists = $current.exists
            cpuPercent = $null
            workingSetMB = $current.workingSetMB
            gpuEngineUtilizationPercent = if ($gpu.values.ContainsKey([string] $id)) { $gpu.values[[string] $id] } else { $null }
        }
        $prior = $previous[[string] $id]
        if ($current.exists -and $prior -and $prior.exists) {
            $wallMs = ($stopwatch.Elapsed.TotalMilliseconds - $prior.elapsedMs)
            if ($wallMs -gt 0) {
                $record.cpuPercent = [Math]::Max(0, (($current.cpuTotalMs - $prior.cpuTotalMs) / ($wallMs * $logicalCores)) * 100)
            }
        }
        if ($current.exists) {
            $previous[[string] $id] = [ordered]@{ elapsedMs = $stopwatch.Elapsed.TotalMilliseconds; cpuTotalMs = $current.cpuTotalMs; exists = $true }
        } else {
            $previous[[string] $id] = [ordered]@{ elapsedMs = $stopwatch.Elapsed.TotalMilliseconds; cpuTotalMs = $null; exists = $false }
        }
        $processes.Add($record)
    }
    $samples.Add([ordered]@{
        index = $sampleIndex
        timestamp = $sampleTime.ToString('o')
        elapsedSec = $sampleElapsed
        processes = @($processes)
        gpuCounterAvailable = $gpu.available
        gpuEngineByPid = $gpu.values
    })
    $sampleIndex += 1
    if ($stopwatch.Elapsed.TotalSeconds -ge $DurationSec) { break }
    $remainingMs = ($IntervalSec * 1000) - ($stopwatch.Elapsed.TotalMilliseconds - ($sampleIndex - 1) * $IntervalSec * 1000)
    if ($remainingMs -gt 0) { Start-Sleep -Milliseconds ([int] [Math]::Min($remainingMs, 60000)) }
}
$stopwatch.Stop()

$summary = [System.Collections.Generic.List[object]]::new()
foreach ($id in @($ids)) {
    $records = @($samples | ForEach-Object { $_.processes | Where-Object { $_.pid -eq $id } })
    $present = @($records | Where-Object { $_.exists })
    $cpu = Get-Statistics @($present | ForEach-Object { $_.cpuPercent })
    $workingSet = Get-Statistics @($present | ForEach-Object { $_.workingSetMB })
    $gpu = Get-Statistics @($present | ForEach-Object { $_.gpuEngineUtilizationPercent })
    $name = ($present | Select-Object -First 1).name
    $summary.Add([ordered]@{
        pid = $id
        name = $name
        validProcessSamples = $present.Count
        missingProcessSamples = $records.Count - $present.Count
        sampleCoverage = if ($records.Count) { $present.Count / $records.Count } else { 0 }
        cpuPercentNormalizedByLogicalCores = $cpu
        workingSetMB = $workingSet
        gpuEngineUtilizationPercentByPid = $gpu
    })
}

$report = [ordered]@{
    status = 'ok'
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    startedAt = $startedAt.ToString('o')
    measuredDurationSec = $stopwatch.Elapsed.TotalSeconds
    intervalSec = $IntervalSec
    sampleCount = $samples.Count
    logicalProcessorCount = $logicalCores
    targetPids = @($rootIds)
    discoveredPids = @($ids)
    descendantsIncluded = [bool] $IncludeDescendants
    unreal = [ordered]@{ pid = $UnrealPid; observedOnly = $true; processWasNotStartedOrControlled = $true }
    gpuMetric = 'GPU Engine\\Utilization Percentage aggregated by matching pid_<PID> engine instances; this is not total GPU utilization.'
    gpuCounterAvailable = $gpuCounterAvailable
    gpuCounterErrors = @($gpuCounterErrors)
    samples = @($samples)
    summary = @($summary)
    missingSamplesExcludedFromStatistics = $true
    pixelsPersisted = $false
}
$resolvedOutput = [IO.Path]::GetFullPath($OutputPath)
$parent = Split-Path -Parent $resolvedOutput
if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
$json = $report | ConvertTo-Json -Depth 12
Set-Content -LiteralPath $resolvedOutput -Value $json -Encoding UTF8
$json
