# 独立屏幕示波器

独立 Windows 桌面工具，用于分析用户框选的屏幕显示结果，提供直方图、矢量示波器和波形图。支持跨显示器选区、图表自由摆放与布局保存，并提供可重复的参考图和离线回归。

当前实验版本以 [package.json](package.json) 的 `version` 为准。默认使用 DXGI 捕获，可组合或拆分图表窗口、切换屏幕与参考图，并保存布局。已验证的窗口、绘图行为及尚未覆盖的硬件场景见[当前状态](Docs/CurrentStatus.md)。

## 启动

从源码运行：按[构建说明](BUILDING.md)安装依赖并编译 DXGI worker，再在仓库目录执行 `pnpm prototype`。分发运行：解压便携目录并启动唯一入口 [Start-ScreenScopes.cmd](Start-ScreenScopes.cmd)，默认使用 DXGI，不需要安装 Node.js 或 pnpm。DXGI 初始化失败不会静默回退。开发脚本 [RunPrototype.cmd](RunPrototype.cmd) 仅用于原型调试。

点击“框选屏幕区域”后可尝试实际捕获。捕获来源或物理分辨率不可用时会明确暂停，不将空图或缩小截图当作完整像素结果。

[原型说明与验证状态](Docs/PrototypeStatus.md) 记录已完成工作和当前限制。

`pnpm prototype:benchmark` 可测量当前设备从捕获到绘制的耗时，不能据此判断其他设备的性能。屏幕与参考图的采样方法和准确性边界见[参考图比较](Docs/ReferenceComparison.md)。

## 阅读入口

- [源码构建](BUILDING.md)、[参与贡献](CONTRIBUTING.md)、[安全报告](SECURITY.md)及[发布流程](Docs/Releasing.md)。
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
