import { supabase } from "../config/supabase.js";
import { logActivity } from "./activityRecorder.js";
import { dedupeRoiReports } from "./roiRealtime.js";
import { formatAdAccountPayload, normalizeAdAccountRow } from "./adAccountAdapter.js";
import {
  formatAdxCostPayload,
  formatBonusPercentPayload,
  formatExpensePayload,
  formatInvalidTrafficPayload,
  formatPayoutPayload,
  formatWhitelistTopupPayload,
  normalizeAdxCostRow,
  normalizeBonusPercentRow,
  normalizeExpenseRow,
  normalizeInvalidTrafficRow,
  normalizePayoutRow,
  normalizeWhitelistTopupRow,
} from "./accountingAdapter.js";

/**
 * Peta resource frontend TigerROI ke tabel PostgreSQL Supabase.
 */
const TABLE_MAP = {
  users: "profiles",
  domains: "domains",
  subDomains: "subdomains",
  adAccounts: "ad_accounts",
  gamAccounts: "gam_accounts",
  adsenseAccounts: "adsense_accounts",
  googleApiConfigs: "google_api_configs",
  expenses: "expenses",
  reminders: "reminders",
  whitelistTopup: "whitelist_topup",
  syncRuns: "sync_runs",
  roiReports: "view_daily_roi",
  roiSnapshots: "roi_snapshots",
  countryRoi: "country_roi",
  pluginSites: "plugin_sites",
  weeklyFinancials: "view_daily_financials",
  companyPercents: "company_percents",
  bonusPercents: "bonus_percents",
  invalidTraffic: "invalid_traffic",
  adxCosts: "adx_costs",
  payouts: "payouts",
  accountCloses: "account_closes",
  notificationGroups: "notification_groups",
  otpSecrets: "otp_secrets",
  countryPresets: "country_presets",
  gptSizeTemplates: "gpt_size_templates",
  adsenseSlots: "adsense_slots",
  cloakingUrls: "cloaking_urls",
  telegramInbox: "telegram_inbox",
  domainTargets: "domain_targets",
};

/**
 * Konversi key object dari snake_case (Postgres) ke camelCase (React/JS)
 */
function toCamelCaseKey(key) {
  return key.replace(/_([a-z0-9])/g, (_, letter) => letter.toUpperCase());
}

function toSnakeCaseKey(key) {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

export function toCamelCaseRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    result[toCamelCaseKey(key)] = value;
  }
  if (result.accountId && !result.actId) {
    result.actId = result.accountId;
  }
  if (result.actId && !result.accountId) {
    result.accountId = result.actId;
  }
  if (result.accountCode && !result.namaKode) {
    result.namaKode = result.accountCode;
  }
  if (result.namaKode && !result.accountCode) {
    result.accountCode = result.namaKode;
  }
  if (result.fee && !result.feeTopup) {
    result.feeTopup = result.fee;
  }
  if (result.feeTopup && !result.fee) {
    result.fee = result.feeTopup;
  }
  if (result.amount && !result.nominal) {
    result.nominal = result.amount;
  }
  if (result.nominal && !result.amount) {
    result.amount = result.nominal;
  }
  if (result.itemName && !result.description) {
    result.description = result.itemName;
  }
  if (result.description && !result.itemName) {
    result.itemName = result.description;
  }
  return result;
}

export function toSnakeCasePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const result = {};
  for (const [key, value] of Object.entries(payload)) {
    result[toSnakeCaseKey(key)] = value;
  }
  return result;
}

const GAM_ACCOUNT_COLUMNS = new Set([
  "name",
  "network_code",
  "publisher_id",
  "status",
  "status_auto",
  "status_detail",
  "sync_status",
  "sync_earning",
  "last_sync_report_date",
  "email_akun",
  "password_akun",
  "harga_beli",
  "total_payout",
  "kode_customer",
  "nomor_hp",
  "email_pemulihan",
  "negara",
  "registrar_domain",
  "exp_domain",
  "email_domain",
  "password_domain",
  "server",
  "username_wp",
  "password_wp",
  "saldo_adsense",
  "saldo_ad_exchange",
  "saldo",
  "saldo_currency",
  "saldo_shared",
  "saldo_detail",
  "nama_rekening",
  "no_rekening",
]);

/**
 * Normalisasi payload Akun GAM (gam_accounts) agar kompatibel dengan PostgreSQL
 */
