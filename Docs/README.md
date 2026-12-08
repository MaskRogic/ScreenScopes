# Screen Scopes 文档索引

[简体中文](#screen-scopes-文档索引) · [English](#english)

这些文档描述公开源码中的产品范围、实现边界、依赖、验证方法和已知限制。先阅读 [CurrentStatus.md](CurrentStatus.md)，再按任务阅读对应的技术文档。 各条目旁已标明可用语言。

## 产品与状态

- [项目首页](../README.md)、[使用指南](Usage.md)与[便携包说明](Portable-README.md)（中英双语）：项目介绍、日常操作、便携启动与故障排查。
- [源码构建](../BUILDING.md)、[贡献说明](../CONTRIBUTING.md)、[安全报告](../SECURITY.md)（中英双语）。
- [发布流程](Releasing.md)及[项目许可证](../LICENSE)（仅英文）。
- [CurrentStatus.md](CurrentStatus.md)（仅中文）：当前实现范围、默认捕获后端、未决风险及带日期的公开实验版发布证据。
- [ScreenScopesSpecification.md](ScreenScopesSpecification.md)（仅中文）：产品范围与验收基线。
- [PrototypeStatus.md](PrototypeStatus.md)（仅中文）：原型能力、限制和回归入口。
- [Dependencies.md](Dependencies.md)（仅英文）：依赖版本、许可位置和便携 staging 说明。
- [第三方组件声明](../THIRD_PARTY_NOTICES.md)（仅英文）：便携运行时及开发依赖的许可范围。

## 捕获与验证

- [DxgiResidentBackend.md](DxgiResidentBackend.md)（仅中文）：原生捕获协议和 worker 生命周期。
- [NativeCaptureRoute.md](NativeCaptureRoute.md)（以中文为主，无完整英文版）：Windows 捕获路线和设备绑定约束。
- [DisplayBinding.md](DisplayBinding.md)（仅中文）：显示设备绑定规则、验证方法与多屏限制。
- [CaptureExclusion.md](CaptureExclusion.md)（仅中文）：窗口捕获排除的实验状态、像素检查与限制。
- [MouseLatencyDiagnostic.md](MouseLatencyDiagnostic.md)（仅中文）：输入延迟诊断方法和限制。
- [WindowZOrder.md](WindowZOrder.md)（仅英文）：窗口置顶级别、显式控制和激活行为约束。

## 参考图与测试

- [ReferenceComparison.md](ReferenceComparison.md)（仅中文）：参考图、A/B 来源、统计采样与验证边界。
- [../Assets/ReferenceFixtures/README.md](../Assets/ReferenceFixtures/README.md)（仅中文）：确定性生成的测试图及用途。
- 本索引只链接公开源码树中的材料；本地验证报告位于 `.cache/verification/`，不作为公开源码文档，也不保证其他环境可复现。

## 阅读规则

1. 当前实现和验收状态以 [CurrentStatus.md](CurrentStatus.md) 为准。
2. 产品约束以 [ScreenScopesSpecification.md](ScreenScopesSpecification.md) 为基线。
3. 属性设置或诊断字段不等于捕获像素已经排除；使用前阅读 [CaptureExclusion.md](CaptureExclusion.md) 的限制，并在目标环境执行像素检查。
4. `.cache/verification/` 下的报告由本机运行生成，不能自动视为其他环境或其他版本的验收证据。

## English

These documents describe the public source tree's product scope, implementation limits, dependencies, verification methods, and known issues. Start with [Current status (Chinese)](CurrentStatus.md), then choose the guide relevant to your task. Language labels below indicate what is available today.

### Product and status

- [Project overview](../README.md), [Usage guide](Usage.md), and [Portable guide](Portable-README.md) (English and Chinese).
- [Build from source](../BUILDING.md), [Contributing](../CONTRIBUTING.md), and [Security reporting](../SECURITY.md) (English and Chinese).
- [Release procedure](Releasing.md) and [Project license](../LICENSE) (English).
- [Current status](CurrentStatus.md), [Version 1 specification and acceptance criteria](ScreenScopesSpecification.md), and [Prototype status](PrototypeStatus.md) (Chinese): what is implemented, dated release evidence, what is required, and what remains unverified.
- [Dependencies and licenses](Dependencies.md) and [Third-party notices](../THIRD_PARTY_NOTICES.md) (English): pinned versions, portable staging, and upstream license notices.

### Capture and verification

- [DXGI resident backend](DxgiResidentBackend.md) (Chinese): native capture protocol and worker lifecycle.
- [Native capture route](NativeCaptureRoute.md) (primarily Chinese): Windows capture paths and display binding constraints.
- [Display binding](DisplayBinding.md) (Chinese): binding rules, verification methods, and multi-display limits.
- [Capture exclusion](CaptureExclusion.md) (Chinese): experimental behavior, pixel checks, and limitations.
- [Mouse latency diagnostics](MouseLatencyDiagnostic.md) (Chinese): diagnostic method and limitations.
- [Window activation and topmost behavior](WindowZOrder.md) (English): window levels, explicit controls, and activation constraints.

### Reference images and tests

- [Reference comparison](ReferenceComparison.md) (Chinese): A/B sources, statistical sampling, and verification limits.
- [Reference fixture guide](../Assets/ReferenceFixtures/README.md) (Chinese): deterministically generated test images and their intended uses.

### How to read verification results

1. Use [Current status](CurrentStatus.md) for the current implementation and verification status, and the [version 1 specification](ScreenScopesSpecification.md) as the baseline for product requirements.
2. A window property or diagnostic flag is not evidence that pixels were excluded from capture. Read the [capture exclusion limits](CaptureExclusion.md) and run pixel checks in the intended environment.
3. Reports under `.cache/verification/` are generated locally and are not part of the public documentation. They do not establish verification for other systems or releases.
