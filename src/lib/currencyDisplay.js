import { createContext, createElement, useContext, useEffect, useMemo, useState } from "react";

export const DEFAULT_USD_RATE = 16000;
export const LIVE_FX_API_URL = "https://open.er-api.com/v6/latest/USD";
const STORAGE_KEY = "tigerroi_finance_currency";
const LIVE_FX_CACHE_KEY = "tigerroi_live_usd_rate";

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

export function todayWibDateKey(now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function manualUsdRateOf(settings) {
  const raw = Number(settings?.usdRate ?? settings?.usd_rate);
  return Number.isFinite(raw) && raw > 0 ? raw : null;
}

export function usdRateOf(settings, liveRate = null) {
  const manual = manualUsdRateOf(settings);
  if (manual) return manual;
  const live = Number(liveRate);
  if (Number.isFinite(live) && live > 0) return live;
  return DEFAULT_USD_RATE;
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

function readCachedLiveRate() {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(LIVE_FX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const rate = Number(parsed?.rate);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    return { date: String(parsed?.date || ""), rate };
  } catch {
    return null;
  }
}

const CurrencyContext = createContext({
  currency: "IDR",
  setCurrency: () => {},
  usdRate: DEFAULT_USD_RATE,
  usdRateSource: "fallback",
  usdRateDate: "",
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

  const [liveFx, setLiveFx] = useState(() => readCachedLiveRate());
  const manualRate = manualUsdRateOf(settings);

  useEffect(() => {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_KEY, currency);
      }
    } catch {
      // Abaikan jika storage diblokir browser
    }
  }, [currency]);

  // Ambil kurs harian otomatis jika Settings tidak mengunci kurs manual
  useEffect(() => {
    if (manualRate) return;
    const today = todayWibDateKey();
    if (liveFx && liveFx.date === today && liveFx.rate > 0) return;

    let cancelled = false;
    fetch(LIVE_FX_API_URL)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const rate = Number(data?.rates?.IDR);
        if (!Number.isFinite(rate) || rate <= 0) return;
        const next = { date: today, rate: Math.round(rate) };
        setLiveFx(next);
        try {
          if (typeof window !== "undefined") {
            window.localStorage.setItem(LIVE_FX_CACHE_KEY, JSON.stringify(next));
          }
        } catch {
          // Abaikan error storage
        }
      })
      .catch(() => {
        // Fallback aman ke cache sebelumnya atau DEFAULT_USD_RATE
      });

    return () => {
      cancelled = true;
    };
  }, [manualRate, liveFx]);

  const usdRate = usdRateOf(settings, liveFx?.rate);
  const usdRateSource = manualRate ? "manual" : liveFx?.rate > 0 ? "live" : "fallback";
  const usdRateDate = manualRate ? "" : liveFx?.date || "";

  const value = useMemo(
    () => ({
      currency,
      setCurrency: (next) => setCurrencyState(next === "USD" ? "USD" : "IDR"),
      usdRate,
      usdRateSource,
      usdRateDate,
      formatMoney: (amount) => formatMoneyByCurrency(amount, currency, usdRate),
    }),
    [currency, usdRate, usdRateSource, usdRateDate],
  );

  return createElement(CurrencyContext.Provider, { value }, children);
}

export function useCurrencyDisplay() {
  return useContext(CurrencyContext);
}
