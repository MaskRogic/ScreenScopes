# Reference 视觉参考测试图

这组图全部是确定性生成的 `1024×576`、不透明 PNG。可在屏幕示波器原型的 A/B 模式中逐张加载，作为可重复的统计和绘图输入。

| 文件 | 用途 | 重点观察 |
| --- | --- | --- |
| `01-flat-red.png` | 纯红 | 直方图单桶；vectorscope 红轴 |
| `02-flat-blue.png` | 纯蓝 | 直方图单桶；vectorscope 蓝轴 |
| `03-neutral-gray.png` | 8 段中性灰阶 | 亮度桶；vectorscope 中心；灰阶顺序 |
| `04-luma-ramp.png` | 水平黑到白渐变 | 亮度定义；waveform 高度连续性 |
| `05-rgb-bars.png` | 白、黄、青、绿、品红、红、蓝、黑 | RGB 直方图；色相轴；纯色不混色 |
| `06-hue-saturation.png` | 水平色相、垂直饱和度 | vectorscope 色相角度和半径 |
| `07-waveform-position.png` | 四段亮度与规则细线 | waveform 横向位置、细线和亮度高度 |
| `08-complex-fixture.png` | 渐变、色块、灰阶和细线综合图 | 综合可读性、叠加显示和缩放边界 |

建议先检查 01–07 的单项行为，再用 08 做综合观察。记录像素计数、256 桶峰值、vectorscope 位置、waveform 横向位置和 A/B 可读性；数值差异与线宽/透明度等显示差异分开记录。

文件由 `prototype/capture-experiments/generate-reference-fixtures.cjs` 生成；重新生成会得到相同内容，时间戳只写在 `README.json` 中。
