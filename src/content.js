/**
 * CurrencyLens Content Script
 * Website-agnostic DOM scanner & converter:
 * - Auto-detects prices in 30+ global currencies across:
 *   1. Single text nodes (e.g. "₹1,499", "€29,99", "$49.00/mo")
 *   2. Split sibling elements & mixed element+text runs (e.g. <sup>₹</sup>1,499<small>.50</small>, <span>$</span><span>29</span><sup>99</sup>)
 *   3. Nested compact price widgets (e.g. <div><div>₹</div><div>1,499</div></div>, e-commerce price components)
 * - Skips 1x1px offscreen screen-reader duplicate spans (.sr-only, .visually-hidden, .a-offscreen) so badges aren't duplicated
 * - Supports Badge, true in-place Replace (preserving native font size/weight/color), and Hover Tooltip modes live without reload.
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

  const SR_ONLY_CLASS_RE = /\b(?:sr-only|visually-hidden|screen-reader-text|a-offscreen|u-visually-hidden)\b/i;
  const FRACTION_HINT_RE = /(?:fraction|cents?|decimal|minor|paise|pence|sup)/i;
  const WHOLE_NUM_RE =
    /^((?:\d{1,3}(?:,\d{2,3})+|\d{1,3}(?:\.\d{3})+|\d+)(?:[.,]\d{1,2})?)(?:[.,])?(?:\s*(Cr(?:ores?)?|Lakhs?|Lacs?|K|M|B|L)\b)?(?:\s*\/-)?$/i;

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
  let splitPairCounter = 0;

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

  /**
   * Universal check for visually-hidden screen-reader-only duplicate spans across CSS frameworks
   * (Tailwind .sr-only, Bootstrap/Shopify .visually-hidden, WordPress .screen-reader-text, Amazon .a-offscreen, or custom CSS).
   */
  function isScreenReaderOnlyElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (typeof el.className === 'string' && SR_ONLY_CLASS_RE.test(el.className)) {
      return true;
    }
    try {
      const cs = window.getComputedStyle(el);
      if (!cs) return false;
      if (cs.position === 'absolute' || cs.position === 'fixed') {
        const w = Number.parseFloat(cs.width);
        const h = Number.parseFloat(cs.height);
        if (w <= 2 && h <= 2 && cs.overflow !== 'visible') {
          return true;
        }
        const left = Number.parseFloat(cs.left);
        const top = Number.parseFloat(cs.top);
        if (left <= -999 || top <= -999) {
          return true;
        }
      }
      if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(50%)') {
        return true;
      }
    } catch (_) {
      // Ignore style read errors
    }
    return false;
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
          curr.dataset.clSplitMember ||
          curr.dataset.clInjected)
      ) {
        return true;
      }
      if (curr.id === 'cl-floating-tooltip' || curr.id === 'cl-selection-toast') {
        return true;
      }
      if (isScreenReaderOnlyElement(curr)) {
        return true;
      }
      curr = curr.parentElement;
    }
    return false;
  }

  function cacheReferenceStyle(holderEl, refEl) {
    if (!holderEl || !refEl || holderEl.dataset.clRefFontSize) return;
    try {
      const cs = window.getComputedStyle(refEl);
      if (cs && cs.fontSize && Number.parseFloat(cs.fontSize) > 0) {
        holderEl.dataset.clRefFontSize = cs.fontSize;
        holderEl.dataset.clRefFontWeight = cs.fontWeight || '';
        holderEl.dataset.clRefColor = cs.color || '';
        holderEl.dataset.clRefLineHeight = cs.lineHeight || '';
      }
    } catch (_) {
      // Ignore style read errors
    }
  }

  function applyCachedReferenceStyle(targetEl, holderEl) {
    if (!targetEl || !holderEl) return;
    if (holderEl.dataset.clRefFontSize) {
      targetEl.style.fontSize = holderEl.dataset.clRefFontSize;
    }
    if (holderEl.dataset.clRefFontWeight) {
      targetEl.style.fontWeight = holderEl.dataset.clRefFontWeight;
    }
    if (holderEl.dataset.clRefColor) {
      targetEl.style.color = holderEl.dataset.clRefColor;
    }
    if (holderEl.dataset.clRefLineHeight) {
      targetEl.style.lineHeight = holderEl.dataset.clRefLineHeight;
    }
  }

  function buildConversionDetails(sourceAmount, sourceCurrency, rangeEndAmount, rangeSeparator) {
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

    const hasRange = Number.isFinite(rangeEndAmount) && rangeEndAmount > 0;
    if (hasRange) {
      const endConverted = Parser.convertAmount(
        rangeEndAmount,
        sourceCurrency,
        targetCurrency,
        rates
      );
      const formattedEndTarget = Parser.formatCurrency(endConverted, targetCurrency);
      const formattedEndSource = Parser.formatCurrency(rangeEndAmount, sourceCurrency);
      const sep = rangeSeparator || ' – ';
      return {
        targetCurrency,
        convertedValue,
        targetDisplay: `${formattedTarget.display}${sep}${formattedEndTarget.display}`,
        targetBadgeDisplay: `${formattedTarget.display} – ${formattedEndTarget.display}`,
        targetExact: `${formattedTarget.exact} – ${formattedEndTarget.exact}`,
        sourceFormatted: `${formattedSource.exact} – ${formattedEndSource.exact}`,
        tooltipPrimary: `${formattedSource.exact} – ${formattedEndSource.exact} (${sourceCurrency}) = ${formattedTarget.exact} – ${formattedEndTarget.exact} ${targetCurrency}`,
        rateLabel
      };
    }

    return {
      targetCurrency,
      convertedValue,
      targetDisplay: formattedTarget.display,
      targetBadgeDisplay: formattedTarget.display,
      targetExact: formattedTarget.exact,
      sourceFormatted: formattedSource.exact,
      tooltipPrimary: `${formattedSource.exact} (${sourceCurrency}) = ${formattedTarget.exact} ${targetCurrency}`,
      rateLabel
    };
  }

  /**
   * Single text-node wrapper creation & rendering
   */
  function createPriceWrapper(rawText, amount, sourceCurrency, rangeEndAmount, rangeSeparator) {
    const wrap = document.createElement('span');
    wrap.className = 'cl-price-wrap';
    wrap.dataset.clProcessed = '1';
    wrap.dataset.clRaw = rawText;
    wrap.dataset.clAmount = String(amount);
    wrap.dataset.clCurrency = sourceCurrency;
    if (Number.isFinite(rangeEndAmount) && rangeEndAmount > 0) {
      wrap.dataset.clRangeEnd = String(rangeEndAmount);
      wrap.dataset.clRangeSep = rangeSeparator || ' – ';
    }

    renderWrapperContent(wrap);
    return wrap;
  }

  function renderWrapperContent(wrap) {
    const rawText = wrap.dataset.clRaw || '';
    const amount = Number.parseFloat(wrap.dataset.clAmount);
    const rangeEndAmount = wrap.dataset.clRangeEnd
      ? Number.parseFloat(wrap.dataset.clRangeEnd)
      : NaN;
    const rangeSeparator = wrap.dataset.clRangeSep || '';
    const sourceCurrency = wrap.dataset.clCurrency;
    const targetCurrency = getTargetCurrency();

    wrap.textContent = '';
    wrap.classList.remove('cl-price-replaced', 'cl-price-tooltip-target');
    delete wrap.dataset.clActiveConversion;
    delete wrap.dataset.clTooltipPrimary;
    delete wrap.dataset.clTooltipSecondary;

    if (!Number.isFinite(amount) || amount <= 0 || !sourceCurrency || sourceCurrency === targetCurrency) {
      wrap.textContent = rawText;
      return;
    }

    const info = buildConversionDetails(amount, sourceCurrency, rangeEndAmount, rangeSeparator);
    const mode = (state.settings && state.settings.displayMode) || 'badge';

    wrap.dataset.clActiveConversion = '1';
    wrap.dataset.clTooltipPrimary = info.tooltipPrimary;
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
      badge.textContent = info.targetBadgeDisplay;
      wrap.appendChild(badge);
    }
  }

  /**
   * Helpers for universal split-DOM price detection across any website
   */
  function getVisibleTextWithoutSrOnly(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (IGNORED_TAGS.has(node.tagName)) return '';
    if (node.dataset && node.dataset.clInjected) return '';
    if (isScreenReaderOnlyElement(node)) return '';

    let out = '';
    for (const child of node.childNodes) {
      out += getVisibleTextWithoutSrOnly(child);
    }
    return out;
  }

  function looksLikeFractionalCentsNode(fracNode, wholeRefEl, hadExplicitDecimalSep) {
    if (!fracNode) return false;
    const raw = getVisibleTextWithoutSrOnly(fracNode).trim();
    if (/^[.,]\d{1,2}$/.test(raw)) return true;
    if (!/^\d{2}$/.test(raw)) return false;
    if (hadExplicitDecimalSep) return true;

    if (fracNode.nodeType === Node.ELEMENT_NODE) {
      if (fracNode.tagName === 'SUP' || fracNode.tagName === 'SMALL') return true;
      if (typeof fracNode.className === 'string' && FRACTION_HINT_RE.test(fracNode.className)) {
        return true;
      }
      try {
        const fracStyle = window.getComputedStyle(fracNode);
        const wholeStyle = wholeRefEl ? window.getComputedStyle(wholeRefEl) : null;
        if (fracStyle) {
          if (fracStyle.verticalAlign === 'super' || fracStyle.verticalAlign === 'top') {
            return true;
          }
          if (wholeStyle) {
            const fsFrac = Number.parseFloat(fracStyle.fontSize);
            const fsWhole = Number.parseFloat(wholeStyle.fontSize);
            if (fsFrac > 0 && fsWhole > 0 && fsFrac < fsWhole * 0.86) {
              return true;
            }
          }
        }
      } catch (_) {
        // Ignore style checks
      }
    }
    return false;
  }

  function ensureElementNode(node) {
    if (node.nodeType === Node.ELEMENT_NODE) return node;
    const span = document.createElement('span');
    span.dataset.clRawTextWrap = '1';
    span.textContent = node.nodeValue || '';
    if (node.parentNode) {
      node.parentNode.replaceChild(span, node);
    }
    return span;
  }

  /**
   * Find the descendant element displaying the main price digits so Replace mode inherits its exact typography.
   */
  function findPrimaryDigitElement(containerEl) {
    let bestEl = containerEl;
    let bestFontSize = 0;
    const descendants = containerEl.querySelectorAll('*');
    for (const el of descendants) {
      if (isScreenReaderOnlyElement(el)) continue;
      const txt = (el.textContent || '').trim();
      if (!/\d/.test(txt)) continue;
      // Prefer leaf-most digit element with largest font size
      try {
        const fs = Number.parseFloat(window.getComputedStyle(el).fontSize) || 0;
        if (fs >= bestFontSize) {
          bestFontSize = fs;
          bestEl = el;
        }
      } catch (_) {
        bestEl = el;
      }
    }
    return bestEl;
  }

  /**
   * Pass 1: Contiguous sibling runs inside any parent element across ALL websites.
   * Handles:
   * - <span>₹</span><span>249</span>
   * - <div><sup>$</sup>49<small>.99</small> <span>/ month</span></div>
   * - <div><span>1.299</span><sup>50</sup><span>€</span></div>
   */
  function processContiguousSiblingPriceRuns(root) {
    if (!root || !root.querySelectorAll) return;
    const context = getPageContext();

    const parents = [root, ...root.querySelectorAll('*')];
    for (const parent of parents) {
      if (!parent || !parent.childNodes || parent.childNodes.length < 2) continue;
      if (IGNORED_TAGS.has(parent.tagName) || isInsideIgnoredElement(parent)) continue;

      // Build list of meaningful child items (non-empty text nodes & visible non-ignored elements)
      const items = [];
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const t = (child.nodeValue || '').trim();
          if (t) items.push({ node: child, text: t });
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (
            IGNORED_TAGS.has(child.tagName) ||
            (child.dataset &&
              (child.dataset.clProcessed ||
                child.dataset.clSplitProcessed ||
                child.dataset.clSplitMember ||
                child.dataset.clInjected)) ||
            isScreenReaderOnlyElement(child)
          ) {
            continue;
          }
          const t = getVisibleTextWithoutSrOnly(child).trim();
          if (t) items.push({ node: child, text: t });
        }
      }

      if (items.length < 2) continue;

      let i = 0;
      while (i < items.length - 1) {
        const first = items[i];
        const second = items[i + 1];

        // Case A: Prefix currency node followed by number node
        // (Only trigger when first node is purely a currency token, not already a full price)
        const prefixCurrency =
          first.text.length <= 5 && !/\d/.test(first.text)
            ? Parser.resolveCurrencyToken(first.text, context)
            : null;

        if (prefixCurrency) {
          const numMatch = second.text.match(WHOLE_NUM_RE);
          if (numMatch) {
            const hadTrailingSep = /[.,]$/.test(second.text.trim());
            const numClean = numMatch[1];
            const unitPart = numMatch[2] || '';
            let amount = Parser.parseLocalizedAmount(numClean, unitPart);

            if (Number.isFinite(amount) && amount > 0) {
              const runNodes = [first.node, second.node];
              let consumed = 2;
              const wholeRefEl =
                second.node.nodeType === Node.ELEMENT_NODE ? second.node : parent;

              // Check optional explicit decimal separator node (e.g. <span>.</span>) + fraction node
              if (
                !unitPart &&
                i + 3 < items.length &&
                /^[.,]$/.test(items[i + 2].text) &&
                /^\d{1,2}$/.test(items[i + 3].text)
              ) {
                const wholeDigits = numClean.replace(/\D/g, '');
                amount = Number.parseFloat(`${wholeDigits}.${items[i + 3].text}`);
                runNodes.push(items[i + 2].node, items[i + 3].node);
                consumed = 4;
              } else if (
                !unitPart &&
                i + 2 < items.length &&
                looksLikeFractionalCentsNode(items[i + 2].node, wholeRefEl, hadTrailingSep)
              ) {
                const fracDigits = items[i + 2].text.replace(/\D/g, '');
                const wholeDigits = hadTrailingSep
                  ? numClean.replace(/\D/g, '')
                  : null;
                if (wholeDigits) {
                  amount = Number.parseFloat(`${wholeDigits}.${fracDigits}`);
                } else if (!/[.,]\d{1,2}$/.test(numClean)) {
                  amount += Number.parseFloat(`0.${fracDigits}`);
                }
                runNodes.push(items[i + 2].node);
                consumed = 3;
              }

              // Check optional unit word node right after number (e.g. <span>₹</span><span>14.85</span><span>Lakh</span>)
              if (
                !unitPart &&
                i + consumed < items.length &&
                /^(?:Cr(?:ores?)?|Lakhs?|Lacs?|Thousands?|Millions?|Billions?)$/i.test(
                  items[i + consumed].text
                )
              ) {
                amount = Parser.parseLocalizedAmount(String(amount), items[i + consumed].text);
                runNodes.push(items[i + consumed].node);
                consumed += 1;
              }

              registerSplitRun(runNodes, second.node, amount, prefixCurrency, parent);
              i += consumed;
              continue;
            }
          }
        }

        // Case B: Combined symbol+whole node followed by superscript/fractional cents node
        // (e.g. <span>$49</span><sup>99</sup> or <span>€29,</span><sup>95</sup> on Shopify/SaaS/retail sites)
        const firstWholeRef = first.node.nodeType === Node.ELEMENT_NODE ? first.node : parent;
        const firstHadSep = /[.,]$/.test(first.text);
        const firstStripped = first.text.replace(/[.,]$/, '');
        if (
          !/[.,]\d{1,2}$/.test(firstStripped) &&
          looksLikeFractionalCentsNode(second.node, firstWholeRef, firstHadSep)
        ) {
          const singleMatches = Parser.findCurrencyPrices(firstStripped, context);
          if (
            singleMatches.length === 1 &&
            singleMatches[0].index === 0 &&
            singleMatches[0].endIndex === firstStripped.length
          ) {
            const fracDigits = second.text.replace(/\D/g, '');
            const combinedAmount =
              singleMatches[0].amount + (fracDigits ? Number.parseFloat(`0.${fracDigits}`) : 0);
            registerSplitRun(
              [first.node, second.node],
              first.node,
              combinedAmount,
              singleMatches[0].currency,
              parent
            );
            i += 2;
            continue;
          }
        }

        // Case C: Number node followed by suffix currency node (e.g. <span>1.299,50</span><span>€</span>)
        const numFirstMatch = first.text.match(WHOLE_NUM_RE);
        if (numFirstMatch) {
          let cursor = i + 1;
          let amount = Parser.parseLocalizedAmount(numFirstMatch[1], numFirstMatch[2] || '');
          const hadTrailingSep = /[.,]$/.test(first.text.trim());
          const runNodes = [first.node];
          const wholeRefEl = first.node.nodeType === Node.ELEMENT_NODE ? first.node : parent;

          if (
            cursor < items.length - 1 &&
            looksLikeFractionalCentsNode(items[cursor].node, wholeRefEl, hadTrailingSep)
          ) {
            const fracDigits = items[cursor].text.replace(/\D/g, '');
            if (hadTrailingSep) {
              amount = Number.parseFloat(`${numFirstMatch[1].replace(/\D/g, '')}.${fracDigits}`);
            } else if (!/[.,]\d{1,2}$/.test(numFirstMatch[1])) {
              amount += Number.parseFloat(`0.${fracDigits}`);
            }
            runNodes.push(items[cursor].node);
            cursor += 1;
          }

          if (cursor < items.length) {
            const suffixCand = items[cursor];
            const suffixCurrency =
              suffixCand.text.length <= 5 && !/\d/.test(suffixCand.text)
                ? Parser.resolveCurrencyToken(suffixCand.text, context)
                : null;
            if (suffixCurrency && Number.isFinite(amount) && amount > 0) {
              runNodes.push(suffixCand.node);
              registerSplitRun(runNodes, first.node, amount, suffixCurrency, parent);
              i = cursor + 1;
              continue;
            }
          }
        }

        i += 1;
      }
    }
  }

  function registerSplitRun(runNodes, digitNode, amount, detectedCurrency, fallbackStyleEl) {
    const elementNodes = runNodes.map((n) => ensureElementNode(n));
    const digitIndex = runNodes.indexOf(digitNode);
    const rawRefEl =
      (digitIndex >= 0 ? elementNodes[digitIndex] : null) || fallbackStyleEl || elementNodes[0];
    const styleRefEl =
      rawRefEl && rawRefEl.childElementCount > 0 ? findPrimaryDigitElement(rawRefEl) : rawRefEl;

    const anchorEl = elementNodes[elementNodes.length - 1];
    const pairId = String(++splitPairCounter);

    for (const el of elementNodes) {
      if (el !== anchorEl) {
        el.dataset.clSplitMember = pairId;
        el.dataset.clProcessed = '1';
      }
    }

    cacheReferenceStyle(anchorEl, styleRefEl);
    anchorEl.dataset.clSplitKind = 'pair';
    anchorEl.dataset.clPairId = pairId;
    attachSplitPriceBadge(anchorEl, amount, detectedCurrency);
  }

  /**
   * Pass 2: Deeply nested compact price widgets (e.g. <div><div><span>₹</span></div><div><span>1,499</span></div></div>)
   * where symbol and digits are not direct siblings of the same parent, yet a small widget container's combined
   * visible text forms a single clean currency price.
   */
  function processNestedCompactPriceWidgets(root) {
    if (!root || !root.querySelectorAll) return;
    const context = getPageContext();

    const allElements = Array.from(root.querySelectorAll('span, div, p, strong, b, ins, del, a'));
    // Process bottom-up (innermost elements first) so we always attach to the tightest price container
    for (let idx = allElements.length - 1; idx >= 0; idx--) {
      const el = allElements[idx];
      if (IGNORED_TAGS.has(el.tagName) || isInsideIgnoredElement(el)) continue;
      if (el.childElementCount === 0 || el.childElementCount > 8) continue;
      if (
        el.querySelector(
          '[data-cl-processed], [data-cl-split-processed], [data-cl-split-member], [data-cl-injected]'
        )
      ) {
        continue;
      }

      const visibleText = getVisibleTextWithoutSrOnly(el).replace(/\s+/g, ' ').trim();
      if (!visibleText || visibleText.length < 2 || visibleText.length > 40) continue;
      if (!Parser.mightContainCurrency(visibleText)) continue;

      // Skip if any single descendant text node already matches as a self-contained price
      let hasSelfContainedTextNode = false;
      const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let tn;
      while ((tn = tw.nextNode())) {
        if (tn.parentElement && isScreenReaderOnlyElement(tn.parentElement)) continue;
        if (Parser.findCurrencyPrices(tn.nodeValue || '', context).length > 0) {
          hasSelfContainedTextNode = true;
          break;
        }
      }
      if (hasSelfContainedTextNode) continue;

      const matches = Parser.findCurrencyPrices(visibleText, context);
      if (matches.length !== 1) continue;

      const m = matches[0];
      // Ensure the entire widget text is strictly that price (no extra unrelated words)
      if (m.index !== 0 || m.endIndex !== visibleText.length) continue;

      const digitRef = findPrimaryDigitElement(el);
      cacheReferenceStyle(el, digitRef);
      el.dataset.clSplitKind = 'container';
      attachSplitPriceBadge(el, m.amount, m.currency, m.rangeEndAmount, m.rangeSeparator);
    }
  }

  function attachSplitPriceBadge(anchorEl, amount, sourceCurrency, rangeEndAmount, rangeSeparator) {
    anchorEl.dataset.clSplitProcessed = '1';
    anchorEl.dataset.clAmount = String(amount);
    anchorEl.dataset.clCurrency = sourceCurrency;
    if (Number.isFinite(rangeEndAmount) && rangeEndAmount > 0) {
      anchorEl.dataset.clRangeEnd = String(rangeEndAmount);
      anchorEl.dataset.clRangeSep = rangeSeparator || ' – ';
    }
    renderSplitContainer(anchorEl);
  }

  function getPairMembers(pairId, anchorEl) {
    const scope = (anchorEl && anchorEl.parentElement) || document;
    const members = Array.from(
      scope.querySelectorAll(`:scope > [data-cl-split-member="${pairId}"]`)
    );
    if (anchorEl) members.push(anchorEl);
    return members;
  }

  function clearSplitVisualState(anchorEl) {
    const kind = anchorEl.dataset.clSplitKind || 'container';
    if (kind === 'pair') {
      const pairId = anchorEl.dataset.clPairId;
      const scope = anchorEl.parentElement || document;
      const existingAddon = scope.querySelector(
        `:scope > .cl-split-addon[data-cl-for-pair="${pairId}"]`
      );
      if (existingAddon) existingAddon.remove();
      for (const el of getPairMembers(pairId, anchorEl)) {
        el.classList.remove('cl-split-part-hidden', 'cl-price-tooltip-target');
        if (el !== anchorEl) {
          delete el.dataset.clTooltipPrimary;
          delete el.dataset.clTooltipSecondary;
        }
      }
    } else {
      const existingAddon = anchorEl.querySelector(':scope > .cl-split-addon');
      if (existingAddon) existingAddon.remove();
      anchorEl.classList.remove('cl-split-replace-container', 'cl-price-tooltip-target');
    }
    delete anchorEl.dataset.clActiveConversion;
    delete anchorEl.dataset.clTooltipPrimary;
    delete anchorEl.dataset.clTooltipSecondary;
  }

  function renderSplitContainer(anchorEl) {
    const amount = Number.parseFloat(anchorEl.dataset.clAmount);
    const rangeEndAmount = anchorEl.dataset.clRangeEnd
      ? Number.parseFloat(anchorEl.dataset.clRangeEnd)
      : NaN;
    const rangeSeparator = anchorEl.dataset.clRangeSep || '';
    const sourceCurrency = anchorEl.dataset.clCurrency;
    const targetCurrency = getTargetCurrency();
    const kind = anchorEl.dataset.clSplitKind || 'container';
    const pairId = anchorEl.dataset.clPairId || '';

    clearSplitVisualState(anchorEl);

    if (!Number.isFinite(amount) || amount <= 0 || !sourceCurrency || sourceCurrency === targetCurrency) {
      return;
    }

    const info = buildConversionDetails(amount, sourceCurrency, rangeEndAmount, rangeSeparator);
    const mode = (state.settings && state.settings.displayMode) || 'badge';
    const tooltipPrimary = info.tooltipPrimary;

    anchorEl.dataset.clActiveConversion = '1';
    anchorEl.dataset.clTooltipPrimary = tooltipPrimary;
    anchorEl.dataset.clTooltipSecondary = info.rateLabel;

    if (mode === 'tooltip') {
      if (kind === 'pair') {
        for (const el of getPairMembers(pairId, anchorEl)) {
          el.classList.add('cl-price-tooltip-target');
          el.dataset.clTooltipPrimary = tooltipPrimary;
          el.dataset.clTooltipSecondary = info.rateLabel;
        }
      } else {
        anchorEl.classList.add('cl-price-tooltip-target');
      }
      return;
    }

    const addon = document.createElement('span');
    addon.dataset.clInjected = '1';
    addon.dataset.clTooltipPrimary = tooltipPrimary;
    addon.dataset.clTooltipSecondary = info.rateLabel;
    if (kind === 'pair') {
      addon.dataset.clForPair = pairId;
    }

    if (mode === 'replace') {
      if (kind === 'pair') {
        for (const el of getPairMembers(pairId, anchorEl)) {
          el.classList.add('cl-split-part-hidden');
        }
      } else {
        anchorEl.classList.add('cl-split-replace-container');
      }
      addon.className = 'cl-price-replaced cl-split-addon';
      addon.textContent = info.targetDisplay;
      applyCachedReferenceStyle(addon, anchorEl);
    } else {
      addon.className = 'cl-price-badge cl-split-addon';
      addon.textContent = info.targetBadgeDisplay;
    }

    if (kind === 'pair') {
      anchorEl.insertAdjacentElement('afterend', addon);
    } else {
      anchorEl.appendChild(addon);
    }
  }

  /**
   * Pass 3: Walk standalone text nodes inside a root element and auto-detect currency prices.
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
        const wrapper = createPriceWrapper(
          m.raw,
          m.amount,
          m.currency,
          m.rangeEndAmount,
          m.rangeSeparator
        );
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
        scanRoot(root.parentElement);
      }
      return;
    }

    if (root.nodeType === Node.ELEMENT_NODE || root.nodeType === Node.DOCUMENT_NODE) {
      const target = root.nodeType === Node.DOCUMENT_NODE ? root.body : root;
      if (!target) return;
      processContiguousSiblingPriceRuns(target);
      processNestedCompactPriceWidgets(target);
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
        clearSplitVisualState(splitEl);
        delete splitEl.dataset.clSplitProcessed;
        delete splitEl.dataset.clSplitKind;
        delete splitEl.dataset.clPairId;
        delete splitEl.dataset.clAmount;
        delete splitEl.dataset.clRangeEnd;
        delete splitEl.dataset.clRangeSep;
        delete splitEl.dataset.clCurrency;
        delete splitEl.dataset.clRefFontSize;
        delete splitEl.dataset.clRefFontWeight;
        delete splitEl.dataset.clRefColor;
        delete splitEl.dataset.clRefLineHeight;
      }

      const members = document.querySelectorAll('[data-cl-split-member]');
      for (const mem of members) {
        mem.classList.remove('cl-split-part-hidden', 'cl-price-tooltip-target');
        delete mem.dataset.clSplitMember;
        delete mem.dataset.clProcessed;
        delete mem.dataset.clTooltipPrimary;
        delete mem.dataset.clTooltipSecondary;
      }

      // Unwrap any raw text nodes that were wrapped for split-run hiding
      const rawWraps = document.querySelectorAll('span[data-cl-raw-text-wrap]');
      for (const rw of rawWraps) {
        const tn = document.createTextNode(rw.textContent || '');
        if (rw.parentNode) {
          const p = rw.parentNode;
          p.replaceChild(tn, rw);
          p.normalize();
        }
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
                (node.dataset.clProcessed ||
                  node.dataset.clSplitProcessed ||
                  node.dataset.clInjected ||
                  node.dataset.clRawTextWrap)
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
