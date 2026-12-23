/**
 * CurrencyLens Content Script
 * Auto-detects prices in 30+ global currencies across text nodes and split e-commerce DOM elements,
 * converts foreign currencies into the user's chosen destination currency (`targetCurrency`),
 * skips prices already in `targetCurrency`, and updates live when the user switches destination currency.
 */
(function () {
  'use strict';

  const Parser = globalThis.CurrencyLensParser;
  if (!Parser) return;

  const IGNORED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'CODE',
    'PRE',
    'SVG',
    'MATH',
    'CANVAS',
    'IFRAME'
  ]);

  let state = {
    settings: {
      enabled: true,
      targetCurrency: 'USD',
      displayMode: 'badge',
      pausedHosts: [],
      showBadgeCount: true
    },
    rateData: {
      base: 'USD',
      rates: Parser.FALLBACK_RATES_PER_USD,
      source: 'Default'
    }
  };

  let observer = null;
  let pendingRoots = new Set();
  let scanScheduled = false;
  let tooltipEl = null;
  let toastEl = null;
  let toastTimer = null;

  function getPageContext() {
    return {
      hostname: (window.location && window.location.hostname) || '',
      lang: (document.documentElement && document.documentElement.lang) || ''
    };
  }

  function getCurrentHostname() {
    return getPageContext().hostname;
  }

  function getTargetCurrency() {
    return (state.settings && state.settings.targetCurrency) || 'USD';
  }

  function getRatesTable() {
    return (state.rateData && state.rateData.rates) || Parser.FALLBACK_RATES_PER_USD;
  }

  function isActiveOnCurrentSite() {
    if (!state.settings || !state.settings.enabled) return false;
    const host = getCurrentHostname();
    const paused = state.settings.pausedHosts || [];
    return !paused.includes(host);
  }

  function isInsideIgnoredElement(node) {
    let curr = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (curr) {
      if (IGNORED_TAGS.has(curr.tagName)) return true;
      if (curr.isContentEditable) return true;
      if (
        curr.dataset &&
        (curr.dataset.clProcessed ||
          curr.dataset.clSplitProcessed ||
          curr.dataset.clInjected)
      ) {
        return true;
      }
      if (curr.id === 'cl-floating-tooltip' || curr.id === 'cl-selection-toast') {
        return true;
      }
      curr = curr.parentElement;
    }
    return false;
  }

  function buildConversionDetails(sourceAmount, sourceCurrency) {
    const targetCurrency = getTargetCurrency();
    const rates = getRatesTable();
    const convertedValue = Parser.convertAmount(
      sourceAmount,
      sourceCurrency,
      targetCurrency,
      rates
    );
    const formattedTarget = Parser.formatCurrency(convertedValue, targetCurrency);
    const formattedSource = Parser.formatCurrency(sourceAmount, sourceCurrency);

    const unitRate = Parser.convertAmount(1, targetCurrency, sourceCurrency, rates);
    const rateLabel =
      unitRate >= 0.1
        ? `1 ${targetCurrency} = ${unitRate.toFixed(2)} ${sourceCurrency}`
        : `1 ${sourceCurrency} = ${Parser.convertAmount(1, sourceCurrency, targetCurrency, rates).toFixed(2)} ${targetCurrency}`;

    return {
      targetCurrency,
      convertedValue,
      targetDisplay: formattedTarget.display,
      targetExact: formattedTarget.exact,
      sourceFormatted: formattedSource.exact,
      rateLabel
    };
  }

  /**
   * Create a wrapper span for a detected currency price match.
   * Even if sourceCurrency === targetCurrency right now, wrapping allows instant live conversion
   * if the user later changes their targetCurrency in the popup without reloading!
   */
  function createPriceWrapper(rawText, amount, sourceCurrency) {
    const wrap = document.createElement('span');
    wrap.className = 'cl-price-wrap';
    wrap.dataset.clProcessed = '1';
    wrap.dataset.clRaw = rawText;
    wrap.dataset.clAmount = String(amount);
    wrap.dataset.clCurrency = sourceCurrency;

    renderWrapperContent(wrap);
    return wrap;
  }

  function renderWrapperContent(wrap) {
    const rawText = wrap.dataset.clRaw || '';
    const amount = Number.parseFloat(wrap.dataset.clAmount);
    const sourceCurrency = wrap.dataset.clCurrency;
    const targetCurrency = getTargetCurrency();

    wrap.textContent = '';
    wrap.classList.remove('cl-price-replaced', 'cl-price-tooltip-target');
    delete wrap.dataset.clActiveConversion;
    delete wrap.dataset.clTooltipPrimary;
    delete wrap.dataset.clTooltipSecondary;

    if (!Number.isFinite(amount) || amount <= 0 || !sourceCurrency) {
      wrap.textContent = rawText;
      return;
    }

    // Skip converting if detected source currency is already the user's chosen target currency
    if (sourceCurrency === targetCurrency) {
      wrap.textContent = rawText;
      return;
    }

    const info = buildConversionDetails(amount, sourceCurrency);
    const mode = (state.settings && state.settings.displayMode) || 'badge';

    wrap.dataset.clActiveConversion = '1';
    wrap.dataset.clTooltipPrimary = `${info.sourceFormatted} (${sourceCurrency}) = ${info.targetExact} ${targetCurrency}`;
    wrap.dataset.clTooltipSecondary = info.rateLabel;

    if (mode === 'replace') {
      wrap.classList.add('cl-price-replaced');
      wrap.textContent = info.targetDisplay;
    } else if (mode === 'tooltip') {
      wrap.classList.add('cl-price-tooltip-target');
      wrap.textContent = rawText;
    } else {
      wrap.appendChild(document.createTextNode(rawText));
      const badge = document.createElement('span');
      badge.className = 'cl-price-badge';
      badge.dataset.clInjected = '1';
      badge.textContent = info.targetDisplay;
      wrap.appendChild(badge);
    }
  }

  /**
   * Handle split-element prices commonly used on e-commerce websites globally
   * e.g. Amazon (.in, .com, .co.uk, .de, .ca, .co.jp):
   * <span class="a-price"><span class="a-price-symbol">₹</span><span class="a-price-whole">1,499</span><span class="a-price-fraction">00</span></span>
   */
  function processSplitPriceContainers(root) {
    if (!root || !root.querySelectorAll) return;
    const context = getPageContext();

    // 1. Amazon-style .a-price containers across global storefronts
    const amazonPrices = root.querySelectorAll('.a-price:not([data-cl-split-processed])');
    for (const priceEl of amazonPrices) {
      if (isInsideIgnoredElement(priceEl)) continue;
      const symbolEl = priceEl.querySelector('.a-price-symbol');
      const wholeEl = priceEl.querySelector('.a-price-whole');
      if (!symbolEl || !wholeEl) continue;

      const sym = (symbolEl.textContent || '').trim();
      const detectedCurrency = Parser.resolveCurrencyToken(sym, context);
      if (!detectedCurrency) continue;

      const wholeClean = (wholeEl.textContent || '').replace(/[^\d.,]/g, '').replace(/[.,]$/, '');
      const fractionEl = priceEl.querySelector('.a-price-fraction');
      const fractionClean = fractionEl ? (fractionEl.textContent || '').replace(/\D/g, '') : '';
      const combinedNum = fractionClean ? `${wholeClean}.${fractionClean}` : wholeClean;
      const amount = Parser.parseLocalizedAmount(combinedNum, '');

      if (Number.isFinite(amount) && amount > 0) {
        attachSplitPriceBadge(priceEl, amount, detectedCurrency);
      }
    }

    // 2. Generic split currency symbol elements followed immediately by a numeric sibling element
    const candidates = root.querySelectorAll('span, sup, div, b, strong');
    for (const symNode of candidates) {
      if (symNode.childElementCount > 0) continue;
      const txt = (symNode.textContent || '').trim();
      if (!txt || txt.length > 4) continue;

      const detectedCurrency = Parser.resolveCurrencyToken(txt, context);
      if (!detectedCurrency) continue;

      const parent = symNode.parentElement;
      if (!parent || parent.dataset.clSplitProcessed || isInsideIgnoredElement(parent)) continue;

      const next = symNode.nextElementSibling;
      if (!next || next.dataset.clInjected) continue;

      const nextText = (next.textContent || '').trim();
      const numMatch = nextText.match(
        /^((?:\d{1,3}(?:,\d{2,3})+|\d{1,3}(?:\.\d{3})+|\d+)(?:[.,]\d{1,2})?)(?:\s*(Cr(?:ores?)?|Lakhs?|Lacs?|K|M|B|L)\b)?(?:\s*\/-)?$/i
      );
      if (!numMatch) continue;

      const amount = Parser.parseLocalizedAmount(numMatch[1], numMatch[2] || '');
      if (Number.isFinite(amount) && amount > 0) {
        attachSplitPriceBadge(parent, amount, detectedCurrency);
      }
    }
  }

  function attachSplitPriceBadge(containerEl, amount, sourceCurrency) {
    containerEl.dataset.clSplitProcessed = '1';
    containerEl.dataset.clAmount = String(amount);
    containerEl.dataset.clCurrency = sourceCurrency;
    renderSplitContainer(containerEl);
  }

  function renderSplitContainer(containerEl) {
    const amount = Number.parseFloat(containerEl.dataset.clAmount);
    const sourceCurrency = containerEl.dataset.clCurrency;
    const targetCurrency = getTargetCurrency();

    const existingBadge = containerEl.querySelector(':scope > .cl-split-addon');
    if (existingBadge) existingBadge.remove();

    containerEl.classList.remove('cl-price-tooltip-target');
    delete containerEl.dataset.clActiveConversion;
    delete containerEl.dataset.clTooltipPrimary;
    delete containerEl.dataset.clTooltipSecondary;

    if (!Number.isFinite(amount) || amount <= 0 || !sourceCurrency || sourceCurrency === targetCurrency) {
      return;
    }

    const info = buildConversionDetails(amount, sourceCurrency);
    const mode = (state.settings && state.settings.displayMode) || 'badge';

    containerEl.dataset.clActiveConversion = '1';
    containerEl.dataset.clTooltipPrimary = `${info.sourceFormatted} (${sourceCurrency}) = ${info.targetExact} ${targetCurrency}`;
    containerEl.dataset.clTooltipSecondary = info.rateLabel;

    if (mode === 'tooltip') {
      containerEl.classList.add('cl-price-tooltip-target');
      return;
    }

    const badge = document.createElement('span');
    badge.className = 'cl-price-badge cl-split-addon';
    badge.dataset.clInjected = '1';
    badge.dataset.clTooltipPrimary = containerEl.dataset.clTooltipPrimary;
    badge.dataset.clTooltipSecondary = info.rateLabel;
    badge.textContent = mode === 'replace' ? `≈ ${info.targetDisplay}` : info.targetDisplay;
    containerEl.appendChild(badge);
  }

  /**
   * Walk text nodes inside a root element and auto-detect currency prices.
   */
  function processTextNodes(root) {
    if (!root) return;
    const context = getPageContext();

    const textNodesToConvert = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !Parser.mightContainCurrency(node.nodeValue)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (isInsideIgnoredElement(node)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let current;
    while ((current = walker.nextNode())) {
      textNodesToConvert.push(current);
    }

    for (const textNode of textNodesToConvert) {
      const text = textNode.nodeValue;
      const matches = Parser.findCurrencyPrices(text, context);
      if (matches.length === 0) continue;

      const fragment = document.createDocumentFragment();
      let lastIdx = 0;

      for (const m of matches) {
        if (m.index > lastIdx) {
          fragment.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
        }
        const wrapper = createPriceWrapper(m.raw, m.amount, m.currency);
        fragment.appendChild(wrapper);
        lastIdx = m.endIndex;
      }

      if (lastIdx < text.length) {
        fragment.appendChild(document.createTextNode(text.slice(lastIdx)));
      }

      if (textNode.parentNode) {
        textNode.parentNode.replaceChild(fragment, textNode);
      }
    }
  }

  function scanRoot(root) {
    if (!isActiveOnCurrentSite()) return;
    if (!root) return;

    if (root.nodeType === Node.TEXT_NODE) {
      if (root.parentElement) {
        processTextNodes(root.parentElement);
      }
      return;
    }

    if (root.nodeType === Node.ELEMENT_NODE || root.nodeType === Node.DOCUMENT_NODE) {
      const target = root.nodeType === Node.DOCUMENT_NODE ? root.body : root;
      if (!target) return;
      processSplitPriceContainers(target);
      processTextNodes(target);
    }
  }

  function scheduleScan(root) {
    if (!isActiveOnCurrentSite()) return;
    pendingRoots.add(root || document.body);
    if (scanScheduled) return;
    scanScheduled = true;

    const runner = window.requestIdleCallback || ((cb) => setTimeout(cb, 80));
    runner(() => {
      scanScheduled = false;
      if (!isActiveOnCurrentSite()) {
        pendingRoots.clear();
        return;
      }

      if (observer) observer.disconnect();
      try {
        const roots = Array.from(pendingRoots);
        pendingRoots.clear();
        if (roots.includes(document.body) || roots.includes(document)) {
          scanRoot(document.body);
        } else {
          for (const r of roots) {
            if (r && r.isConnected) scanRoot(r);
          }
        }
        reportCount();
      } finally {
        startObserver();
      }
    });
  }

  function refreshAllExistingConversions() {
    if (observer) observer.disconnect();
    try {
      const wraps = document.querySelectorAll('.cl-price-wrap[data-cl-processed]');
      for (const wrap of wraps) {
        renderWrapperContent(wrap);
      }
      const splits = document.querySelectorAll('[data-cl-split-processed]');
      for (const splitEl of splits) {
        renderSplitContainer(splitEl);
      }
      reportCount();
    } finally {
      startObserver();
    }
  }

  function revertAllConversions() {
    if (observer) observer.disconnect();
    try {
      const wraps = document.querySelectorAll('.cl-price-wrap[data-cl-processed]');
      for (const wrap of wraps) {
        const raw = wrap.dataset.clRaw || wrap.textContent || '';
        const textNode = document.createTextNode(raw);
        if (wrap.parentNode) {
          const parent = wrap.parentNode;
          parent.replaceChild(textNode, wrap);
          parent.normalize();
        }
      }

      const splits = document.querySelectorAll('[data-cl-split-processed]');
      for (const splitEl of splits) {
        const addon = splitEl.querySelector(':scope > .cl-split-addon');
        if (addon) addon.remove();
        splitEl.classList.remove('cl-price-tooltip-target');
        delete splitEl.dataset.clSplitProcessed;
        delete splitEl.dataset.clAmount;
        delete splitEl.dataset.clCurrency;
        delete splitEl.dataset.clActiveConversion;
        delete splitEl.dataset.clTooltipPrimary;
        delete splitEl.dataset.clTooltipSecondary;
      }

      hideTooltip();
      reportCount(0);
    } catch (_) {
      // Ignore DOM cleanup errors
    }
  }

  function getActiveStats() {
    const activeEls = document.querySelectorAll('[data-cl-active-conversion="1"]');
    const currencyCounts = new Map();
    for (const el of activeEls) {
      const c = el.dataset.clCurrency;
      if (c) currencyCounts.set(c, (currencyCounts.get(c) || 0) + 1);
    }
    const detectedCurrencies = Array.from(currencyCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([code]) => code);

    return {
      count: activeEls.length,
      detectedCurrencies
    };
  }

  function reportCount(explicitCount) {
    const count = typeof explicitCount === 'number' ? explicitCount : getActiveStats().count;
    try {
      if (
        typeof chrome !== 'undefined' &&
        chrome.runtime &&
        chrome.runtime.id &&
        chrome.runtime.sendMessage
      ) {
        chrome.runtime.sendMessage({ type: 'REPORT_CONVERSION_COUNT', count }).catch(() => {});
      }
    } catch (_) {
      // Extension context invalidated after reload; stop observer cleanly
      if (observer) observer.disconnect();
    }
  }

  function startObserver() {
    if (!isActiveOnCurrentSite() || !document.body) return;
    if (!observer) {
      observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === 'childList') {
            for (const node of mutation.addedNodes) {
              if (
                node.nodeType === Node.ELEMENT_NODE &&
                node.dataset &&
                (node.dataset.clProcessed || node.dataset.clInjected)
              ) {
                continue;
              }
              if (
                node.nodeType === Node.ELEMENT_NODE ||
                (node.nodeType === Node.TEXT_NODE && Parser.mightContainCurrency(node.nodeValue))
              ) {
                scheduleScan(node);
              }
            }
          } else if (
            mutation.type === 'characterData' &&
            mutation.target &&
            Parser.mightContainCurrency(mutation.target.nodeValue)
          ) {
            scheduleScan(mutation.target);
          }
        }
      });
    }
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  /**
   * Floating Hover Tooltip
   */
  function ensureTooltipElement() {
    if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'cl-floating-tooltip';
    tooltipEl.dataset.clInjected = '1';
    tooltipEl.innerHTML =
      '<div class="cl-tt-primary"></div><div class="cl-tt-secondary"></div>';
    document.documentElement.appendChild(tooltipEl);
    return tooltipEl;
  }

  function showTooltipForTarget(targetEl, clientX, clientY) {
    const primary = targetEl.dataset.clTooltipPrimary;
    const secondary = targetEl.dataset.clTooltipSecondary;
    if (!primary) return;

    const tip = ensureTooltipElement();
    tip.querySelector('.cl-tt-primary').textContent = primary;
    tip.querySelector('.cl-tt-secondary').textContent = secondary || '';

    const rect = targetEl.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 280, Math.max(10, rect.left || clientX));
    const y =
      rect.bottom + 8 < window.innerHeight - 60
        ? rect.bottom + 8
        : Math.max(10, rect.top - 54);

    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
    tip.classList.add('cl-visible');
  }

  function hideTooltip() {
    if (tooltipEl) {
      tooltipEl.classList.remove('cl-visible');
    }
  }

  function setupHoverListeners() {
    document.addEventListener(
      'mouseover',
      (e) => {
        if (!isActiveOnCurrentSite()) return;
        const target =
          e.target && e.target.closest && e.target.closest('[data-cl-tooltip-primary]');
        if (target) {
          showTooltipForTarget(target, e.clientX, e.clientY);
        }
      },
      { passive: true }
    );

    document.addEventListener(
      'mouseout',
      (e) => {
        const target =
          e.target && e.target.closest && e.target.closest('[data-cl-tooltip-primary]');
        if (target) {
          hideTooltip();
        }
      },
      { passive: true }
    );

    window.addEventListener('scroll', hideTooltip, { passive: true });
  }

  /**
   * Right-click selection conversion toast
   */
  function showConversionToast(selectionText) {
    const parsed = Parser.parseLoosePriceInput(selectionText, getPageContext());
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      toastEl.id = 'cl-selection-toast';
      toastEl.dataset.clInjected = '1';
      document.documentElement.appendChild(toastEl);
    }

    const sourceCurrency = parsed.currency || (getTargetCurrency() === 'INR' ? 'USD' : 'INR');

    if (!Number.isFinite(parsed.amount) || parsed.amount <= 0) {
      toastEl.textContent = `CurrencyLens: Could not parse a price from "${selectionText.slice(0, 32)}"`;
    } else {
      const info = buildConversionDetails(parsed.amount, sourceCurrency);
      toastEl.innerHTML = '';
      const line1 = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = `${info.targetExact} ${info.targetCurrency}`;
      line1.appendChild(
        document.createTextNode(`${info.sourceFormatted} (${sourceCurrency}) = `)
      );
      line1.appendChild(strong);

      const line2 = document.createElement('div');
      line2.style.fontSize = '11px';
      line2.style.color = '#9ca3af';
      line2.style.marginTop = '2px';
      line2.textContent = `Rate: ${info.rateLabel}`;

      toastEl.appendChild(line1);
      toastEl.appendChild(line2);
    }

    toastEl.classList.add('cl-toast-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('cl-toast-show');
    }, 4500);
  }

  function applyNewState() {
    if (isActiveOnCurrentSite()) {
      refreshAllExistingConversions();
      scheduleScan(document.body);
    } else {
      revertAllConversions();
    }
  }

  async function init() {
    setupHoverListeners();

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || !msg.type) return false;

        if (msg.type === 'SETTINGS_UPDATED') {
          state.settings = { ...state.settings, ...(msg.settings || {}) };
          applyNewState();
          sendResponse({ ok: true });
          return false;
        }

        if (msg.type === 'RATE_UPDATED') {
          state.rateData = { ...state.rateData, ...(msg.rateData || {}) };
          if (isActiveOnCurrentSite()) {
            refreshAllExistingConversions();
          }
          sendResponse({ ok: true });
          return false;
        }

        if (msg.type === 'GET_PAGE_STATS') {
          const stats = getActiveStats();
          sendResponse({
            count: stats.count,
            detectedCurrencies: stats.detectedCurrencies,
            hostname: getCurrentHostname(),
            active: isActiveOnCurrentSite()
          });
          return false;
        }

        if (msg.type === 'CONVERT_SELECTION_TOAST') {
          showConversionToast(msg.selectionText || '');
          sendResponse({ ok: true });
          return false;
        }

        return false;
      });
    }

    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
        if (res) {
          if (res.settings) state.settings = { ...state.settings, ...res.settings };
          if (res.rateData) state.rateData = { ...state.rateData, ...res.rateData };
        }
      }
    } catch (_) {
      // Fall back to default state outside Chrome extension runtime
    }

    if (isActiveOnCurrentSite()) {
      scanRoot(document.body);
      reportCount();
      startObserver();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
