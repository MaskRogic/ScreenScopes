'use strict';

// PowerShell child processes may inherit a PSModulePath containing incompatible PowerShell 7 modules.
const WINDOWS_POWERSHELL_ARCHIVE_IMPORT = "Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Archive\\Microsoft.PowerShell.Archive.psd1') -ErrorAction Stop";

module.exports = { WINDOWS_POWERSHELL_ARCHIVE_IMPORT };
