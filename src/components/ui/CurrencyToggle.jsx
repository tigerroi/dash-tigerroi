import { useCurrencyDisplay } from "../../lib/currencyDisplay";

export function CurrencyToggle({ compact = false }) {
  const { currency, setCurrency, usdRate } = useCurrencyDisplay();

  return (
    <div className="currency-toggle-group" role="group" aria-label="Pilih mata uang tampilan">
      <div className="currency-toggle-pills">
        <button
          type="button"
          className={`currency-pill${currency === "IDR" ? " active" : ""}`}
          aria-pressed={currency === "IDR"}
          onClick={() => setCurrency("IDR")}
        >
          IDR
        </button>
        <button
          type="button"
          className={`currency-pill${currency === "USD" ? " active" : ""}`}
          aria-pressed={currency === "USD"}
          onClick={() => setCurrency("USD")}
        >
          USD
        </button>
      </div>
      {!compact && currency === "USD" && (
        <span className="currency-rate-hint" title="Kurs konversi IDR ke USD (dapat diubah di Settings)">
          Kurs Rp {Math.round(usdRate).toLocaleString("id-ID")}
        </span>
      )}
    </div>
  );
}