export function formatGamAccountPayload(values = {}) {
  const raw = toSnakeCasePayload(values);
  const payload = {};

  for (const [k, v] of Object.entries(raw)) {
    if (GAM_ACCOUNT_COLUMNS.has(k)) {
      payload[k] = v;
    }
  }

  delete payload.id;
  delete payload.created_at;

  if (payload.network_code !== undefined && payload.network_code !== null) {
    payload.network_code = String(payload.network_code).trim();
  }

  // Kolom numerik Postgres tidak boleh menerima string kosong ""
  const parseNum = (val) => {
    if (val === "" || val === null || val === undefined) return 0;
    const num = Number(val);
    return isNaN(num) ? 0 : num;
  };

  payload.saldo_adsense = parseNum(payload.saldo_adsense);
  payload.saldo_ad_exchange = parseNum(payload.saldo_ad_exchange);
  payload.saldo = parseNum(payload.saldo);

  // Ubah string kosong menjadi null agar rapi di database
  for (const [k, v] of Object.entries(payload)) {
    if (v === "" && k !== "name" && k !== "network_code" && k !== "status") {
      payload[k] = null;
    }
  }

  return payload;
}

export function formatSubdomainPayload(values = {}) {
  const raw = toSnakeCasePayload(values);
  const payload = { ...raw };

  delete payload.id;
  delete payload.created_at;

  // 1. Pastikan nama subdomain bersih (lowercase dan trim)
  if (payload.name) {
    payload.name = String(payload.name).trim().toLowerCase();
  }

  // 2. Bersihkan parent_domain
  if (payload.parent_domain) {
    payload.parent_domain = String(payload.parent_domain).trim();
  }

  // 3. Pastikan site_code SELALU TERISI agar tidak melanggar NOT NULL constraint di PostgreSQL
  if (!payload.site_code || String(payload.site_code).trim() === "") {
    const codes = String(payload.campaign_codes || "")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    if (codes.length > 0) {
      payload.site_code = codes[0];
    } else if (payload.name) {
      const parts = String(payload.name).split(".").filter(Boolean);
      payload.site_code = parts.length > 1 ? parts[0] : payload.name;
    } else if (payload.parent_domain) {
      payload.site_code = String(payload.parent_domain).replace(/^https?:\/\//, "").split(".")[0];
    } else {
      payload.site_code = "site";
    }
  }

  if (!payload.status) {
    payload.status = "Active";
  }

  return payload;
}

/**
 * Menyiapkan payload agar cocok dengan skema tabel PostgreSQL Supabase
 */
function prepareResourcePayload(key, values) {
  if (key === "gamAccounts") {
    return formatGamAccountPayload(values);
  }
  if (key === "subDomains" || key === "subdomains") {
    return formatSubdomainPayload(values);
  }
  if (key === "adAccounts") {
    return formatAdAccountPayload(values);
  }
  if (key === "bonusPercents") {
    return formatBonusPercentPayload(values);
  }
  if (key === "adxCosts") {
    return formatAdxCostPayload(values);
  }
  if (key === "invalidTraffic") {
    return formatInvalidTrafficPayload(values);
  }
  if (key === "expenses") {
    return formatExpensePayload(values);
  }
  if (key === "whitelistTopup") {
    return formatWhitelistTopupPayload(values);
  }
  if (key === "payouts") {
    return formatPayoutPayload(values);
  }

  const payload = toSnakeCasePayload(values);
  delete payload.id;
  delete payload.created_at;
  return payload;
}

/**
 * Sinkronisasi otomatis ke meta_accounts agar terbaca oleh job sinkronisasi Meta
 */
async function syncToMetaAccountsIfNeeded(key, payload, values) {
  if (key !== "adAccounts") return;
  const actId = payload.account_id || payload.act_id;
  if (!actId) return;

  try {
    const metaPayload = {
      account_id: actId,
      name: payload.name || values?.name || "Meta Account",
      currency: payload.currency || "IDR",
      is_active: payload.status !== "INACTIVE" && !payload.sync_disabled,
      updated_at: new Date().toISOString(),
    };
    await supabase.from("meta_accounts").upsert(metaPayload, { onConflict: "account_id" });
  } catch (err) {
    console.warn("[meta_accounts] Gagal sinkronisasi ke meta_accounts:", err?.message);
  }
}

/**
 * Tracker aktivitas audit log ke Supabase
 */
async function tracked(action, target, detail, run) {
  try {
    const result = await run();
    logActivity({ category: "operation", action, target, detail });
    return result;
  } catch (error) {
    logActivity({
      category: "operation",
      action,
      target,
      detail: { ...detail, error: error.message },
      status: "failed",
    });
    throw error;
  }
}

/**
 * Membaca role pengguna dari tabel profiles di Supabase
 */
export async function readRole(uid) {
  const { data, error } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", uid)
    .maybeSingle();

  if (error || !data) return null;
  return data.role;
}

/**
 * Mengubah role pengguna di tabel profiles
 */
export function writeRole(uid, role) {
  return tracked("update:role", `profiles/${uid}`, { role: role || "(dicabut)" }, async () => {
    const { error } = await supabase
      .from("profiles")
      .update({ role: role || "user" })
      .eq("id", uid);
    if (error) throw error;
  });
}

const POSTGREST_PAGE_SIZE = 1000;

/**
 * Mengambil seluruh baris dari Supabase melewati batas default 1000 baris per request PostgREST
 * menggunakan paginasi `.range()`, tanpa menambah request ekstra jika data < 1000 baris.
 */
async function fetchPagedRows(buildQuery, maxRows = 10000) {
  const all = [];
  for (let offset = 0; offset < maxRows; offset += POSTGREST_PAGE_SIZE) {
    const end = Math.min(offset + POSTGREST_PAGE_SIZE - 1, maxRows - 1);
    const { data, error } = await buildQuery().range(offset, end);
    if (error) return { data: null, error };
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < POSTGREST_PAGE_SIZE) break;
  }
  return { data: all, error: null };
}

