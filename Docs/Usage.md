# Usage

## Start

For development, run `pnpm prototype` from the repository. For distribution, extract the portable folder to a user-writable location and run its only command entry point, `Start-ScreenScopes.cmd`; it uses DXGI by default and needs no installed Node.js, pnpm, compiler, or SDK. DXGI initialization failure is reported and does not silently switch backends.

## Select a region

Choose **Select region**, then drag across the screen area to analyze. The histogram, vectorscope, and waveform show the selected pixels. Select the region again after changing display arrangement, scaling, or connection state.

The histogram counts all valid source pixels. The vectorscope and waveform use a proportional 320-pixel-wide sample, so their sample counts are not the full histogram count. Default CSS window sizes are 640×500 combined, 560×360 histogram, 390×470 vectorscope, 560×360 waveform, and 640×184 compact. These are window sizes, not capture-resolution guarantees.

## Compare A and B

Source **A** is the live screen selection. Import a reference image in the reference pane to provide source **B**, then use the A/B control to view either source. Returning to A resumes the live screen view.

## Manage scope windows

Use the scope controls to detach a chart into its own window, focus it, or return it to the main panel. The layout controls can split, reattach, and arrange the scope windows. The main panel keeps region selection and A/B controls available while charts are detached.

Double-click a detached chart's plot area or title icon to collapse it to a floating icon; double-click the icon to restore the chart. Mini and expanded windows share the title-icon anchor. Returning from B to A follows the existing screen running/paused intent. B-alone retains original-color filled vector points; the internal outline comparison path is not a third user-facing source mode.
