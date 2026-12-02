[CmdletBinding()]
param()

# This probe is deliberately read-only. It does not create a capture session,
# compile a native helper, or persist any frame data.
$ErrorActionPreference = 'Stop'

function Get-ExistingFile {
    param([string[]] $Candidates)
    foreach ($candidate in @($Candidates)) {
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        try {
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                return $candidate
            }
        } catch {
            # A missing optional probe path is a capability fact, not a fatal error.
        }
    }
    return $null
}

function Get-ExistingDirectory {
    param([string[]] $Candidates)
    $result = [System.Collections.Generic.List[string]]::new()
    foreach ($candidate in @($Candidates)) {
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        try {
            if ((Test-Path -LiteralPath $candidate -PathType Container) -and -not ($result -contains $candidate)) {
                [void]$result.Add($candidate)
            }
        } catch {
            # A missing optional probe path is a capability fact, not a fatal error.
        }
    }
    return @($result)
}

function Get-CommandPath {
    param([string] $Name)
    try {
        $command = Get-Command -Name $Name -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command -and $command.Source) { return [string] $command.Source }
        if ($command -and $command.Path) { return [string] $command.Path }
    } catch {
        # Optional command lookup.
    }
    return $null
}

function Get-WinmdPath {
    param(
        [string[]] $Roots,
        [string] $Name
    )
    foreach ($root in @($Roots)) {
        if ([string]::IsNullOrWhiteSpace($root)) { continue }
        try {
            if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
            $direct = Join-Path $root $Name
            if (Test-Path -LiteralPath $direct -PathType Leaf) { return $direct }
            $nested = Get-ChildItem -LiteralPath $root -Filter $Name -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($nested) { return $nested.FullName }
        } catch {
            # Optional metadata roots are allowed to be absent or inaccessible.
        }
    }
    return $null
}