/**
 * Langganan berkala (polling) untuk resource koleksi (berbentuk array)
 */
export function subscribeResource(key, callback, onError) {
  if (key === "weeklyFinancials") {
    let active = true;
    const fetchFinancials = async () => {
      try {
        // Ambil langsung dari View Supabase view_daily_financials
        const { data, error } = await supabase
          .from("view_daily_financials")
          .select("*")
          .order("date", { ascending: false });

        if (!error && data && data.length > 0) {
          if (active) callback(data.map(toCamelCaseRow));
          return;
        }

        // Fallback jika view_daily_financials belum di-run di Supabase
        const { data: roiData, error: roiError } = await supabase
          .from("view_daily_roi")
          .select("*")
          .order("date", { ascending: false });

        if (roiError) {
          if (onError) onError(roiError);
          return;
        }

        if (active) {
          const byDate = new Map();
          for (const item of roiData || []) {
            const row = toCamelCaseRow(item);
            const d = row.date;
            if (!d) continue;
            if (!byDate.has(d)) {
              byDate.set(d, {
                id: d,
                date: d,
                grossRevenue: 0,
                totalSpend: 0,
                adTax: 0,
                totalSpending: 0,
                netProfit: 0,
              });
            }
            const agg = byDate.get(d);
            agg.grossRevenue += Number(row.earning || row.gamRevenue || 0);
            agg.totalSpend += Number(row.spending || row.metaSpend || 0);
            agg.adTax += Number(row.adTax || 0);
            agg.totalSpending += Number(row.totalSpending || row.spending || 0);
            agg.netProfit += Number(row.profit || 0);
          }
          callback(Array.from(byDate.values()));
        }
      } catch (err) {
        if (onError) onError(err);
      }
    };

    fetchFinancials();
    const timer = setInterval(fetchFinancials, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }

  const table = TABLE_MAP[key];
  if (!table) {
    callback([]);
    return () => {};
  }

  let active = true;

  const fetchResource = async () => {
    try {
      let maxRows = 5000;
      const buildQuery = () => {
        let query = supabase.from(table).select("*");
        if (table === "roi_snapshots") {
          maxRows = 5000;
          query = query.order("date", { ascending: false }).order("time", { ascending: false }).order("id", { ascending: true });
        } else if (table === "country_roi") {
          maxRows = 10000;
          query = query.order("date", { ascending: false }).order("id", { ascending: true });
        } else if (table === "view_daily_roi") {
          maxRows = 10000;
          query = query.order("date", { ascending: false }).order("id", { ascending: true });
        } else if (
          table === "daily_roi_reports" ||
          table === "expenses" ||
          table === "whitelist_topup" ||
          table === "advertiser_spend"
        ) {
          maxRows = 5000;
          query = query.order("date", { ascending: false });
        } else if (table === "company_percents" || table === "bonus_percents") {
          query = query.order("effective_from", { ascending: false });
        } else if (table === "invalid_traffic") {
          query = query.order("month", { ascending: false });
        } else if (table === "sync_runs") {
          maxRows = 50;
          query = query.order("started_at", { ascending: false });
        } else if (table === "reminders") {
          query = query.order("due_date", { ascending: true });
        }
        return query;
      };

      const { data, error } = await fetchPagedRows(buildQuery, maxRows);
      if (error) {
        if (table === "roi_snapshots") {
          // Fallback transparan ke view_daily_roi jika tabel snapshot belum dibuat
          const { data: fallbackData } = await supabase
            .from("view_daily_roi")
            .select("*")
            .order("date", { ascending: false });
          if (active && fallbackData) {
            callback(fallbackData.map(toCamelCaseRow));
            return;
          }
        } else if (table === "view_daily_roi") {
          // Fallback transparan ke roi_snapshots jika view_daily_roi gagal diakses
          const { data: fallbackSnaps } = await supabase
            .from("roi_snapshots")
            .select("*")
            .order("date", { ascending: false })
            .limit(10000);
          if (active && fallbackSnaps && fallbackSnaps.length > 0) {
            callback(dedupeRoiReports(fallbackSnaps.map(toCamelCaseRow)));
            return;
          }
        }
        if (error.code === "42P01" || error.code === "PGRST205") {
          // Relasi tabel/view belum dibuat di Supabase, fallback aman tanpa toast merah
          callback([]);
          return;
        }
        if (onError) onError(error);
        return;
      }
      if (active) {
        if (table === "roi_snapshots" && (!data || data.length === 0)) {
          // Jika tabel snapshot masih kosong (belum ada sync run), fallback ke view_daily_roi
          const { data: fallbackData } = await supabase
            .from("view_daily_roi")
            .select("*")
            .order("date", { ascending: false });
          if (fallbackData && fallbackData.length > 0) {
            callback(fallbackData.map(toCamelCaseRow));
            return;
          }
        } else if (table === "view_daily_roi" && (!data || data.length === 0)) {
          // Fallback transparan ke roi_snapshots jika view_daily_roi kosong (misal data lampau diimpor ke snapshots)
          const { data: fallbackSnaps } = await supabase
            .from("roi_snapshots")
            .select("*")
            .order("date", { ascending: false })
            .limit(10000);
          if (fallbackSnaps && fallbackSnaps.length > 0) {
            callback(dedupeRoiReports(fallbackSnaps.map(toCamelCaseRow)));
            return;
          }
        }
        let rows = (data || []).map(toCamelCaseRow);
        if (key === "adAccounts") {
          rows = rows.map(normalizeAdAccountRow);
        } else if (key === "bonusPercents") {
          rows = rows.map(normalizeBonusPercentRow);
        } else if (key === "adxCosts") {
          rows = rows.map(normalizeAdxCostRow);
        } else if (key === "invalidTraffic") {
          rows = rows.map(normalizeInvalidTrafficRow);
        } else if (key === "expenses") {
          rows = rows.map(normalizeExpenseRow);
        } else if (key === "whitelistTopup") {
          rows = rows.map(normalizeWhitelistTopupRow);
        } else if (key === "payouts") {
          rows = rows.map(normalizePayoutRow);
        } else if (key === "roiReports") {
          rows = dedupeRoiReports(rows);
        }
        callback(rows);
      }
    } catch (err) {
      if (onError) onError(err);
    }
  };

  fetchResource();
  const timer = setInterval(fetchResource, 30000); // Polling setiap 30 detik

  return () => {
    active = false;
    clearInterval(timer);
  };
}

/**
 * Langganan berkala (polling) untuk nilai tunggal / object
 */
export function subscribeValue(key, callback, onError) {
  if (
    key === "weeklyFinancials" ||
    key === "countryRoi" ||
    key === "roiReports" ||
    key === "roiSnapshots" ||
    key === "syncRuns" ||
    key === "advertiserSpend"
  ) {
    return subscribeResource(key, callback, onError);
  }

  const table = TABLE_MAP[key];
  if (!table) {
    callback({});
    return () => {};
  }

  let active = true;

  const fetchVal = async () => {
    try {
      const { data, error } = await supabase.from(table).select("*");
      if (error) {
        // Fallback aman untuk tabel yang belum ada atau kendala ringkasan background
        callback(key === "domainTargets" ? {} : {});
        return;
      }
      if (active) {
        if (key === "domainTargets") {
          const targetsMap = {};
          for (const item of data || []) {
            const row = toCamelCaseRow(item);
            if (!targetsMap[row.domainId]) targetsMap[row.domainId] = {};
            targetsMap[row.domainId][row.month] = row.targetData || {};
          }
          callback(targetsMap);
          return;
        }

        const result = {};
        for (let idx = 0; idx < (data || []).length; idx++) {
          const item = data[idx];
          const row = toCamelCaseRow(item);
          const keyId =
            row.id ||
            row.code ||
            row.name ||
            (row.date && row.siteCode ? `${row.date}_${row.siteCode}` : String(idx));
          result[keyId] = { ...row, id: keyId };
        }
        callback(result);
      }
    } catch (err) {
      callback(key === "domainTargets" ? {} : {});
    }
  };

  fetchVal();
  const timer = setInterval(fetchVal, 30000);

  return () => {
    active = false;
    clearInterval(timer);
  };
}

/**
 * Menunggu hasil impor background job
 */
export function awaitDiscoverRun(kind, startedAt, { timeoutMs = 15 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      clearInterval(poller);
      reject(new Error("Impor melebihi batas waktu (timeout)."));
    }, timeoutMs);

    const poller = setInterval(async () => {
      try {
        const { data: run } = await supabase
          .from("sync_runs")
          .select("*")
          .ilike("job_name", `%${kind}%`)
          .gte("started_at", startedAt)
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (run) {
          if (run.status === "success") {
            clearTimeout(timer);
            clearInterval(poller);
            resolve(toCamelCaseRow(run));
          } else if (run.status === "failed") {
            clearTimeout(timer);
            clearInterval(poller);
            reject(new Error(run.error_message || "Impor gagal dijalankan."));
          }
        }
      } catch {
        // Abaikan sementara saat polling
      }
    }, 5000);
  });
}

