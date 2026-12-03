# Contributing

[English](#contributing) · [简体中文](#简体中文)

This is an experimental Windows screen-analysis application. Check [current status](Docs/CurrentStatus.md) and [build instructions](BUILDING.md) before changing capture, pixel statistics, or window behavior.

For a bug report, include the application version, Windows version, GPU model, display arrangement and scaling, reproduction steps, and expected versus observed behavior. Use a generated reference fixture when possible. Screen captures and diagnostic logs can contain private information; review and redact them before attaching them to a public issue.

Keep pull requests focused. Explain the behavior change and run the relevant regression scripts in `prototype/capture-experiments`. For native-worker changes, rebuild it and verify the portable output. State which checks ran, which failed, and which still require real hardware or desktop testing. Do not report synthetic checks as hardware acceptance.

Do not commit dependency directories, caches, executable builds, personal paths, original screen recordings, or private data. Keep public documentation and links repository-relative. Preserve existing copyright and license notices and identify any third-party material that a change introduces.

Unless explicitly agreed otherwise, contributions to the project's original material are submitted under GNU GPL version 3 or any later version (`GPL-3.0-or-later`), as described in [LICENSE](LICENSE). You must have the right to submit the contribution. Third-party components retain their own licenses.

## 简体中文

这是一个处于实验阶段的 Windows 屏幕分析应用。修改捕获、像素统计或窗口行为前，请先查看[当前状态](Docs/CurrentStatus.md)和[构建说明](BUILDING.md)。

报告问题时，请提供应用版本、Windows 版本、显卡型号、显示器的排列与缩放设置、复现步骤，以及预期行为和实际观察到的行为。尽量用程序生成的参考测试素材。屏幕截图和诊断日志可能包含隐私信息；附到公开 Issue 前，请先检查并移除或遮盖敏感内容。

请让每个 PR 聚焦于一项变更。说明行为有哪些变化，并运行 `prototype/capture-experiments` 中相关的回归脚本。若改动涉及原生 worker，请重新构建并验证生成的便携包。说明执行了哪些检查、哪些未通过，以及哪些仍需在真实硬件或桌面环境中验证。不要把合成测试结果当成真实硬件的验收结论。

不要提交依赖目录、缓存、可执行构建产物、个人机器上的路径、原始屏幕录像或私有数据。公开文档涉及仓库内文件时，请使用仓库内的相对路径；仓库内链接也应使用相对路径。保留现有版权声明和许可证声明，并标明变更引入的任何第三方材料。

除非另有明确约定，对本项目原创材料的贡献均按 [LICENSE](LICENSE) 所述，以 GNU GPL 第 3 版或任何后续版本（`GPL-3.0-or-later`）提交。你必须有权提交这些内容。第三方组件仍适用各自的许可证。
