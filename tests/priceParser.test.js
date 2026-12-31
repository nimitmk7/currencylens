const test = require('node:test');
const assert = require('node:assert/strict');
const Parser = require('../src/priceParser.js');

test('detects standard ₹, Rs., Rs, and INR prefix formats', () => {
  const text = 'Items cost ₹499, Rs. 1,299.50, Rs 2500/-, and INR 85,000 today.';
  const matches = Parser.findCurrencyPrices(text);
  assert.equal(matches.length, 4);
  assert.deepEqual(
    matches.map((m) => [m.currency, m.amount]),
    [
      ['INR', 499],
      ['INR', 1299.5],
      ['INR', 2500],
      ['INR', 85000]
    ]
  );
});

test('handles Indian numbering system commas and Lakh/Crore multipliers', () => {
  const text = 'Laptop ₹1,69,900, SUV ₹14.85 Lakh, villa ₹3.45 Cr, deposit ₹2.5L.';
  const matches = Parser.findCurrencyPrices(text);
  assert.equal(matches.length, 4);
  assert.equal(matches[0].amount, 169900);
  assert.equal(matches[1].amount, 1485000);
  assert.equal(matches[2].amount, 34500000);
  assert.equal(matches[3].amount, 250000);
});

test('auto-detects mixed global currencies on the same page', () => {
  const text =
    'Compare plans: $29.99, €45.50, £39, ¥4,500, CA$65, A$75, CHF 90, AED 250, ₩35,000, and R$149.';
  const matches = Parser.findCurrencyPrices(text, { hostname: 'pricing.example.com' });
  assert.deepEqual(
    matches.map((m) => [m.currency, m.amount]),
    [
      ['USD', 29.99],
      ['EUR', 45.5],
      ['GBP', 39],
      ['JPY', 4500],
      ['CAD', 65],
      ['AUD', 75],
      ['CHF', 90],
      ['AED', 250],
      ['KRW', 35000],
      ['BRL', 149]
    ]
  );
});

test('parses European thousand-dot and decimal-comma formats accurately', () => {
  const text = 'Sofa 1.299,50 €, laptop 1.299 €, and lamp €29,99 in Berlin.';
  const matches = Parser.findCurrencyPrices(text, { hostname: 'shop.de' });
  assert.equal(matches.length, 3);
  assert.equal(matches[0].currency, 'EUR');
  assert.equal(matches[0].amount, 1299.5);
  assert.equal(matches[1].currency, 'EUR');
  assert.equal(matches[1].amount, 1299);
  assert.equal(matches[2].currency, 'EUR');
  assert.equal(matches[2].amount, 29.99);
});

test('disambiguates bare $, ¥, and kr symbols using page hostname / lang hints', () => {
  assert.equal(
    Parser.findCurrencyPrices('Price $49.99', { hostname: 'www.amazon.ca' })[0].currency,
    'CAD'
  );
  assert.equal(
    Parser.findCurrencyPrices('Price $49.99', { hostname: 'shop.com.au' })[0].currency,
    'AUD'
  );
  assert.equal(
    Parser.findCurrencyPrices('Price $49.99', { hostname: 'store.com.sg' })[0].currency,
    'SGD'
  );
  assert.equal(
    Parser.findCurrencyPrices('Price ¥199', { hostname: 'item.jd.cn', lang: 'zh-CN' })[0].currency,
    'CNY'
  );
  assert.equal(
    Parser.findCurrencyPrices('Price 3,980円', { hostname: 'example.com' })[0].currency,
    'JPY'
  );
  assert.equal(
    Parser.findCurrencyPrices('Pris 499 kr', { hostname: 'butikk.no' })[0].currency,
    'NOK'
  );
});