/**
 * Membuat data baris baru
 */
export async function createResource(key, values, actor = "system") {
  const table = TABLE_MAP[key];
  if (!table) throw new Error(`Tabel Supabase tidak ditemukan untuk resource: ${key}`);

  const payload = prepareResourcePayload(key, values);

  return tracked(`create:${key}`, table, nameOf(values), async () => {
    let { data, error } = await supabase.from(table).insert(payload).select().single();
    while (error && error.code === "PGRST204") {
      const match = error.message.match(/Could not find the '([^']+)' column/);
      if (match && match[1]) {
        console.warn(`[Supabase] Kolom '${match[1]}' belum ada di tabel '${table}', mencoba simpan tanpa kolom tersebut...`);
        delete payload[match[1]];
        const retry = await supabase.from(table).insert(payload).select().single();
        data = retry.data;
        error = retry.error;
      } else {
        break;
      }
    }
    if (error) throw error;
    await syncToMetaAccountsIfNeeded(key, payload, values);
    return toCamelCaseRow(data);
  });
}

/**
 * Membuat data baris baru pada ID tertentu
 */
export async function createResourceAt(key, id, values, actor = "system") {
  const table = TABLE_MAP[key];
  if (!table) throw new Error(`Tabel Supabase tidak ditemukan untuk resource: ${key}`);

  const payload = prepareResourcePayload(key, values);
  payload.id = id;

  return tracked(`create:${key}`, `${table}/${id}`, nameOf(values), async () => {
    let { data, error } = await supabase.from(table).upsert(payload).select().single();
    while (error && error.code === "PGRST204") {
      const match = error.message.match(/Could not find the '([^']+)' column/);
      if (match && match[1]) {
        console.warn(`[Supabase] Kolom '${match[1]}' belum ada di tabel '${table}', mencoba simpan tanpa kolom tersebut...`);
        delete payload[match[1]];
        const retry = await supabase.from(table).upsert(payload).select().single();
        data = retry.data;
        error = retry.error;
      } else {
        break;
      }
    }
    if (error) throw error;
    await syncToMetaAccountsIfNeeded(key, payload, values);
    return toCamelCaseRow(data);
  });
}

