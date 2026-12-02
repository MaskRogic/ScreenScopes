# 参考图与屏幕来源

来源控件在屏幕 A 与参考图 B 之间切换。导入、选择或移除 B 不应替换屏幕选区，也不改变用户的运行/暂停意图。查看 B 时暂停屏幕采样，返回 A 时按原意图恢复。参考图分析会缓存，切换图表显示方式时重绘。

界面提供 A、B 两种来源；内部 A+B 比较路径用于诊断，不是第三种用户来源模式。

## 统计与呈现

- 直方图统计全部有效输入像素，跨显示器空隙不计入。亮度按 `floor(.2126R + .7152G + .0722B)` 分桶。
- 矢量图和波形使用保持输入比例、宽度为 320 像素的样本，其样本数不同于全尺寸直方图像素数。
- 单独查看 B 时，矢量点使用原色实心点；相同输入与采样下，A、B 使用相同的位置、颜色与绘制覆盖。内部 A+B 对照用 B 轮廓区分来源。
- DPR 影响设备像素上的点与线覆盖，不改变源像素统计或 320 宽采样。

## 验证方法与边界

在仓库根目录执行：

```powershell
node prototype/capture-experiments/vector-sample-regression.cjs
node prototype/capture-experiments/chart-readability-regression.cjs
node prototype/capture-experiments/chart-measurement-ux-regression.cjs
node prototype/capture-experiments/chart-comparison-regression.cjs
```

这些回归验证采样、绘制和来源切换的局部行为，不代替真实鼠标交互、显示器或持续性能验收。本次文档整理不声明新的实桌测量结果。

当前准确性范围为 SDR。屏幕捕获与解码图像可能经过不同的缩放和色彩处理，不承诺任意环境下逐像素相同，也不承诺 HDR 或任意 ICC 配置下的色彩匹配。测试图及生成方法见 [ReferenceFixtures](../Assets/ReferenceFixtures/README.md)，当前功能状态见 [CurrentStatus.md](CurrentStatus.md)。
