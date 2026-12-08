# Dependencies and Licenses

The project's original code, documentation, and generated reference fixtures use [GNU GPL version 3 or any later version](../LICENSE) (`GPL-3.0-or-later`). Third-party components retain their own licenses.

The portable package includes the Electron runtime and the native DXGI capture worker. Recipients do not need to install Node.js, pnpm, Visual Studio, or the Windows SDK.

## Portable runtime requirements

The supported portable target is a Windows 10/11 x64 desktop, run under a regular user account. The launcher and capture helper use Windows PowerShell 5.1. When the capture helper starts, PowerShell's `Add-Type` uses the .NET Framework 4.x C# compiler supplied with Windows 10/11 to compile and load the bundled `prototype/Desktop.cs` helper. No separate compiler, Visual Studio, or SDK installation is needed, but the helper is still compiled at runtime; policies that block PowerShell scripts or dynamic compilation may prevent the application or capture helper from starting. Do not elevate the app, weaken policy, or disable protections to work around such a block; ask the device administrator. Node.js and pnpm are build-time tools, not portable runtime requirements.

Extract the complete package to a directory writable by the current user, and keep `%TEMP%`/`%TMP%` writable for PowerShell's helper loading and temporary files. The launcher writes diagnostics under the package's `.cache` directory and falls back to `%TEMP%\ScreenScopes` if that directory cannot be used. Building from source has the separate prerequisites in [BUILDING.md](../BUILDING.md).

Electron and Chromium license texts are included beside the runtime in `runtime/LICENSE` and `runtime/LICENSES.chromium.html`. The package-level [third-party notices](../THIRD_PARTY_NOTICES.md) describe the included components and their attribution.

From a source checkout, follow [BUILDING.md](../BUILDING.md): install the frozen dependencies, download Electron, and compile the native worker. From a portable package, read its root `BUILDING.md` and `SOURCE.md` and extract `SOURCE.zip` into a separate directory to rebuild the matching source. The `runtime/` paths above refer to the portable layout; installed dependency notices in a source checkout are under `node_modules/electron/dist/`.

Direct dependencies are Electron 44.12.1 (MIT plus bundled component licenses) and TypeScript 7.0.2 (Apache-2.0). Full versions and integrity values are pinned in `package.json` and `pnpm-lock.yaml`. Review `pnpm licenses list` and `pnpm audit` whenever the lockfile changes and before release.