/**
 * Membuat banyak baris sekaligus (batch insert)
 */
export async function createManyResources(key, rows, actor = "system") {
  const table = TABLE_MAP[key];
  if (!table) throw new Error(`Tabel Supabase tidak ditemukan untuk resource: ${key}`);

  const payloads = rows.map((r) => prepareResourcePayload(key, r));

  return tracked(`import:${key}`, table, { baris: rows.length }, async () => {
    const { error } = await supabase.from(table).insert(payloads);
    if (error) throw error;
  });
}

/**
 * Memperbarui baris data berdasarkan ID
 */
export async function updateResource(key, id, values, actor = "system") {
  const table = TABLE_MAP[key];
  if (!table) throw new Error(`Tabel Supabase tidak ditemukan untuk resource: ${key}`);

  const payload = prepareResourcePayload(key, values);

  return tracked(`update:${key}`, `${table}/${id}`, changedFields(values), async () => {
    let { error } = await supabase.from(table).update(payload).eq("id", id);
    while (error && error.code === "PGRST204") {
      const match = error.message.match(/Could not find the '([^']+)' column/);
      if (match && match[1]) {
        console.warn(`[Supabase] Kolom '${match[1]}' belum ada di tabel '${table}', mencoba update tanpa kolom tersebut...`);
        delete payload[match[1]];
        const retry = await supabase.from(table).update(payload).eq("id", id);
        error = retry.error;
      } else {
        break;
      }
    }
    if (error) throw error;
    await syncToMetaAccountsIfNeeded(key, payload, values);
  });
}

