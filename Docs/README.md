# Screen Scopes 文档索引

这些文档描述公开源码中的产品范围、实现边界、依赖、验证方法和已知限制。先阅读 [CurrentStatus.md](CurrentStatus.md)，再按任务阅读对应的技术文档。

## 产品与状态

- [源码构建](../BUILDING.md)、[贡献说明](../CONTRIBUTING.md)、[安全报告](../SECURITY.md)、[发布流程](Releasing.md)及[项目许可证](../LICENSE)。
- [CurrentStatus.md](CurrentStatus.md)：当前实现范围、默认捕获后端和未决风险。
- [ScreenScopesSpecification.md](ScreenScopesSpecification.md)：产品范围与验收基线。
- [PrototypeStatus.md](PrototypeStatus.md)：原型能力、限制和回归入口。
- [Dependencies.md](Dependencies.md)：依赖版本、许可位置和便携 staging 说明。
- [第三方组件声明](../THIRD_PARTY_NOTICES.md)：便携运行时及开发依赖的许可范围。
- [Usage.md](Usage.md)：开发启动和便携运行说明。

## 捕获与验证

- [DxgiResidentBackend.md](DxgiResidentBackend.md)：原生捕获协议和 worker 生命周期。
- [NativeCaptureRoute.md](NativeCaptureRoute.md)：Windows 捕获路线和设备绑定约束。
- [DisplayBinding.md](DisplayBinding.md)：显示设备绑定规则、验证方法与多屏限制。
- [CaptureExclusion.md](CaptureExclusion.md)：窗口捕获排除的实验状态、像素检查与限制。
- [MouseLatencyDiagnostic.md](MouseLatencyDiagnostic.md)：输入延迟诊断方法和限制。
- [WindowZOrder.md](WindowZOrder.md)：窗口置顶级别、显式控制和激活行为约束。

## 参考图与测试

- [ReferenceComparison.md](ReferenceComparison.md)：参考图、A/B 来源、统计采样与验证边界。
- [../Assets/ReferenceFixtures/README.md](../Assets/ReferenceFixtures/README.md)：确定性生成的测试图及用途。
- 本索引只链接公开源码树中的材料；本地验证报告位于 `.cache/verification/`，不作为公开源码文档，也不保证其他环境可复现。

## 阅读规则

1. 当前实现和验收状态以 [CurrentStatus.md](CurrentStatus.md) 为准。
2. 产品约束以 [ScreenScopesSpecification.md](ScreenScopesSpecification.md) 为基线。
3. 属性设置或诊断字段不等于捕获像素已经排除；使用前阅读 [CaptureExclusion.md](CaptureExclusion.md) 的限制，并在目标环境执行像素检查。
4. `.cache/verification/` 下的报告由本机运行生成，不能自动视为其他环境或其他版本的验收证据。
