# Native Capture Route

本文记录原生 Windows Graphics Capture（WGC）与 DXGI Desktop Duplication 路线的当前状态。这里的“能力探针”只检查本机工具链和系统组件，不代表已经成功捕获或读回任何屏幕像素。

## 当前结论

窗口实际位置与显示设备绑定已接通，当前应用默认入口为 DXGI。绑定规则、复现方法及多屏验证边界见 [显示设备绑定与验证](DisplayBinding.md)；当前验收状态以 [CurrentStatus.md](CurrentStatus.md) 为准。下述历史 blocked 记录不代表当前默认入口或新的实测结论。

当前路线为 `fixture-coordinate-blocked`：native 构建工具链已就绪，能力探针和交互桌面权限下的 `DuplicateOutput` 均已成功。隔离的 DXGI Desktop Duplication 原型可创建 D3D11 device、调用 `AcquireNextFrame`，并在明确传入 `--readback-meta` 时把 texture 复制到 staging resource 后 `Map` 读取摘要；它已作为默认应用后端，但仍没有完成 fixture 逐像素验收。

因此当前报告明确保持以下状态：

- `nativeReadbackAttempted: true` 只适用于 `readback-complete`；`timeout`、`DuplicateOutput` 失败和 `no-new-frame` 均保持 `false`。
- `pixelsPersisted: false`
- `acceptancePassed: false`
- `cursorExcluded: false`；native helper 使用 `not-composited-by-helper; pixel exclusion unverified`，表示 helper 没有合成 cursor，但没有证明桌面纹理中不存在系统 cursor。

没有用合成字节、GDI 结果或 Electron Canvas 结果冒充 WGC/DXGI 像素验收。一次真实 BGRA8 读回确认了 staging 复制与 `Map` 读取链路，并能汇总实际格式、尺寸、row pitch 与 alpha；这不等同于 fixture 像素通过。fixture 区域仍因物理坐标映射未对齐而未通过，不能把该差异解释为颜色格式失败。

## 探针文件

- [native-pixel-probe.cjs](../prototype/capture-experiments/native-pixel-probe.cjs)：Node 入口。先运行内存中的 BGRA 到 RGBA、row pitch、裁剪、alpha、负对照和 13×32 空隙掩码自检；默认模式调用 PowerShell helper 并写入 `.cache/verification/native-pixel-probe.json`。
- [native-pixel-probe.ps1](../prototype/capture-experiments/native-pixel-probe.ps1)：只读检查 `csc.exe`、WinMetadata、Windows SDK Include/Lib、Visual Studio `cl/link` 以及 `windowsapp.dll`、`d3d11.dll`、`dxgi.dll`。它不会启动窗口、创建捕获会话、编译临时代码或写入屏幕像素。
- [native-desktop-duplication.cpp](../prototype/capture-experiments/native-desktop-duplication.cpp)：隔离的 DXGI 原型。支持 self-check、`list-outputs`、capability、capture、按 output identity 选择、超时、物理局部区域和 fixture 聚合差分；读回只计算格式、尺寸、row pitch、alpha、RGB 汇总、FNV-1a 摘要和差分桶，不保存原始像素。
- [hold-pixel-fixture.cjs](../prototype/capture-experiments/hold-pixel-fixture.cjs)：只显示确定性 `512×320` SDR fixture，不启动捕获；核验 canvas 物理尺寸，并用窗口边缘的微小脉冲触发新桌面帧。
- [build-native.ps1](../prototype/capture-experiments/build-native.ps1)：使用 x64 BuildTools/SDK 编译 native 原型，临时 exe 位于带 PID 的 `.cache/verification` 子目录，运行结束清理。

PowerShell helper 会输出单行 JSON，并区分 `toolchainReady` 与捕获状态；native helper 的输出也必须恰好是一行 JSON 对象。采集循环中 `AccumulatedFrames == 0` 的成功 acquire 会作为 pointer-only frame 计数、释放并继续等待；它不是像素读回。若 deadline 前没有 present frame，结果为 `timeout`，`nativeReadbackAttempted` 保持 `false`。工具链探针已报告就绪；捕获权限/会话错误（例如 `DuplicateOutput` 返回 `0x80070005`）仍不能算作像素读回。

## 输出枚举与跨机器选择

`--list-outputs` 先枚举全部 adapter/output，返回 adapter 的 `description/vendorId/deviceId/subSysId/revision`，以及每个 output 的 `deviceName`、`DesktopCoordinates`、`rotation` 和 `attachedToDesktop`。`node prototype/capture-experiments/native-pixel-probe.cjs --list-outputs` 返回同一清单；`hold-pixel-fixture.cjs` 的 fixture runner 同时记录 Electron display `id`、DIP `bounds` 和 `scaleFactor`，这些字段用于本机几何核对，不用于跨机器身份匹配。

