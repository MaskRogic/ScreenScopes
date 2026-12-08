# Security

[English](#security) · [简体中文](#简体中文)

The project is experimental and has no long-term support release or guaranteed response time. Use the latest published version and review its known limitations before relying on it.

## Reporting a vulnerability

Private vulnerability reporting is currently enabled for this repository. Use GitHub's [Report a vulnerability form](https://github.com/MaskRogic/ScreenScopes/security/advisories/new) to submit details privately; GitHub sign-in may be required. If the form is unavailable to you, open a public issue asking for a private reporting channel without including exploit details, sensitive logs, credentials, or captured pixels. Wait for a private channel before sending those details.

A useful private report includes the affected version, reproduction conditions, impact, and a minimal generated fixture. Do not attach another person's screen content. Do not use public issues for confidential vulnerability details.

## Scope

Screen capture processes potentially sensitive pixels. Diagnostic files can contain display geometry, timing, and local paths; inspect them before sharing. Do not assume window-capture exclusion is effective merely because an API property was set. See [capture-exclusion limits and checks](Docs/CaptureExclusion.md).

Dependency advisories and license compliance are separate checks. Maintainers should run `pnpm audit` and review the Electron security releases before each release; a clean audit result is not a security guarantee.

## 简体中文

本项目处于实验阶段，不提供长期支持版本，也不承诺回应时限。请使用最新已发布版本，并在依赖它之前了解已知限制。

### 报告漏洞

目前此仓库已启用私密漏洞报告。请使用 GitHub 的[报告漏洞表单](https://github.com/MaskRogic/ScreenScopes/security/advisories/new)私下提交详情；可能需要先登录 GitHub。如果无法访问该表单，请开一个公开 Issue，仅请求提供私下报告渠道；不要在其中附上漏洞利用细节、敏感日志、凭据或捕获的屏幕像素。等获得私密渠道后，再提供这些细节。

私密报告应包含受影响的版本、复现条件、影响，以及尽可能精简的生成式测试素材。不要附上他人的屏幕内容，也不要通过公开 Issue 提交机密的漏洞细节。

### 安全范围

屏幕捕获会处理可能含有敏感信息的像素。诊断文件可能包含显示器的排列与尺寸、时间信息和本机路径，分享前请先检查。不要仅因设置了某个 API 属性，就认为窗口捕获排除功能已经生效。详见[窗口捕获排除的限制与检查方法](Docs/CaptureExclusion.md)。

依赖项的安全公告和许可证合规是两项独立的检查。维护者应在每次发布前运行 `pnpm audit`，并查阅 Electron 的安全发行说明。审计未报告问题，并不等于安全得到保证。
