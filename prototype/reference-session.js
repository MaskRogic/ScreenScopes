(function (root) {
  function validReference(reference) {
    return Boolean(reference)
      && typeof reference.id === 'string' && reference.id.length > 0
      && typeof reference.name === 'string' && reference.name.length > 0
      && !['bytes', 'pixels', 'originalPixels', 'rgba', 'bgra'].some(key => Object.prototype.hasOwnProperty.call(reference, key))
      && root.ReferenceComparison?.isAnalysisValid(reference.analysis);
  }

  function summary(reference) {
    return {
      id: reference.id,
      name: reference.name,
      width: reference.width,
      height: reference.height,
      count: reference.analysis.count,
      analysisCount: reference.analysisCount,
      importedAt: reference.importedAt,
    };
  }

  function createStore() {
    const entries = new Map();
    let selectedId = null;
    function prepare(reference, existing) {
      if (!validReference(reference)) throw new Error('参考图记录无效');
      return {
        ...reference,
        width: reference.analysis.width,
        height: reference.analysis.height,
        analysis: root.ReferenceComparison.cloneAnalysis(reference.analysis),
        analysisCount: Number.isSafeInteger(reference.analysisCount) && reference.analysisCount > 0
          ? reference.analysisCount : existing?.analysisCount || 1,
        importedAt: reference.importedAt || existing?.importedAt || new Date().toISOString(),
      };
    }
    return {
      add(reference) {
        if (entries.has(reference.id)) throw new Error('参考图 ID 已存在，请使用 replace');
        const prepared = prepare(reference);
        entries.set(prepared.id, prepared);
        if (!selectedId) selectedId = prepared.id;
        return summary(prepared);
      },
      replace(id, reference) {
        if (!entries.has(id)) throw new Error('找不到要替换的参考图');
        const prepared = prepare({ ...reference, id }, entries.get(id));
        entries.set(id, prepared);
        selectedId = id;
        return summary(prepared);
      },
      remove(id) {
        const removed = entries.delete(id);
        if (removed && selectedId === id) selectedId = entries.keys().next().value || null;
        return removed;
      },
      select(id) {
        if (!entries.has(id)) throw new Error('找不到参考图');
        selectedId = id;
        return summary(entries.get(id));
      },
      get(id) { return entries.get(id) || null; },
      selected() { return selectedId ? entries.get(selectedId) || null : null; },
      list() { return Array.from(entries.values(), summary); },
      exportGroup() {
        return {
          schemaVersion: 1,
          references: Array.from(entries.values(), reference => ({
            id: reference.id,
            name: reference.name,
            width: reference.width,
            height: reference.height,
            importedAt: reference.importedAt,
            analysisCount: reference.analysisCount,
            analysis: {
              width: reference.analysis.width,
              height: reference.analysis.height,
              count: reference.analysis.count,
              invalid: reference.analysis.invalid,
              sw: reference.analysis.sw,
              sh: reference.analysis.sh,
              hist: reference.analysis.hist,
              sample: Array.from(reference.analysis.sample),
            },
          })),
          selectedId,
          originalPixelsPersisted: false,
        };
      },
      importGroup(group) {
        if (!group || group.schemaVersion !== 1 || !Array.isArray(group.references)) throw new Error('参考组格式或版本无效');
        if (group.originalPixelsPersisted !== false) throw new Error('参考组像素策略无效');
        const imported = group.references.map(reference => ({
          ...reference,
          analysis: { ...reference.analysis, sample: new Uint8ClampedArray(reference.analysis?.sample || []) },
        }));
        if (!imported.every(validReference)) throw new Error('参考组包含无效分析记录');
        entries.clear();
        for (const reference of imported) entries.set(reference.id, prepare(reference));
        selectedId = entries.has(group.selectedId) ? group.selectedId : entries.keys().next().value || null;
        return this.list();
      },
      get size() { return entries.size; },
    };
  }

  const api = { createStore, validReference };
  root.ReferenceSession = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
