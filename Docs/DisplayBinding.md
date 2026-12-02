# 显示设备绑定与验证

捕获区域使用物理桌面坐标，允许负坐标和混合 DPI。窗口事件使用的 DIP 坐标应在进入捕获链路时统一转换，避免重复转换或直接当作物理像素。

显示设备通过实际窗口所属的输出身份、设备名及物理矩形关联。Electron 的显示器索引与 DXGI 的输出索引不能互相替代，也不是跨机器稳定身份。显示器断开、重排或缩放设置变化后，应重新枚举并确认选区；未连接的输出不能作为有效捕获目标。

## 验证方法

在仓库根目录执行离线选择逻辑回归及原生自检：

```powershell
node prototype/capture-experiments/native-selection-regression.cjs
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File prototype/capture-experiments/build-native.ps1 -Mode self-check
```

在普通交互桌面执行以下命令会显示约 15 秒的合成图案，并捕获该图案所在区域：

```powershell
node prototype/capture-experiments/bound-fixture-probe.cjs 0
```

末尾参数是本次用于摆放图案的 Electron 显示器索引，按实际环境选择。捕获设备应由窗口的实际输出身份确定。比较应覆盖完整请求区域，核对物理尺寸、有效像素、边缘差异及图案窗口存活状态，不能只检查返回字节数。

## 适用边界

已有受控 SDR 图案检查支持当前绑定方式，但不同 DPI 和大区域的逐像素结果仍可能不同。设备绑定、API 自检或协议通过不等于全部硬件验收通过。旋转、混合 GPU、虚拟显示器、HDR、休眠恢复和持续性能需要在目标环境分别验证。

本页提供实现约束和复现方法，不声明本次文档整理重新执行了实桌测试。当前功能与验收状态见 [CurrentStatus.md](CurrentStatus.md)。
