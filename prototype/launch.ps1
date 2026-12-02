$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$logFile = Join-Path (Get-Location).Path ".cache\prototype-launch-$PID.log"
New-Item -ItemType Directory -Path (Split-Path -Parent $logFile) -Force | Out-Null
try {
    if ($env:SCREENSCOPES_NODE) { $prototypeNode = $env:SCREENSCOPES_NODE }
    else { $prototypeNode = (Get-Command node.exe -ErrorAction SilentlyContinue).Source }
    if (-not $prototypeNode -or -not (Test-Path -LiteralPath $prototypeNode)) { throw 'Node.js was not found. Install Node.js or set SCREENSCOPES_NODE.' }
    if (-not (Test-Path -LiteralPath 'node_modules\electron\dist\electron.exe')) { throw 'Electron is not installed. Run pnpm setup:electron from the project terminal.' }
    "Starting prototype: $(Get-Date -Format o)" | Out-File -LiteralPath $logFile -Encoding utf8 -Append
    # Windows PowerShell turns native stderr into NativeCommandError when it is
    # passed directly to Tee-Object. Convert each merged record to plain text
    # first, then write it to the console/log without changing the child status.
    $ErrorActionPreference = 'Continue'
    & $prototypeNode (Join-Path $PSScriptRoot 'run.cjs') @args 2>&1 | ForEach-Object {
        $text = [string]$_
        Add-Content -LiteralPath $logFile -Value $text -Encoding utf8
        Write-Host $text
    }
    $launchExitCode = $LASTEXITCODE
    exit $launchExitCode
} catch {
    $_ | Out-String | Tee-Object -FilePath $logFile -Append | Write-Host
    exit 1
}
