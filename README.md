# CurrencyLens — Live Webpage Price Converter (Chrome Extension)

A Manifest V3 Chrome extension that automatically detects currency prices on webpages and displays converted values using live exchange rates.

> **Current Release (v1.0)**: Converts Indian Rupee (`₹`, `Rs.`, `Rs`, `INR`, `Lakh`, `Crore`) prices to US Dollars (`USD`).
> **Planned Next Version (v2.0)**: Any-currency to any-currency conversion across global currencies (`USD`, `EUR`, `GBP`, `INR`, `JPY`, `CAD`, `AUD`, `SGD`, etc.).

## Features

- **Live Exchange Rates with Multi-Provider Fallback**: Automatically fetches live exchange rates (primary: ExchangeRate-API, fallbacks: ECB Frankfurter & jsDelivr Currency-API), caches for 6 hours via `chrome.alarms`, and supports one-click refresh or a **manual custom rate override**.
- **Comprehensive Indian Price Parsing (v1)**:
  - Standard & Indian lakh/crore comma grouping (`₹1,499`, `₹1,69,900.00`, `₹2,45,00,000`)
  - Currency prefixes and suffixes (`₹`, `Rs.`, `Rs`, `INR`, `/-`, e.g., `Rs. 12,500/-`, `2,250 INR`)
  - Magnitude multipliers (`K`, `Thousand`, `L`, `Lac`, `Lakh`, `Cr`, `Crore` — e.g., `₹14.85 Lakh`, `₹3.45 Cr`)
  - **Split-DOM E-Commerce Prices**: Handles sites like Amazon.in where the `₹` symbol, whole digits, and paise fraction live in separate nested `<span>` elements.
- **3 Live Display Modes** (switches instantaneously without reloading tabs):
  1. **Badge** *(default)* — Shows a compact pill beside the original price: `₹1,499` `$17.33`
  2. **Replace** — Replaces source currency text inline with the converted price (`$17.33`) and reveals the original amount on hover
  3. **Hover** — Keeps page layout untouched with a subtle dotted underline and shows a detailed conversion tooltip on hover
- **SPA & Infinite-Scroll Ready**: Uses a debounced `MutationObserver` to convert dynamically loaded prices on React/Next.js apps and e-commerce feeds.
- **Popup Quick Converter & Per-Site Pause**: Includes a bidirectional quick calculator (supporting `Lakh` and `Cr` inputs), per-domain pause button, right-click selection conversion, and optional toolbar conversion count badge.

## How to Install in Chrome

1. Clone or download this repository (click **Code → Download ZIP** and unzip it).
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Toggle **Developer mode** ON in the top-right corner.
4. Click **Load unpacked** in the top-left corner and select the `currencylens` repository folder (the folder containing `manifest.json`).
5. *(Optional)* To test on the included `demo/indian-store-demo.html` file locally, click **Details** on CurrencyLens in `chrome://extensions/` and enable **Allow access to file URLs**, or visit any Indian site such as `amazon.in`, `flipkart.com`, or `makemytrip.com`.

## Running Unit Tests

```bash
node --test tests/priceParser.test.js
```

## Roadmap

- [ ] **v2.0 — Universal Any-to-Any Currency Conversion**: Detect multiple source currencies (`$`, `€`, `£`, `¥`, `₹`, `CA$`, `A$`, ISO codes) on any page and convert into the user's chosen target currency.
