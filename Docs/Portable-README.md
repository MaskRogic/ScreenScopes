# Screen Scopes

Screen Scopes is a portable Windows screen-analysis tool for Windows 10/11 x64. Extract the complete folder to a location your account can write to (for example, Documents), then double-click `Start-ScreenScopes.cmd`. Run it as a standard user; administrator rights are not normally needed. The portable package includes Electron and the native DXGI capture worker, so no separate Node.js, pnpm, Visual Studio, C++ build tools, or Windows SDK installation is required.

The launcher and capture helper use Windows PowerShell 5.1 and the .NET Framework 4.x included with Windows 10/11. When the capture helper starts, `Add-Type` uses the .NET Framework 4.x C# compiler to compile and load the bundled `prototype/Desktop.cs`. You do not need to install a separate compiler, but this is still runtime compilation; if a policy blocks PowerShell scripts or dynamic compilation, the application or capture helper may fail to start. Ask your administrator for help rather than elevating the app, changing policy, or disabling protections. Keep both the extracted folder and `%TEMP%`/`%TMP%` writable. PowerShell may need temporary space while compiling the helper, and startup logs use the package's `.cache` folder or fall back to `%TEMP%\ScreenScopes`.

Choose **Select region** and drag around the screen area to analyze. The histogram, vectorscope, and waveform update from the selected region. Use the **A/B** control to switch between the live screen (A) and an imported reference image (B). Import a reference image from the reference pane; B remains available while viewing it, and switching back to A resumes live capture.

Use the **Scope windows** controls to detach individual charts, return them to the main window, or arrange the detached windows. The main panel retains region selection and A/B controls when all charts are detached.

The histogram counts all valid source pixels. The vectorscope and waveform use a proportional 320-pixel-wide sample, so their sample count is not the full histogram count. Double-click a detached chart's plot area or title icon to collapse it to a floating icon; double-click that icon to restore it. Mini and expanded windows share the title-icon anchor. Default CSS sizes are 640×500 combined, 560×360 histogram, 390×470 vectorscope, 560×360 waveform, and 640×184 compact.

Verify the ZIP against its SHA-256 sidecar, extract it to a user-writable directory, and run `Start-ScreenScopes.cmd --check` from the extracted root. This checks startup and synthetic rendering, not real desktop capture or compatibility with every GPU and display arrangement. A result for a different ZIP is not evidence for this one.

## If it does not start

- If Electron is reported missing, verify the ZIP and extract the whole archive before starting it; do not run the command from inside the ZIP preview.
- If an error names `Add-Type`, `Desktop.cs`, or a temporary path, check that Windows PowerShell 5.1 and the built-in .NET Framework 4.x are available and that `%TEMP%`/`%TMP%` is writable. Startup logs are in `.cache` or `%TEMP%\ScreenScopes`.
- If DXGI initialization or capture fails, check that you are on a local Windows 10/11 x64 SDR desktop with a working display driver. Other GPU, HDR, remote-session, and display arrangements are not guaranteed; `--check` does not test real capture.

Do not disable Windows security protections or organizational controls, loosen system policy, or run as administrator just to work around a launch failure. Verify the package source and SHA-256, inspect the reported error, and ask your administrator if a managed device blocks it.

## License and source

The project's original code, documentation, and generated reference fixtures are free software under GNU GPL version 3 or any later version (`GPL-3.0-or-later`). You may redistribute and modify them under that license, including for commercial use. The program comes WITHOUT ANY WARRANTY, including implied warranties of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](../LICENSE) for the full terms.

The portable folder includes `SOURCE.zip`, `SOURCE.md`, and [BUILDING.md](../BUILDING.md). Extract `SOURCE.zip` into a separate directory to obtain the matching project source, including the native worker and build scripts. The third-party runtime retains its upstream licenses and notices. User-imported images retain their own rights.

## Documents

- [Usage](Usage.md)
- [Dependencies and runtime licenses](Dependencies.md)
- [Third-party notices](../THIRD_PARTY_NOTICES.md)
