(function (root) {
  const copy = {
    'zh-CN': {
      welcome: '彩条是合成演示数据，非屏幕采集。框选开始采集；导入参考图以启用 B。',
      select: '框选区域', close: '关闭',
      bUnavailable: '参考 B 尚不可用。先导入一张参考图，再选择 B 查看。',
      referenceB: '参考 B', viewB: '查看 B', bReady: '参考图已导入。选择“查看 B”即可查看静态参考。',
      skin: '肤色参考线：常见肤色色相方向的视觉参考，不是肤色判定边界。',
      sample: 'px · 固定'
    },
    'en-US': {
      welcome: 'Test bars are synthetic, not screen capture. Select an area to capture; import an image to enable B.',
      select: 'Select area', close: 'Dismiss',
      bUnavailable: 'Reference B is unavailable until you import an image. Import one, then choose B to view it.',
      referenceB: 'Reference B', viewB: 'View B', bReady: 'A reference is imported. Choose View B to see the static reference.',
      skin: 'Skin-tone guide: a visual reference for common skin-tone hues, not a detection boundary.',
      sample: 'px · fixed'
    }
  };

  function init(document, storage, locale, MutationObserver, scopes) {
    const body = document.body;
    const text = copy[locale] || copy['en-US'];
    const make = (tag, className, content) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (content !== undefined) node.textContent = content;
      return node;
    };

    const vector = document.querySelector('#vector');
    if (vector && !document.querySelector('.vector-legend')) {
      vector.parentElement.appendChild(make('p', 'vector-legend', text.skin));
    }
    const sampleRow = document.querySelector('.menu-row:has(#sample)');
    if (sampleRow && !sampleRow.querySelector('.fixed-sample-note')) {
      sampleRow.appendChild(make('small', 'fixed-sample-note', text.sample));
    }

    if (body.dataset.view !== 'combined') return;
    const workspace = document.getElementById('workspace');
    const sourceReference = document.getElementById('source-reference');
    if (!workspace || !sourceReference) return;

    let dismissed = false;
    const welcome = make('section', 'ux-onboarding');
    welcome.id = 'ux-onboarding';
    welcome.setAttribute('aria-label', locale === 'zh-CN' ? '首次使用提示' : 'Getting started');
    const welcomeText = make('p', '', text.welcome);
    const select = make('button', '', text.select);
    select.type = 'button';
    select.addEventListener('click', () => document.getElementById('select')?.click());
    const dismiss = make('button', '', text.close);
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => {
      dismissed = true;
      welcome.hidden = true;
      try { storage.setItem('screen-scopes.onboarding-dismissed.v1', '1'); } catch {}
    });
    welcome.append(welcomeText, select, dismiss);
    try { dismissed = storage.getItem('screen-scopes.onboarding-dismissed.v1') === '1'; welcome.hidden = dismissed; } catch {}

    const bDescription = make('span', 'ui-state');
    bDescription.id = 'ux-reference-guidance-text';
    body.appendChild(bDescription);
    const comparisonStatus = document.getElementById('comparison-status');
    sourceReference.setAttribute('aria-describedby', bDescription.id);

    const updateReferenceGuidance = () => {
      const available = !sourceReference.disabled;
      bDescription.textContent = available ? text.bReady : text.bUnavailable;
      if (comparisonStatus) comparisonStatus.textContent = bDescription.textContent;
      sourceReference.textContent = available ? text.viewB : text.referenceB;
      sourceReference.title = available ? text.bReady : text.bUnavailable;
    };
    updateReferenceGuidance();
    if (MutationObserver) {
      const observer = new MutationObserver(updateReferenceGuidance);
      observer.observe(sourceReference, { attributes: true, attributeFilter: ['disabled'] });
    }
    let selectionCompleted = false;
    scopes?.onState(next => {
      if (next?.source === 'screen' && next.rect) selectionCompleted = true;
      welcome.hidden = dismissed || selectionCompleted;
    });
    const referencePane = document.getElementById('reference-pane');
    const referenceActions = referencePane?.querySelector('.reference-actions');
    if (referencePane && referenceActions) referenceActions.after(welcome);
    else workspace.parentElement.insertBefore(welcome, workspace);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { init };
  else init(root.document, root.localStorage, root.ScopesI18n?.locale || 'en-US', root.MutationObserver, root.scopes);
})(typeof window === 'undefined' ? globalThis : window);
