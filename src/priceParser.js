/**
 * CurrencyLens Multi-Currency Price Parser & Formatter
 * - Auto-detects 30+ global currencies from webpage text (symbols, ISO codes, regional suffixes, and TLD hints)
 * - Supports US/UK/Indian comma grouping (1,69,900.00), European formatting (1.299,50 €), and space grouping
 * - Supports magnitude multipliers: K / Thousand, M / Million, B / Billion, and Indian Lakh / Lac / Crore / Cr
 * - Converts between ANY detected source currency and ANY user-selected destination currency
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CurrencyLensParser = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CURRENCIES = [
    { code: 'USD', symbol: '$', name: 'US Dollar', zeroDecimal: false },
    { code: 'EUR', symbol: '€', name: 'Euro', zeroDecimal: false },
    { code: 'GBP', symbol: '£', name: 'British Pound', zeroDecimal: false },
    { code: 'INR', symbol: '₹', name: 'Indian Rupee', zeroDecimal: false },
    { code: 'CAD', symbol: 'CA$', name: 'Canadian Dollar', zeroDecimal: false },
    { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', zeroDecimal: false },
    { code: 'JPY', symbol: '¥', name: 'Japanese Yen', zeroDecimal: true },
    { code: 'CNY', symbol: 'CN¥', name: 'Chinese Yuan', zeroDecimal: false },
    { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', zeroDecimal: false },
    { code: 'CHF', symbol: 'CHF', name: 'Swiss Franc', zeroDecimal: false },
    { code: 'AED', symbol: 'AED', name: 'UAE Dirham', zeroDecimal: false },
    { code: 'HKD', symbol: 'HK$', name: 'Hong Kong Dollar', zeroDecimal: false },
    { code: 'NZD', symbol: 'NZ$', name: 'New Zealand Dollar', zeroDecimal: false },
    { code: 'KRW', symbol: '₩', name: 'South Korean Won', zeroDecimal: true },
    { code: 'SEK', symbol: 'SEK', name: 'Swedish Krona', zeroDecimal: false },
    { code: 'NOK', symbol: 'NOK', name: 'Norwegian Krone', zeroDecimal: false },
    { code: 'DKK', symbol: 'DKK', name: 'Danish Krone', zeroDecimal: false },
    { code: 'MXN', symbol: 'MX$', name: 'Mexican Peso', zeroDecimal: false },
    { code: 'BRL', symbol: 'R$', name: 'Brazilian Real', zeroDecimal: false },
    { code: 'ZAR', symbol: 'ZAR', name: 'South African Rand', zeroDecimal: false },
    { code: 'THB', symbol: '฿', name: 'Thai Baht', zeroDecimal: false },
    { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit', zeroDecimal: false },
    { code: 'IDR', symbol: 'Rp', name: 'Indonesian Rupiah', zeroDecimal: true },
    { code: 'PHP', symbol: '₱', name: 'Philippine Peso', zeroDecimal: false },
    { code: 'VND', symbol: '₫', name: 'Vietnamese Dong', zeroDecimal: true },
    { code: 'PLN', symbol: 'zł', name: 'Polish Złoty', zeroDecimal: false },
    { code: 'TRY', symbol: '₺', name: 'Turkish Lira', zeroDecimal: false },
    { code: 'SAR', symbol: 'SAR', name: 'Saudi Riyal', zeroDecimal: false },
    { code: 'ILS', symbol: '₪', name: 'Israeli Shekel', zeroDecimal: false },
    { code: 'TWD', symbol: 'NT$', name: 'New Taiwan Dollar', zeroDecimal: false }
  ];

  const CURRENCY_MAP = Object.fromEntries(CURRENCIES.map((c) => [c.code, c]));

  // Fallback rates relative to 1 USD (units per 1 USD) for instant offline support
  const FALLBACK_RATES_PER_USD = {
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

  const MULTIPLIERS = {
    k: 1e3,
    thousand: 1e3,
    thousands: 1e3,
    m: 1e6,
    mn: 1e6,
    million: 1e6,
    millions: 1e6,
    b: 1e9,
    bn: 1e9,
    billion: 1e9,
    billions: 1e9,
    l: 1e5,
    lac: 1e5,
    lacs: 1e5,
    lakh: 1e5,
    lakhs: 1e5,
    cr: 1e7,
    crore: 1e7,
    crores: 1e7
  };

  const ISO_CODES_PATTERN = CURRENCIES.map((c) => c.code).join('|');

  // Unambiguous multi-char or distinct currency prefixes (ordered longest-first)
  const PREFIX_TOKENS = [
    'CA\\$',
    'AU\\$',
    'NZ\\$',
    'HK\\$',
    'NT\\$',
    'MX\\$',
    'US\\$',
    'CN¥',
    'JP¥',
    'C\\$',
    'A\\$',
    'S\\$',
    'R\\$',
    '\\bRs\\.?(?=\\s*\\d)',
    '\\bRM(?=\\s*\\d)',
    '\\bRp\\.?\\s*(?=\\d)',
    `\\b(?:${ISO_CODES_PATTERN})(?=\\s*\\d)`,
    '₹',
    '€',
    '£',
    '₩',
    '₱',
    '฿',
    '₫',
    '₪',
    '₺',
    '¥',
    '\\$'
  ].join('|');

  // Suffix currency markers
  const SUFFIX_TOKENS = [
    'CA\\$',
    'AU\\$',
    'NZ\\$',
    'HK\\$',
    'NT\\$',
    'MX\\$',
    'US\\$',
    '₹',
    '€',
    '£',
    '₩',
    '₱',
    '฿',
    '₫',
    '₪',
    '₺',
    'zł',
    '円',
    '元',
    '\\bkr\\b',
    `\\b(?:${ISO_CODES_PATTERN})\\b`
  ].join('|');

  // Matches standard/Indian comma numbers (1,69,900.50), European numbers (1.299,50 or 29,99), or plain numbers
  const NUM_PATTERN =
    '(?:\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d{1,2})?|\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)';

  // Magnitude unit suffixes
  const UNIT_PATTERN =
    '(?:\\s*(?:Cr(?:ores?)?|Lakhs?|Lacs?|Thousands?|Millions?|Billions?|Mn|Bn|K|M|B)\\b|L\\b)';

  const PREFIX_PRICE_SOURCE =
    `(${PREFIX_TOKENS})\\s*(${NUM_PATTERN})(${UNIT_PATTERN})?(?:\\s*\\/-)?`;

  const SUFFIX_PRICE_SOURCE =
    `(?<![₹€£¥₩₱฿₫₪₺$\\w.,])(${NUM_PATTERN})(${UNIT_PATTERN})?\\s*(${SUFFIX_TOKENS})(?:\\s*\\/-)?`;

  const COMBINED_REGEX_SOURCE = `(?:${PREFIX_PRICE_SOURCE})|(?:${SUFFIX_PRICE_SOURCE})`;

  const QUICK_CHECK_REGEX =
    /[₹€£¥₩₱฿₫₪₺$]|円|元|zł|\b(?:Rs\.?|RM|Rp|kr|USD|EUR|GBP|INR|CAD|AUD|JPY|CNY|SGD|CHF|AED|HKD|NZD|KRW|SEK|NOK|DKK|MXN|BRL|ZAR|THB|MYR|IDR|PHP|VND|PLN|TRY|SAR|ILS|TWD)\b/i;

  function createPriceRegex() {
    return new RegExp(COMBINED_REGEX_SOURCE, 'gi');
  }

  function mightContainCurrency(text) {
    if (!text || text.length < 2) return false;
    return QUICK_CHECK_REGEX.test(text) || /\bRs\.\d/i.test(text);
  }

  /**
   * Resolve a matched currency symbol/token into an ISO 4217 code, using page context (hostname / lang)
   * to disambiguate bare '$', '¥', or 'kr'.
   */
  function resolveCurrencyToken(rawToken, context = {}) {
    if (!rawToken) return null;
    const token = rawToken.trim();
    const upper = token.toUpperCase().replace(/\.$/, '');
    const host = String(context.hostname || '').toLowerCase();
    const lang = String(context.lang || '').toLowerCase();

    if (CURRENCY_MAP[upper]) return upper;

    switch (upper) {
      case '₹':
      case 'RS':
        return 'INR';
      case '€':
        return 'EUR';
      case '£':
        return 'GBP';
      case '₩':
        return 'KRW';
      case '₱':
        return 'PHP';
      case '฿':
        return 'THB';
      case '₫':
        return 'VND';
      case '₪':
        return 'ILS';
      case '₺':
        return 'TRY';
      case 'ZŁ':
        return 'PLN';
      case 'RM':
        return 'MYR';
      case 'RP':
        return 'IDR';
      case 'CA$':
      case 'C$':
        return 'CAD';
      case 'AU$':
      case 'A$':
        return 'AUD';
      case 'NZ$':
        return 'NZD';
      case 'HK$':
        return 'HKD';
      case 'NT$':
        return 'TWD';
      case 'S$':
        return 'SGD';
      case 'MX$':
        return 'MXN';
      case 'R$':
        return 'BRL';
      case 'US$':
        return 'USD';
      case 'CN¥':
      case '元':
        return 'CNY';
      case 'JP¥':
      case '円':
        return 'JPY';
      case '¥':
        if (host.endsWith('.cn') || lang.startsWith('zh')) return 'CNY';
        return 'JPY';
      case 'KR':
        if (host.endsWith('.no') || lang.startsWith('no') || lang.startsWith('nb')) return 'NOK';
        if (host.endsWith('.dk') || lang.startsWith('da')) return 'DKK';
        return 'SEK';
      case '$':
        if (host.endsWith('.ca')) return 'CAD';
        if (host.endsWith('.au')) return 'AUD';
        if (host.endsWith('.nz')) return 'NZD';
        if (host.endsWith('.sg')) return 'SGD';
        if (host.endsWith('.hk')) return 'HKD';
        if (host.endsWith('.mx')) return 'MXN';
        if (host.endsWith('.tw')) return 'TWD';
        return 'USD';
      default:
        return null;
    }
  }

  /**
   * Parse localized numeric strings supporting both US/Indian (1,299.50 / 1,69,900)
   * and European (1.299,50 / 29,99) separators plus optional magnitude multipliers.
   */
  function parseLocalizedAmount(numStr, unitStr) {
    if (!numStr) return NaN;
    let s = String(numStr).trim();

    const hasComma = s.includes(',');
    const hasDot = s.includes('.');

    if (hasComma && hasDot) {
      // Whichever separator comes last is the decimal separator
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
        // European: 1.299,50
        s = s.replace(/\./g, '').replace(',', '.');
      } else {
        // US / Indian: 1,299.50 or 1,69,900.00
        s = s.replace(/,/g, '');
      }
    } else if (hasComma) {
      // Check if single comma followed by 1-2 digits (e.g. "29,99" European decimal) vs thousands ("1,299" or "1,69,900")
      const parts = s.split(',');
      if (parts.length === 2 && parts[1].length <= 2) {
        s = `${parts[0]}.${parts[1]}`;
      } else {
        s = s.replace(/,/g, '');
      }
    } else if (hasDot) {
      // Multiple dots ("1.299.000") or single European thousands dot ("1.299" without magnitude unit)
      const parts = s.split('.');
      if (parts.length > 2 || (!unitStr && parts.length === 2 && parts[1].length === 3)) {
        s = s.replace(/\./g, '');
      }
    }

    const base = Number.parseFloat(s);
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

  const RANGE_CONTINUATION_REGEX = new RegExp(
    `^(\\s*(?:[-–—~〜]|\\bto\\b)\\s*)(${NUM_PATTERN})(${UNIT_PATTERN})?(?:\\s*\\/-)?(?![\\d.,]|\\s*%|\\s*(?:days?|hrs?|hours?|mins?|minutes?|months?|yrs?|years?|items?|packs?|pcs|pieces?|off)\\b)`,
    'i'
  );

  const RANGE_PREFIX_REGEX = new RegExp(
    `(?<![₹€£¥₩₱฿₫₪₺$\\w.,])(${NUM_PATTERN})(${UNIT_PATTERN})?(\\s*(?:[-–—~〜]|\\bto\\b)\\s*)$`,
    'i'
  );

  /**
   * Find all currency price mentions (including shared-currency ranges like "₹500-1000", "₹10 - 15 Lakh", or "500-1000 INR")
   * and auto-detect each match's source currency.
   */
  function findCurrencyPrices(text, context = {}) {
    if (!mightContainCurrency(text)) return [];

    const regex = createPriceRegex();
    const matches = [];
    let match;

    while ((match = regex.exec(text)) !== null) {
      const fullMatch = match[0];
      const isPrefixMatch = Boolean(match[1]);
      let currencyToken;
      let numPart;
      let unitPart;

      if (isPrefixMatch) {
        currencyToken = match[1];
        numPart = match[2];
        unitPart = match[3] || '';
      } else {
        numPart = match[4];
        unitPart = match[5] || '';
        currencyToken = match[6];
      }

      // Guard against matching "$10" when immediately preceded by letters (e.g., variable names like "foo$10")
      if (match.index > 0 && /[A-Za-z0-9_]/.test(text[match.index - 1]) && currencyToken === '$') {
        continue;
      }

      const currency = resolveCurrencyToken(currencyToken, context);
      if (!currency) continue;

      let amount = parseLocalizedAmount(numPart, unitPart);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      let startIdx = match.index;
      let endIdx = match.index + fullMatch.length;
      let isRange = false;
      let rangeEndAmount = null;
      let rangeSeparator = null;

      if (isPrefixMatch) {
        // Check for shared-currency range continuation: e.g. "₹500-1000", "₹10 - 15 Lakh", "$50 to 100"
        const trailing = text.slice(endIdx);
        const cont = RANGE_CONTINUATION_REGEX.exec(trailing);
        if (cont) {
          const sep = cont[1];
          const upperNum = cont[2];
          const upperUnit = cont[3] || '';
          const effectiveLowerUnit = unitPart || upperUnit;
          const lowerVal = parseLocalizedAmount(numPart, effectiveLowerUnit);
          const upperVal = parseLocalizedAmount(upperNum, upperUnit);

          if (
            Number.isFinite(lowerVal) &&
            Number.isFinite(upperVal) &&
            lowerVal > 0 &&
            upperVal >= lowerVal
          ) {
            amount = lowerVal;
            rangeEndAmount = upperVal;
            rangeSeparator = sep;
            isRange = true;
            endIdx += cont[0].length;
            regex.lastIndex = endIdx;
          }
        }
      } else {
        // Check for shared-currency suffix range: e.g. "500-1000 INR", "20 - 40 €", "10 - 15 Lakh INR"
        const prevEnd = matches.length > 0 ? matches[matches.length - 1].endIndex : 0;
        const leading = text.slice(prevEnd, startIdx);
        const pref = RANGE_PREFIX_REGEX.exec(leading);
        if (pref) {
          const lowerNum = pref[1];
          const lowerUnit = pref[2] || '';
          const sep = pref[3];
          const effectiveLowerUnit = lowerUnit || unitPart;
          const lowerVal = parseLocalizedAmount(lowerNum, effectiveLowerUnit);

          if (Number.isFinite(lowerVal) && lowerVal > 0 && amount >= lowerVal) {
            rangeEndAmount = amount;
            amount = lowerVal;
            rangeSeparator = sep;
            isRange = true;
            startIdx = prevEnd + pref.index;
          }
        }
      }

      const item = {
        raw: text.slice(startIdx, endIdx),
        index: startIdx,
        endIndex: endIdx,
        currency,
        amount
      };
      if (isRange) {
        item.isRange = true;
        item.rangeEndAmount = rangeEndAmount;
        item.rangeSeparator = rangeSeparator;
      }
      matches.push(item);
    }

    return matches;
  }

  /**
   * Backwards-compatible helper for INR-only callers/tests.
   */
  function findInrPrices(text) {
    return findCurrencyPrices(text, { hostname: 'example.in' })
      .filter((m) => m.currency === 'INR')
      .map((m) => ({
        raw: m.raw,
        index: m.index,
        endIndex: m.endIndex,
        inrValue: m.amount
      }));
  }

  /**
   * Parse loose input in the Quick Converter or text selection.
   * Returns { amount, currency } where currency may be null if user typed a bare number.
   */
  function parseLoosePriceInput(input, context = {}) {
    if (!input) return { amount: NaN, currency: null };
    const str = String(input).trim();

    const detected = findCurrencyPrices(str, context);
    if (detected.length > 0) {
      return { amount: detected[0].amount, currency: detected[0].currency };
    }

    const looseMatch = str.match(
      /^([0-9][0-9.,]*)\s*(Cr(?:ores?)?|Lakhs?|Lacs?|L|K|M|B|Mn|Bn|Thousands?|Millions?|Billions?)?(?:\s*\/-)?$/i
    );
    if (!looseMatch) return { amount: NaN, currency: null };
    return {
      amount: parseLocalizedAmount(looseMatch[1], looseMatch[2] || ''),
      currency: null
    };
  }

  /**
   * Convert an amount between any two currencies using a USD-based rate map (rates[CODE] = units per 1 USD).
   */
  function convertAmount(amount, fromCurrency, toCurrency, ratesPerUsd) {
    if (!Number.isFinite(amount)) return NaN;
    const from = String(fromCurrency || '').toUpperCase();
    const to = String(toCurrency || '').toUpperCase();
    if (from === to) return amount;

    const table = ratesPerUsd || FALLBACK_RATES_PER_USD;
    const fromRate = Number(table[from]) || FALLBACK_RATES_PER_USD[from];
    const toRate = Number(table[to]) || FALLBACK_RATES_PER_USD[to];
    if (!fromRate || !toRate) return NaN;

    return amount * (toRate / fromRate);
  }

  const formatterCache = new Map();
  function getIntlFormatter(currencyCode, minFrac, maxFrac) {
    const key = `${currencyCode}:${minFrac}:${maxFrac}`;
    if (!formatterCache.has(key)) {
      formatterCache.set(
        key,
        new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: currencyCode,
          minimumFractionDigits: minFrac,
          maximumFractionDigits: maxFrac
        })
      );
    }
    return formatterCache.get(key);
  }

  /**
   * Format an amount in ANY target currency into compact badge form (`display`) and exact tooltip form (`exact`).
   */
  function formatCurrency(value, currencyCode = 'USD') {
    const code = String(currencyCode || 'USD').toUpperCase();
    const meta = CURRENCY_MAP[code] || { code, symbol: `${code} `, zeroDecimal: false };
    const isZeroDec = Boolean(meta.zeroDecimal);

    if (!Number.isFinite(value) || value < 0) {
      const zero = getIntlFormatter(code, isZeroDec ? 0 : 2, isZeroDec ? 0 : 2).format(0);
      return { display: zero, exact: zero };
    }

    if (!isZeroDec && value > 0 && value < 0.01) {
      const oneCent = getIntlFormatter(code, 2, 2).format(0.01);
      return {
        display: `<${oneCent}`,
        exact: `${meta.symbol}${value.toFixed(4)}`
      };
    }

    const exactDecimals = isZeroDec ? 0 : 2;
    const exact = getIntlFormatter(code, exactDecimals, exactDecimals).format(
      isZeroDec ? Math.round(value) : value
    );

    if (value >= 1e9) {
      return {
        display: `${meta.symbol}${(value / 1e9).toFixed(2)}B`,
        exact
      };
    }

    if (value >= 1e6) {
      return {
        display: `${meta.symbol}${(value / 1e6).toFixed(2)}M`,
        exact
      };
    }

    if (value >= 1000) {
      return {
        display: getIntlFormatter(code, 0, 0).format(Math.round(value)),
        exact
      };
    }

    return { display: exact, exact };
  }

  function formatUsd(usdValue) {
    return formatCurrency(usdValue, 'USD');
  }

  function getCurrencyMeta(code) {
    const upper = String(code || 'USD').toUpperCase();
    return CURRENCY_MAP[upper] || { code: upper, symbol: upper, name: upper, zeroDecimal: false };
  }

  return {
    CURRENCIES,
    CURRENCY_MAP,
    FALLBACK_RATES_PER_USD,
    mightContainCurrency,
    mightContainInr: mightContainCurrency,
    resolveCurrencyToken,
    parseLocalizedAmount,
    parseInrAmount: parseLocalizedAmount,
    findCurrencyPrices,
    findInrPrices,
    parseLoosePriceInput,
    parseLooseInrInput: (s) => parseLoosePriceInput(s, { hostname: 'example.in' }).amount,
    convertAmount,
    formatCurrency,
    formatUsd,
    getCurrencyMeta
  };
});
