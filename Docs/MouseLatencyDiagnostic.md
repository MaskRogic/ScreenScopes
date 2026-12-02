# 鼠标卡顿诊断

## 运行

在允许桌面捕获的交互式 Windows 会话中，从项目根目录运行：

警告：默认会显示 Electron 面板，按 Electron、DXGI 顺序各运行约 15 秒并读取真实桌面 32×32 区域；不注入 OS 输入。`--full` 会采集首个枚举显示器的完整物理分辨率。没有离线 `--self-check`，仅在接受窗口和实时采集时运行。

`--duration` 是每个后端的时长（5–60 秒）；`--backends=electron` 或 `--backends=dxgi` 可只测一种。tiny 默认模式实际固定为 2 Hz，`--rate` 不改变其调度频率；`--full` 下 `--rate` 才控制实际频率（1–5 Hz）。

```powershell
pnpm mouse-latency:diagnose -- --duration=15 --rate=2
```

Electron 因捕获权限失败时不会产出对照结果，应在同一已授权桌面重跑，不要把缺失结果当成 0ms。

摘要写入终端；每后端 JSON 报告包含选区坐标/计时元数据，不含原始像素。每次运行使用独立目录，通用 `performance.json` 最终保留最后一个后端的结果。

## 字段解释

- `electronCaptureProfile.sourcesMs` 直接计时 `desktopCapturer.getSources()`，其 thumbnail 尺寸仍是显示器物理分辨率；32×32 选区可用于观察其固定整屏成本。
- `eventLoopDelayMs` 是 Electron 主进程 Node 事件循环延迟分布，不是 OS 光标延迟。约 10ms 的 P50/P95 基线来自 10ms 采样分辨率，应结合最大值和不同后端差值解读。
- `rendererReceiveToAckMs` 是 renderer 收到帧至发送绘制 ACK 的时间，涵盖绘制和同步 UI 更新；`mainAndIpcRemainderMs` 是端到端 ACK 耗时扣除此 renderer 区间后的余量，不是纯 IPC 测量。
- `scopeLoad` 记录可见渲染目标、可见 view、弹出 Scope 数；结合 `actualRate` 比较不同 Scope 布局和 1–5Hz 频率。
- 这些进程内时钟不能断言系统鼠标是否卡顿。若 Windows 光标移动仍顿、但键盘和应用内按钮不顿，需要另用 OS 指针轨迹/输入延迟探针及同步视频或人工观测；若只有应用控件迟缓，再结合 event-loop 与 renderer 指标定位。

## 已有实测结论

授权桌面上的 Electron 短测曾包含启动与 warmup；后续测量修正了 event-loop 统计起点并隔离了报告文件。现有测量的定性结论是：全屏与小区域场景中 `getSources()` 都占捕获耗时的主要部分；裁剪/复制耗时随像素面积变化，但不是这些短测中的主要开销。样本量有限，不能用于吞吐验收；目前也没有 `rendererReceiveToAckMs` 长尾的证据可供归因。Node event-loop delay 只能说明主进程任务迟滞，不能等同 Windows OS 鼠标延迟。

DXGI 静态选区检查获得的 fresh frame 样本不足以支持帧率、耗时或 Electron A/B 结论，因为静态桌面复用帧会被 freshness 闸门过滤。已有 DXGI 几何与恢复相关回归可支持相应逻辑路径，但不构成硬件准确性验收；也没有验证动画/运动画面下的持续延迟。

这些短测不足以比较后端吞吐或决定默认后端。当前 tiny 模式的 `--rate=5` 不会改变实际 2 Hz 调度；只有 `--full --rate=5` 才按 5 Hz 采样，但会读取完整首屏。复测时应让授权桌面目标区域持续发生可见变化，并同步观察系统指针及应用按键/点击反馈；同时检查 fresh-frame 样本、event-loop 指标与像素准确性。

## 当前假设

1. `getSources()` 在每帧仍生成整屏 thumbnail，是小选区也卡顿的候选原因；由 `sourcesMs` 在 32×32 Electron 测量中验证。
2. Electron 同步 native image 裁剪/读回或转换阻塞主线程；若成立，Electron 的 `eventLoopDelayMs` 和 `bitmapAndCropMs` 会随捕获阶段升高，而 DXGI 对照明显较低。
3. 分析之后的主进程调度或 IPC 回传有长尾；若成立，分析耗时较低但 `mainAndIpcRemainderMs` 或 event-loop 最大值偏高。
4. Canvas 绘制成本随可见 Scope 和刷新率放大；若成立，1/2/5Hz及不同停靠/弹出布局的 renderer ACK 耗时随目标数量变化。
5. 用户看到的系统光标延迟可能与应用进程内部时序不一致；当前 harness 无系统输入探针，不能确认或排除它。