capture/capability 默认要求 `--output-device-name`，可选用成对的 `--adapter-vendor-id` 与 `--adapter-device-id` 进一步限定 adapter。成功报告包含 `selectionBasis`、`selectionRequest` 和实际选择的 adapter/output 元数据。adapter/output index 只有在显式传入 `--allow-index-fallback --adapter-index N --output-index M` 时才可用，并报告 `selectionBasis: "index-fallback"`；这只是当前会话的明确回退，不是稳定身份。

`\\.\DISPLAYn` 等 DXGI `DeviceName` 是本机当前 Windows 会话的显示输出标识，不能宣称跨机器稳定，也不能把 Electron display id 或 output index 当作跨机器键。跨机器或显示器增删/重排后必须重新运行 `--list-outputs` 并由用户选择；请求身份不存在返回 `selection-required`，一个 identity 匹配多个 adapter/output 返回 `ambiguous-output`，helper 不会猜测或静默回退。当前实现未依赖额外库读取 EDID/monitor device interface name，因此友好名称也没有被当作唯一键。

## 实现修正

DXGI helper 的聚合摘要现使用标准 FNV-1a 64-bit offset basis `14695981039346656037` 和 prime `1099511628211`，按 RGBA 通道顺序累计；native self-check 覆盖已知单像素 hash。Fixture 比较会跳过 fixture 局部坐标矩形 `[8,72) × [8,24)`，并在 `skippedPixels` 单独报告跳过数量；`comparedPixels` 不包含这些 marker 像素。通过条件仍要求格式、row pitch、`physicalSizeVerified`、范围完整且无 mismatch，因此跳过 marker 不能单独使比较通过。

`AcquireNextFrame` 共用一个采集 deadline：默认 3000 ms，最大 30000 ms；每次等待分片不超过 250 ms。deadline 不会因 pointer-only frame 重置。报告包含 `acquireAttempts`、`pointerOnlyFrames` 和 `waitedMs`；没有 present frame 到期时报告 timeout，而不是把成功 acquire 或空聚合当作读回成功。这个采集 deadline 不含编译、进程启动和收尾清理时间。

`buildCleanup.status: verified` 表示本次创建的隔离构建目录已删除，且随后确认路径不存在。若同 PID 目录已存在，脚本以 `preserved-existing` 报告并保留它；清理失败会报告 `failed`，不能视为清理完成。PowerShell 捕获编译器和 native helper 输出，helper 输出不是单行 JSON 对象时会返回结构化失败报告。

这些实现修正尚未解决 fixture 验收；最近一次真实比较仍有 mismatch，尚无新帧证据证明修正后比较通过。`adapterIndex` / `outputIndex` 是枚举位置，不是稳定的显示器身份；每次实验都应核对报告中的 `output.deviceName`。窗口物理 offset 仍由调用者提供，`DesktopCoordinates` 对 DPI 的解释仍需确认，因此目标输出绑定和 texture-local 物理坐标映射仍未解决。

## 运行方式

在项目根目录执行：

```powershell
node --check prototype/capture-experiments/native-pixel-probe.cjs
node prototype/capture-experiments/native-pixel-probe.cjs --self-check
node prototype/capture-experiments/native-pixel-probe.cjs
node prototype/capture-experiments/native-pixel-probe.cjs --list-outputs
$outputDeviceName = Read-Host '从当前 --list-outputs 清单选择 output.deviceName'
node prototype/capture-experiments/native-pixel-probe.cjs --capability --output-device-name $outputDeviceName
node prototype/capture-experiments/native-pixel-probe.cjs --capture --readback-meta --output-device-name $outputDeviceName --timeout-ms 100
# terminal A: keep the fixed fixture visible while the native command runs in terminal B
$fixtureDisplayIndex = [uint32](Read-Host '输入当前 Electron display index')
node prototype/capture-experiments/hold-pixel-fixture.cjs --display-index $fixtureDisplayIndex --duration=60
# terminal B: use the enumerated output identity and supply current physical-local measurements
$outputDeviceName = Read-Host '从当前 --list-outputs 清单选择目标 output.deviceName'
$region = @((Read-Host '输入目标输出内 ROI 的物理局部值：X Y Width Height').Trim() -split '\s+')
$fixtureOffset = @((Read-Host '输入 fixture 左上角的输出局部物理值：X Y').Trim() -split '\s+')
if ($region.Count -ne 4 -or $fixtureOffset.Count -ne 2) { throw 'ROI 需要 4 个值，fixture offset 需要 2 个值' }
node prototype/capture-experiments/native-pixel-probe.cjs --capture --readback-meta --output-device-name $outputDeviceName --timeout-ms 1000 --region @region --fixture-offset @fixtureOffset --compare-fixture
```

