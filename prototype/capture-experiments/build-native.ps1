[CmdletBinding()]
param(
    [ValidateSet('self-check', 'list-outputs', 'window-geometry', 'capability', 'capture')]
    [string] $Mode = 'capability',
    [switch] $CompileOnly,
    [Nullable[int]] $AdapterIndex = $null,
    [Nullable[int]] $OutputIndex = $null,
    [string] $OutputDeviceName = '',
    [int] $AdapterVendorId = 0,
    [int] $AdapterDeviceId = 0,
    [switch] $AllowIndexFallback,
    [switch] $ListOutputs,
    [string] $WindowHandle = '',
    [int] $WindowProcessId = 0,
    [int] $TimeoutMs = 3000,
    [int] $RegionX = 0,
    [int] $RegionY = 0,
    [int] $RegionWidth = 0,
    [int] $RegionHeight = 0,
    [int] $FixtureOffsetX = 0,
    [int] $FixtureOffsetY = 0,
    [int] $FixtureWidth = 512,
    [int] $FixtureHeight = 320,
    [switch] $CompareFixture,
    [ValidateSet('complex', 'gradient', 'flat-gray', 'flat-red', 'flat-green', 'flat-blue')]
    [string] $FixturePattern = 'complex',
    [switch] $DiagnoseFixtureOffsets,
    [switch] $CaptureFrame,
    [switch] $ReadbackMeta,
    [string] $MsvcRoot = '',
    [string] $WindowsSdkRoot = '',
    [string] $WindowsSdkVersion = ''
)

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'native-desktop-duplication.cpp'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$buildRoot = Join-Path $repoRoot ('.cache\verification\native-dxgi-build-' + $PID)
$exe = Join-Path $buildRoot 'native-desktop-duplication.exe'

