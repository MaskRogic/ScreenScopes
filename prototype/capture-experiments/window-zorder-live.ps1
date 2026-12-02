$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Path (Join-Path $PSScriptRoot '..\Desktop.cs')

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Screen Scopes z-order probe'
$form.Width = 220
$form.Height = 100
$form.ShowInTaskbar = $false
$form.StartPosition = 'Manual'
$form.Left = 80
$form.Top = 80
$form.Show()
[System.Windows.Forms.Application]::DoEvents()
try {
    $handle = $form.Handle.ToInt64()
    $topmost = [ScopesDesktop]::SetTopmost($handle, $true)
    if (-not $topmost.topmost -or -not $topmost.noActivate) { throw 'TOPMOST verification failed' }
    $normal = [ScopesDesktop]::SetTopmost($handle, $false)
    if ($normal.topmost -or -not $normal.noActivate) { throw 'NOTOPMOST verification failed' }
    [pscustomobject]@{ status = 'ok'; topmost = $topmost.topmost; normal = $normal.topmost; noActivate = $topmost.noActivate } | ConvertTo-Json -Compress
} finally {
    $form.Close()
    $form.Dispose()
}
