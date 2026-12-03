# Screen Scopes

English first. 简体中文说明见下方「简体中文」一节。

Screen Scopes is a portable Windows screen-analysis tool for Windows 10/11 x64. Extract the complete folder to a location your account can write to (for example, Documents), then double-click `Start-ScreenScopes.cmd`. Run it as a standard user; administrator rights are not normally needed. The portable package includes Electron and the native DXGI capture worker, so no separate Node.js, pnpm, Visual Studio, C++ build tools, or Windows SDK installation is required.

The launcher and capture helper use Windows PowerShell 5.1 and the .NET Framework 4.x included with Windows 10/11. When the capture helper starts, `Add-Type` uses the .NET Framework 4.x C# compiler to compile and load the bundled `prototype/Desktop.cs`. You do not need to install a separate compiler, but this is still runtime compilation; if a policy blocks PowerShell scripts or dynamic compilation, the application or capture helper may fail to start. Ask your administrator for help rather than elevating the app, changing policy, or disabling protections. Keep both the extracted folder and `%TEMP%`/`%TMP%` writable. PowerShell may need temporary space while compiling the helper, and startup logs use the package's `.cache` folder or fall back to `%TEMP%\ScreenScopes`.

Choose **Select region** and drag around the screen area to analyze. The histogram, vectorscope, and waveform update from the selected region. Use the **A/B** control to switch between the live screen (A) and an imported reference image (B). Import a reference image from the reference pane; B remains available while viewing it, and switching back to A restores the previous running or paused capture state.

Open **⋯ (More settings) → Chart windows** in the main toolbar to detach individual charts, return them to the main window, or arrange the detached windows. The main panel retains region selection and A/B controls when all charts are detached.

The histogram counts all valid source pixels. The vectorscope and waveform use a 320-pixel-wide sample that preserves the source aspect ratio. Their sample counts need not match the histogram's pixel count. Double-click a detached chart's plot area or title icon to collapse it to a floating icon; double-click that icon to restore it. Mini and expanded windows share the title-icon anchor. Default CSS sizes are 640×500 combined, 560×360 histogram, 390×470 vectorscope, 560×360 waveform, and 640×184 compact.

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

## 简体中文

Screen Scopes 是适用于 Windows 10/11 x64 的便携屏幕分析工具。将整个文件夹解压到当前账户可写的位置（例如“文档”），然后双击 `Start-ScreenScopes.cmd`。请使用普通用户账户运行，通常不需要管理员权限。便携包已包含 Electron 和原生 DXGI 捕获 worker，无需另装 Node.js、pnpm、Visual Studio、C++ 构建工具或 Windows SDK。

启动器和捕获辅助程序使用 Windows 10/11 随附的 Windows PowerShell 5.1 和 .NET Framework 4.x。捕获辅助程序启动时，`Add-Type` 会调用 .NET Framework 4.x 的 C# 编译器来编译并加载随包提供的 `prototype/Desktop.cs`。无需另装编译器，但这仍是运行时编译：如果设备策略阻止 PowerShell 脚本或动态编译，应用或捕获辅助程序可能无法启动。请联系管理员，不要通过提权、修改策略或关闭防护来绕过限制。请确保解压目录和 `%TEMP%`/`%TMP%` 都可写。编译辅助程序可能需要临时空间；启动日志通常保存在包目录下的 `.cache`，必要时会改用 `%TEMP%\ScreenScopes`。

点击 **框选**，拖动选出要分析的画面。直方图、矢量示波器和波形图会随选区更新。从参考侧栏导入图片作为 B，再用 **A/B** 在实时屏幕选区（A）与参考图（B）之间切换。查看 B 时参考图会保留；切回 A 时按之前的运行或暂停状态恢复屏幕采样。

在主工具栏打开 **⋯（更多设置）→ 图表窗口**，即可拆分单张图表、收回图表或排列分离的窗口。即使所有图表都拆出，主面板仍可框选区域和切换 A/B。

直方图统计全部有效像素；矢量示波器和波形图使用保持来源宽高比、宽度为 320 像素的样本。样本数不一定与直方图统计的像素数相同。双击独立图表的绘图区或标题图标，可将图表收为悬浮图标；双击该图标可恢复，收起与展开以同一标题图标位置为锚点。默认 CSS 尺寸为：组合窗口 640×500、直方图 560×360、矢量示波器 390×470、波形图 560×360、紧凑模式 640×184。

用随 ZIP 一同提供的 SHA-256 校验文件核对 ZIP，解压到当前用户可写的目录，再从解压后的根目录运行 `Start-ScreenScopes.cmd --check`。它检查启动和合成数据绘制，不检查实际桌面捕获，也不验证所有显卡和显示器组合的兼容性。其他 ZIP 的检查结果不能作为这个 ZIP 的验收依据。

### 无法启动时

- 如果提示找不到 Electron，先核对 ZIP，再完整解压后启动，不要从 ZIP 预览中直接运行命令。
- 如果错误提到 `Add-Type`、`Desktop.cs` 或临时路径，请确认 Windows PowerShell 5.1 及系统内置的 .NET Framework 4.x 可用，并检查 `%TEMP%`/`%TMP%` 是否可写。启动日志位于 `.cache` 或 `%TEMP%\ScreenScopes`。
- 如果 DXGI 初始化或捕获失败，请确认当前是本地 Windows 10/11 x64 SDR 桌面，且显示驱动正常工作。其他显卡配置、HDR、远程会话和不同的显示器排列不保证兼容；`--check` 不测试真实捕获。

不要为绕过启动失败而关闭 Windows 防护、放宽系统或组织策略，或以管理员身份运行。请核对包的来源及 SHA-256，查看错误信息；如果受管设备阻止运行，请联系管理员。

### 许可证与源码

本项目的原创代码、文档和生成的参考测试图按 GNU GPL 第 3 版或任何后续版本（`GPL-3.0-or-later`）授权。可按该许可修改和再分发，包括用于商业目的。本程序不提供任何担保，包括适销性或特定用途适用性的默示担保；完整条款见 [LICENSE](../LICENSE)。

便携目录中附有 `SOURCE.zip`、`SOURCE.md` 和[源码构建说明（中英双语）](../BUILDING.md)。请将源码 ZIP 解压到另一个目录，以取得与包匹配的项目源码（包括原生 worker 和构建脚本）。第三方运行时保留上游许可证和声明。用户导入的图片保留其原有权利。

### 相关文档

- [使用指南（中英双语）](Usage.md)
- [依赖与运行时许可（英文）](Dependencies.md)
- [第三方组件声明（英文）](../THIRD_PARTY_NOTICES.md)
