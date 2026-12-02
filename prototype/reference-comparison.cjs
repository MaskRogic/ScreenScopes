'use strict';

const { cloneAnalysis, comparisonData, mergeHistogram, isAnalysisValid, compareAnalyses } = require('./reference-comparison.js');

function referenceSummary(reference) {
  return {
    id: reference.id,
    name: reference.name,
    width: reference.width,
    height: reference.height,
    count: reference.analysis?.count ?? null,
    importedAt: reference.importedAt,
    analysisCount: reference.analysisCount || 1,
  };
}

module.exports = { cloneAnalysis, comparisonData, mergeHistogram, isAnalysisValid, compareAnalyses, referenceSummary };
