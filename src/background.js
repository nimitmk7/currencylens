/**
 * Background Service Worker for CurrencyLens
 * Fetches and caches a complete global multi-currency exchange rate table (160+ currencies relative to USD),
 * syncs user preferences (including user-selected targetCurrency), updates toolbar counts, and runs context menus.
 */

const ALARM_NAME = 'currencylens-refresh-rate';
const REFRESH_INTERVAL_MINUTES = 360; // Refresh every 6 hours
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const FALLBACK_RATES = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  INR: 86.5,
  CAD: 1.4,
  AUD: 1.55,
  JPY: 154.0,
  CNY: 7.25,
  SGD: 1.35,
  CHF: 0.88,
  AED: 3.6725,
  HKD: 7.78,
  NZD: 1.7,
  KRW: 1430.0,
  SEK: 10.8,
  NOK: 11.1,
  DKK: 6.86,
  MXN: 20.2,
  BRL: 5.9,
  ZAR: 18.2,
  THB: 34.2,
  MYR: 4.45,
  IDR: 16100.0,
  PHP: 58.0,
  VND: 25400.0,
  PLN: 4.02,
  TRY: 35.2,
  SAR: 3.75,
  ILS: 3.65,
  TWD: 32.5
};

const DEFAULT_SETTINGS = {
  enabled: true,
  targetCurrency: 'USD', // User-selected destination currency
  displayMode: 'badge', // 'badge' | 'replace' | 'tooltip'
  pausedHosts: [],
  showBadgeCount: true
};

const RATE_PROVIDERS = [
  {
    name: 'ExchangeRate-API',
    url: 'https://open.er-api.com/v6/latest/USD',
    parse: (data) => {
      if (data && data.result === 'success' && data.rates && typeof data.rates === 'object') {
        return { ...FALLBACK_RATES, ...normalizeRatesObject(data.rates), USD: 1 };
      }
      return null;
    }
  },
  {
    name: 'Currency-API (jsDelivr)',
    url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
    parse: (data) => {
      if (data && data.usd && typeof data.usd === 'object') {
        return { ...FALLBACK_RATES, ...normalizeRatesObject(data.usd), USD: 1 };
      }
      return null;
    }
  },
  {
    name: 'Frankfurter (ECB)',
    url: 'https://api.frankfurter.dev/v1/latest?base=USD',
    parse: (data) => {
      if (data && data.rates && typeof data.rates === 'object') {
        return { ...FALLBACK_RATES, ...normalizeRatesObject(data.rates), USD: 1 };
      }
      return null;
    }
  }
];

function normalizeRatesObject(rawRates) {
  const normalized = {};
  for (const [k, v] of Object.entries(rawRates)) {
    const num = Number(v);
    if (Number.isFinite(num) && num > 0) {
      normalized[k.toUpperCase()] = num;
    }
  }
  return normalized;
}

/**
 * Fetch live multi-currency exchange rate table across providers with automatic fallback.
 */