test('converts between any source and destination currency and formats zero-decimal currencies', () => {
  const rates = { USD: 1, INR: 85, EUR: 0.9, JPY: 150 };
  // 8,500 INR -> 100 USD -> 90 EUR
  const inrToEur = Parser.convertAmount(8500, 'INR', 'EUR', rates);
  assert.ok(Math.abs(inrToEur - 90) < 1e-6);
  assert.equal(Parser.formatCurrency(inrToEur, 'EUR').exact, '€90.00');

  // 100 USD -> 15,000 JPY (zero decimal currency)
  const usdToJpy = Parser.convertAmount(100, 'USD', 'JPY', rates);
  assert.equal(Parser.formatCurrency(usdToJpy, 'JPY').exact, '¥15,000');
});

test('avoids false positives on English words ending in "rs" and standalone L words', () => {
  const text = 'Active users 1200 over 24 hours in 5 years, Bottle ₹499 Large.';
  const matches = Parser.findCurrencyPrices(text);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].currency, 'INR');
  assert.equal(matches[0].amount, 499);
  assert.equal(matches[0].raw, '₹499');
});

test('detects shared-currency prefix price ranges (e.g. ₹500-1000, Rs. 500 to 1,500, €20–40)', () => {
  const filter1 = Parser.findCurrencyPrices('₹500-1000 (28,297)');
  assert.equal(filter1.length, 1);
  assert.equal(filter1[0].isRange, true);
  assert.equal(filter1[0].currency, 'INR');
  assert.equal(filter1[0].amount, 500);
  assert.equal(filter1[0].rangeEndAmount, 1000);
  assert.equal(filter1[0].rangeSeparator, '-');
  assert.equal(filter1[0].raw, '₹500-1000');

  const multi = Parser.findCurrencyPrices('Rs. 500 to 1,500/- and €20–40 and ¥1,000〜2,000');
  assert.equal(multi.length, 3);
  assert.deepEqual(
    multi.map((m) => [m.currency, m.amount, m.rangeEndAmount]),
    [
      ['INR', 500, 1500],
      ['EUR', 20, 40],
      ['JPY', 1000, 2000]
    ]
  );
});

test('applies shared magnitude unit across price ranges (e.g. ₹10 - 15 Lakh, ₹1.2 - 2.5 Cr)', () => {
  const matches = Parser.findCurrencyPrices('Budget ₹10 - 15 Lakh or luxury ₹1.2 - 2.5 Cr');
  assert.equal(matches.length, 2);
  assert.equal(matches[0].isRange, true);
  assert.equal(matches[0].amount, 1000000);
  assert.equal(matches[0].rangeEndAmount, 1500000);
  assert.equal(matches[1].isRange, true);
  assert.equal(matches[1].amount, 12000000);
  assert.equal(matches[1].rangeEndAmount, 25000000);
});

test('detects shared-currency suffix price ranges (e.g. 500-1000 INR, 20 - 40 €)', () => {
  const matches = Parser.findCurrencyPrices('Range: 500-1000 INR or 20 - 40 €');
  assert.equal(matches.length, 2);
  assert.equal(matches[0].isRange, true);
  assert.equal(matches[0].currency, 'INR');
  assert.equal(matches[0].amount, 500);
  assert.equal(matches[0].rangeEndAmount, 1000);
  assert.equal(matches[1].isRange, true);
  assert.equal(matches[1].currency, 'EUR');
  assert.equal(matches[1].amount, 20);
  assert.equal(matches[1].rangeEndAmount, 40);
});

test('does not falsely merge discounts, percentages, or non-price counts into ranges', () => {
  const pct = Parser.findCurrencyPrices('₹500 - 20% off');
  assert.equal(pct.length, 1);
  assert.equal(pct[0].isRange, undefined);
  assert.equal(pct[0].amount, 500);

  const days = Parser.findCurrencyPrices('₹1,499 - 7 days trial');
  assert.equal(days.length, 1);
  assert.equal(days[0].isRange, undefined);
  assert.equal(days[0].amount, 1499);

  // Dual-symbol range still matches both sides independently
  const dual = Parser.findCurrencyPrices('₹500 - ₹1,000');
  assert.equal(dual.length, 2);
  assert.equal(dual[0].amount, 500);
  assert.equal(dual[1].amount, 1000);
});

