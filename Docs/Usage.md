# Usage

[English](#usage) · [简体中文](#简体中文)

## Start

For development, run `pnpm prototype` from the repository. For distribution, extract the portable folder to a user-writable location and run its only command entry point, `Start-ScreenScopes.cmd`; it uses DXGI by default and needs no installed Node.js, pnpm, compiler, or SDK. DXGI initialization failure is reported and does not silently switch backends.

## Select a region

Choose **Select region**, then drag across the screen area to analyze. The histogram, vectorscope, and waveform show the selected pixels. Select the region again after changing display arrangement, scaling, or connection state.

The histogram counts all valid source pixels. The vectorscope and waveform use a 320-pixel-wide sample that preserves the source aspect ratio. Their sample counts need not match the histogram's pixel count. Default CSS window sizes are 640×500 combined, 560×360 histogram, 390×470 vectorscope, 560×360 waveform, and 640×184 compact. These are window sizes, not capture-resolution guarantees.

## Compare A and B

Source **A** is the live screen selection. Import a reference image in the reference pane to provide source **B**, then use the A/B control to view either source. Returning to A resumes the live screen view.

## Manage scope windows

Open **⋯ (More settings) → Chart windows** in the main toolbar to detach a chart into its own window, focus it, or return it to the main panel. The layout controls can split, reattach, and arrange the scope windows. The main panel keeps region selection and A/B controls available while charts are detached.

Double-click a detached chart's plot area or title icon to collapse it to a floating icon; double-click the icon to restore the chart. Mini and expanded windows share the title-icon anchor. Returning from B to A follows the existing screen running/paused intent. B-alone retains original-color filled vector points; the internal outline comparison path is not a third user-facing source mode.

## 简体中文

### 启动

开发时，在仓库根目录运行 `pnpm prototype`。使用便携包时，将整个目录解压到当前用户可写的位置，然后运行唯一的命令启动入口 `Start-ScreenScopes.cmd`。便携包默认使用 DXGI，不需要另行安装 Node.js、pnpm、编译器或 Windows SDK。若 DXGI 初始化失败，程序会提示错误，不会静默切换捕获后端。

### 框选屏幕区域

点击 **框选**，拖动选出要分析的画面。直方图、矢量示波器和波形图会显示该选区的像素数据。更改显示器排列、缩放比例或连接状态后，请重新框选。

直方图统计来源中的所有有效像素；矢量示波器和波形图使用保持来源宽高比、宽度为 320 像素的样本。样本数不一定与直方图统计的像素数相同。默认 CSS 窗口尺寸为：组合窗口 640×500、直方图 560×360、矢量示波器 390×470、波形图 560×360、紧凑模式 640×184。这些是窗口尺寸，不代表捕获分辨率。

### 对比 A 和 B

**A** 是实时屏幕选区。从参考侧栏导入图片作为 **B**，再用 A/B 控件切换来源。返回 A 时恢复实时屏幕视图，采样是否继续取决于原先的运行或暂停状态。

### 管理图表窗口

在主工具栏打开 **⋯（更多设置）→ 图表窗口**，即可将单张图表拆到独立窗口、定位到该窗口，或将其收回主面板。布局控件也支持批量拆分、收回和平铺。即使图表都已拆出，仍可在主面板重新选区或切换 A/B。

双击独立图表的绘图区或标题图标，可将其收为悬浮图标；双击悬浮图标可还原。收起和展开时以同一标题图标位置为锚点。仅查看 B 时，矢量示波器使用参考图原色绘制实心采样点；内部的轮廓对比不属于对用户开放的第三种来源模式。
