/**
 * Background Service Worker for CurrencyLens
 * Handles fetching, caching, and refreshing live exchange rates,
 * managing default user preferences, badge counts, and context menu quick-conversion.
 */

const ALARM_NAME = 'currencylens-refresh-rate';
const REFRESH_INTERVAL_MINUTES = 360; // Refresh every 6 hours
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FALLBACK_INR_PER_USD = 86.5; // Safe fallback if all APIs are unreachable

const DEFAULT_SETTINGS = {
  enabled: true,
  displayMode: 'badge', // 'badge' | 'replace' | 'tooltip'
  showOriginalOnReplace: true,
  useCustomRate: false,
  customInrPerUsd: 86.5,
  pausedHosts: [],
  showBadgeCount: true
};

const RATE_PROVIDERS = [
  {
    name: 'ExchangeRate-API',
    url: 'https://open.er-api.com/v6/latest/INR',
    parse: (data) => {
      if (data && data.result === 'success' && data.rates && typeof data.rates.USD === 'number') {
        return data.rates.USD;
      }
      return null;
    }
  },
  {
    name: 'Frankfurter (ECB)',
    url: 'https://api.frankfurter.dev/v1/latest?base=INR&symbols=USD',
    parse: (data) => {
      if (data && data.rates && typeof data.rates.USD === 'number') {
        return data.rates.USD;
      }
      return null;
    }
  },
  {
    name: 'Currency-API (jsDelivr)',
    url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/inr.json',
    parse: (data) => {
      if (data && data.inr && typeof data.inr.usd === 'number') {
        return data.inr.usd;
      }
      return null;
    }
  }
];

/**
 * Fetch live INR -> USD exchange rate across providers with automatic fallback.
 */
async function fetchLiveExchangeRate(force = false) {
  const stored = await chrome.storage.local.get(['rateData']);
  const existing = stored.rateData;

  if (
    !force &&
    existing &&
    existing.usdPerInr &&
    !existing.isFallback &&
    Date.now() - existing.updatedAt < CACHE_TTL_MS
  ) {
    return existing;
  }

  for (const provider of RATE_PROVIDERS) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const response = await fetch(provider.url, {
        signal: controller.signal,
        cache: 'no-store'
      });
      clearTimeout(timeout);

      if (!response.ok) continue;
      const json = await response.json();
      const usdPerInr = provider.parse(json);

      if (usdPerInr && usdPerInr > 0 && usdPerInr < 1) {
        const rateData = {
          usdPerInr,
          inrPerUsd: 1 / usdPerInr,
          source: provider.name,
          updatedAt: Date.now(),
          isFallback: false
        };
        await chrome.storage.local.set({ rateData });
        await broadcastToTabs({ type: 'RATE_UPDATED', rateData });
        return rateData;
      }
    } catch (err) {
      console.warn(`[CurrencyLens] Failed to fetch from ${provider.name}:`, err);
    }
  }

  // Keep last known live rate if available, otherwise fall back cleanly
  if (existing && existing.usdPerInr) {
    return existing;
  }

  const fallbackData = {
    usdPerInr: 1 / FALLBACK_INR_PER_USD,
    inrPerUsd: FALLBACK_INR_PER_USD,
    source: 'Offline Fallback',
    updatedAt: Date.now(),
    isFallback: true
  };
  await chrome.storage.local.set({ rateData: fallbackData });
  return fallbackData;
}

/**
 * Ensure default settings exist in storage.
 */
async function ensureDefaults() {
  const stored = await chrome.storage.local.get(['settings']);
  const merged = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  await chrome.storage.local.set({ settings: merged });
  return merged;
}

/**
 * Broadcast updates to active content scripts so pages update immediately.
 */
async function broadcastToTabs(message) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id && tab.url && /^https?:\/\//i.test(tab.url)) {
        chrome.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch (_) {
    // Ignore tabs query errors
  }
}

/**
 * Set up right-click context menu for converting selected INR text.
 */
function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'currencylens-convert-selection',
      title: 'CurrencyLens: Convert "%s"',
      contexts: ['selection']
    });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureDefaults();
  setupContextMenu();
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: REFRESH_INTERVAL_MINUTES });
  await fetchLiveExchangeRate(true);
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureDefaults();
  await fetchLiveExchangeRate(false);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await fetchLiveExchangeRate(true);
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'currencylens-convert-selection' && tab && tab.id) {
    chrome.tabs.sendMessage(tab.id, {
      type: 'CONVERT_SELECTION_TOAST',
      selectionText: info.selectionText || ''
    }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'GET_STATE') {
    (async () => {
      const settings = await ensureDefaults();
      const rateData = await fetchLiveExchangeRate(false);
      sendResponse({ settings, rateData });
    })();
    return true;
  }

  if (message.type === 'REFRESH_RATE') {
    (async () => {
      const rateData = await fetchLiveExchangeRate(true);
      sendResponse({ rateData });
    })();
    return true;
  }

  if (message.type === 'UPDATE_SETTINGS') {
    (async () => {
      const current = await ensureDefaults();
      const settings = { ...current, ...(message.settings || {}) };
      await chrome.storage.local.set({ settings });
      await broadcastToTabs({ type: 'SETTINGS_UPDATED', settings });
      if (!settings.enabled || !settings.showBadgeCount) {
        const tabs = await chrome.tabs.query({});
        for (const t of tabs) {
          if (t.id) chrome.action.setBadgeText({ tabId: t.id, text: '' }).catch(() => {});
        }
      }
      sendResponse({ settings });
    })();
    return true;
  }

  if (message.type === 'REPORT_CONVERSION_COUNT') {
    (async () => {
      const tabId = sender && sender.tab && sender.tab.id;
      if (!tabId) {
        sendResponse({ ok: false });
        return;
      }
      const { settings } = await chrome.storage.local.get(['settings']);
      const count = Number(message.count) || 0;
      if (settings && settings.enabled && settings.showBadgeCount && count > 0) {
        const text = count > 99 ? '99+' : String(count);
        await chrome.action.setBadgeBackgroundColor({ tabId, color: '#0f766e' });
        await chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' });
        await chrome.action.setBadgeText({ tabId, text });
      } else {
        await chrome.action.setBadgeText({ tabId, text: '' });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});