try {
    . (Join-Path $PSScriptRoot 'diagnostic-toolchain.ps1')
    $windowsDirectory = $env:WINDIR
    $system32 = if ($windowsDirectory) { Join-Path $windowsDirectory 'System32' } else { $null }
    $sysWow64 = if ($windowsDirectory) { Join-Path $windowsDirectory 'SysWOW64' } else { $null }

    $cscCandidates = @(
        $(if ($windowsDirectory) { Join-Path $windowsDirectory 'Microsoft.NET\Framework\v4.0.30319\csc.exe' } else { $null }),
        $(if ($windowsDirectory) { Join-Path $windowsDirectory 'Microsoft.NET\Framework64\v4.0.30319\csc.exe' } else { $null }),
        (Get-CommandPath 'csc.exe')
    )
    $cscPath = Get-ExistingFile $cscCandidates

    $sdkRootCandidates = @(Get-DiagnosticSdkRoots | Select-Object -Unique)
    $sdkRoots = @(Get-ExistingDirectory $sdkRootCandidates)
    $sdkInfo = Find-DiagnosticSdk -Roots $sdkRoots -Version $env:WindowsSDKVersion
    $metadataRoots = @(if ($system32) { Join-Path $system32 'WinMetadata' }
        foreach ($sdkRoot in $sdkRoots) { Join-Path $sdkRoot 'UnionMetadata' })
    $graphicsWinmd = Get-WinmdPath $metadataRoots 'Windows.Graphics.winmd'
    $foundationWinmd = Get-WinmdPath $metadataRoots 'Windows.Foundation.winmd'

    $sdkIncludeRoots = @(if ($sdkInfo) { $sdkInfo.Include })
    $sdkLibRoots = @(if ($sdkInfo) { $sdkInfo.Lib })
    $requiredLibraryPaths = [ordered]@{}
    foreach ($libraryName in @('d3d11.lib', 'dxgi.lib', 'WindowsApp.lib')) {
        $libraryPath = $null
        if ($sdkInfo) { $libraryPath = Get-ExistingFile @((Join-Path $sdkInfo.Lib "um\x64\$libraryName")) }
        $requiredLibraryPaths[$libraryName] = $libraryPath
    }

    $vswherePath = Find-DiagnosticVsWhere
    $tool = Find-DiagnosticMsvc -VsWhere $vswherePath
    $clPath = $tool.Compiler
    $linkPath = $tool.Linker

    $nativeDlls = [ordered]@{
        windowsapp = Get-ExistingFile @(
            $(if ($system32) { Join-Path $system32 'windowsapp.dll' } else { $null }),
            $(if ($sysWow64) { Join-Path $sysWow64 'windowsapp.dll' } else { $null })
        )
        d3d11 = Get-ExistingFile @(
            $(if ($system32) { Join-Path $system32 'd3d11.dll' } else { $null }),
            $(if ($sysWow64) { Join-Path $sysWow64 'd3d11.dll' } else { $null })
        )
        dxgi = Get-ExistingFile @(
            $(if ($system32) { Join-Path $system32 'dxgi.dll' } else { $null }),
            $(if ($sysWow64) { Join-Path $sysWow64 'dxgi.dll' } else { $null })
        )
    }

    $metadata = [ordered]@{
        roots = @($metadataRoots | Where-Object { $_ })
        windowsGraphics = $graphicsWinmd
        windowsFoundation = $foundationWinmd
        available = [bool]($graphicsWinmd -and $foundationWinmd)
    }
    $sdk = [ordered]@{
        candidateRoots = @($sdkRootCandidates | Where-Object { $_ } | Select-Object -Unique)
        existingRoots = @($sdkRoots)
        includeRoots = @($sdkIncludeRoots | Select-Object -Unique)
        libRoots = @($sdkLibRoots | Select-Object -Unique)
        requiredLibraries = $requiredLibraryPaths
        requiredLibrariesAvailable = [bool](@($requiredLibraryPaths.Values | Where-Object { $_ }).Count -eq 3)
        includeAndLibAvailable = [bool]($sdkIncludeRoots.Count -gt 0 -and $sdkLibRoots.Count -gt 0)
    }
    $visualStudio = [ordered]@{
        vswhere = $vswherePath
        installationRoots = @(if ($tool.Installation) { $tool.Installation })
        cl = $clPath
        link = $linkPath
        nativeBuildToolsDetected = [bool]($clPath -and $linkPath)
    }
    $dotnetPath = Get-CommandPath 'dotnet'
    $dotnetSdkLines = @()
    $dotnetRuntimeLines = @()
    if ($dotnetPath) {
        try { $dotnetSdkLines = @(& $dotnetPath --list-sdks 2>$null) } catch { $dotnetSdkLines = @() }
        try { $dotnetRuntimeLines = @(& $dotnetPath --list-runtimes 2>$null) } catch { $dotnetRuntimeLines = @() }
    }
    $compiler = [ordered]@{
        csc = $cscPath
        framework4CompilerDetected = [bool]$cscPath
        dotnet = $dotnetPath
        dotnetSdkDetected = [bool]($dotnetSdkLines.Count -gt 0)
        dotnetRuntimeDetected = [bool]($dotnetRuntimeLines.Count -gt 0)
        dotnetRuntimeVersion = if ($dotnetRuntimeLines.Count -gt 0) { [string]$dotnetRuntimeLines[0] } else { $null }
    }

    $toolchainReady = [bool]($sdk.includeAndLibAvailable -and $sdk.requiredLibrariesAvailable -and $visualStudio.nativeBuildToolsDetected)
    $blockers = @('No WGC or DXGI frame acquisition was attempted by this probe.')

    $report = [ordered]@{
        status = 'blocked'
        availability = if ($toolchainReady) { 'toolchain-ready' } else { 'unavailable' }
        toolchainReady = $toolchainReady
        timestamp = (Get-Date).ToUniversalTime().ToString('o')
        route = 'native WGC/DXGI capability probe; no frame acquisition'
        powershell = [ordered]@{
            edition = $PSVersionTable.PSEdition
            version = $PSVersionTable.PSVersion.ToString()
            osVersion = [Environment]::OSVersion.Version.ToString()
        }
        compiler = $compiler
        metadata = $metadata
        windowsSdk = $sdk
        visualStudio = $visualStudio
        nativeDlls = $nativeDlls
        blockers = @($blockers)
        nativeReadbackAttempted = $false
        pixelsPersisted = $false
        acceptancePassed = $false
    }
    $report | ConvertTo-Json -Compress -Depth 16
    exit 0
} catch {
    # Always return machine-readable capability facts, even if an optional OS
    # query behaves differently on a future Windows/PowerShell version.
    $fallback = [ordered]@{
        status = 'blocked'
        availability = 'unavailable'
        timestamp = (Get-Date).ToUniversalTime().ToString('o')
        route = 'native WGC/DXGI capability probe; no frame acquisition'
        probeError = $_.Exception.Message
        nativeReadbackAttempted = $false
        pixelsPersisted = $false
        acceptancePassed = $false
    }
    $fallback | ConvertTo-Json -Compress -Depth 8
    exit 0
}
