/**
 * CurrencyLens Popup Controller
 * Connects popup controls with background exchange-rate service and active tab content script.
 */
(function () {
  'use strict';

  const Parser = globalThis.CurrencyLensParser;

  const els = {
    toggleEnabled: document.getElementById('toggle-enabled'),
    pageStatsText: document.getElementById('page-stats-text'),
    ratePrimary: document.getElementById('rate-primary'),
    rateSecondary: document.getElementById('rate-secondary'),
    rateSourceLabel: document.getElementById('rate-source-label'),
    btnRefreshRate: document.getElementById('btn-refresh-rate'),
    btnToggleCustom: document.getElementById('btn-toggle-custom'),
    customRateDrawer: document.getElementById('custom-rate-drawer'),
    toggleCustomRate: document.getElementById('toggle-custom-rate'),
    inputCustomRate: document.getElementById('input-custom-rate'),
    modeButtons: Array.from(document.querySelectorAll('.seg-btn[data-mode]')),
    calcInr: document.getElementById('calc-inr'),
    calcUsd: document.getElementById('calc-usd'),
    btnSitePause: document.getElementById('btn-site-pause'),
    toggleBadgeCount: document.getElementById('toggle-badge-count')
  };

  let settings = {
    enabled: true,
    displayMode: 'badge',
    useCustomRate: false,
    customInrPerUsd: 86.5,
    pausedHosts: [],
    showBadgeCount: true
  };

  let rateData = {
    usdPerInr: 1 / 86.5,
    inrPerUsd: 86.5,
    source: 'Default',
    updatedAt: Date.now()
  };

  let activeHostname = '';

  function getEffectiveUsdPerInr() {
    if (settings.useCustomRate && Number(settings.customInrPerUsd) > 0) {
      return 1 / Number(settings.customInrPerUsd);
    }
    return Number(rateData.usdPerInr) || 1 / 86.5;
  }

  function getEffectiveInrPerUsd() {
    return 1 / getEffectiveUsdPerInr();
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

  function renderUI() {
    document.body.classList.toggle('is-disabled', !settings.enabled);
    els.toggleEnabled.checked = Boolean(settings.enabled);
    els.toggleBadgeCount.checked = Boolean(settings.showBadgeCount);

    const inrPerUsd = getEffectiveInrPerUsd();
    const usdFor1000Inr = 1000 * getEffectiveUsdPerInr();
    els.ratePrimary.textContent = `1 USD = ₹${inrPerUsd.toFixed(2)}`;
    els.rateSecondary.textContent = `₹1,000 = ${Parser.formatUsd(usdFor1000Inr).exact}`;

    if (settings.useCustomRate) {
      els.rateSourceLabel.textContent = 'Using manual custom rate';
      els.customRateDrawer.classList.remove('hidden');
    } else {
      const rel = formatRelativeTime(rateData.updatedAt);
      els.rateSourceLabel.textContent = `${rateData.source || 'Live rate'}${rel ? ` · ${rel}` : ''}`;
    }

    els.toggleCustomRate.checked = Boolean(settings.useCustomRate);
    if (document.activeElement !== els.inputCustomRate) {
      els.inputCustomRate.value = Number(
        settings.customInrPerUsd || rateData.inrPerUsd || 86.5
      ).toFixed(2);
    }

    for (const btn of els.modeButtons) {
      const isSelected = btn.dataset.mode === settings.displayMode;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    }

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

    // Recompute quick converter if INR input has a value
    if (els.calcInr.value.trim()) {
      updateUsdFromInr();
    }
  }

  async function saveSettings(partial) {
    settings = { ...settings, ...partial };
    renderUI();
    const res = await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings
    });
    if (res && res.settings) {
      settings = res.settings;
    }
    setTimeout(queryActiveTabStats, 120);
  }

  async function queryActiveTabStats() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        activeHostname = '';
        els.pageStatsText.textContent = 'Open any webpage to convert prices';
        renderUI();
        return;
      }

      const urlObj = new URL(tab.url);
      activeHostname = urlObj.hostname;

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
          els.pageStatsText.textContent = 'Reload tab to scan existing prices';
        } else if (stats.count === 0) {
          els.pageStatsText.textContent = 'No INR prices detected on page';
        } else {
          els.pageStatsText.textContent = `${stats.count} INR price${stats.count === 1 ? '' : 's'} converted`;
        }
        renderUI();
      });
    } catch (_) {
      els.pageStatsText.textContent = 'Ready to convert INR prices';
    }
  }

  function updateUsdFromInr() {
    const raw = els.calcInr.value.trim();
    if (!raw) {
      els.calcUsd.value = '';
      return;
    }
    const inrVal = Parser.parseLooseInrInput(raw);
    if (!Number.isFinite(inrVal) || inrVal <= 0) {
      els.calcUsd.value = '';
      return;
    }
    const usdVal = inrVal * getEffectiveUsdPerInr();
    els.calcUsd.value = usdVal < 0.01 ? usdVal.toFixed(4) : usdVal.toFixed(2);
  }

  function updateInrFromUsd() {
    const raw = els.calcUsd.value.replace(/[$,\s]/g, '');
    if (!raw) {
      els.calcInr.value = '';
      return;
    }
    const usdVal = Number.parseFloat(raw);
    if (!Number.isFinite(usdVal) || usdVal <= 0) {
      els.calcInr.value = '';
      return;
    }
    const inrVal = usdVal * getEffectiveInrPerUsd();
    els.calcInr.value = Math.round(inrVal * 100) / 100;
  }

  // Event listeners
  els.toggleEnabled.addEventListener('change', () => {
    saveSettings({ enabled: els.toggleEnabled.checked });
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
      if (settings.useCustomRate) {
        await saveSettings({ useCustomRate: false });
      }
    } finally {
      els.btnRefreshRate.classList.remove('spinning');
      els.btnRefreshRate.disabled = false;
      renderUI();
    }
  });

  els.btnToggleCustom.addEventListener('click', () => {
    els.customRateDrawer.classList.toggle('hidden');
  });

  els.toggleCustomRate.addEventListener('change', () => {
    const val = Number.parseFloat(els.inputCustomRate.value);
    saveSettings({
      useCustomRate: els.toggleCustomRate.checked,
      customInrPerUsd: Number.isFinite(val) && val > 0 ? val : 86.5
    });
  });

  els.inputCustomRate.addEventListener('input', () => {
    const val = Number.parseFloat(els.inputCustomRate.value);
    if (Number.isFinite(val) && val > 0) {
      saveSettings({
        useCustomRate: true,
        customInrPerUsd: val
      });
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

  els.calcInr.addEventListener('input', updateUsdFromInr);
  els.calcUsd.addEventListener('input', updateInrFromUsd);

  // Initialize
  (async function initPopup() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
      if (res) {
        if (res.settings) settings = { ...settings, ...res.settings };
        if (res.rateData) rateData = { ...rateData, ...res.rateData };
      }
    } catch (_) {
      // Ignore outside Chrome runtime
    }
    els.calcInr.value = '1,499';
    renderUI();
    updateUsdFromInr();
    queryActiveTabStats();
  })();
})();
