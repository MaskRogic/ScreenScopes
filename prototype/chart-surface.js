(function(){
  'use strict';

  const surfaces = new Set();
  const finiteSize = value => Math.max(1, Math.round(Number.isFinite(value) ? value : 1));
  const releaseBackground = surface => {
    if (surface.background) { surface.background.width = 1; surface.background.height = 1; }
    surface.background = null;
  };

  function create(canvas, logicalWidth, logicalHeight, layerNames = []) {
    const target = canvas.getContext('2d');
    const surface = {
      canvas,
      target,
      ctx: target,
      logicalWidth,
      logicalHeight,
      width: 1,
      height: 1,
      cssWidth: 1,
      cssHeight: 1,
      dpr: 1,
      layers: new Map(),
      background: null,
      backgroundKey: null,
      disposed: false,
      // Chart primitives use logical coordinates, layout is measured in CSS pixels,
      // and CSS size times DPR chooses the backing raster. This does not resample input.
      resize(nextLogicalWidth = surface.logicalWidth, nextLogicalHeight = surface.logicalHeight) {
        if (surface.disposed) return false;
        const logicalChanged = nextLogicalWidth !== surface.logicalWidth || nextLogicalHeight !== surface.logicalHeight;
        surface.logicalWidth = Math.max(1, nextLogicalWidth);
        surface.logicalHeight = Math.max(1, nextLogicalHeight);
        const rect = canvas.getBoundingClientRect?.() || { width: surface.logicalWidth, height: surface.logicalHeight };
        const dpr = Math.max(.1, Number(window.devicePixelRatio) || 1);
        const width = finiteSize(rect.width * dpr), height = finiteSize(rect.height * dpr);
        const changed = width !== surface.width || height !== surface.height || rect.width !== surface.cssWidth || rect.height !== surface.cssHeight || dpr !== surface.dpr || logicalChanged;
        surface.dpr = dpr;
        surface.width = width;
        surface.height = height;
        surface.cssWidth = rect.width;
        surface.cssHeight = rect.height;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        canvas.scopeLogicalWidth = surface.logicalWidth;
        canvas.scopeLogicalHeight = surface.logicalHeight;
        target.setTransform(width / surface.logicalWidth, 0, 0, height / surface.logicalHeight, 0, 0);
        if (changed) {
          surface.backgroundKey = null;
          releaseBackground(surface);
          for (const layer of surface.layers.values()) {
            if (layer.canvas.width !== width) layer.canvas.width = width;
            if (layer.canvas.height !== height) layer.canvas.height = height;
            layer.image = new ImageData(width, height);
          }
        }
        return changed;
      },
      ensureLayer(name) {
        let layer = surface.layers.get(name);
        if (!layer) {
          const layerCanvas = document.createElement('canvas');
          layerCanvas.width = surface.width;
          layerCanvas.height = surface.height;
          layer = { canvas: layerCanvas, ctx: layerCanvas.getContext('2d'), image: new ImageData(surface.width, surface.height) };
          surface.layers.set(name, layer);
        }
        return layer;
      },
      clearLayer(name) {
        const layer = surface.ensureLayer(name);
        layer.image.data.fill(0);
        return layer;
      },
      clearTarget() {
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.clearRect(0, 0, surface.width, surface.height);
        target.restore();
        target.setTransform(surface.width / surface.logicalWidth, 0, 0, surface.height / surface.logicalHeight, 0, 0);
      },
      drawBackground(key, draw) {
        if (!surface.background || surface.backgroundKey !== key) {
          releaseBackground(surface);
          const background = document.createElement('canvas');
          background.width = surface.width;
          background.height = surface.height;
          const context = background.getContext('2d');
          context.setTransform(surface.width / surface.logicalWidth, 0, 0, surface.height / surface.logicalHeight, 0, 0);
          const cssWidth = surface.cssWidth, cssHeight = surface.cssHeight;
          draw(context, { logicalWidth: surface.logicalWidth, logicalHeight: surface.logicalHeight, cssWidth, cssHeight, scaleX: cssWidth / surface.logicalWidth, scaleY: cssHeight / surface.logicalHeight });
          surface.background = background;
          surface.backgroundKey = key;
        }
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.drawImage(surface.background, 0, 0);
        target.restore();
        target.setTransform(surface.width / surface.logicalWidth, 0, 0, surface.height / surface.logicalHeight, 0, 0);
      },
      retainLayers(names) {
        const keep = new Set(names);
        for (const [name, layer] of surface.layers) {
          if (keep.has(name)) continue;
          layer.canvas.width = 1;
          layer.canvas.height = 1;
          layer.image = null;
          surface.layers.delete(name);
        }
      },
      commit(name, composite = 'source-over') {
        const layer = surface.ensureLayer(name);
        layer.ctx.putImageData(layer.image, 0, 0);
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.globalCompositeOperation = composite;
        target.globalAlpha = 1;
        target.drawImage(layer.canvas, 0, 0);
        target.restore();
        target.setTransform(surface.width / surface.logicalWidth, 0, 0, surface.height / surface.logicalHeight, 0, 0);
      },
      toDevice(x, y) {
        return { x: x * surface.width / surface.logicalWidth, y: y * surface.height / surface.logicalHeight };
      },
      toDeviceSize(width, height) {
        return { width: width * surface.width / surface.logicalWidth, height: height * surface.height / surface.logicalHeight };
      },
      cssPointSize(width, height = width) {
        return { width: width * surface.dpr, height: height * surface.dpr };
      },
      cssLineWidth(width, axis = 'x') {
        const cssExtent = axis === 'x' ? surface.cssWidth : surface.cssHeight;
        const logicalExtent = axis === 'x' ? surface.logicalWidth : surface.logicalHeight;
        return width * logicalExtent / Math.max(1, cssExtent);
      },
      invalidate(mode = 'all') {
        if (mode === 'all' || mode === 'background') {
          surface.backgroundKey = null;
          releaseBackground(surface);
        }
      },
      diagnostics() {
        let imageDataBytes = 0, layerCanvasBytes = 0;
        for (const layer of surface.layers.values()) { imageDataBytes += layer.image?.data?.byteLength || 0; layerCanvasBytes += layer.canvas.width * layer.canvas.height * 4; }
        const foregroundBytes = surface.width * surface.height * 4, backgroundBytes = surface.background ? surface.background.width * surface.background.height * 4 : 0;
        return { width: surface.width, height: surface.height, cssWidth: surface.cssWidth, cssHeight: surface.cssHeight, dpr: surface.dpr, layers: surface.layers.size, foregroundBytes, layerCanvasBytes, imageDataBytes, backgroundBytes, bytes: foregroundBytes + layerCanvasBytes + imageDataBytes + backgroundBytes };
      },
      dispose() {
        if (surface.disposed) return;
        surface.disposed = true;
        for (const layer of surface.layers.values()) { layer.canvas.width = 1; layer.canvas.height = 1; layer.image = null; }
        surface.layers.clear();
        releaseBackground(surface);
        canvas.width = 1; canvas.height = 1;
        surfaces.delete(surface);
      },
    };
    for (const name of layerNames) surface.ensureLayer(name);
    surface.resize();
    surfaces.add(surface);
    return surface;
  }

  function diagnostics() {
    return Array.from(surfaces, surface => surface.diagnostics());
  }

  window.DisplaySurfaces = { create, diagnostics };
})();
