# 窗口捕获排除：限制与验证

窗口捕获排除目前默认关闭，仅通过实验开关 `--scope-capture-exclusion` 启用。现有受控像素检查未验证当前 DXGI/GDI 路径能够透过受保护窗口取得其下方内容；不要将它作为隐私保证。该结果不能外推为 Windows 捕获排除 API 在所有环境中均无效。

Electron 的 `setContentProtection()` 调用成功，或 Windows 显示亲和性属性读回正确，都不能代替实际像素比较。应分别验证各捕获后端，比较有遮挡与无遮挡的同一合成区域。

## 复现方法

只有 `--self-check` 是离线分支：它仅使用内存中的合成像素数组验证尺寸、颜色和比较逻辑，不启动 Electron，也不读取屏幕。

```powershell
node prototype/capture-experiments/content-protection-pixel-acceptance.cjs --self-check
```

警告：无参数命令会在桌面显示合成底图/遮挡窗口，并用真实 DXGI 与 GDI 读取对应桌面像素；它不注入鼠标或键盘，原始像素只在内存比较。窗口可能短暂遮挡内容，结果只输出摘要；仅在接受实时采集时运行。

```powershell
node prototype/capture-experiments/content-protection-pixel-acceptance.cjs
```

实测设有 30 秒看门狗。检查包括无遮挡基准、保护窗口遮挡、底图变化、未保护窗口的反例、移开窗口后的恢复，以及拒绝全黑帧。DXGI 比较还要求新鲜帧。报告包含像素差异计数与探针颜色，不含原始帧文件；若当前桌面不适合显示窗口或读取屏幕，请不要运行无参数模式。

## 结果解释

离线自检只验证合成数据与比较逻辑；实测像素一致才支持该后端在该环境下的排除能力。单次采样时间不能证明没有额外开销，也不能代替长期性能测试。本次文档整理没有新增实桌验收结果；当前功能状态见 [CurrentStatus.md](CurrentStatus.md)。