async function fetchLiveExchangeRates(force = false) {
  const stored = await chrome.storage.local.get(['rateData']);
  const existing = stored.rateData;

  if (
    !force &&
    existing &&
    existing.rates &&
    existing.rates.INR &&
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
      const rates = provider.parse(json);

      if (rates && rates.INR > 0 && rates.EUR > 0) {
        const rateData = {
          base: 'USD',
          rates,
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

  if (existing && existing.rates) {
    return existing;
  }

  const fallbackData = {
    base: 'USD',
    rates: FALLBACK_RATES,
    source: 'Offline Fallback',
    updatedAt: Date.now(),
    isFallback: true
  };
  await chrome.storage.local.set({ rateData: fallbackData });
  return fallbackData;
}

async function ensureDefaults() {
  const stored = await chrome.storage.local.get(['settings']);
  const merged = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  await chrome.storage.local.set({ settings: merged });
  return merged;
}

async function broadcastToTabs(message) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === 'number' && tab.id > 0) {
        chrome.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch (_) {
    // Ignore tabs query errors
  }
}

let contextMenuSetupChain = Promise.resolve();
function setupContextMenu(targetCurrency = 'USD') {
  contextMenuSetupChain = contextMenuSetupChain
    .then(
      () =>
        new Promise((resolve) => {
          chrome.contextMenus.removeAll(() => {
            void chrome.runtime.lastError;
            chrome.contextMenus.create(
              {
                id: 'currencylens-convert-selection',
                title: `CurrencyLens: Convert "%s" to ${targetCurrency}`,
                contexts: ['selection']
              },
              () => {
                void chrome.runtime.lastError;
                resolve();
              }
            );
          });
        })
    )
    .catch(() => {});
}

async function safeSetTabBadge(tabId, text) {
  if (typeof tabId !== 'number' || tabId <= 0) return;
  try {
    if (text) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#0f766e' });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
      }
    }
    await chrome.action.setBadgeText({ tabId, text });
  } catch (_) {
    // Tab may have closed, navigated, or been discarded while async badge update was in flight
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const settings = await ensureDefaults();
    setupContextMenu(settings.targetCurrency);
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: REFRESH_INTERVAL_MINUTES });
    await fetchLiveExchangeRates(true);
  } catch (_) {
    // Ignore transient startup errors
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    const settings = await ensureDefaults();
    setupContextMenu(settings.targetCurrency);
    await fetchLiveExchangeRates(false);
  } catch (_) {
    // Ignore transient startup errors
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm && alarm.name === ALARM_NAME) {
    await fetchLiveExchangeRates(true).catch(() => {});
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'currencylens-convert-selection' && tab && typeof tab.id === 'number' && tab.id > 0) {
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'CONVERT_SELECTION_TOAST',
        selectionText: info.selectionText || ''
      })
      .catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'GET_STATE') {
    (async () => {
      try {
        const settings = await ensureDefaults();
        const rateData = await fetchLiveExchangeRates(false);
        sendResponse({ settings, rateData });
      } catch (_) {
        sendResponse({ settings: DEFAULT_SETTINGS, rateData: { base: 'USD', rates: FALLBACK_RATES } });
      }
    })();
    return true;
  }

  if (message.type === 'REFRESH_RATE') {
    (async () => {
      try {
        const rateData = await fetchLiveExchangeRates(true);
        sendResponse({ rateData });
      } catch (_) {
        sendResponse({ rateData: null });
      }
    })();
    return true;
  }

  if (message.type === 'UPDATE_SETTINGS') {
    (async () => {
      try {
        const current = await ensureDefaults();
        const prevTarget = current.targetCurrency;
        const settings = { ...current, ...(message.settings || {}) };
        await chrome.storage.local.set({ settings });
        if (settings.targetCurrency && settings.targetCurrency !== prevTarget) {
          setupContextMenu(settings.targetCurrency);
        }
        await broadcastToTabs({ type: 'SETTINGS_UPDATED', settings });
        if (!settings.enabled || !settings.showBadgeCount) {
          const tabs = await chrome.tabs.query({});
          for (const t of tabs) {
            if (typeof t.id === 'number' && t.id > 0) {
              await safeSetTabBadge(t.id, '');
            }
          }
        }
        sendResponse({ settings });
      } catch (_) {
        sendResponse({ settings: message.settings || DEFAULT_SETTINGS });
      }
    })();
    return true;
  }

  if (message.type === 'REPORT_CONVERSION_COUNT') {
    (async () => {
      try {
        const tabId = sender && sender.tab && sender.tab.id;
        if (typeof tabId !== 'number' || tabId <= 0) {
          sendResponse({ ok: false });
          return;
        }
        const { settings } = await chrome.storage.local.get(['settings']);
        const count = Number(message.count) || 0;
        if (settings && settings.enabled && settings.showBadgeCount && count > 0) {
          const text = count > 99 ? '99+' : String(count);
          await safeSetTabBadge(tabId, text);
        } else {
          await safeSetTabBadge(tabId, '');
        }
        sendResponse({ ok: true });
      } catch (_) {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  return false;
});
