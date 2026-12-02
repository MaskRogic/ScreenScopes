# Read-only discovery for the one-shot diagnostic helper and its capability probe.
function Find-DiagnosticVsWhere {
    foreach ($prefix in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
        if ($prefix) {
            $file = Join-Path $prefix 'Microsoft Visual Studio\Installer\vswhere.exe'
            if (Test-Path -LiteralPath $file -PathType Leaf) { return $file }
        }
    }
    $cmd = Get-Command vswhere.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
}

function Get-DiagnosticSdkRoots {
    if ($env:WindowsSdkDir) { $env:WindowsSdkDir }
    foreach ($key in @('HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows Kits\Installed Roots')) {
        $reg = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        if ($reg.KitsRoot10) { $reg.KitsRoot10 }
    }
    foreach ($prefix in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
        if ($prefix) { Join-Path $prefix 'Windows Kits\10' }
    }
}

function Get-DiagnosticVersions([string]$Directory) {
    if (Test-Path -LiteralPath $Directory -PathType Container) {
        Get-ChildItem -LiteralPath $Directory -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+(\.\d+){2,3}$' } |
            Sort-Object { [version]$_.Name } -Descending
    }
}

function Get-DiagnosticMsvcAt([string]$Root, [string]$Installation) {
    if (-not $Root -or -not (Test-Path -LiteralPath $Root -PathType Container)) { return }
    $base = (Get-Item -LiteralPath $Root).FullName
    $bin = Join-Path $base 'bin\Hostx64\x64'
    $cl = Join-Path $bin 'cl.exe'
    $link = Join-Path $bin 'link.exe'
    if ((Test-Path -LiteralPath $cl -PathType Leaf) -and (Test-Path -LiteralPath $link -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $base 'include') -PathType Container) -and (Test-Path -LiteralPath (Join-Path $base 'lib\x64') -PathType Container)) {
        return [pscustomobject]@{ Root=$base; Compiler=$cl; Linker=$link; Installation=$Installation }
    }
}

function Find-DiagnosticMsvc([string]$MsvcRoot, [string]$VsWhere) {
    if ($MsvcRoot) { return (Get-DiagnosticMsvcAt $MsvcRoot '') }
    if ($env:VCToolsInstallDir) {
        $tool = Get-DiagnosticMsvcAt $env:VCToolsInstallDir ''
        if ($tool) { return $tool }
    }
    # Use the compiler AND linker from the same x64 toolset, not unrelated PATH entries.
    $pathCl = Get-Command cl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($pathCl -and $pathCl.Source -match '\\bin\\Hostx64\\x64\\cl\.exe$') {
        $tool = Get-DiagnosticMsvcAt ([IO.Path]::GetFullPath((Join-Path (Split-Path $pathCl.Source -Parent) '..\..\..'))) ''
        if ($tool) { return $tool }
    }
    if ($VsWhere) {
        $installations = @(& $VsWhere -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath -sort)
        if ($LASTEXITCODE -ne 0) { return }
        foreach ($install in $installations) {
            if ([string]::IsNullOrWhiteSpace($install)) { continue }
            foreach ($version in (Get-DiagnosticVersions (Join-Path $install 'VC\Tools\MSVC'))) {
                $tool = Get-DiagnosticMsvcAt $version.FullName $install
                if ($tool) { return $tool }
            }
        }
    }
}

function Find-DiagnosticSdk([string[]]$Roots, [string]$Version) {
    if ($Version) {
        $Version = $Version.TrimEnd('\','/')
        if ($Version -notmatch '^\d+(\.\d+){3}$') { return }
    }
    foreach ($root in $Roots) {
        if (-not $root -or -not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $versions = if ($Version) { $Version } else { Get-DiagnosticVersions (Join-Path $root 'Include') | ForEach-Object { $_.Name } }
        foreach ($v in $versions) {
            $inc = Join-Path $root "Include\$v"
            $lib = Join-Path $root "Lib\$v"
            # Incomplete SDK versions can coexist with usable ones. Do not mix versions.
            $files = @((Join-Path $inc 'shared\dxgi1_2.h'), (Join-Path $inc 'um\windows.h'), (Join-Path $inc 'um\d3d11.h'), (Join-Path $inc 'ucrt\stdio.h'),
                (Join-Path $lib 'um\x64\d3d11.lib'), (Join-Path $lib 'um\x64\dxgi.lib'), (Join-Path $lib 'ucrt\x64\ucrt.lib'))
            if (-not @($files | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) }).Count) {
                return [pscustomobject]@{ Root=(Get-Item -LiteralPath $root).FullName; Version=$v; Include=$inc; Lib=$lib }
            }
        }
    }
}
