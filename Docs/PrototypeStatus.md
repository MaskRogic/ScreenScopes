# 屏幕示波器技术原型

本文说明公开原型的能力、限制和回归入口。当前状态以 [CurrentStatus.md](CurrentStatus.md) 为准。

## 运行

开发运行使用 `pnpm prototype`；分发运行请使用仓库根目录 `Start-ScreenScopes.cmd`（默认 DXGI）。窗口布局和设置保存到用户数据目录。首启显示测试彩条，框选后开始真实屏幕采样；也可导入参考图、暂停/继续和调整刷新率。

## 当前实现

- 三图共用同一份像素；直方图统计全部有效像素，示波器另行缩小采样。
- 提供 256 档 R/G/B、亮度和 RGB 合并统计，以及 HSL 矢量图和 LUMA/RGB/R/G/B 波形。
- 直方图统计全部有效像素；矢量图和波形使用比例缩放到 320 像素宽度的样本。亮度按 `floor(.2126R + .7152G + .0722B)` 分桶；跨屏空隙由有效性掩码排除。
- 参考图 B 可单独查看；来源控件提供 A/B，不提供用户可见的第三种 AB 来源模式。单独 B 矢量点保留原色实心显示，与 A 相同输入时使用相同点样式；诊断/内部 A+B 路径仍用轮廓区分来源。来源选择与图表叠加是不同操作。
- 默认 CSS 尺寸：组合 640×500、直方图 560×360、矢量图 390×470、波形图 560×360、紧凑面板 640×184。直方图模式变化保持 plot 区；点大小/密度按 DPR 缩放而不改变 320 采样宽度。
- 独立 Worker 计算统计和缩小采样。跨屏无效像素不进入统计，采样时忽略无效邻居。
- 定时按需请求截图；每次计算/绘制完成后才调度下一次，不积压更新。修改选区或采样设置后丢弃旧代次结果。
- 支持原生物理屏幕枚举、透明选区层和窗口重叠提示。

窗口拆分合并、布局保存、快捷键配置与便携 staging 已实现并有离线回归。用户机器上的窗口操作、跨设备恢复和硬件兼容性仍需分别试用，不能用 staging 成功代替真实环境验收。

## 性能与验证

`pnpm prototype:check` 检查界面、连续帧彩条绘制和已知颜色的统计/掩码。`pnpm prototype:benchmark` 沿捕获、IPC、Worker 分析和 Canvas 绘图路径测量持续性能；报告只保存计时和汇总，不保存屏幕图像。

`prototype/capture-experiments` 中的离线回归覆盖统计、采样、窗口生命周期、参考图导入和便携 staging。真实桌面拖动、边框排除、显示器热插拔/待机和不同硬件的长时间性能仍需独立试用。

## 验收矩阵的外部证据

`node prototype/capture-experiments/prototype-acceptance-matrix.cjs` 汇总 `.cache/verification/` 中的报告；可用 `--evidence-dir=<report-directory>` 选择其他本地报告目录。命令仍将汇总结果写入 `.cache/verification/prototype-acceptance-matrix.json`。历史报告必须先核对版本和环境，不能自动解释为当前代码的复测。

视觉对照与恢复需要独立报告；缺少报告时对应项保留 `pending`，不能用离线夹具统计通过替代：

- `reference-histogram-evidence.json`：`histogramModesPassed: true` 表示已核对各直方图模式。
- `reference-visual-evidence.json`：`status: "observed-from-reference-images"`、`complexFixturePending: false`，以及非空 `items` 数组中每项 `passed: true`，表示包括综合夹具在内的轨迹、颜色和网格对照已通过。
- `recovery-power-evidence.json`：`disconnectReconnectPassed: true` 和 `suspendResumePassed: true`，表示已核对显示器断开/重连和待机恢复。

这些字段记录已执行检查的结论，不应在未检查时手填为通过；矩阵本身不会执行真实桌面检查。报告不需要包含原始截图。矩阵闸门的离线回归为 `node prototype/capture-experiments/prototype-acceptance-matrix-regression.cjs`。
