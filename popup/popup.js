/**
 * CurrencyLens Popup Controller
 * Manages user-selectable destination currency (`targetCurrency`), auto-detected page currency stats,
 * display mode switching, per-site pause, and any-to-any Quick Converter.
 */
(function () {
  'use strict';

  const Parser = globalThis.CurrencyLensParser;

  const els = {
    toggleEnabled: document.getElementById('toggle-enabled'),
    pageStatsText: document.getElementById('page-stats-text'),
    detectedSourceBadge: document.getElementById('detected-source-badge'),
    selectTargetCurrency: document.getElementById('select-target-currency'),
    ratePrimary: document.getElementById('rate-primary'),
    rateSourceLabel: document.getElementById('rate-source-label'),
    btnRefreshRate: document.getElementById('btn-refresh-rate'),
    modeButtons: Array.from(document.querySelectorAll('.seg-btn[data-mode]')),
    previewBadge: document.getElementById('preview-badge'),
    previewReplace: document.getElementById('preview-replace'),
    previewTooltip: document.getElementById('preview-tooltip'),
    calcFromCurrency: document.getElementById('calc-from-currency'),
    calcToCurrency: document.getElementById('calc-to-currency'),
    calcFromInput: document.getElementById('calc-from-input'),
    calcToInput: document.getElementById('calc-to-input'),
    btnCalcSwap: document.getElementById('btn-calc-swap'),
    btnSitePause: document.getElementById('btn-site-pause'),
    toggleBadgeCount: document.getElementById('toggle-badge-count')
  };

  let settings = {
    enabled: true,
    targetCurrency: 'USD',
    displayMode: 'badge',
    pausedHosts: [],
    showBadgeCount: true
  };

  let rateData = {
    base: 'USD',
    rates: Parser.FALLBACK_RATES_PER_USD,
    source: 'Default',
    updatedAt: Date.now()
  };

  let activeHostname = '';
  let pageDetectedCurrencies = [];

  function populateCurrencyDropdowns() {
    els.selectTargetCurrency.innerHTML = '';
    els.calcFromCurrency.innerHTML = '';
    els.calcToCurrency.innerHTML = '';

    for (const c of Parser.CURRENCIES) {
      const fullOpt = document.createElement('option');
      fullOpt.value = c.code;
      fullOpt.textContent = `${c.code} (${c.symbol}) — ${c.name}`;
      els.selectTargetCurrency.appendChild(fullOpt);

      const miniFrom = document.createElement('option');
      miniFrom.value = c.code;
      miniFrom.textContent = `${c.code} (${c.symbol})`;
      els.calcFromCurrency.appendChild(miniFrom);

      const miniTo = document.createElement('option');
      miniTo.value = c.code;
      miniTo.textContent = `${c.code} (${c.symbol})`;
      els.calcToCurrency.appendChild(miniTo);
    }
  }

  function getRatesTable() {
    return (rateData && rateData.rates) || Parser.FALLBACK_RATES_PER_USD;
  }

  function getReferenceSourceCurrency() {
    const target = settings.targetCurrency || 'USD';
    if (pageDetectedCurrencies.length > 0 && pageDetectedCurrencies[0] !== target) {
      return pageDetectedCurrencies[0];
    }
    return target === 'INR' ? 'USD' : 'INR';
  }

  function formatRelativeTime(timestamp) {
    if (!timestamp) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return `${Math.floor(diffHr / 24)}d ago`;
  }

  function updateDisplayPreviews() {
    const target = settings.targetCurrency || 'USD';
    const sampleSource = getReferenceSourceCurrency();
    const sampleAmount = sampleSource === 'INR' ? 999 : sampleSource === 'JPY' ? 1500 : 49;
    const sampleSrcFormatted = Parser.formatCurrency(sampleAmount, sampleSource).display;
    const converted = Parser.convertAmount(sampleAmount, sampleSource, target, getRatesTable());
    const sampleTargetFormatted = Parser.formatCurrency(converted, target).display;

    els.previewBadge.innerHTML = '';
    els.previewBadge.appendChild(document.createTextNode(`${sampleSrcFormatted} `));
    const em = document.createElement('em');
    em.textContent = sampleTargetFormatted;
    els.previewBadge.appendChild(em);

    els.previewReplace.textContent = sampleTargetFormatted;

    els.previewTooltip.innerHTML = '';
    const u = document.createElement('u');
    u.textContent = sampleSrcFormatted;
    els.previewTooltip.appendChild(u);
  }

  function renderUI() {
    const target = settings.targetCurrency || 'USD';
    document.body.classList.toggle('is-disabled', !settings.enabled);
    els.toggleEnabled.checked = Boolean(settings.enabled);
    els.toggleBadgeCount.checked = Boolean(settings.showBadgeCount);
    els.selectTargetCurrency.value = target;

    if (pageDetectedCurrencies.length > 0) {
      const topList = pageDetectedCurrencies.slice(0, 2).join(', ');
      els.detectedSourceBadge.textContent = `Auto (${topList})`;
    } else {
      els.detectedSourceBadge.textContent = 'Auto-detect';
    }

    const refSource = getReferenceSourceCurrency();
    const rates = getRatesTable();
    const oneTargetInSource = Parser.convertAmount(1, target, refSource, rates);
    if (oneTargetInSource >= 0.5) {
      els.ratePrimary.textContent = `1 ${target} = ${oneTargetInSource.toFixed(2)} ${refSource}`;
    } else {
      const oneSourceInTarget = Parser.convertAmount(1, refSource, target, rates);
      els.ratePrimary.textContent = `1 ${refSource} = ${oneSourceInTarget.toFixed(2)} ${target}`;
    }

    const rel = formatRelativeTime(rateData.updatedAt);
    els.rateSourceLabel.textContent = `${rateData.source || 'Live rates'}${rel ? ` · ${rel}` : ''}`;

    for (const btn of els.modeButtons) {
      const isSelected = btn.dataset.mode === settings.displayMode;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    }

    updateDisplayPreviews();

    if (activeHostname) {
      els.btnSitePause.disabled = false;
      const isPaused = (settings.pausedHosts || []).includes(activeHostname);
      els.btnSitePause.classList.toggle('is-paused', isPaused);
      els.btnSitePause.textContent = isPaused
        ? `Resume on ${activeHostname}`
        : `Pause on ${activeHostname}`;
    } else {
      els.btnSitePause.disabled = true;
      els.btnSitePause.textContent = 'No web page active';
    }
  }

  async function saveSettings(partial) {
    settings = { ...settings, ...partial };
    renderUI();
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'UPDATE_SETTINGS',
        settings
      });
      if (res && res.settings) {
        settings = res.settings;
      }
    } catch (_) {
      // Ignore transient messaging errors
    }
    setTimeout(queryActiveTabStats, 120);
  }

  async function queryActiveTabStats() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.url || !/^(?:https?|file):\/\//i.test(tab.url)) {
        activeHostname = '';
        pageDetectedCurrencies = [];
        els.pageStatsText.textContent = 'Open any webpage to convert prices';
        renderUI();
        return;
      }

      const urlObj = new URL(tab.url);
      activeHostname = urlObj.hostname || (urlObj.protocol === 'file:' ? 'local-file' : '');

      if (!settings.enabled) {
        els.pageStatsText.textContent = 'Conversion paused globally';
        renderUI();
        return;
      }

      if ((settings.pausedHosts || []).includes(activeHostname)) {
        els.pageStatsText.textContent = `Paused on ${activeHostname}`;
        renderUI();
        return;
      }

      chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATS' }, (stats) => {
        if (chrome.runtime.lastError || !stats) {
          pageDetectedCurrencies = [];
          els.pageStatsText.textContent = 'Reload tab to scan existing prices';
        } else {
          pageDetectedCurrencies = Array.isArray(stats.detectedCurrencies)
            ? stats.detectedCurrencies
            : [];
          if (stats.count === 0) {
            els.pageStatsText.textContent = `No non-${settings.targetCurrency} prices on page`;
          } else {
            const srcLabel = pageDetectedCurrencies.slice(0, 3).join(', ');
            els.pageStatsText.textContent = `${stats.count} price${stats.count === 1 ? '' : 's'} (${srcLabel} → ${settings.targetCurrency})`;
            // Sync Quick Converter source currency to detected page currency if different from target
            if (pageDetectedCurrencies[0] && pageDetectedCurrencies[0] !== els.calcToCurrency.value) {
              els.calcFromCurrency.value = pageDetectedCurrencies[0];
              recomputeToFromSource();
            }
          }
        }
        renderUI();
      });
    } catch (_) {
      els.pageStatsText.textContent = 'Ready to convert webpage prices';
    }
  }

  function recomputeToFromSource() {
    const raw = els.calcFromInput.value.trim();
    if (!raw) {
      els.calcToInput.value = '';
      return;
    }
    const parsed = Parser.parseLoosePriceInput(raw);
    if (parsed.currency && Parser.CURRENCY_MAP[parsed.currency]) {
      els.calcFromCurrency.value = parsed.currency;
    }
    if (!Number.isFinite(parsed.amount) || parsed.amount <= 0) {
      els.calcToInput.value = '';
      return;
    }
    const fromCode = els.calcFromCurrency.value;
    const toCode = els.calcToCurrency.value;
    const result = Parser.convertAmount(parsed.amount, fromCode, toCode, getRatesTable());
    const meta = Parser.getCurrencyMeta(toCode);
    if (!Number.isFinite(result)) {
      els.calcToInput.value = '';
    } else if (meta.zeroDecimal) {
      els.calcToInput.value = String(Math.round(result));
    } else {
      els.calcToInput.value = result < 0.01 ? result.toFixed(4) : result.toFixed(2);
    }
  }

  function recomputeSourceFromTo() {
    const raw = els.calcToInput.value.replace(/[^0-9.,]/g, '');
    if (!raw) {
      els.calcFromInput.value = '';
      return;
    }
    const amount = Parser.parseLocalizedAmount(raw, '');
    if (!Number.isFinite(amount) || amount <= 0) {
      els.calcFromInput.value = '';
      return;
    }
    const fromCode = els.calcFromCurrency.value;
    const toCode = els.calcToCurrency.value;
    const reversed = Parser.convertAmount(amount, toCode, fromCode, getRatesTable());
    const meta = Parser.getCurrencyMeta(fromCode);
    els.calcFromInput.value = meta.zeroDecimal
      ? String(Math.round(reversed))
      : String(Math.round(reversed * 100) / 100);
  }

  // Event listeners
  els.toggleEnabled.addEventListener('change', () => {
    saveSettings({ enabled: els.toggleEnabled.checked });
  });

  els.selectTargetCurrency.addEventListener('change', () => {
    const newTarget = els.selectTargetCurrency.value;
    els.calcToCurrency.value = newTarget;
    if (els.calcFromCurrency.value === newTarget) {
      els.calcFromCurrency.value = newTarget === 'INR' ? 'USD' : 'INR';
    }
    recomputeToFromSource();
    saveSettings({ targetCurrency: newTarget });
  });

  els.toggleBadgeCount.addEventListener('change', () => {
    saveSettings({ showBadgeCount: els.toggleBadgeCount.checked });
  });

  for (const btn of els.modeButtons) {
    btn.addEventListener('click', () => {
      saveSettings({ displayMode: btn.dataset.mode });
    });
  }

  els.btnRefreshRate.addEventListener('click', async () => {
    els.btnRefreshRate.classList.add('spinning');
    els.btnRefreshRate.disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'REFRESH_RATE' });
      if (res && res.rateData) {
        rateData = res.rateData;
      }
    } finally {
      els.btnRefreshRate.classList.remove('spinning');
      els.btnRefreshRate.disabled = false;
      recomputeToFromSource();
      renderUI();
    }
  });

  els.btnSitePause.addEventListener('click', () => {
    if (!activeHostname) return;
    const currentPaused = new Set(settings.pausedHosts || []);
    if (currentPaused.has(activeHostname)) {
      currentPaused.delete(activeHostname);
    } else {
      currentPaused.add(activeHostname);
    }
    saveSettings({ pausedHosts: Array.from(currentPaused) });
  });

  els.calcFromCurrency.addEventListener('change', recomputeToFromSource);
  els.calcToCurrency.addEventListener('change', recomputeToFromSource);
  els.calcFromInput.addEventListener('input', recomputeToFromSource);
  els.calcToInput.addEventListener('input', recomputeSourceFromTo);

  els.btnCalcSwap.addEventListener('click', () => {
    const prevFrom = els.calcFromCurrency.value;
    els.calcFromCurrency.value = els.calcToCurrency.value;
    els.calcToCurrency.value = prevFrom;
    recomputeToFromSource();
  });

  // Initialize
  (async function initPopup() {
    populateCurrencyDropdowns();
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
      if (res) {
        if (res.settings) settings = { ...settings, ...res.settings };
        if (res.rateData) rateData = { ...rateData, ...res.rateData };
      }
    } catch (_) {
      // Ignore outside Chrome runtime
    }

    const target = settings.targetCurrency || 'USD';
    els.selectTargetCurrency.value = target;
    els.calcToCurrency.value = target;
    els.calcFromCurrency.value = target === 'INR' ? 'USD' : 'INR';
    els.calcFromInput.value = target === 'INR' ? '49.99' : '1,499';

    renderUI();
    recomputeToFromSource();
    queryActiveTabStats();
  })();
})();