$buildRootOwned = $false
$buildRootCollision = $false
$result = $null
$scriptExitCode = 0
try {
    . (Join-Path $PSScriptRoot 'diagnostic-toolchain.ps1')
    $tool = Find-DiagnosticMsvc $MsvcRoot (Find-DiagnosticVsWhere)
    if (-not $tool) { throw 'No x64 MSVC toolset found. Install the C++ Build Tools or specify -MsvcRoot.' }
    $sdkRoots = if ($WindowsSdkRoot) { $WindowsSdkRoot } else { Get-DiagnosticSdkRoots | Select-Object -Unique }
    if (-not $WindowsSdkVersion -and -not $WindowsSdkRoot) { $WindowsSdkVersion = $env:WindowsSDKVersion }
    $sdk = Find-DiagnosticSdk -Roots @($sdkRoots) -Version $WindowsSdkVersion
    if (-not $sdk) { throw 'No matching Windows SDK headers and x64 libraries found. Check -WindowsSdkRoot and -WindowsSdkVersion.' }
    $cl = $tool.Compiler
    $includeArgs = @('/I', (Join-Path $tool.Root 'include'), '/I', (Join-Path $sdk.Include 'shared'),
        '/I', (Join-Path $sdk.Include 'ucrt'), '/I', (Join-Path $sdk.Include 'um'))
    $libArgs = @(('/LIBPATH:"' + (Join-Path $tool.Root 'lib\x64') + '"'),
        ('/LIBPATH:"' + (Join-Path $sdk.Lib 'ucrt\x64') + '"'), ('/LIBPATH:"' + (Join-Path $sdk.Lib 'um\x64') + '"'),
        'd3d11.lib', 'dxgi.lib', 'ole32.lib', 'user32.lib')
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "Native source was not found: $source"
    }
    if (($null -ne $AdapterIndex -and $AdapterIndex -lt 0) -or ($null -ne $OutputIndex -and $OutputIndex -lt 0)) {
        throw 'AdapterIndex and OutputIndex must be non-negative'
    }
    if ($TimeoutMs -lt 0 -or $TimeoutMs -gt 30000) {
        throw 'TimeoutMs must be between 0 and 30000'
    }
    foreach ($value in @($RegionX, $RegionY, $RegionWidth, $RegionHeight, $FixtureOffsetX, $FixtureOffsetY, $FixtureWidth, $FixtureHeight)) {
        if ($value -lt 0) { throw 'Region and fixture offsets must be non-negative' }
    }
    if ($FixtureWidth -lt 1 -or $FixtureHeight -lt 1) { throw 'FixtureWidth and FixtureHeight must be positive' }
    $regionSpecified = $RegionX -ne 0 -or $RegionY -ne 0 -or $RegionWidth -ne 0 -or $RegionHeight -ne 0
    if ($regionSpecified -and ($RegionWidth -le 0 -or $RegionHeight -le 0)) {
        throw 'RegionX, RegionY, RegionWidth, and RegionHeight must describe a non-empty region'
    }

    if (Test-Path -LiteralPath $buildRoot) {
        $buildRootCollision = $true
        throw "Isolated build directory already exists: $buildRoot"
    }
    New-Item -ItemType Directory -Path $buildRoot -ErrorAction Stop | Out-Null
    $buildRootOwned = $true
    $compileArgs = [System.Collections.Generic.List[string]]::new()
    foreach ($argument in @('/nologo', '/std:c++17', '/EHsc', '/W4', '/O2', '/DUNICODE', '/D_UNICODE')) { [void]$compileArgs.Add($argument) }
    foreach ($argument in $includeArgs) { [void]$compileArgs.Add($argument) }
    [void]$compileArgs.Add('/Fo:' + (Join-Path $buildRoot 'native-desktop-duplication.obj'))
    [void]$compileArgs.Add('/Fe:' + $exe)
    [void]$compileArgs.Add($source)
    [void]$compileArgs.Add('/link')
    foreach ($argument in $libArgs) { [void]$compileArgs.Add($argument) }
    $previousErrorActionPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $compileOutput = @(& $cl $compileArgs.ToArray() 2>&1)
        $compileExitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }
    if ($compileExitCode -ne 0) {
        $compileDetail = (@($compileOutput | ForEach-Object { [string] $_ }) -join ' ').Trim()
        throw "cl.exe failed with exit code ($compileExitCode): $compileDetail"
    }
    if ($CompileOnly) {
        $result = [pscustomobject][ordered]@{ status = 'compiled'; source = $source; executable = $exe; pixelsPersisted = $false }
    } else {
        if ($CaptureFrame) { $Mode = 'capture' }
        if ($ListOutputs) { $Mode = 'list-outputs' }
        $nativeArgs = @("--$Mode", '--timeout-ms', $TimeoutMs.ToString())
        if ($Mode -eq 'window-geometry') {
            if ($WindowHandle -notmatch '^[0-9]+$' -or $WindowProcessId -le 0) { throw 'Window geometry requires a decimal handle and positive owner PID' }
            $nativeArgs += @('--window-handle', $WindowHandle, '--window-process-id', $WindowProcessId.ToString())
        }
        if ($OutputDeviceName) { $nativeArgs += @('--output-device-name', $OutputDeviceName) }
        if ($AdapterVendorId -ne 0 -or $AdapterDeviceId -ne 0) {
            if ($AdapterVendorId -eq 0 -or $AdapterDeviceId -eq 0) { throw 'AdapterVendorId and AdapterDeviceId must be supplied together' }
            $nativeArgs += @('--adapter-vendor-id', $AdapterVendorId.ToString(), '--adapter-device-id', $AdapterDeviceId.ToString())
        }
        if ($AllowIndexFallback) {
            if ($null -eq $AdapterIndex -or $null -eq $OutputIndex) {
                throw 'AllowIndexFallback requires both AdapterIndex and OutputIndex'
            }
            $nativeArgs += @('--allow-index-fallback', '--adapter-index', $AdapterIndex.ToString(), '--output-index', $OutputIndex.ToString())
        } elseif ($null -ne $AdapterIndex -or $null -ne $OutputIndex) {
            throw 'AdapterIndex and OutputIndex require AllowIndexFallback'
        }
        if ($regionSpecified) {
            $nativeArgs += @('--region', $RegionX.ToString(), $RegionY.ToString(), $RegionWidth.ToString(), $RegionHeight.ToString())
        }
        if ($CompareFixture -or $FixtureOffsetX -ne 0 -or $FixtureOffsetY -ne 0) {
            $nativeArgs += @('--fixture-offset', $FixtureOffsetX.ToString(), $FixtureOffsetY.ToString())
        }
        if ($CompareFixture -or $FixtureWidth -ne 512 -or $FixtureHeight -ne 320) {
            $nativeArgs += @('--fixture-size', $FixtureWidth.ToString(), $FixtureHeight.ToString())
        }
        if ($CompareFixture) { $nativeArgs += '--compare-fixture' }
        if ($FixturePattern -ne 'complex') { $nativeArgs += @('--fixture-pattern', $FixturePattern) }
        if ($DiagnoseFixtureOffsets) { $nativeArgs += '--diagnose-fixture-offsets' }
        if ($ReadbackMeta) { $nativeArgs += '--readback-meta' }
        $previousErrorActionPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $nativeLines = @(& $exe @nativeArgs 2>&1)
            $nativeExitCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $previousErrorActionPreference
        }
        $nativeOutputLines = @($nativeLines | ForEach-Object { [string] $_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        if ($nativeOutputLines.Count -ne 1) {
            throw "Native helper must return exactly one non-empty JSON line (exit=$nativeExitCode, lines=$($nativeOutputLines.Count)): $($nativeOutputLines -join ' | ')"
        }
        $nativeOutput = $nativeOutputLines[0].Trim()
        try {
            $nativeResult = ConvertFrom-Json -InputObject $nativeOutput -ErrorAction Stop
            if ($null -eq $nativeResult -or $nativeResult -is [array] -or $nativeResult -isnot [pscustomobject]) {
                throw 'Native helper JSON must be an object'
            }
            $result = $nativeResult
        } catch {
            throw "Native helper returned invalid JSON (exit=$nativeExitCode): $nativeOutput"
        }
        if ($nativeExitCode -ne 0) { $scriptExitCode = $nativeExitCode }
    }
} catch {
    $result = [pscustomobject][ordered]@{
        status = 'build-failed'
        error = $_.Exception.Message
        pixelsPersisted = $false
    }
    $scriptExitCode = 1
} finally {
    $cleanupStatus = if ($buildRootCollision) { 'preserved-existing' } else { 'not-created' }
    $buildCleanup = [ordered]@{ status = $cleanupStatus; removed = $false; path = $buildRoot; error = $null }
    if ($buildRootOwned) {
        try {
            $verificationRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot '.cache\verification'))
            $resolvedBuildRoot = [IO.Path]::GetFullPath($buildRoot)
            if ([IO.Path]::GetDirectoryName($resolvedBuildRoot) -ne $verificationRoot -or
                [IO.Path]::GetFileName($resolvedBuildRoot) -ne ('native-dxgi-build-' + $PID)) {
                throw 'Refusing cleanup outside the owned verification build directory'
            }
            # Windows scanners may briefly hold the just-exited executable.
            # Retry only this owned directory; never hide a persistent cleanup failure.
            for ($cleanupAttempt = 0; $cleanupAttempt -lt 6; $cleanupAttempt++) {
                try {
                    if (Test-Path -LiteralPath $resolvedBuildRoot) {
                        Remove-Item -LiteralPath $resolvedBuildRoot -Recurse -Force -ErrorAction Stop
                    }
                    break
                } catch {
                    if ($cleanupAttempt -eq 5) { throw }
                    Start-Sleep -Milliseconds 200
                }
            }
            if (Test-Path -LiteralPath $buildRoot) {
                throw "Build directory still exists after cleanup: $buildRoot"
            }
            $buildCleanup.status = 'verified'
            $buildCleanup.removed = $true
        } catch {
            $buildCleanup.status = 'failed'
            $buildCleanup.error = $_.Exception.Message
            $scriptExitCode = 1
        }
    }
    if ($null -eq $result) {
        $result = [pscustomobject][ordered]@{ status = 'build-failed'; error = 'No build result was produced'; pixelsPersisted = $false }
        $scriptExitCode = 1
    }
    $result | Add-Member -MemberType NoteProperty -Name buildCleanup -Value ([pscustomobject]$buildCleanup) -Force
    Write-Output (ConvertTo-Json -InputObject $result -Compress -Depth 100)
}
if ($scriptExitCode -ne 0) { exit $scriptExitCode }
