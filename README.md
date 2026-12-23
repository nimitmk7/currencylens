# CurrencyLens — Live Webpage Price Converter (Chrome Extension)

A Manifest V3 Chrome extension that **automatically detects prices in 30+ global currencies** on any webpage and converts them live into **your chosen destination currency**.

## Features

- **Auto-Detect Source → User-Selected Destination**:
  - **Source (`Auto-detect`)**: Automatically recognizes 30+ currencies on webpages (`₹` / `Rs.` / `INR`, `€` / `EUR`, `£` / `GBP`, `¥` / `JPY` / `CNY`, `$` / `USD`, `CA$` / `CAD`, `A$` / `AUD`, `S$` / `SGD`, `CHF`, `AED`, `₩` / `KRW`, `R$` / `BRL`, `zł` / `PLN`, and more), using domain TLD and `<html lang>` hints to disambiguate bare `$`, `¥`, and `kr` symbols.
  - **Destination (`Convert To` dropdown)**: Pick your preferred currency once in the popup — every foreign price converts automatically, while prices already in your chosen currency are left untouched. Switching destination currencies updates open tabs **live without reloading**.
- **Regional Numbering & Magnitude Intelligence**:
  - Indian digit grouping & units (`₹1,69,900.00`, `Rs. 12,500/-`, `₹14.85 Lakh`, `₹3.45 Cr`)
  - European decimal-comma & thousand-dot grouping (`1.299,50 €`, `€29,99`)
  - Universal multipliers (`K`, `M`, `B`, `Thousand`, `Million`, `Billion`) and zero-decimal currencies (`JPY`, `KRW`, `VND`, `IDR`)
  - **Split-DOM E-Commerce Prices**: Supports split symbol/whole/fraction elements across global storefronts like Amazon (`.in`, `.com`, `.co.uk`, `.de`, `.ca`, `.co.jp`).
- **Live Exchange Rates with 3-Provider Fallback**: Fetches full multi-currency rate tables (ExchangeRate-API, jsDelivr Currency-API, ECB Frankfurter) and caches them locally for instant zero-latency switching.
- **3 Live Display Styles**:
  1. **Badge** *(default)* — Shows a compact pill beside the original price (`₹999` `$11.55`)
  2. **Replace** — Replaces source currency text inline (`$11.55`) with the original price on hover
  3. **Hover** — Keeps page text untouched with a subtle dotted underline and hover conversion tooltip
- **Any-to-Any Quick Converter & Per-Site Pause**: Includes a bidirectional multi-currency calculator in the popup, right-click text selection conversion, per-site pause toggle, and toolbar conversion counter.

## How to Install in Chrome

1. Clone or download this repository (or unzip `currencylens-extension.zip`).
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Toggle **Developer mode** ON in the top-right corner.
4. Click **Load unpacked** and select the `currencylens-extension` folder (containing `manifest.json`).
5. Click the **CurrencyLens** toolbar icon and pick your **Convert To** currency.

## Running Unit Tests

```bash
node --test tests/priceParser.test.js
```
