const test = require('node:test');
const assert = require('node:assert/strict');
const Parser = require('../src/priceParser.js');

test('detects standard ₹, Rs., Rs, and INR prefix formats', () => {
  const text = 'Items cost ₹499, Rs. 1,299.50, Rs 2500/-, and INR 85,000 today.';
  const matches = Parser.findInrPrices(text);
  assert.equal(matches.length, 4);
  assert.equal(matches[0].inrValue, 499);
  assert.equal(matches[0].raw, '₹499');
  assert.equal(matches[1].inrValue, 1299.5);
  assert.equal(matches[2].inrValue, 2500);
  assert.equal(matches[2].raw, 'Rs 2500/-');
  assert.equal(matches[3].inrValue, 85000);
});

test('handles Indian numbering system commas (lakhs and crores digit grouping)', () => {
  const text = 'MacBook Pro starts at ₹1,69,900 and penthouse is ₹2,45,00,000.';
  const matches = Parser.findInrPrices(text);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].inrValue, 169900);
  assert.equal(matches[1].inrValue, 24500000);
});

test('handles Lakh, Lac, Crore, Cr, and K magnitude multipliers', () => {
  const text = 'Salary range ₹18.5 Lakh to ₹1.25 Cr, stipend ₹25K, deposit ₹2.5L, plot Rs. 45 Lac.';
  const matches = Parser.findInrPrices(text);
  assert.equal(matches.length, 5);
  assert.equal(matches[0].inrValue, 1850000);
  assert.equal(matches[1].inrValue, 12500000);
  assert.equal(matches[2].inrValue, 25000);
  assert.equal(matches[3].inrValue, 250000);
  assert.equal(matches[4].inrValue, 4500000);
});

test('handles suffix currency formats (1,499 INR and 599 ₹)', () => {
  const text = 'Total payable: 1,499 INR or 599 ₹.';
  const matches = Parser.findInrPrices(text);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].inrValue, 1499);
  assert.equal(matches[1].inrValue, 599);
});

test('avoids false positives on English words ending in "rs" or unrelated USD prices', () => {
  const text = 'Active users 1200 over 24 hours in 5 years, priced at $49.99 or 100 cars.';
  const matches = Parser.findInrPrices(text);
  assert.equal(matches.length, 0);
});

test('does not misinterpret standalone word starting with L after price as Lakh', () => {
  const text = 'Bottle ₹499 Large and shirt ₹799 Left in stock';
  const matches = Parser.findInrPrices(text);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].inrValue, 499);
  assert.equal(matches[0].raw, '₹499');
  assert.equal(matches[1].inrValue, 799);
  assert.equal(matches[1].raw, '₹799');
});

test('formats USD cleanly across micro, standard, thousands, and millions scales', () => {
  assert.equal(Parser.formatUsd(0.004).display, '<$0.01');
  assert.equal(Parser.formatUsd(17.345).display, '$17.35');
  assert.equal(Parser.formatUsd(1456.78).display, '$1,457');
  assert.equal(Parser.formatUsd(1456.78).exact, '$1,456.78');
  assert.equal(Parser.formatUsd(2500000).display, '$2.50M');
});

test('parses loose quick-converter inputs', () => {
  assert.equal(Parser.parseLooseInrInput('1,49,999'), 149999);
  assert.equal(Parser.parseLooseInrInput('12.5 Lakh'), 1250000);
  assert.equal(Parser.parseLooseInrInput('₹ 2.4 Cr'), 24000000);
  assert.equal(Parser.parseLooseInrInput('Rs. 850/-'), 850);
});
