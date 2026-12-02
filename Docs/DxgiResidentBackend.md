# DXGI 常驻实验后端协议

这是阶段 1 的原型协议，不是正式产品接口。产品默认使用 DXGI；`--backend=dxgi` 可显式指定，`gdi` 是备用路径，Electron 仅通过 `--backend=electron` 保留为诊断入口。未知后端名称直接报错，不静默回退。

主程序通过`resident-worker-contract.cjs`解析响应；每个pending请求绑定worker与操作。响应来自错误worker、未知ID、操作/长度不匹配、超时或进程输入错误时，该worker会被终止并清空其缓冲与请求，另一worker的请求保留。JSON头上限1MiB，单次像素payload上限512MiB；这是实验传输的显式资源边界，超过时拒绝，不缩小图像或降低统计精度。DXGI初始化响应的物理选区必须与请求逐项一致，采样必须带布尔`fresh`字段。

worker 启动后保持一个 D3D11 device/context、每个相交输出的 Desktop Duplication、staging texture 和内存帧缓冲。控制面是 UTF-8 JSON 行，像素面紧随 `kind=binary` 响应头发送，长度必须等于请求矩形的 `width*height*4`。像素不写入磁盘。

生命周期操作：`init(x,y,width,height)` 建立或重建当前选区资源；只保留与选区相交的输出，显示器之间的空隙不使请求失败，交给上层 segments/有效性掩码排除统计；`capture` 在单次 deadline 内尝试各输出的新 present，没有新 present 时复用该输出最近一次有效的内存帧并返回 `fresh=false`；`close` 结束会话。首次采样必须取得真实桌面 resource，pointer-only 更新不能充当有效帧。capture 校验 BGRA8、物理尺寸、row pitch 和 `ReleaseFrame` 返回值；DXGI access lost、device removed/reset/hung、尺寸不符、未知请求、非法尺寸、进程退出和协议损坏都返回失败，不能作为成功采样交给分析链路。access-lost/device 状态错误带 `code`、`recoverable=true` 和 `action=reinitialize`，worker 同时清空失效输出资源；主进程丢弃初始化缓存、暂停并提示重新框选，下一次 `init` 重新枚举适配器/输出，不复用旧 duplication。

当前接线只在捕获后端为 DXGI 时启动 worker，并在选区改变时重新初始化。当前只接受 `DXGI_MODE_ROTATION_IDENTITY`；非 identity 输出明确拒绝，不承诺旋转支持。跨屏同步、旋转、HDR 和完整性能仍未验收；断开/恢复与待机恢复已有实测记录，下一步只整理其最终验收矩阵，不重复硬件干扰测试。

worker 启动时优先请求进程级 `PER_MONITOR_AWARE_V2`。Windows 若因进程上下文已固定返回 `ERROR_ACCESS_DENIED`，这不直接等于失败：若当前线程已经有效 PMv2，诊断 scope 为 `already-effective`；否则 worker 在线程上设置 PMv2，验证 `AreDpiAwarenessContextsEqual`，并在整个 worker 线程生命周期内保留 override，退出时恢复原上下文。任何线程设置或验证失败都明确拒绝初始化；不会把线程级成功冒充进程级成功。`init` 成功响应包含 `dpiScope`，值为 `process`、`thread` 或 `already-effective`。

`resident-dpi-selfcheck.cjs` 通过 worker 的 `--dpi-self-check` 入口离线覆盖进程与线程 DPI awareness 的成功、拒绝和验证失败分支；这些检查直接调用生产 setup 逻辑的 mock API seam。`resident-worker-interactive.ps1` 只作交互桌面流程回归：控制输出统一从 stdout `BaseStream` 读取，payload 只在内存中校验长度，脚本会检查 capture 响应、暂停期间无主动输出、重启后的 physical output 几何、DPI awareness、response id/status 和进程退出码。隔离会话若 `DuplicateOutput` 返回 `0x80070005 (E_ACCESSDENIED)`，报告必须是 `status=failed`，不能解释为通过。

已有交互桌面流程检查覆盖线程 DPI awareness、物理尺寸与 payload 长度核对，以及关闭/重启清理；这只证明脚本路径的流程行为，不构成分辨率、显示器拓扑或像素准确性的硬件验收。脚本的空闲无输出检查也不等于 Electron 主程序的暂停/恢复交互验收。协议离线回归为 `resident-worker-contract-regression.cjs`。小区域实链路已完成分析/绘制 ACK，只作为接线证据，不作为准确性或性能验收。

主程序的pending init按请求串行化；成功结果只有在当前generation/source/rect仍匹配时才提交选区缓存。暂停、调速和边框变化保留当前选区init，完成时遵循当前运行意图；旧初始化不会强制恢复运行。切换到彩条/参考图后释放旧init会恢复当前来源调度；旧capture拒绝不暂停新代次，旧frameId的ACK不清除新帧。持久化回归见`resident-main-lifecycle-regression.cjs`及`resident-worker-main-vm-regression.cjs`，均调用实际`main.cjs`闭包。

