[CmdletBinding()]
param(
    [switch] $CompileOnly,
    [string] $MsvcRoot = '',
    [string] $WindowsSdkRoot = '',
    [string] $WindowsSdkVersion = ''
)

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'native-dxgi-worker.cpp'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$out = Join-Path $root '.cache\dxgi-worker'

# Use an explicit toolchain, a developer terminal, or an installed VS C++ toolset.
if (-not $MsvcRoot -and $env:VCToolsInstallDir) { $MsvcRoot = $env:VCToolsInstallDir }
if (-not $MsvcRoot) {
    $clOnPath = Get-Command cl.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($clOnPath) {
        $MsvcRoot = [IO.Path]::GetFullPath((Join-Path (Split-Path $clOnPath.Source -Parent) '..\..\..'))
    }
}
if (-not $MsvcRoot) {
    $programFilesRoot = ${env:ProgramFiles(x86)}
    if (-not $programFilesRoot) { $programFilesRoot = $env:ProgramFiles }
    $vswhere = Join-Path $programFilesRoot 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $vswhere -PathType Leaf) {
        $installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($LASTEXITCODE -ne 0) { throw 'Visual Studio discovery failed' }
        if ($installation) {
            $toolsDirectory = Join-Path ($installation | Select-Object -First 1) 'VC\Tools\MSVC'
            $MsvcRoot = Get-ChildItem -LiteralPath $toolsDirectory -Directory |
                Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
                Sort-Object { [version] $_.Name } -Descending | Select-Object -First 1 -ExpandProperty FullName
        }
    }
}
if (-not $MsvcRoot) { throw 'MSVC was not found. Install Visual Studio C++ Build Tools or pass -MsvcRoot.' }
$cl = Join-Path $MsvcRoot 'bin\Hostx64\x64\cl.exe'
if (-not (Test-Path -LiteralPath $cl -PathType Leaf)) { throw 'The selected MSVC toolset must include the x64 compiler.' }

if (-not $WindowsSdkRoot -and $env:WindowsSdkDir) { $WindowsSdkRoot = $env:WindowsSdkDir }
if (-not $WindowsSdkRoot) {
    $sdkRegistry = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -ErrorAction SilentlyContinue
    if (-not $sdkRegistry) {
        $sdkRegistry = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows Kits\Installed Roots' -ErrorAction SilentlyContinue
    }
    $WindowsSdkRoot = $sdkRegistry.KitsRoot10
}
if (-not $WindowsSdkRoot) { throw 'Windows SDK was not found. Install a Windows 10/11 SDK or pass -WindowsSdkRoot.' }
if (-not $WindowsSdkVersion -and $env:WindowsSDKVersion) { $WindowsSdkVersion = $env:WindowsSDKVersion.TrimEnd('\') }
if (-not $WindowsSdkVersion) {
    $WindowsSdkVersion = Get-ChildItem -LiteralPath (Join-Path $WindowsSdkRoot 'Include') -Directory |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
        Sort-Object { [version] $_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
}
if (-not $WindowsSdkVersion) { throw 'No Windows SDK version is installed.' }

$includes = @(
    (Join-Path $MsvcRoot 'include'),
    (Join-Path $WindowsSdkRoot "Include\$WindowsSdkVersion\shared"),
    (Join-Path $WindowsSdkRoot "Include\$WindowsSdkVersion\um"),
    (Join-Path $WindowsSdkRoot "Include\$WindowsSdkVersion\ucrt"),
    (Join-Path $WindowsSdkRoot "Include\$WindowsSdkVersion\winrt")
)
$libraries = @(
    (Join-Path $MsvcRoot 'lib\x64'),
    (Join-Path $WindowsSdkRoot "Lib\$WindowsSdkVersion\um\x64"),
    (Join-Path $WindowsSdkRoot "Lib\$WindowsSdkVersion\ucrt\x64")
)
foreach ($directory in @($includes) + @($libraries)) {
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) { throw "Missing toolchain directory: $directory" }
}

New-Item -ItemType Directory -Force -Path $out | Out-Null
$exe = Join-Path $out 'native-dxgi-worker.exe'
$object = Join-Path $out 'native-dxgi-worker.obj'
$compileArgs = @('/nologo', '/std:c++17', '/EHsc', '/O2', '/MT', '/DUNICODE', '/D_UNICODE')
foreach ($include in $includes) { $compileArgs += @('/I', $include) }
$compileArgs += @("/Fo$object", "/Fe$exe", $source, '/link')
foreach ($library in $libraries) { $compileArgs += "/LIBPATH:$library" }
$compileArgs += @('d3d11.lib', 'dxgi.lib', 'user32.lib')
& $cl @compileArgs
if ($LASTEXITCODE -ne 0) { throw 'DXGI worker compile failed' }
Write-Output $exe
