# Build from source

The supported target is Windows x64 with an SDR desktop. HDR, other operating systems, and other CPU architectures are not verified. A source checkout is not the ready-to-run portable application.

## Prerequisites

- Node.js 22.13.0 or newer (required by the pinned pnpm version); Node.js 24 is recommended.
- pnpm 11.25.0, as specified by `packageManager` in `package.json`.
- Visual Studio 2022 or newer Build Tools with **Desktop development with C++**, MSVC x64 tools, and a Windows 10/11 SDK.
- Windows PowerShell 5.1 or newer. Run all commands below from the extracted source root or repository root in a user-writable directory.

The runtime dependencies are Electron 44.10.1 and TypeScript 7.0.2. Their exact transitive versions and integrity values are in `pnpm-lock.yaml`. Initial installation requires access to the package registry and Electron download host.

Frozen installation with pnpm 11.25.0 was checked on Node.js 22.13.0 and Node.js 24. Installing dependencies alone does not verify that a compiler, SDK or usable desktop is present.

## Install, build, and run

```powershell
pnpm install --frozen-lockfile
pnpm setup:electron
pnpm build:worker
pnpm prototype
```

`build:worker` compiles `prototype/capture-experiments/native-dxgi-worker.cpp` into `.cache/dxgi-worker/native-dxgi-worker.exe`. The build script discovers the installed MSVC and Windows SDK tools; an x64 Native Tools developer terminal can also supply the compiler environment. Compiler or SDK failures must be resolved before starting the default DXGI backend. The application does not silently switch backends when DXGI initialization fails.

The experimental one-shot DXGI helper is separate from the shipping resident worker. To check that its compiler, headers and libraries work together, run the following command from the source root. It compiles the helper, exercises synthetic pixel data, and cleans up its temporary build. It does not capture the desktop.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File prototype/capture-experiments/build-native.ps1 -Mode self-check
```

The diagnostic helper searches the x64 developer environment or Visual Studio Installer (`vswhere`) for MSVC, and the Windows SDK environment or installed SDK roots for matching headers and x64 libraries. To select a nonstandard installation, pass `-MsvcRoot` (the versioned toolset directory containing `bin`, `include`, and `lib`), `-WindowsSdkRoot` (the directory containing `Include` and `Lib`), or `-WindowsSdkVersion` to this script. An explicit selection must exist; a missing toolchain is reported as a build failure, not a capture result.

## Local checks

```powershell
pnpm vector-sample:check
pnpm chart-readability:check
pnpm reference-fixtures:check
pnpm public-export:check
pnpm portable-check:check
pnpm portable-stage:check
pnpm portable-release:check
```

The release regression builds and extracts a temporary portable ZIP and verifies file integrity and the supplied source and license materials. It requires a built worker and installed Electron runtime. These checks do not establish compatibility with all GPUs, displays, or DPI settings. See `Docs/CurrentStatus.md` for the remaining acceptance work. `pnpm prototype:check` runs an Electron check and may require a usable interactive desktop.

## Build a portable distribution

Choose unused output paths; the release command refuses to overwrite an existing ZIP. For example:

```powershell
pnpm portable-release -- --stage=.cache/portable-release --out=.cache/ScreenScopes-Portable.zip
```

The output consists of the portable ZIP and its `.sha256` file. The portable directory contains the Electron runtime, the compiled worker, one root command launcher, upstream runtime notices, this project's `LICENSE`, `BUILDING.md`, and `SOURCE.zip` with `SOURCE.md` explaining how to obtain and rebuild the included corresponding project source. To run a modified version, build it from the extracted source and use its new portable output.

The source and binary must come from the same release state. Public downloads must retain the license texts, the matching source archive, and required upstream notices. General-purpose compilers, Windows system libraries, and unmodified development tools are installed separately. Builds are not claimed to be byte-for-byte reproducible; the release manifest records payload hashes. The full release procedure is in `Docs/Releasing.md` inside the source tree (extract `SOURCE.zip` first when reading from a portable package).
