(function (root) {
  function cloneHistogram(hist) {
    const result = {};
    for (const [key, values] of Object.entries(hist || {})) result[key] = Array.from(values || []);
    return result;
  }
  function isAnalysisValid(analysis) {
    if (!analysis || !Number.isSafeInteger(analysis.width) || analysis.width < 1 || !Number.isSafeInteger(analysis.height) || analysis.height < 1) return false;
    if (!Number.isSafeInteger(analysis.sw) || analysis.sw < 1 || !Number.isSafeInteger(analysis.sh) || analysis.sh < 1) return false;
    if (!Number.isSafeInteger(analysis.count) || analysis.count < 0 || !Number.isSafeInteger(analysis.invalid) || analysis.invalid < 0) return false;
    if (!analysis.sample || analysis.sample.length !== analysis.sw * analysis.sh * 4) return false;
    return ['R', 'G', 'B', 'LUMA', 'RGB'].every(key => analysis.hist?.[key]?.length === 256);
  }
  function cloneAnalysis(analysis) {
    if (!analysis) return null;
    if (!isAnalysisValid(analysis)) throw new Error('参考分析数据格式无效');
    return { ...analysis, hist: cloneHistogram(analysis.hist), sample: new Uint8ClampedArray(analysis.sample || []), referenceId: analysis.referenceId };
  }
  function mergeHistogram(left, right) {
    const output = {};
    for (const key of ['R', 'G', 'B', 'LUMA', 'RGB']) {
      const a = left?.hist?.[key] || [], b = right?.hist?.[key] || [];
      output[key] = Array.from({ length: 256 }, (_, index) => (a[index] || 0) + (b[index] || 0));
    }
    return output;
  }
  function compareAnalyses(left, right) {
    const validLeft = isAnalysisValid(left), validRight = isAnalysisValid(right);
    if (!validLeft || !validRight) return { passed: false, validLeft, validRight, reason: 'analysis-invalid' };
    const dimensionsMatch = left.width === right.width && left.height === right.height && left.sw === right.sw && left.sh === right.sh;
    const countMatch = left.count === right.count && left.invalid === right.invalid;
    let histogramDifferentBins = 0, histogramMaxDelta = 0;
    for (const key of ['R', 'G', 'B', 'LUMA', 'RGB']) for (let index = 0; index < 256; index += 1) {
      const delta = Math.abs((left.hist[key][index] || 0) - (right.hist[key][index] || 0));
      if (delta) histogramDifferentBins += 1;
      histogramMaxDelta = Math.max(histogramMaxDelta, delta);
    }
    let sampleMismatchBytes = 0, sampleMaxChannelDiff = 0;
    for (let index = 0; index < left.sample.length; index += 1) {
      const delta = Math.abs(left.sample[index] - right.sample[index]);
      if (delta) sampleMismatchBytes += 1;
      sampleMaxChannelDiff = Math.max(sampleMaxChannelDiff, delta);
    }
    return { passed: dimensionsMatch && countMatch && histogramDifferentBins === 0 && sampleMismatchBytes === 0, dimensionsMatch, countMatch, histogramDifferentBins, histogramMaxDelta, sampleMismatchBytes, sampleMaxChannelDiff };
  }
  function comparisonData(a, b, mode) {
    if (mode === 'B') return b || null;
    if (mode === 'AB') {
      if (!a) return b || null;
      if (!b) return a;
      return { ...a, hist: mergeHistogram(a, b), count: a.count + b.count, invalid: a.invalid + b.invalid, comparison: { a, b } };
    }
    return a || null;
  }
  const api = { cloneAnalysis, comparisonData, mergeHistogram, isAnalysisValid, compareAnalyses };
  root.ReferenceComparison = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