需要用 index 做本机诊断回退时，先根据当前 `--list-outputs` 清单输入枚举位置，并显式写出回退意图：

```powershell
$adapterIndex = [uint32](Read-Host '输入当前 adapter index')
$outputIndex = [uint32](Read-Host '输入当前 output index')
node prototype/capture-experiments/native-pixel-probe.cjs --capture --allow-index-fallback --adapter-index $adapterIndex --output-index $outputIndex --readback-meta
```

不要把 index 保存为跨机器配置。

The hold command must remain running while the native command executes; it only displays the fixture and pulses a window-edge strip, and does not perform screen capture or persist pixels.

最后一条命令预期会因为尚未通过 native readback 验收而返回非零退出码，但应生成结构化报告。`native-pixel-probe-unavailable.json` 是同一份当前未验收报告的副本，便于把 blocked 状态保留下来。探针不需要安装依赖，也不会启动 Electron 或 Unreal。

## 为什么现在不能声称 WGC/DXGI 已完成

真正的 WGC 路线至少需要 WinRT/COM 投影、GraphicsCaptureItem/Session/FramePool 的生命周期管理、D3D11 device/context 和纹理拷贝；DXGI 原型已接通 `DuplicateOutput`、`AcquireNextFrame`、`ReleaseFrame`、staging resource、`Map` 和实际 row pitch 统计，但仍需要验证桌面旋转、选区映射和多帧策略。两条路线都必须把 GPU 纹理安全地复制到 staging resource 后映射 CPU 内存，并按实际 row pitch 转换通道和裁剪区域。

还需要在目标机器上确认：

1. 捕获原始格式（原型预期 SDR BGRA8，HDR 时可能是 RGBA16F）和 alpha 语义；当前只把 BGRA8/RGBA8 作为可聚合的 8-bit 格式。
2. 物理像素尺寸、负坐标、混合 DPI、多屏空隙掩码与屏幕间时间对齐。历史读回曾出现 output `DesktopCoordinates` 与 texture 尺寸不一致；该记录产生于 per-monitor DPI scope 启用前。当前 helper 已在 DXGI factory 创建前设置并在退出时恢复 per-monitor-v2 DPI context，但仍需用新帧重新确认 `physicalSizeVerified`。输出身份选择只解决 adapter/output 绑定，不会推导 fixture 的 texture-local 物理 offset。
3. 鼠标策略是否由系统合成，是否明确关闭或从差分中排除 cursor。
4. 原生读回的真实字节是否持久化，并与同一静态复杂 fixture 的参考像素逐像素比较。当前 staging 读回已成功，但 `fixtureComparison.passed=false`；最近一次比较仍有 mismatch，下一轮必须先由窗口物理位置和输出 DesktopCoordinates 推导 offset，再做颜色归因。
5. 新帧计数、pointer-only frame 与 timeout 的区别、读回延迟、CPU/GPU 占用和退出/恢复行为。当前 helper 已在 deadline 内累计 acquire 和 pointer-only 计数；这些计数不等同于 fixture 验收。

仅检测到系统 DLL 或 WinMetadata 不能替代这些证据；缺少 SDK/投影时临时拼接 ABI 调用还会掩盖格式、生命周期和 HRESULT 错误，不能作为安全的验收实现。

## 后续依赖与验收门槛

下一步应在隔离 helper 中先核对 `output.deviceName` 并让可见 fixture 产生一个明确的新帧，再由窗口位置和输出几何推导 texture-local 物理 offset，之后重做单输出 SDR 小区域实验并扩展到跨屏。helper 必须等待进程退出、验证临时产物清理，并输出原始格式、row pitch、裁剪、alpha、物理尺寸、cursor 策略、帧时间和像素持久化字段。已有读回确认 BGRA8 staging 路径并单独返回 pointer metadata；pixel aggregate 只是 staging 区域摘要，不能冒充 fixture 逐像素准确性。

只有在真实 WGC/DXGI 帧已读回并完成统一 fixture 的逐像素差分后，才能把 `nativeReadbackAttempted` 与 `acceptancePassed` 置为 `true`。在此之前，Electron 持续流的颜色差异数据仍属于独立对照，不是 native 路线的通过证据。
