/**
 * CurrencyLens Content Script
 * Scans webpage DOM (both single text nodes and split e-commerce price containers like Amazon.in),
 * converts detected prices using live or custom rates, observes dynamic DOM mutations,
 * and allows instant switching between Badge, Replace, and Tooltip modes without reloading.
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
      displayMode: 'badge',
      useCustomRate: false,
      customInrPerUsd: 86.5,
      pausedHosts: [],
      showBadgeCount: true
    },
    rateData: {
      usdPerInr: 1 / 86.5,
      inrPerUsd: 86.5,
      source: 'Default'
    }
  };

  let observer = null;
  let pendingRoots = new Set();
  let scanScheduled = false;
  let tooltipEl = null;
  let toastEl = null;
  let toastTimer = null;

  function getCurrentHostname() {
    return (window.location && window.location.hostname) || '';
  }

  function isActiveOnCurrentSite() {
    if (!state.settings || !state.settings.enabled) return false;
    const host = getCurrentHostname();
    const paused = state.settings.pausedHosts || [];
    return !paused.includes(host);
  }

  function getEffectiveUsdPerInr() {
    if (
      state.settings &&
      state.settings.useCustomRate &&
      Number(state.settings.customInrPerUsd) > 0
    ) {
      return 1 / Number(state.settings.customInrPerUsd);
    }
    if (state.rateData && Number(state.rateData.usdPerInr) > 0) {
      return Number(state.rateData.usdPerInr);
    }
    return 1 / 86.5;
  }

  function getEffectiveInrPerUsd() {
    return 1 / getEffectiveUsdPerInr();
  }

  function isInsideIgnoredElement(node) {
    let curr = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (curr) {
      if (IGNORED_TAGS.has(curr.tagName)) return true;
      if (curr.isContentEditable) return true;
      if (
        curr.dataset &&
        (curr.dataset.rlProcessed ||
          curr.dataset.rlSplitProcessed ||
          curr.dataset.rlInjected)
      ) {
        return true;
      }
      if (curr.id === 'rl-inr-floating-tooltip' || curr.id === 'rl-inr-toast') {
        return true;
      }
      curr = curr.parentElement;
    }
    return false;
  }

  function buildTooltipDetails(inrValue) {
    const usdPerInr = getEffectiveUsdPerInr();
    const inrPerUsd = getEffectiveInrPerUsd();
    const usdValue = inrValue * usdPerInr;
    const formattedUsd = Parser.formatUsd(usdValue);
    const formattedInr = Parser.formatInr(inrValue);
    return {
      usdDisplay: formattedUsd.display,
      usdExact: formattedUsd.exact,
      inrFormatted: formattedInr,
      rateLabel: `1 USD = ₹${inrPerUsd.toFixed(2)}`
    };
  }

  /**
   * Create a wrapper span for a single detected INR price match.
   */
  function createConvertedElement(rawText, inrValue) {
    const wrap = document.createElement('span');
    wrap.className = 'rl-inr-wrap';
    wrap.dataset.rlProcessed = '1';
    wrap.dataset.rlRaw = rawText;
    wrap.dataset.rlInr = String(inrValue);

    renderWrapperContent(wrap);
    return wrap;
  }

  /**
   * Render or re-render a converted wrapper according to current displayMode and exchange rate.
   */
  function renderWrapperContent(wrap) {
    const rawText = wrap.dataset.rlRaw || '';
    const inrValue = Number.parseFloat(wrap.dataset.rlInr);
    if (!Number.isFinite(inrValue) || inrValue <= 0) return;

    const info = buildTooltipDetails(inrValue);
    const mode = (state.settings && state.settings.displayMode) || 'badge';

    wrap.textContent = '';
    wrap.classList.remove('rl-inr-replaced', 'rl-inr-tooltip-target');
    wrap.dataset.rlTooltipPrimary = `${info.inrFormatted} = ${info.usdExact} USD`;
    wrap.dataset.rlTooltipSecondary = info.rateLabel;

    if (mode === 'replace') {
      wrap.classList.add('rl-inr-replaced');
      wrap.textContent = info.usdDisplay;
    } else if (mode === 'tooltip') {
      wrap.classList.add('rl-inr-tooltip-target');
      wrap.textContent = rawText;
    } else {
      // Default: 'badge'
      wrap.appendChild(document.createTextNode(rawText));
      const badge = document.createElement('span');
      badge.className = 'rl-inr-badge';
      badge.dataset.rlInjected = '1';
      badge.textContent = info.usdDisplay;
      wrap.appendChild(badge);
    }
  }

  /**
   * Handle split-element prices commonly used on e-commerce websites
   * e.g. Amazon.in: <span class="a-price"><span class="a-price-symbol">₹</span><span class="a-price-whole">1,499</span><span class="a-price-fraction">00</span></span>
   * or generic adjacent spans: <span>₹</span><span>1,299</span>
   */
  function processSplitPriceContainers(root) {
    if (!root || !root.querySelectorAll) return;

    // 1. Amazon-style .a-price containers
    const amazonPrices = root.querySelectorAll('.a-price:not([data-rl-split-processed])');
    for (const priceEl of amazonPrices) {
      if (isInsideIgnoredElement(priceEl)) continue;
      const symbolEl = priceEl.querySelector('.a-price-symbol');
      const wholeEl = priceEl.querySelector('.a-price-whole');
      if (!symbolEl || !wholeEl) continue;

      const sym = (symbolEl.textContent || '').trim();
      if (sym !== '₹' && !/^Rs\.?$|^INR$/i.test(sym)) continue;

      const wholeClean = (wholeEl.textContent || '').replace(/[^\d,]/g, '');
      const fractionEl = priceEl.querySelector('.a-price-fraction');
      const fractionClean = fractionEl ? (fractionEl.textContent || '').replace(/\D/g, '') : '';
      const combinedNum = fractionClean ? `${wholeClean}.${fractionClean}` : wholeClean;
      const inrValue = Parser.parseInrAmount(combinedNum, '');

      if (Number.isFinite(inrValue) && inrValue > 0) {
        attachSplitPriceBadge(priceEl, inrValue);
      }
    }

    // 2. Generic split currency symbol elements whose text is solely "₹" or "Rs." or "INR"
    // followed immediately by a numeric sibling element.
    const candidates = root.querySelectorAll('span, sup, div, b, strong');
    for (const symNode of candidates) {
      if (symNode.childElementCount > 0) continue;
      const txt = (symNode.textContent || '').trim();
      if (txt !== '₹' && !/^(?:Rs\.?|INR)$/i.test(txt)) continue;

      const parent = symNode.parentElement;
      if (!parent || parent.dataset.rlSplitProcessed || isInsideIgnoredElement(parent)) continue;

      const next = symNode.nextElementSibling;
      if (!next || next.dataset.rlInjected) continue;

      const nextText = (next.textContent || '').trim();
      const numMatch = nextText.match(
        /^((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?)(?:\s*(Cr(?:ores?)?|Lakhs?|Lacs?|K|L)\b)?(?:\s*\/-)?$/i
      );
      if (!numMatch) continue;

      const inrValue = Parser.parseInrAmount(numMatch[1], numMatch[2] || '');
      if (Number.isFinite(inrValue) && inrValue > 0) {
        attachSplitPriceBadge(parent, inrValue);
      }
    }
  }

  function attachSplitPriceBadge(containerEl, inrValue) {
    containerEl.dataset.rlSplitProcessed = '1';
    containerEl.dataset.rlInr = String(inrValue);
    renderSplitContainer(containerEl);
  }

  function renderSplitContainer(containerEl) {
    const inrValue = Number.parseFloat(containerEl.dataset.rlInr);
    if (!Number.isFinite(inrValue) || inrValue <= 0) return;

    // Remove previous injected badge if re-rendering
    const existingBadge = containerEl.querySelector(':scope > .rl-inr-split-addon');
    if (existingBadge) existingBadge.remove();

    const info = buildTooltipDetails(inrValue);
    const mode = (state.settings && state.settings.displayMode) || 'badge';

    containerEl.dataset.rlTooltipPrimary = `${info.inrFormatted} = ${info.usdExact} USD`;
    containerEl.dataset.rlTooltipSecondary = info.rateLabel;
    containerEl.classList.remove('rl-inr-tooltip-target');

    if (mode === 'tooltip') {
      containerEl.classList.add('rl-inr-tooltip-target');
      return;
    }

    // For split DOM containers (like Amazon .a-price), appending a clean badge preserves site layout & screen-reader nodes
    const badge = document.createElement('span');
    badge.className = 'rl-inr-badge rl-inr-split-addon';
    badge.dataset.rlInjected = '1';
    badge.dataset.rlTooltipPrimary = `${info.inrFormatted} = ${info.usdExact} USD`;
    badge.dataset.rlTooltipSecondary = info.rateLabel;
    badge.textContent = mode === 'replace' ? `≈ ${info.usdDisplay}` : info.usdDisplay;
    containerEl.appendChild(badge);
  }

  /**
   * Walk text nodes inside a root element and convert all INR prices found.
   */
  function processTextNodes(root) {
    if (!root) return;

    const textNodesToConvert = [];
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (!node.nodeValue || !Parser.mightContainInr(node.nodeValue)) {
            return NodeFilter.FILTER_REJECT;
          }
          if (isInsideIgnoredElement(node)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    let current;
    while ((current = walker.nextNode())) {
      textNodesToConvert.push(current);
    }

    for (const textNode of textNodesToConvert) {
      const text = textNode.nodeValue;
      const matches = Parser.findInrPrices(text);
      if (matches.length === 0) continue;

      const fragment = document.createDocumentFragment();
      let lastIdx = 0;

      for (const m of matches) {
        if (m.index > lastIdx) {
          fragment.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
        }
        const convertedEl = createConvertedElement(m.raw, m.inrValue);
        fragment.appendChild(convertedEl);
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

      // Pause observer briefly while mutating DOM to avoid self-triggering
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

  /**
   * Re-render all existing converted prices on the page when rate or displayMode changes.
   */
  function refreshAllExistingConversions() {
    if (observer) observer.disconnect();
    try {
      const wraps = document.querySelectorAll('.rl-inr-wrap[data-rl-processed]');
      for (const wrap of wraps) {
        renderWrapperContent(wrap);
      }
      const splits = document.querySelectorAll('[data-rl-split-processed]');
      for (const splitEl of splits) {
        renderSplitContainer(splitEl);
      }
      reportCount();
    } finally {
      startObserver();
    }
  }

  /**
   * Cleanly revert all converted elements back to the original webpage text.
   */
  function revertAllConversions() {
    if (observer) observer.disconnect();
    try {
      const wraps = document.querySelectorAll('.rl-inr-wrap[data-rl-processed]');
      for (const wrap of wraps) {
        const raw = wrap.dataset.rlRaw || wrap.textContent || '';
        const textNode = document.createTextNode(raw);
        if (wrap.parentNode) {
          const parent = wrap.parentNode;
          parent.replaceChild(textNode, wrap);
          parent.normalize();
        }
      }

      const splits = document.querySelectorAll('[data-rl-split-processed]');
      for (const splitEl of splits) {
        const addon = splitEl.querySelector(':scope > .rl-inr-split-addon');
        if (addon) addon.remove();
        splitEl.classList.remove('rl-inr-tooltip-target');
        delete splitEl.dataset.rlSplitProcessed;
        delete splitEl.dataset.rlInr;
        delete splitEl.dataset.rlTooltipPrimary;
        delete splitEl.dataset.rlTooltipSecondary;
      }

      hideTooltip();
      reportCount(0);
    } catch (_) {
      // Ignore DOM cleanup errors
    }
  }

  function getConvertedCount() {
    const inlineCount = document.querySelectorAll('.rl-inr-wrap[data-rl-processed]').length;
    const splitCount = document.querySelectorAll('[data-rl-split-processed]').length;
    return inlineCount + splitCount;
  }

  function reportCount(explicitCount) {
    const count = typeof explicitCount === 'number' ? explicitCount : getConvertedCount();
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'REPORT_CONVERSION_COUNT', count }).catch(() => {});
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
                (node.dataset.rlProcessed || node.dataset.rlInjected)
              ) {
                continue;
              }
              if (
                node.nodeType === Node.ELEMENT_NODE ||
                (node.nodeType === Node.TEXT_NODE && Parser.mightContainInr(node.nodeValue))
              ) {
                scheduleScan(node);
              }
            }
          } else if (
            mutation.type === 'characterData' &&
            mutation.target &&
            Parser.mightContainInr(mutation.target.nodeValue)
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
   * Floating Hover Tooltip management
   */
  function ensureTooltipElement() {
    if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'rl-inr-floating-tooltip';
    tooltipEl.dataset.rlInjected = '1';
    tooltipEl.innerHTML =
      '<div class="rl-tt-primary"></div><div class="rl-tt-secondary"></div>';
    document.documentElement.appendChild(tooltipEl);
    return tooltipEl;
  }

  function showTooltipForTarget(targetEl, clientX, clientY) {
    const primary = targetEl.dataset.rlTooltipPrimary;
    const secondary = targetEl.dataset.rlTooltipSecondary;
    if (!primary) return;

    const tip = ensureTooltipElement();
    tip.querySelector('.rl-tt-primary').textContent = primary;
    tip.querySelector('.rl-tt-secondary').textContent = secondary || '';

    const rect = targetEl.getBoundingClientRect();
    const x = Math.min(
      window.innerWidth - 260,
      Math.max(10, rect.left || clientX)
    );
    const y = rect.bottom + 8 < window.innerHeight - 60 ? rect.bottom + 8 : Math.max(10, rect.top - 54);

    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
    tip.classList.add('rl-visible');
  }

  function hideTooltip() {
    if (tooltipEl) {
      tooltipEl.classList.remove('rl-visible');
    }
  }

  function setupHoverListeners() {
    document.addEventListener(
      'mouseover',
      (e) => {
        if (!isActiveOnCurrentSite()) return;
        const target =
          e.target &&
          e.target.closest &&
          e.target.closest('[data-rl-tooltip-primary]');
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
          e.target &&
          e.target.closest &&
          e.target.closest('[data-rl-tooltip-primary]');
        if (target) {
          hideTooltip();
        }
      },
      { passive: true }
    );

    window.addEventListener('scroll', hideTooltip, { passive: true });
  }

  /**
   * Toast notification for right-click "Convert selection from INR to USD"
   */
  function showConversionToast(selectionText) {
    const inrVal = Parser.parseLooseInrInput(selectionText);
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      toastEl.id = 'rl-inr-toast';
      toastEl.dataset.rlInjected = '1';
      document.documentElement.appendChild(toastEl);
    }

    if (!Number.isFinite(inrVal) || inrVal <= 0) {
      toastEl.textContent = `CurrencyLens: Could not parse a price amount from "${selectionText.slice(0, 32)}"`;
    } else {
      const info = buildTooltipDetails(inrVal);
      toastEl.innerHTML = '';
      const line1 = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = `${info.usdExact} USD`;
      line1.appendChild(document.createTextNode(`${info.inrFormatted} = `));
      line1.appendChild(strong);

      const line2 = document.createElement('div');
      line2.style.fontSize = '11px';
      line2.style.color = '#9ca3af';
      line2.style.marginTop = '2px';
      line2.textContent = `Rate: ${info.rateLabel}`;

      toastEl.appendChild(line1);
      toastEl.appendChild(line2);
    }

    toastEl.classList.add('rl-toast-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('rl-toast-show');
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
          sendResponse({
            count: getConvertedCount(),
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
          if (res.settings) state.settings = res.settings;
          if (res.rateData) state.rateData = res.rateData;
        }
      }
    } catch (_) {
      // Fall back to default state if extension context isn't available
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
