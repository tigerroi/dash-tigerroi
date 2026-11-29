import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  convertIdrToUsd,
  convertUsdToIdr,
  DEFAULT_USD_RATE,
  formatMoneyByCurrency,
  formatUsd,
  isFinanceResourcePath,
  manualUsdRateOf,
  todayWibDateKey,
  usdRateOf,
} from "./currencyDisplay.js";

describe("currencyDisplay", () => {
  test("usdRateOf memprioritaskan manual, lalu live harian, lalu default 16000", () => {
    assert.equal(usdRateOf({ usdRate: 16500 }, 15900), 16500);
    assert.equal(usdRateOf({ usd_rate: 15800 }, 15900), 15800);
    assert.equal(usdRateOf({ usdRate: null }, 15950), 15950);
    assert.equal(usdRateOf({ usdRate: 0 }, 15950), 15950);
    assert.equal(usdRateOf(null, null), DEFAULT_USD_RATE);
    assert.equal(manualUsdRateOf({ usdRate: "" }), null);
  });

  test("todayWibDateKey mengembalikan format YYYY-MM-DD", () => {
    assert.match(todayWibDateKey(new Date("2026-11-29T10:00:00Z")), /^\d{4}-\d{2}-\d{2}$/);
  });

  test("konversi IDR <-> USD akurat dan dibulatkan wajar", () => {
    assert.equal(convertIdrToUsd(1600000, 16000), 100);
    assert.equal(convertIdrToUsd(800000, 16000), 50);
    assert.equal(convertUsdToIdr(50.25, 16000), 804000);
    assert.equal(convertUsdToIdr(100, 16000), 1600000);
  });

  test("formatUsd dan formatMoneyByCurrency memformat IDR dan USD dengan benar", () => {
    assert.equal(formatUsd(1234.5), "$1,234.50");
    assert.equal(formatUsd(-50), "-$50.00");
    assert.equal(formatMoneyByCurrency(1600000, "IDR", 16000), "Rp 1.600.000");
    assert.equal(formatMoneyByCurrency(1600000, "USD", 16000), "$100.00");
    assert.equal(formatMoneyByCurrency(-800000, "USD", 16000), "-$50.00");
    assert.equal(formatMoneyByCurrency("", "USD", 16000), "-");
  });

  test("isFinanceResourcePath mengenali seluruh path keuangan", () => {
    assert.equal(isFinanceResourcePath("/expenses"), true);
    assert.equal(isFinanceResourcePath("/adx-costs"), true);
    assert.equal(isFinanceResourcePath("/whitelist-topup"), true);
    assert.equal(isFinanceResourcePath("/invalid-traffic"), true);
    assert.equal(isFinanceResourcePath("/payouts"), true);
    assert.equal(isFinanceResourcePath("/account-closes"), true);
    assert.equal(isFinanceResourcePath("/domains"), false);
  });
});