export async function updateResourceFields(key, id, values) {
  return updateResource(key, id, values);
}

export async function updateSettings(key, values, actor = "system") {
  // Pengaturan umum
  return values;
}

/**
 * Menghapus atau soft-delete baris data
 */
export async function deleteResource(key, id, actor = "system") {
  const table = TABLE_MAP[key];
  if (!table) throw new Error(`Tabel Supabase tidak ditemukan untuk resource: ${key}`);

  return tracked(`archive:${key}`, `${table}/${id}`, null, async () => {
    let accountIdToDelete = null;
    if (key === "adAccounts") {
      try {
        const { data: existing } = await supabase
          .from(table)
          .select("account_id, act_id")
          .eq("id", id)
          .maybeSingle();
        accountIdToDelete = existing?.account_id || existing?.act_id;
      } catch {
        // Lanjutkan penghapusan utama
      }
    }

    const { error } = await supabase.from(table).delete().eq("id", id);
    if (error) throw error;

    if (accountIdToDelete) {
      try {
        await supabase.from("meta_accounts").delete().eq("account_id", accountIdToDelete);
      } catch {
        // Abaikan error cleanup meta_accounts
      }
    }
  });
}

/**
 * Menyimpan topik notifikasi pengguna ke profil Supabase
 */
export function writeNotificationTopics(userId, topics) {
  return tracked(
    "update:notificationTopics",
    `profiles/${userId}/notification_topics`,
    {
      topik:
        Object.keys(topics || {})
          .filter((k) => topics[k] === true)
          .join(", ") || "(kosong)",
    },
    async () => {
      const { error } = await supabase
        .from("profiles")
        .update({ notification_topics: topics })
        .eq("id", userId);
      if (error) throw error;
    },
  );
}

/**
 * Menyimpan Telegram Chat ID ke profil Supabase
 */
export function writeTelegramChatId(userId, chatId) {
  const val = String(chatId || "").trim() || null;
  return tracked(
    "update:telegramChatId",
    `profiles/${userId}/telegram_chat_id`,
    { chatId: val || "(dikosongkan)" },
    async () => {
      const { error } = await supabase
        .from("profiles")
        .update({ telegram_chat_id: val })
        .eq("id", userId);
      if (error) throw error;
    },
  );
}

/**
 * Menyimpan target domain per bulan
 */
export function writeTarget(domainId, month, record) {
  return tracked(
    record === null ? "archive:target" : "update:target",
    `targets/${domainId}/${month}`,
    { jenis: record === null ? "(dikosongkan)" : Object.keys(record).join(", ") },
    async () => {
      const id = `${domainId}_${month}`;
      if (record === null || Object.keys(record).length === 0) {
        await supabase.from("domain_targets").delete().eq("id", id);
        return null;
      }
      const { error } = await supabase.from("domain_targets").upsert({
        id,
        domain_id: domainId,
        month,
        target_data: record,
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      return record;
    },
  );
}

// Stubs untuk perintah yang dinonaktifkan / diselaraskan dengan aturan keamanan
export function writeCampaignCommand(userId, campaignId, command) {
  return Promise.resolve();
}

export function writeGateCommand(campaignId, command) {
  return Promise.resolve();
}

export function requestGateRefresh(at = new Date().toISOString()) {
  return Promise.resolve();
}

function nameOf(values) {
  const name = values?.name || values?.email || values?.domainUrl || values?.domain_url || "";
  return name ? { nama: name } : null;
}

function changedFields(values) {
  const keys = Object.keys(values || {});
  return keys.length ? { field: keys.join(", ") } : null;
}
