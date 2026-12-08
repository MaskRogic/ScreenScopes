# Build from source

[English](#build-from-source) · [简体中文](#简体中文)

The supported target is Windows x64 with an SDR desktop. HDR, other operating systems, and other CPU architectures are not verified. A source checkout is not the ready-to-run portable application.

## Prerequisites

- Node.js 22.13.0 or newer (required by the pinned pnpm version); Node.js 24 is recommended.
- pnpm 11.25.0, as specified by `packageManager` in `package.json`.
- Visual Studio 2022 or newer Build Tools with **Desktop development with C++**, MSVC x64 tools, and a Windows 10/11 SDK.
- Windows PowerShell 5.1 or newer. Run all commands below from the extracted source root or repository root in a user-writable directory.

The runtime dependencies are Electron 44.12.1 and TypeScript 7.0.2. Their exact transitive versions and integrity values are in `pnpm-lock.yaml`. Initial installation requires access to the package registry and Electron download host.

Frozen installation with pnpm 11.25.0 was previously checked on Node.js 22.13.0 and Node.js 24; that check predates the current Electron pin, so repeat it for a release candidate after the package-age policy permits installation. Installing dependencies alone does not verify that a compiler, SDK or usable desktop is present.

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

## 简体中文

### 从源码构建

支持的目标环境是 Windows x64 的 SDR 桌面。HDR、其他操作系统及其他 CPU 架构尚未验证。源码检出目录不是可直接运行的便携应用。

### 前置要求

- Node.js 22.13.0 或更高版本（固定版本的 pnpm 有此要求）；推荐 Node.js 24。
- pnpm 11.25.0，以 `package.json` 中的 `packageManager` 为准。
- Visual Studio 2022 或更新版本的 Build Tools，安装 **使用 C++ 的桌面开发（Desktop development with C++）**、MSVC x64 工具及 Windows 10/11 SDK。
- Windows PowerShell 5.1 或更高版本。请将源码放在当前用户可写的位置，并在解压后的源码根目录或 Git 仓库根目录运行以下命令。

项目依赖 Electron 44.12.1 和 TypeScript 7.0.2；间接依赖的确切版本及完整性校验值见 `pnpm-lock.yaml`。首次安装需要访问包注册表和 Electron 下载站点。

此前已在 Node.js 22.13.0 和 Node.js 24 上使用 pnpm 11.25.0 按锁文件安装依赖；该检查早于当前 Electron 固定版本，因此发布候选版本在符合包发布时间策略后还需重新验证。仅安装依赖，并不能确认编译器、SDK 或可用的桌面会话是否就绪。

### 安装、构建和运行

```powershell
pnpm install --frozen-lockfile
pnpm setup:electron
pnpm build:worker
pnpm prototype
```

`build:worker` 将 `prototype/capture-experiments/native-dxgi-worker.cpp` 编译为 `.cache/dxgi-worker/native-dxgi-worker.exe`。构建脚本会查找已安装的 MSVC 和 Windows SDK 工具，也可以在 x64 Native Tools 开发者终端中运行，让终端提供编译环境。请先解决编译器或 SDK 的问题，再启动默认的 DXGI 后端。若 DXGI 初始化失败，应用不会静默切换后端。

实验性的单次 DXGI 辅助程序与便携包附带的常驻 worker 是独立的。要检查编译器、头文件和库能否配合使用，请从源码根目录运行以下命令。该命令会编译辅助程序、用合成像素数据进行自检，然后清理临时构建产物；不会捕获桌面。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File prototype/capture-experiments/build-native.ps1 -Mode self-check
```

诊断脚本会从 x64 开发环境或 Visual Studio Installer（通过 `vswhere`）查找 MSVC，再从 Windows SDK 环境或已安装 SDK 的根目录查找匹配的头文件和 x64 库。若工具链装在非标准位置，可向脚本传入 `-MsvcRoot`（包含 `bin`、`include` 和 `lib` 的带版本号工具集目录）、`-WindowsSdkRoot`（包含 `Include` 和 `Lib` 的目录）或 `-WindowsSdkVersion`。显式指定的位置或版本必须存在。缺少工具链会报告为构建失败，不是捕获测试的结果。

### 本地检查

```powershell
pnpm vector-sample:check
pnpm chart-readability:check
pnpm reference-fixtures:check
pnpm public-export:check
pnpm portable-check:check
pnpm portable-stage:check
pnpm portable-release:check
```

发布回归会生成并解压临时便携 ZIP，检查文件完整性以及随包提供的源码与许可材料。它需要已编译的 worker 和已安装的 Electron 运行时。这些检查不能证明所有显卡、显示器或 DPI 设置都兼容；尚待完成的验收见 `Docs/CurrentStatus.md`。`pnpm prototype:check` 会运行 Electron 检查，可能需要可交互的桌面会话。

### 构建便携包

请选择未使用的输出路径；发布命令不会覆盖已有的 ZIP。例如：

```powershell
pnpm portable-release -- --stage=.cache/portable-release --out=.cache/ScreenScopes-Portable.zip
```

命令会输出便携 ZIP 和对应的 `.sha256` 文件。便携目录包含 Electron 运行时、编译后的 worker、一个位于根目录的命令启动入口、上游运行时声明、本项目的 `LICENSE`、`BUILDING.md` 和对应源码包 `SOURCE.zip`。`SOURCE.md` 说明如何取得并重新构建随包附带的对应源码。要运行修改版，请从解压后的源码重新构建，再使用新生成的便携包。

源码和二进制文件必须对应同一发布状态。公开下载包必须保留许可正文、匹配的源码包和必需的上游声明。通用编译器、Windows 系统库及未经修改的开发工具需要另行安装。不保证不同构建的产物逐字节一致；发布清单记录包内文件的哈希。完整发布流程见源码树中的 `Docs/Releasing.md`（如果手头只有便携包，请先解压 `SOURCE.zip`）。
