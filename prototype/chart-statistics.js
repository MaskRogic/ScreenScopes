(function (root) {
  function histogramStats(bins) {
    let count = 0, sum = 0, squareSum = 0, peak = 0, mode = 0;
    for (let index = 0; index < 256; index += 1) {
      const value = bins[index] || 0;
      count += value; sum += value * index; squareSum += value * index * index;
      if (value > peak) { peak = value; mode = index; }
    }
    let cumulative = 0, median = 0;
    const target = Math.max(1, Math.floor((count + 1) / 2));
    for (let index = 0; index < 256; index += 1) {
      cumulative += bins[index] || 0;
      if (cumulative >= target) { median = index; break; }
    }
    const mean = count ? sum / count : 0;
    return { count, mean, median, mode, sd: count ? Math.sqrt(Math.max(0, squareSum / count - mean * mean)) : 0, peak };
  }
  const api = { histogramStats };
  root.ReferenceChartStatistics = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
