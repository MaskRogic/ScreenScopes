(function (root) {
  function rgbToScopePoint(r, g, b, center = 160, radius = 150) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
    let hue = 0, saturation = 0;
    if (delta) {
      saturation = delta / (max + min > 255 ? 510 - max - min : max + min);
      hue = max === r ? ((g - b) / delta + (g < b ? 6 : 0))
        : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
      hue *= 60;
    }
    const angle = (hue - 90) * Math.PI / 180;
    return { hue, saturation, x: center + radius * saturation * Math.cos(angle), y: center + radius * saturation * Math.sin(angle) };
  }

  function waveformPoint(x, sampleWidth, value, width = 320, height = 160) {
    return { x: x / sampleWidth * width, y: height - value / 255 * height };
  }

  function histogramScale(data, channel) {
    const channels = channel === 'Colors' ? ['R', 'G', 'B'] : [channel];
    // Reference mode uses the displayed channel peak with 10% headroom.
    // Colors shares one peak across R/G/B; no channel is independently stretched.
    return histogramPeak([data?.hist || {}], channels) * 1.1;
  }

  function normalizedHistogramHeight(data, channel, bin) {
    const bins = data?.hist?.[channel] || [];
    return (Number(bins[bin]) || 0) / histogramScale(data, channel);
  }

  function histogramPeak(histograms, channels) {
    return Math.max(1, ...histograms.flatMap(histogram => channels.map(channel => Math.max(...(histogram[channel] || [])))));
  }

  const api = { rgbToScopePoint, waveformPoint, histogramPeak, histogramScale, normalizedHistogramHeight };
  root.ReferenceCharts = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
