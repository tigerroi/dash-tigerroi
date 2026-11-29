import { createContext, createElement, useContext, useEffect, useMemo, useState } from "react";

export const DEFAULT_USD_RATE = 16000;
const STORAGE_KEY = "tigerroi_finance_currency";

// Halaman-halaman keuangan yang mendukung toggle tampilan IDR/USD dan input IDR/USD
export const FINANCE_RESOURCE_PATHS = new Set([
  "/expenses",
  "/adx-costs",
  "/whitelist-topup",
  "/invalid-traffic",
  "/payouts",
  "/account-closes",
  "/advertiser-spend",
]);

export function isFinanceResourcePath(path) {
  return FINANCE_RESOURCE_PATHS.has(String(path || "").trim());
}

export function usdRateOf(settings) {
  const raw = Number(settings?.usdRate ?? settings?.usd_rate);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_USD_RATE;
}

export function convertIdrToUsd(idr, usdRate = DEFAULT_USD_RATE) {
  const rate = Number(usdRate) > 0 ? Number(usdRate) : DEFAULT_USD_RATE;
  const amount = Number(idr);
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount / rate) * 100) / 100;
}

export function convertUsdToIdr(usd, usdRate = DEFAULT_USD_RATE) {
  const rate = Number(usdRate) > 0 ? Number(usdRate) : DEFAULT_USD_RATE;
  const amount = Number(usd);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * rate);
}

export function formatUsd(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "-";
  const formatted = Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${num < 0 ? "-$" : "$"}${formatted}`;
}

export function formatMoneyByCurrency(value, currency = "IDR", usdRate = DEFAULT_USD_RATE) {
  if (value === null || value === undefined || value === "") {
    return "-";
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return "-";

  if (String(currency).toUpperCase() === "USD") {
    return formatUsd(num / (Number(usdRate) > 0 ? Number(usdRate) : DEFAULT_USD_RATE));
  }

  const formatted = Math.abs(num).toLocaleString("id-ID", { maximumFractionDigits: 0 });
  return `${num < 0 ? "-Rp " : "Rp "}${formatted}`;
}

const CurrencyContext = createContext({
  currency: "IDR",
  setCurrency: () => {},
  usdRate: DEFAULT_USD_RATE,
  formatMoney: (value) => formatMoneyByCurrency(value, "IDR", DEFAULT_USD_RATE),
});

export function CurrencyProvider({ settings, children }) {
  const [currency, setCurrencyState] = useState(() => {
    try {
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(STORAGE_KEY) : null;
      return saved === "USD" ? "USD" : "IDR";
    } catch {
      return "IDR";
    }
  });

  const usdRate = usdRateOf(settings);

  useEffect(() => {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_KEY, currency);
      }
    } catch {
      // Abaikan jika storage diblokir browser
    }
  }, [currency]);

  const value = useMemo(
    () => ({
      currency,
      setCurrency: (next) => setCurrencyState(next === "USD" ? "USD" : "IDR"),
      usdRate,
      formatMoney: (amount) => formatMoneyByCurrency(amount, currency, usdRate),
    }),
    [currency, usdRate],
  );

  return createElement(CurrencyContext.Provider, { value }, children);
}

export function useCurrencyDisplay() {
  return useContext(CurrencyContext);
}