授权桌面已有 `node prototype/capture-experiments/resident-electron-smoke.cjs` 的真实窗口流程记录，覆盖暂停/继续后的采样与 ACK，以及应用退出时辅助进程清理。脚本只输出聚合诊断，不保存原始像素；本地报告 `.cache/verification/resident-electron-smoke.json` 不随源码分发。该结果仅代表小范围流程检查，不能代替完整准确性、多显示器/恢复或性能验收。

原生请求使用严格JSON/schema解析：init/capture/close校验必需字段、重复/未知字段、整数类型、正的JS安全ID及尾随数据；支持空白、字段顺序和JSON转义。请求行上限16KiB，区域payload上限512MiB；capture尺寸可省略，提供时必须成对且与已初始化区域一致。坐标运算前验证范围，错误诊断不回显解码后的控制字符。`--request-self-check`和`resident-request-schema-regression.cjs`覆盖 schema 与真实 worker 的畸形输入路径；已有回归检查通过，也覆盖初始化/重启和上述 Electron 实链路流程。

阶段 1 失败回归已增强：`resident-worker-main-vm-regression.cjs` 每个场景独立加载实际 main 闭包，以虚拟计时器执行 `callNative` 实际注册的 30000ms 回调，核对 DXGI 请求拒绝、进程终止、缓冲/半帧状态清空，同时 native 待处理请求仍可完成。另覆盖真实解析器收到半帧后调用退出失败路径，以及 stdin 写入回调错误；半帧不能交付成功。这里的退出路径由测试直接调用，不代替真实子进程 exit 事件验证。VM 诊断还验证了同步 write 抛错，以及采样期间换区后丢弃旧成功结果、只交付当前 generation 的有效结果；后者尚不是实际 Electron 选区/OS 鼠标拖拽验收。

`resident-electron-selection-smoke.cjs`默认是实时 DXGI smoke，不是离线自检：它会显示 Electron 面板/选择覆盖层，并读取两个桌面小选区的真实像素；坐标由 harness 注入，不移动系统光标、不发送 OS 输入，原始像素不落盘。报告 `.cache/verification/resident-electron-selection-smoke.json` 只含几何、状态与计数。仅在接受桌面窗口和实时采集的交互会话运行；没有 `--self-check` 模式。

显式 `--os-input` 会将覆盖层置前、移动真实光标并注入 User32 鼠标/Escape 输入（首个选区覆盖所选显示器）；结束时尽力恢复光标，但不恢复原前台窗口，报告包含输入轨迹。该模式可能打断操作，不要在活动工作期间运行。

采样期间换区的旧成功响应已加入`resident-main-lifecycle-regression.cjs`持久化回归：旧 frame 不发送，新 init 完成后调度新 capture，并只交付当前代次结果。VM 回归入口有真实 watchdog；抑制 pending 拒绝的内存负对照会明确失败，避免虚拟计时器下未完成 promise 造成静默成功。

现有 selection/lifecycle 流程回归覆盖快速换区、中间 init 失败、取消时保留既有选区与暂停意图，以及最小化/恢复处理；相关流程检查通过。本地聚合报告不随源码分发。OS 鼠标真实拖动和 Escape 按键仍未验证；坐标注入与窗口 API 测试不等于输入命中测试。

补充：selection smoke 的 launcher 在带有 `--os-input` 等附加参数时会保留默认 `--backend=dxgi`，避免误以 Electron 后端启动后等待 DXGI init。Windows 的 `screen.getCursorScreenPoint()` 返回 DIP 坐标，主进程在选择边界统一调用 `dipToScreenPoint()` 转换为物理屏幕像素；生命周期回归覆盖缩放场景下的单次转换。无 OS 输入的 selection matrix 流程检查通过；自动化真实鼠标注入仍受焦点和坐标精度影响，暂不把它记为 OS 鼠标验收通过。

可重跑入口（后两项显示窗口并采集；selection smoke 默认不注入 OS 输入，但仍读取实时桌面像素）：

```powershell
node prototype/capture-experiments/resident-worker-main-vm-regression.cjs
node prototype/capture-experiments/resident-main-lifecycle-regression.cjs
node prototype/capture-experiments/resident-worker-contract-regression.cjs
node prototype/capture-experiments/resident-electron-smoke.cjs
node prototype/capture-experiments/resident-electron-selection-smoke.cjs
```

真实系统输入复核使用同一 smoke harness 的显式模式。只有确认允许抢前台和注入输入后才运行；它会移动系统鼠标并发送按下/移动/释放或 Escape，结束时尝试恢复原光标位置，但不恢复原前台窗口：

```powershell
node prototype/capture-experiments/resident-electron-selection-smoke.cjs --os-input
```

该模式必须在普通交互桌面运行，不能在锁屏或远程无交互会话中当作通过。报告中的 `cursorInput` 为 `real OS mouse/keyboard input via user32` 才表示实际走了系统输入；默认命令仍是注入坐标的生命周期回归，但不是离线测试。不要在需要精确鼠标焦点的工作期间运行。
