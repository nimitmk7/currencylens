/**
 * CurrencyLens Price Parser & Formatter
 * Supports Indian Rupee formats across e-commerce, travel, SaaS, news, and real estate:
 * - Symbols & codes: ₹, Rs., Rs, INR (prefix and suffix)
 * - Indian digit grouping (1,49,999.00) & Western grouping (149,999.00) & ungrouped (1499)
 * - Trailing Indian price markers: /- and "only" (e.g., Rs. 2,500/-)
 * - Magnitude words: Thousand / K, Lakh / Lakhs / Lac / Lacs / L, Crore / Crores / Cr
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CurrencyLensParser = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MULTIPLIERS = {
    k: 1e3,
    thousand: 1e3,
    thousands: 1e3,
    l: 1e5,
    lac: 1e5,
    lacs: 1e5,
    lakh: 1e5,
    lakhs: 1e5,
    cr: 1e7,
    crore: 1e7,
    crores: 1e7
  };

  // Number body: supports Indian commas (12,34,567), Western commas (1,234,567), or plain digits (14999)
  const NUM_PATTERN = '(?:\\d{1,3}(?:,\\d{2,3})+|\\d+)(?:\\.\\d{1,2})?';

  // Magnitude unit: full words or K allow optional whitespace; single-letter 'L' requires attachment (e.g. ₹12.5L)
  const UNIT_PATTERN = '(?:\\s*(?:Cr(?:ores?)?|Lakhs?|Lacs?|Thousands?|K)\\b|L\\b)';

  // Prefix INR pattern: ₹ 1,499 | Rs. 2,500/- | INR 12.5 Lakh | ₹8.5L
  const PREFIX_PRICE_SOURCE =
    '(?:₹|\\b(?:Rs\\.?|INR)(?=\\s*\\d))\\s*(' +
    NUM_PATTERN +
    ')(' +
    UNIT_PATTERN +
    ')?(?:\\s*\\/-)?';

  // Suffix INR pattern: 1,499 ₹ | 2,500 INR | 15 Lakh INR
  const SUFFIX_PRICE_SOURCE =
    '(?<![₹$\\w.,])(' +
    NUM_PATTERN +
    ')(' +
    UNIT_PATTERN +
    ')?\\s*(?:₹|\\bINR\\b)(?:\\s*\\/-)?';

  const COMBINED_REGEX_SOURCE = `(?:${PREFIX_PRICE_SOURCE})|(?:${SUFFIX_PRICE_SOURCE})`;

  function createPriceRegex() {
    return new RegExp(COMBINED_REGEX_SOURCE, 'gi');
  }

  /**
   * Quick pre-check before running regex on a text node for fast DOM scanning.
   */
  function mightContainInr(text) {
    if (!text || text.length < 2) return false;
    if (text.includes('₹')) return true;
    return /\b(?:Rs\.?|INR)\b/i.test(text) || /\bRs\.\d/i.test(text);
  }

  /**
   * Parse numeric string + optional Indian unit multiplier into raw INR float.
   */
  function parseInrAmount(numStr, unitStr) {
    if (!numStr) return NaN;
    const cleaned = String(numStr).replace(/,/g, '').trim();
    const base = Number.parseFloat(cleaned);
    if (!Number.isFinite(base) || base <= 0) return NaN;

    let multiplier = 1;
    if (unitStr) {
      const key = String(unitStr).trim().toLowerCase();
      if (MULTIPLIERS[key]) {
        multiplier = MULTIPLIERS[key];
      }
    }
    return base * multiplier;
  }

  /**
   * Extract all INR price matches from a string with start/end character offsets.
   */
  function findInrPrices(text) {
    if (!mightContainInr(text)) return [];

    const regex = createPriceRegex();
    const matches = [];
    let match;

    while ((match = regex.exec(text)) !== null) {
      const fullMatch = match[0];
      const numPart = match[1] || match[3];
      const unitPart = match[2] || match[4] || '';
      const inrValue = parseInrAmount(numPart, unitPart);

      if (Number.isFinite(inrValue) && inrValue > 0) {
        matches.push({
          raw: fullMatch,
          index: match.index,
          endIndex: match.index + fullMatch.length,
          inrValue
        });
      }
    }

    return matches;
  }

  /**
   * Parse arbitrary user input in the Quick Converter or selection (even without ₹ prefix, e.g. "12.5 Lakh" or "1,49,999").
   */
  function parseLooseInrInput(input) {
    if (!input) return NaN;
    const str = String(input).trim();
    // First try strict match
    const strict = findInrPrices(str);
    if (strict.length > 0) {
      return strict[0].inrValue;
    }
    // Otherwise strip currency markers and parse number + optional multiplier
    const looseMatch = str.match(
      /^(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(Cr(?:ores?)?|Lakhs?|Lacs?|L|K|Thousands?)?(?:\s*\/-)?\s*(?:₹|Rs\.?|INR)?$/i
    );
    if (!looseMatch) return NaN;
    return parseInrAmount(looseMatch[1], looseMatch[2]);
  }

  const usdExactFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const usdWholeFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  });

  const inrFormatter = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2
  });

  /**
   * Format a USD amount into both compact badge form and exact tooltip form.
   */
  function formatUsd(usdValue) {
    if (!Number.isFinite(usdValue) || usdValue < 0) {
      return { display: '$0.00', exact: '$0.00' };
    }

    if (usdValue > 0 && usdValue < 0.01) {
      return {
        display: '<$0.01',
        exact: `$${usdValue.toFixed(4)}`
      };
    }

    const exact = usdExactFormatter.format(usdValue);

    if (usdValue >= 1e9) {
      return {
        display: `$${(usdValue / 1e9).toFixed(2)}B`,
        exact
      };
    }

    if (usdValue >= 1e6) {
      return {
        display: `$${(usdValue / 1e6).toFixed(2)}M`,
        exact
      };
    }

    if (usdValue >= 1000) {
      return {
        display: usdWholeFormatter.format(Math.round(usdValue)),
        exact
      };
    }

    return {
      display: exact,
      exact
    };
  }

  function formatInr(inrValue) {
    if (!Number.isFinite(inrValue)) return '₹0';
    return inrFormatter.format(inrValue);
  }

  return {
    mightContainInr,
    parseInrAmount,
    findInrPrices,
    parseLooseInrInput,
    formatUsd,
    formatInr
  };
});
