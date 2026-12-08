# 独立屏幕示波器

[简体中文](#独立屏幕示波器) · [English](#english)

独立 Windows 桌面工具，用于分析用户框选的屏幕显示结果，提供直方图、矢量示波器和波形图。支持跨显示器选区、图表自由摆放与布局保存，并提供可重复的参考图和离线回归。

当前实验版本以 [package.json](package.json) 的 `version` 为准。默认使用 DXGI 捕获，可组合或拆分图表窗口、切换屏幕与参考图，并保存布局。已验证的窗口、绘图行为及尚未覆盖的硬件场景见[当前状态](Docs/CurrentStatus.md)。

## 下载实验版便携包

[下载 Windows x64 便携 ZIP](https://github.com/MaskRogic/ScreenScopes/releases/download/v0.1.1-experimental.20261118/ScreenScopes-v0.1.1-experimental.20261118-windows-x64-portable.zip) · [SHA-256 校验文件](https://github.com/MaskRogic/ScreenScopes/releases/download/v0.1.1-experimental.20261118/ScreenScopes-v0.1.1-experimental.20261118-windows-x64-portable.zip.sha256) · [版本页与全部资产](https://github.com/MaskRogic/ScreenScopes/releases/tag/v0.1.1-experimental.20261118)

该版本仍处于实验阶段，不是稳定版。这个精确候选版本尚未在干净的 Windows x64 普通用户环境验证首次启动，也尚未验证真实桌面 DXGI 捕获。只有 Windows x64 便携 ZIP 是可直接运行的应用；GitHub 源码归档不是可运行程序，需按[构建说明](BUILDING.md)构建。检查结果与限制见[当前状态](Docs/CurrentStatus.md)。

## 启动

从源码运行：按[构建说明](BUILDING.md)安装依赖并编译 DXGI worker，再在仓库目录执行 `pnpm prototype`。分发运行：解压便携目录并启动唯一入口 [Start-ScreenScopes.cmd](Start-ScreenScopes.cmd)，默认使用 DXGI，不需要安装 Node.js 或 pnpm。DXGI 初始化失败不会静默回退。开发脚本 [RunPrototype.cmd](RunPrototype.cmd) 仅用于原型调试。

点击“框选”后可尝试实际捕获。捕获来源或物理分辨率不可用时会明确暂停，不将空图或缩小截图当作完整像素结果。

[原型说明与验证状态](Docs/PrototypeStatus.md) 记录已完成工作和当前限制。

`pnpm prototype:benchmark` 可测量当前设备从捕获到绘制的耗时，不能据此判断其他设备的性能。屏幕与参考图的采样方法和准确性边界见[参考图比较](Docs/ReferenceComparison.md)。

## 阅读入口

- [使用指南](Docs/Usage.md)、[便携包说明](Docs/Portable-README.md)和[文档索引](Docs/README.md)（中英双语）。
- [源码构建](BUILDING.md)、[参与贡献](CONTRIBUTING.md)、[安全报告](SECURITY.md)（中英双语）；[发布流程](Docs/Releasing.md)（仅英文）。
- [第一版需求与验收](Docs/ScreenScopesSpecification.md)：产品范围与验收基准。
- [当前状态](Docs/CurrentStatus.md)：实现状态和未决风险。
- [依赖与许可记录](Docs/Dependencies.md)：固定版本、安装方式和许可位置。
- [第三方组件声明](THIRD_PARTY_NOTICES.md)：便携运行时与开发依赖的许可范围。
- [原型说明](Docs/PrototypeStatus.md)：原型能力、限制和验证入口。
- [参考图与屏幕来源](Docs/ReferenceComparison.md)：来源切换、统计采样与验证边界。
- [DXGI 后端说明](Docs/DxgiResidentBackend.md)：默认原生捕获后端的协议和生命周期。

## 参考图

`Assets/ReferenceFixtures` 包含确定性生成的测试图。可使用 `pnpm reference-fixtures:generate` 重新生成，并使用对应的回归命令检查统计和图表输入。

## 许可证

除另有许可声明的第三方内容外，本仓库的原创代码、文档及生成的参考测试图按 **GNU GPL 第 3 版或任何后续版本**（`GPL-3.0-or-later`）授权。完整条款见 [LICENSE](LICENSE)。允许使用、修改、再分发及商业使用；对外分发基于本项目的衍生程序时，须遵守 GPL 的相应源码提供、许可及通知义务。仅在内部修改而不分发，通常不要求公开源码。

本程序不提供任何担保，包括适销性或特定用途适用性的默示担保，具体以许可证为准。第三方组件保留各自的许可证及版权声明，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。屏幕捕获结果及用户导入的图片不会仅因被本程序处理而自动改用本项目许可。

## English

Screen Scopes is a standalone Windows desktop tool for analyzing a selected screen region using a histogram, vectorscope, and waveform. It supports selections spanning multiple displays, movable chart windows, saved layouts, reproducible reference images, and offline regression checks.

This is an experimental version; see [package.json](package.json) for the version number. DXGI is the default capture backend. You can combine or detach chart windows, switch between the live screen and a reference image, and save your layout. See [Current status (Chinese)](Docs/CurrentStatus.md) for verified behavior and hardware scenarios that have not yet been covered.

### Download the experimental portable build

[Download the Windows x64 portable ZIP](https://github.com/MaskRogic/ScreenScopes/releases/download/v0.1.1-experimental.20261118/ScreenScopes-v0.1.1-experimental.20261118-windows-x64-portable.zip) · [SHA-256 sidecar](https://github.com/MaskRogic/ScreenScopes/releases/download/v0.1.1-experimental.20261118/ScreenScopes-v0.1.1-experimental.20261118-windows-x64-portable.zip.sha256) · [Release page and all assets](https://github.com/MaskRogic/ScreenScopes/releases/tag/v0.1.1-experimental.20261118)

This candidate remains experimental, not stable. The exact build has not been verified for first startup in a clean Windows x64 standard-user environment or for real desktop capture through DXGI. The portable ZIP is the runnable application; GitHub source archives are source only and must be built using [BUILDING.md](BUILDING.md). See [Current status (Chinese)](Docs/CurrentStatus.md) for evidence and limitations.

### Getting started

- **From source:** Follow the [build instructions](BUILDING.md) to install dependencies and build the DXGI worker, then run `pnpm prototype` from the repository. [RunPrototype.cmd](RunPrototype.cmd) is for prototype development only.
- **From a portable package:** Extract the whole folder and run its only launcher, [Start-ScreenScopes.cmd](Start-ScreenScopes.cmd). It uses DXGI by default and does not require a separate Node.js or pnpm installation. If DXGI initialization fails, the app reports it instead of silently switching backends. See the [portable guide (English and Chinese)](Docs/Portable-README.md).
- **To start capturing:** Choose **Select region** and drag across the area to analyze. If the capture source or its physical resolution is unavailable, the app pauses and makes that clear. Blank or downscaled screenshots are not treated as full-resolution pixel results.

The [usage guide (English and Chinese)](Docs/Usage.md) covers A/B comparison and chart windows. See [Prototype status (Chinese)](Docs/PrototypeStatus.md) for current capabilities and limitations. Run `pnpm prototype:benchmark` to measure capture-to-render time on your device; those results do not establish performance on other devices. See [Reference comparison (Chinese)](Docs/ReferenceComparison.md) for sampling methods and accuracy limits.

### Documentation

- [Documentation index (English and Chinese)](Docs/README.md)
- [Building](BUILDING.md), [Contributing](CONTRIBUTING.md), and [Security reporting](SECURITY.md) (English and Chinese)
- [Releasing](Docs/Releasing.md) (English)
- [Version 1 specification and acceptance criteria](Docs/ScreenScopesSpecification.md), [Current status](Docs/CurrentStatus.md), [Prototype status](Docs/PrototypeStatus.md), [Reference comparison](Docs/ReferenceComparison.md), and [DXGI backend protocol](Docs/DxgiResidentBackend.md) (Chinese)
- [Dependencies and licenses](Docs/Dependencies.md) and [Third-party notices](THIRD_PARTY_NOTICES.md) (English)

### Reference images

[Assets/ReferenceFixtures](Assets/ReferenceFixtures) contains deterministically generated test images. Run `pnpm reference-fixtures:generate` to regenerate them and use the relevant regression checks to verify statistics and chart inputs.

### License

Except for separately licensed third-party material, this project's original code, documentation, and generated reference fixtures are licensed under the **GNU General Public License, version 3 or any later version** (`GPL-3.0-or-later`). See [LICENSE](LICENSE) for the full terms. Use, modification, redistribution, and commercial use are allowed under the license. If you distribute a derivative program, follow the GPL's applicable source, licensing, and notice requirements. Private modifications that are not distributed generally do not require public source disclosure.

The program comes without any warranty, including implied warranties of merchantability or fitness for a particular purpose; see the license for details. Third-party components retain their own licenses and copyright notices, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Screen captures and user-imported images do not become subject to the project's license merely because the app processes them.
