import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { fetchCampaignSpendByCountry } from "./meta-client.js";
import { fetchGamCountryRevenue, getGoogleServiceAccountToken } from "./gam-client.js";

/**
 * Job Sinkronisasi ROI per Negara (Country ROI) ke Supabase TigerROI
 * Menggabungkan biaya iklan Meta Ads per negara dengan pendapatan Google Ad Manager per negara.
 * Mendukung rentang multi-hari (semua hari sesuai campaign).
 * Hasilnya ditulis ke tabel `public.country_roi`.
 */

function loadEnv() {
  const envCandidates = [resolve(".env"), resolve("server/.env"), resolve("jobs/.env")];
  for (const envPath of envCandidates) {
    if (existsSync(envPath)) {
      const lines = readFileSync(envPath, "utf-8").split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx > 0) {
          const k = trimmed.slice(0, eqIdx).trim();
          const v = trimmed
            .slice(eqIdx + 1)
            .trim()
            .replace(/^["']|["']$/g, "");
          if (!process.env[k]) process.env[k] = v;
        }
      }
    }
  }
  if (!process.env.SUPABASE_URL && process.env.VITE_SUPABASE_URL) {
    process.env.SUPABASE_URL = process.env.VITE_SUPABASE_URL;
  }
}

loadEnv();

const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const GLOBAL_META_TOKEN = process.env.META_ACCESS_TOKEN || "";
const AD_TAX_RATE = Number(process.env.AD_TAX_RATE || 0.05); // 5% Pajak Iklan

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("❌ SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib diisi.");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function getJakartaDate(daysAgo = 0) {
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(d);
}

// Kurs mata uang GAM resmi TigerROI
const GAM_FX_RATES = {
  "23380486168": 190.87, // Tacobell (INR)
  "23344333667": 18155.28, // Trayedit (USD)
  "23367555867": 18155.28, // TikTok Mod (USD)
  "23340206616": 18155.28, // IHOP (USD)
};

// Pencocokan baris GAM (siteName / URL / adUnitName) ke subdomain & site_code
function mapGamRowToSite(row, defaultSiteCode, subdomainsList, sitesList, isShared = false, networkDomain = "") {
  const host = String(row.siteName || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  const unit = String(row.adUnitName || "").toLowerCase();

  const netDomainClean = (networkDomain || "").toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

  // Saring daftar subdomain agar HANYA mencakup subdomain milik network domain ini
  const scopedSubs = (subdomainsList || []).filter((sub) => {
    if (!sub.name) return false;
    if (!netDomainClean) return true;
    const subClean = sub.name.toLowerCase().trim().replace(/^https?:\/\//, "");
    const parentClean = (sub.parent_domain || "").toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    return (
      parentClean === netDomainClean ||
      subClean.endsWith(`.${netDomainClean}`) ||
      subClean === netDomainClean ||
      subClean.startsWith(`${netDomainClean}/`) ||
      sub.site_code === defaultSiteCode
    );
  });

  const extractSubSlug = (name) => {
    const clean = String(name || "").toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
    if (clean.includes("/")) {
      return clean.split("/").filter(Boolean).pop() || "";
    }
    return clean.split(".")[0] || "";
  };

  // 1. Prioritas 1: Cocokkan host URL langsung ke 17 subdomain resmi
  if (host) {
    for (const sub of scopedSubs) {
      if (!sub.name) continue;
      const subName = sub.name.toLowerCase();
      if (
        host === subName ||
        host.startsWith(subName + ".") ||
        host.endsWith("." + subName) ||
        host.includes("." + subName + ".") ||
        (sub.parent_domain && host === subName + "." + sub.parent_domain.toLowerCase())
      ) {
        return {
          siteCode: sub.site_code || defaultSiteCode,
          subdomainName: sub.name,
          matched: true,
        };
      }
    }
  }

  // 1b. Khusus Domain Tunggal Berbasis Path / URL Slug (misal: velocitytv.com.pk/news/, /finance/, /crm/):
  for (const sub of scopedSubs) {
    if (!sub.name) continue;
    const slug = extractSubSlug(sub.name);
    if (slug && (unit.includes(`/${slug}/`) || unit.includes(`/${slug}`) || host.includes(`/${slug}`))) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }
  }

  // 1c. Khusus Shared Domain FoodsFact (foodsfact.org):
  const FOODSFACT_SHARED_ALIASES = [
    { key: "dwdm", siteCode: "DWDM", subName: "eat.foodsfact.org" },
    { key: "8f9fdwdm", siteCode: "DWDM", subName: "eat.foodsfact.org" },
    { key: "wdm", siteCode: "DWDM", subName: "eat.foodsfact.org" },
    { key: "eat", siteCode: "DWDM", subName: "eat.foodsfact.org" },

    { key: "wmyn", siteCode: "WMYN", subName: "property.foodsfact.org" },
    { key: "6sp9wmyn", siteCode: "WMYN", subName: "property.foodsfact.org" },
    { key: "property", siteCode: "WMYN", subName: "property.foodsfact.org" },

    { key: "tx5x", siteCode: "TX5X", subName: "finance.foodsfact.org" },
    { key: "3brstx5x", siteCode: "TX5X", subName: "finance.foodsfact.org" },
    { key: "finance", siteCode: "TX5X", subName: "finance.foodsfact.org" },

    { key: "4svn", siteCode: "4SVN", subName: "insurance.foodsfact.org" },
    { key: "s6c34svn", siteCode: "4SVN", subName: "insurance.foodsfact.org" },
    { key: "insurance", siteCode: "4SVN", subName: "insurance.foodsfact.org" },

    { key: "tg1d", siteCode: "TG1D", subName: "guides.foodsfact.org" },
    { key: "clhntg1d", siteCode: "TG1D", subName: "guides.foodsfact.org" },
    { key: "guides", siteCode: "TG1D", subName: "guides.foodsfact.org" },
  ];

  if (isShared || host.includes("foodsfact") || unit.includes("foodsfact")) {
    for (const a of FOODSFACT_SHARED_ALIASES) {
      if (unit.includes(a.key) || host.includes(a.key)) {
        return {
          siteCode: a.siteCode,
          subdomainName: a.subName,
          matched: true,
        };
      }
    }
  }

  // 2. Prioritas 2: Cocokkan nama unit iklan ke subdomain
  for (const sub of scopedSubs) {
    if (!sub.name) continue;
    const subName = sub.name.toLowerCase();
    const slug = extractSubSlug(sub.name);
    const sCode = (sub.site_code || "").toLowerCase();
    const cCodes = String(sub.campaign_codes || "")
      .split(/[^a-zA-Z0-9]+/)
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);

    const regex = new RegExp("(^|[^a-z0-9])(" + subName + "|" + slug + ")([^a-z0-9]|$)", "i");
    if (regex.test(unit)) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }

    if (sCode && (unit.includes(sCode) || unit === sCode)) {
      return {
        siteCode: sub.site_code,
        subdomainName: sub.name,
        matched: true,
      };
    }

    for (const code of cCodes) {
      if (unit.includes(code) || unit === code) {
        return {
          siteCode: sub.site_code,
          subdomainName: sub.name,
          matched: true,
        };
      }
    }

    // Variasi penamaan unit iklan singkat di GAM:
    if (slug === "news" && (/^new[0-9_]/.test(unit) || unit.startsWith("newanchor") || unit.startsWith("new_") || unit.startsWith("news"))) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }
    if (slug === "insurance" && (/^ins[0-9_]/.test(unit) || unit.startsWith("insanchor") || unit.startsWith("ins_") || unit.startsWith("insurance"))) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }
    if (slug === "finance" && (/^fin[0-9_]/.test(unit) || unit.startsWith("financhor") || unit.startsWith("fin_") || unit.startsWith("finance"))) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }
    if (slug === "dollar" && (/^dol[0-9_]/.test(unit) || unit.startsWith("dolanchor") || unit.startsWith("dol_") || unit.startsWith("dollar"))) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }
    if (slug === "crm" && (/^crm[0-9_]/.test(unit) || unit.startsWith("crmanchor") || unit.startsWith("crm_") || unit.startsWith("crm"))) {
      return {
        siteCode: sub.site_code || defaultSiteCode,
        subdomainName: sub.name,
        matched: true,
      };
    }
  }

  // 3. Prioritas 3: Cocokkan nama unit iklan ke sites
  for (const s of sitesList || []) {
    if (!s.site_code) continue;
    if (unit.includes(s.site_code.toLowerCase())) {
      const matchingSubs = (subdomainsList || []).filter((sub) => sub.site_code === s.site_code);
      const suffix = s.site_code.split("-").pop();
      const defaultSub = matchingSubs.find((sub) => sub.name === suffix) || matchingSubs[0];
      return {
        siteCode: s.site_code,
        subdomainName: defaultSub ? defaultSub.name : s.site_code,
        matched: true,
      };
    }
  }

  // Khusus shared domain (seperti foodsfact.org): jika tidak cocok dengan 5 subdomain TigerROI, jangan fallback!
  if (isShared) {
    return {
      siteCode: "unmapped",
      subdomainName: "unmapped",
      matched: false,
    };
  }

  // 4. Fallback ke default site code network tersebut (hanya untuk non-shared)
  const matchingSubs = (subdomainsList || []).filter((sub) => sub.site_code === defaultSiteCode);
  const suffix = (defaultSiteCode || "").split("-").pop();
  const defaultSub = matchingSubs.find((sub) => sub.name === suffix) || matchingSubs[0];

  return {
    siteCode: defaultSiteCode || "unmapped",
    subdomainName: defaultSub ? defaultSub.name : defaultSiteCode || "unmapped",
    matched: true,
  };
}

// Daftar Network GAM resmi armada TigerROI
const GAM_NETWORKS = [
  { domain: "trayedit.com", networkCode: "23344333667", defaultSiteCode: "tray-decor" },
  { domain: "tiktokmodapk.net", networkCode: "23367555867", defaultSiteCode: "tiktok-mod" },
  { domain: "tacobellmenuu.us", networkCode: "23380486168", defaultSiteCode: "taco-fries" },
  { domain: "ihopmenuwithprices.us", networkCode: "23340206616", defaultSiteCode: "ihop-menu" },
  { domain: "cmhhealths.com", networkCode: "23350466753", defaultSiteCode: "cmhhealths" },
  { domain: "uniqueinfo24.com", networkCode: "23342288590", defaultSiteCode: "uniqueinfo24" },
  { domain: "ziperto.org", networkCode: "23355757170", defaultSiteCode: "ziperto" },
  { domain: "velocitytv.com.pk", networkCode: "23360577147", defaultSiteCode: "velocitytv", isShared: true },
  { domain: "foodsfact.org", networkCode: "21869641910", defaultSiteCode: "foodsfact", isShared: true },
  { domain: "bappam-tv.com.in", networkCode: "23401638485", defaultSiteCode: "bappam-tv" },
  { domain: "terabox-modapk.com", networkCode: "23372267559", defaultSiteCode: "terabox-modapk" },
];

function matchSubDomain(campaignName, subdomains, defaultSubDomain = "") {
  const nameLower = String(campaignName || "").toLowerCase();
  const firstWord = (nameLower.split(/[\s_-]+/)[0] || "").toLowerCase();

  // Prioritas 1: Cocokkan kode campaign dari subdomains.campaign_codes
  if (firstWord) {
    for (const sub of subdomains) {
      if (!sub.campaign_codes) continue;
      const codes = String(sub.campaign_codes)
        .split(/[^A-Za-z0-9]+/)
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      if (codes.includes(firstWord)) {
        return sub.name;
      }
    }
  }

  // Prioritas 2: Cocokkan FQDN lengkap
  for (const sub of subdomains) {
    if (!sub.name) continue;
    const subName = sub.name.toLowerCase();
    if (nameLower.includes(subName)) {
      return sub.name;
    }
  }

  // Prioritas 3: Cocokkan slug dengan pembatas kata, prioritaskan jika nama campaign mengandung parent domain
  for (const sub of subdomains) {
    if (!sub.name) continue;
    const subName = sub.name.toLowerCase();
    const slug = subName.split(".")[0];
    const parent = String(sub.parent_domain || "").toLowerCase().split(".")[0];
    const regex = new RegExp(`(^|[^a-z0-9])(${slug})([^a-z0-9]|$)`, "i");
    if (regex.test(nameLower)) {
      if (parent && nameLower.includes(parent)) {
        return sub.name;
      }
    }
  }

  // Fallback: Cocokkan slug dengan pembatas kata
  for (const sub of subdomains) {
    if (!sub.name) continue;
    const subName = sub.name.toLowerCase();
    const slug = subName.split(".")[0];
    const regex = new RegExp(`(^|[^a-z0-9])(${slug})([^a-z0-9]|$)`, "i");
    if (regex.test(nameLower)) {
      return sub.name;
    }
  }

  return defaultSubDomain || "unmapped";
}

let regionNames = null;
try {
  regionNames = new Intl.DisplayNames(["en"], { type: "region" });
} catch {
  regionNames = null;
}

function resolveCountryName(codeOrName) {
  const str = String(codeOrName || "").trim();
  if (!str || str === "UNKNOWN") return str || "-";
  if (str.length === 2 && /^[A-Za-z]{2}$/.test(str)) {
    const code = str.toUpperCase();
    if (regionNames) {
      try {
        const name = regionNames.of(code);
        if (name && name !== code) return name;
      } catch {
        // Abaikan jika tidak terdaftar
      }
    }
  }
  return str;
}

// Menyamakan nama subdomain antara GAM (domain utuh: keto.ihopmenuwithprices.us) dan Meta (slug: keto)
// Keduanya akan selalu dinormalkan menjadi FQDN resmi yang sama persis (misal: keto.ihopmenuwithprices.us)
function resolveCanonicalSubDomain(rawName, subdomains, defaultParentOrSite = "") {
  const clean = String(rawName || "").trim().toLowerCase().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  if (!clean || clean === "unmapped") return clean;

  const cleanParts = clean.split(".");
  const slug = cleanParts[0];
  const hasDomain = cleanParts.length > 1;
  const cleanDomain = hasDomain ? cleanParts.slice(1).join(".") : "";

  // 1. Pass 1: Exact match dengan nama subdomain lengkap
  for (const s of subdomains) {
    const sName = String(s.name || "").trim().toLowerCase();
    if (clean === sName) return sName;
  }

  // 2. Pass 2: Jika clean membawa nama domain induk (FQDN), cocokkan slug DAN parent domain
  if (hasDomain) {
    for (const s of subdomains) {
      const sName = String(s.name || "").trim().toLowerCase();
      const sSlug = sName.split(".")[0];
      const parent = String(s.parent_domain || "").trim().toLowerCase();

      if (slug === sSlug) {
        if (parent && (cleanDomain.includes(parent) || parent.includes(cleanDomain))) {
          return sName.includes(".") ? sName : (parent ? `${sSlug}.${parent}` : sName);
        }
        if (sName.includes(".") && sName.endsWith(cleanDomain)) {
          return sName;
        }
      }
    }
    // Jika tidak ditemukan di subdomains tapi sudah FQDN, pertahankan FQDN-nya
    return clean;
  }

  // 3. Pass 3: Slug pendek (misal 'insurance')
  // Bila ada hint defaultParentOrSite (misal dari network GAM / campaign Meta), prioritaskan yang cocok dengan hint
  const hint = String(defaultParentOrSite || "").trim().toLowerCase();
  if (hint) {
    for (const s of subdomains) {
      const sName = String(s.name || "").trim().toLowerCase();
      const sSlug = sName.split(".")[0];
      const parent = String(s.parent_domain || "").trim().toLowerCase();
      const siteCode = String(s.site_code || "").trim().toLowerCase();

      if (slug === sSlug) {
        if (hint.includes(parent) || (parent && parent.includes(hint)) || hint === siteCode || siteCode.includes(hint)) {
          return sName.includes(".") ? sName : (parent ? `${sSlug}.${parent}` : sName);
        }
      }
    }
  }

  // 4. Pass 4: Fallback slug match pertama
  for (const s of subdomains) {
    const sName = String(s.name || "").trim().toLowerCase();
    const sSlug = sName.split(".")[0];
    const parent = String(s.parent_domain || "").trim().toLowerCase();

    if (slug === sSlug) {
      return sName.includes(".") ? sName : (parent ? `${sSlug}.${parent}` : sName);
    }
  }

  return clean;
}

export async function runSyncCountryRoi(startDate = null, endDate = null) {
  let start = startDate;
  let end = endDate;

  const dateToday = getJakartaDate(0);
  const currentMonthStart = dateToday.slice(0, 7) + "-01";

  // Jika tidak ada argumen, default sync rutin selalu mencakup awal bulan berjalan agar data harian tidak terpotong
  if (!start) {
    let calculatedStart = process.env.DAYS_BACK && Number(process.env.DAYS_BACK) > 0
      ? getJakartaDate(Number(process.env.DAYS_BACK))
      : currentMonthStart;
    if (!process.env.ALLOW_PAST_MONTHS && calculatedStart < currentMonthStart) {
      calculatedStart = currentMonthStart;
    }
    start = calculatedStart;
    end = dateToday;
  } else if (!end) {
    end = start;
  }

  const startedAt = new Date().toISOString();
  console.log(`===============================================================`);
  console.log(`   TIGERROI - SINKRONISASI ROI PER NEGARA (MULTI-HARI)`);
  console.log(`===============================================================`);
  console.log(`Rentang Tanggal : ${start} s/d ${end}`);
  console.log(`Waktu Mulai     : ${startedAt}`);
  console.log(`---------------------------------------------------------------`);

  let runId = null;

  try {
    // 1. Keep-alive Supabase
    await supabase.from("sync_runs").select("*", { count: "exact", head: true });

    const { data: runRecord } = await supabase
      .from("sync_runs")
      .insert({
        job_name: "sync-country-roi",
        status: "running",
        started_at: startedAt,
      })
      .select("id")
      .single();

    if (runRecord) runId = runRecord.id;

    // 2. Ambil master subdomain beserta parent_domain untuk pembentukan FQDN
    const { data: subdomainsData } = await supabase
      .from("subdomains")
      .select("id, name, site_code, pic, parent_domain, campaign_codes");
    const subdomains = subdomainsData || [];

    const { data: sitesData } = await supabase
      .from("sites")
      .select("id, name, site_code, domain");
    const sites = sitesData || [];

    // Map: date__subDomain__countryCode -> { date, subDomain, countryCode, spend, impressions, clicks }
    const spendMap = new Map();

    // 3. Tarik spend dari Meta Ads
    const { data: metaAccounts } = await supabase
      .from("meta_accounts")
      .select("id, account_id, access_token, is_active")
      .eq("is_active", true);

    const accounts = metaAccounts || [];
    if (accounts.length === 0) {
      try {
        const { data: adAccList } = await supabase
          .from("ad_accounts")
          .select("id, account_id, act_id, status, sync_disabled")
          .or("status.eq.ACTIVE,sync_disabled.eq.false");
        if (adAccList && adAccList.length > 0) {
          console.log(`ℹ️ Menemukan ${adAccList.length} akun aktif dari ad_accounts.`);
          for (const a of adAccList) {
            const actId = a.account_id || a.act_id;
            if (actId) {
              accounts.push({
                id: a.id,
                account_id: actId,
                access_token: null,
                is_active: true,
              });
            }
          }
        }
      } catch (err) {
        console.warn(`Gagal memeriksa ad_accounts: ${err.message}`);
      }
    }

    if (accounts.length === 0 && process.env.META_ACCOUNT_ID && GLOBAL_META_TOKEN) {
      accounts.push({
        id: "env-account",
        account_id: process.env.META_ACCOUNT_ID,
        access_token: null,
      });
    }

    console.log(`Ditemukan ${accounts.length} akun Meta Ads untuk di-scan.`);
    for (const acc of accounts) {
      const token = acc.access_token || GLOBAL_META_TOKEN;
      if (!token) {
        console.log(`ℹ️ Akun ${acc.account_id} belum memiliki token Meta.`);
        continue;
      }

      try {
        console.log(`Menarik data Meta Ads [${start} s/d ${end}] untuk akun ${acc.account_id}...`);
        const countryRows = await fetchCampaignSpendByCountry(acc.account_id, token, {
          since: start,
          until: end,
        });

        for (const r of countryRows) {
          const rowDate = r.date || start;
          const matchedSub = matchSubDomain(r.campaignName, subdomains);
          const subDomain = resolveCanonicalSubDomain(
            matchedSub,
            subdomains,
            r.campaignName,
          );
          const cCode = r.countryCode || "UNKNOWN";
          const key = `${rowDate}__${subDomain}__${cCode}`;

          const existing = spendMap.get(key) || {
            date: rowDate,
            subDomain,
            countryCode: cCode,
            spend: 0,
            impressions: 0,
            clicks: 0,
          };

          existing.spend += r.spend;
          existing.impressions += r.impressions;
          existing.clicks += r.clicks;
          spendMap.set(key, existing);
        }
        console.log(`  -> Berhasil menarik ${countryRows.length} baris breakdown negara dari Meta.`);
      } catch (err) {
        console.warn(`⚠️ Gagal menarik breakdown negara Meta untuk akun ${acc.account_id}: ${err.message}`);
      }
    }

    // 4. Tarik revenue dari Google Ad Manager
    const earnMap = new Map(); // key: date__subDomain__countryCode -> { date, subDomain, countryCode, countryName, earning, impressions, clicks }

    let clientEmail = process.env.GAM_CLIENT_EMAIL;
    let privateKey = process.env.GAM_PRIVATE_KEY;
    if ((!clientEmail || !privateKey) && process.env.GAM_SERVICE_ACCOUNT_JSON) {
      try {
        const sa = JSON.parse(process.env.GAM_SERVICE_ACCOUNT_JSON);
        clientEmail = sa.client_email;
        privateKey = sa.private_key;
      } catch {
        // Abaikan jika format bukan JSON valid
      }
    }
    if ((!clientEmail || !privateKey) && existsSync(resolve("./service-account.json"))) {
      try {
        const sa = JSON.parse(readFileSync(resolve("./service-account.json"), "utf-8"));
        clientEmail = sa.client_email;
        privateKey = sa.private_key;
      } catch {
        // Abaikan jika parsing gagal
      }
    }

    if (clientEmail && privateKey) {
      try {
        const gamToken = await getGoogleServiceAccountToken({ clientEmail, privateKey });
        // Gabungkan seluruh network GAM dari database gam_accounts dan domains jika ada
        const [{ data: dbGamAccounts }, { data: dbDomains }] = await Promise.all([
          supabase.from("gam_accounts").select("name, network_code"),
          supabase.from("domains").select("domain_url, network_code").not("network_code", "is", null),
        ]);
        const networksToSync = [...GAM_NETWORKS];
        if (Array.isArray(dbGamAccounts)) {
          for (const dga of dbGamAccounts) {
            const netCode = String(dga.network_code || "").trim();
            if (netCode && !networksToSync.some((n) => n.networkCode === netCode)) {
              networksToSync.push({
                domain: dga.name,
                networkCode: netCode,
                defaultSiteCode: (dga.name || "").split(".")[0],
              });
            }
          }
        }
        if (Array.isArray(dbDomains)) {
          for (const dom of dbDomains) {
            const netCode = String(dom.network_code || "").trim();
            if (netCode && !networksToSync.some((n) => n.networkCode === netCode)) {
              networksToSync.push({
                domain: dom.domain_url,
                networkCode: netCode,
                defaultSiteCode: (dom.domain_url || "").split(".")[0],
              });
            }
          }
        }

        for (const net of networksToSync) {
          try {
            console.log(`Menarik breakdown negara GAM [${start} s/d ${end}] untuk network ${net.domain}...`);
            const gamRows = await fetchGamCountryRevenue(net.networkCode, gamToken, {
              startDate: start,
              endDate: end,
            });

            // Pendapatan GAM ditarik langsung dalam mata uang IDR murni resmi (tidak dikalikan kurs ganda)
            for (const gr of gamRows) {
              const rowDate = gr.date || start;
              const mapped = mapGamRowToSite(
                { siteName: gr.siteName, adUnitName: gr.adUnitName },
                net.defaultSiteCode,
                subdomains,
                sites,
                net.isShared,
                net.domain,
              );

              // Jika shared domain dan bukan salah satu 5 subdomain resmi TigerROI, abaikan baris ini!
              if (net.isShared && !mapped.matched) {
                continue;
              }

              const subDomain = resolveCanonicalSubDomain(
                mapped.subdomainName || gr.siteName || net.domain,
                subdomains,
                net.domain || net.defaultSiteCode,
              );
              const cCode = gr.countryCode || "UNKNOWN";
              const key = `${rowDate}__${subDomain}__${cCode}`;

              const existing = earnMap.get(key) || {
                date: rowDate,
                subDomain,
                countryCode: cCode,
                countryName: gr.countryName || cCode,
                earning: 0,
                impressions: 0,
                clicks: 0,
              };

              existing.earning += gr.totalRevenue;
              existing.impressions += gr.impressions;
              existing.clicks += gr.clicks;
              earnMap.set(key, existing);
            }
            console.log(`  -> Berhasil menarik ${gamRows.length} baris breakdown negara dari ${net.domain}.`);
          } catch (netErr) {
            console.warn(`⚠️ Gagal menarik GAM country report untuk ${net.domain}: ${netErr.message}`);
          }
        }
      } catch (authErr) {
        console.warn(`⚠️ Gagal autentikasi Service Account GAM: ${authErr.message}`);
      }
    } else {
      console.log("ℹ️ Kredensial Service Account GAM belum ditemukan di environment. Bagian GAM dilewati.");
    }

    // 4b. Ambil total pendapatan harian GAM dari daily_stats sebagai basis proporsional
    // jika laporan per negara dari GAM untuk hari berjalan belum turun
    const gamSubdomainRevMap = new Map();
    try {
      const { data: dailyStatsGam } = await supabase
        .from("daily_stats")
        .select("date, subdomain, site_code, revenue")
        .in("source", ["gam", "adsense"])
        .gte("date", start)
        .lte("date", end);

      for (const ds of dailyStatsGam || []) {
        const d = String(ds.date || "").slice(0, 10);
        const sub = resolveCanonicalSubDomain(ds.subdomain || ds.site_code, subdomains, ds.site_code);
        const rev = Number(ds.revenue || 0);
        if (sub && rev > 0) {
          const k = `${d}__${sub}`;
          gamSubdomainRevMap.set(k, (gamSubdomainRevMap.get(k) || 0) + rev);
        }
      }
    } catch (dsErr) {
      console.warn(`⚠️ Gagal memuat revenue GAM dari daily_stats: ${dsErr.message}`);
    }

    // 4c. Ambil total pengeluaran harian Meta dari daily_stats sebagai basis proporsional
    // jika laporan per negara dari Meta belum turun atau akun Meta ditarik tanpa token negara
    const metaSubdomainSpendMap = new Map();
    try {
      const { data: dailyStatsMeta } = await supabase
        .from("daily_stats")
        .select("date, subdomain, site_code, spend")
        .eq("source", "meta")
        .gte("date", start)
        .lte("date", end);

      for (const ds of dailyStatsMeta || []) {
        const d = String(ds.date || "").slice(0, 10);
        const sub = resolveCanonicalSubDomain(ds.subdomain || ds.site_code, subdomains, ds.site_code);
        const sp = Number(ds.spend || 0);
        if (sub && sp > 0) {
          const k = `${d}__${sub}`;
          metaSubdomainSpendMap.set(k, (metaSubdomainSpendMap.get(k) || 0) + sp);
        }
      }
    } catch (dsErr) {
      console.warn(`⚠️ Gagal memuat spend Meta dari daily_stats: ${dsErr.message}`);
    }

    // Hitung total klik dan spend per kelompok (tanggal + subdomain) dari spendMap
    const subTotalsMap = new Map();
    for (const [, s] of spendMap.entries()) {
      const gKey = `${s.date}__${s.subDomain}`;
      const cur = subTotalsMap.get(gKey) || { spend: 0, clicks: 0, impressions: 0 };
      cur.spend += Number(s.spend || 0);
      cur.clicks += Number(s.clicks || 0);
      cur.impressions += Number(s.impressions || 0);
      subTotalsMap.set(gKey, cur);
    }

    // Hitung total klik, impresi, dan earning per kelompok (tanggal + subdomain) dari earnMap
    const earnTotalsMap = new Map();
    for (const [, e] of earnMap.entries()) {
      const gKey = `${e.date}__${e.subDomain}`;
      const cur = earnTotalsMap.get(gKey) || { earning: 0, clicks: 0, impressions: 0 };
      cur.earning += Number(e.earning || 0);
      cur.clicks += Number(e.clicks || 0);
      cur.impressions += Number(e.impressions || 0);
      earnTotalsMap.set(gKey, cur);
    }

    // 5. Gabungkan spend dan earning untuk semua hari
    const allKeys = new Set([...spendMap.keys(), ...earnMap.keys()]);
    console.log(`\nMenggabungkan data: total ${allKeys.size} kombinasi (tanggal x subdomain x negara).`);

    const recordsToUpsert = [];
    for (const key of allKeys) {
      const spendItem = spendMap.get(key) || {};
      const earnItem = earnMap.get(key) || {};

      const rowDate = spendItem.date || earnItem.date || start;
      const subDomain = spendItem.subDomain || earnItem.subDomain || "unknown";
      const countryCode = spendItem.countryCode || earnItem.countryCode || "UNKNOWN";
      const countryName = resolveCountryName(earnItem.countryName || countryCode);

      let spend = Number(spendItem.spend || 0);
      const impressions = Number(earnItem.impressions || spendItem.impressions || 0);
      const clicks = Number(earnItem.clicks || spendItem.clicks || 0);
      let earning = Number(earnItem.earning || 0);

      const gKey = `${rowDate}__${subDomain}`;
      const gamSubRev = gamSubdomainRevMap.get(gKey) || 0;
      const metaSubSpend = metaSubdomainSpendMap.get(gKey) || 0;
      const subTotals = subTotalsMap.get(gKey) || { spend: 0, clicks: 0, impressions: 0 };
      const earnTotals = earnTotalsMap.get(gKey) || { earning: 0, clicks: 0, impressions: 0 };

      // Bila spend breakdown negara dari Meta belum terisi, distribusikan spend Meta subdomain secara proporsional
      if (spend <= 0.01 && metaSubSpend > 0) {
        const share =
          earnTotals.clicks > 0
            ? clicks / earnTotals.clicks
            : earnTotals.impressions > 0
              ? impressions / earnTotals.impressions
              : earnTotals.earning > 0
                ? earning / earnTotals.earning
                : 0;
        spend = Math.round(share * metaSubSpend * 100) / 100;
      }

      // Bila earning breakdown negara dari GAM belum terisi, distribusikan revenue GAM subdomain secara proporsional
      if (earning <= 0.01 && gamSubRev > 0) {
        const share =
          subTotals.clicks > 0
            ? clicks / subTotals.clicks
            : subTotals.impressions > 0
              ? impressions / subTotals.impressions
              : subTotals.spend > 0
                ? spend / subTotals.spend
                : 0;
        earning = Math.round(share * gamSubRev * 100) / 100;
      }

      const adTax = spend * AD_TAX_RATE;
      const totalSpending = spend + adTax;
      const profit = earning - totalSpending;

      let roi = 0;
      // Jika hari berjalan dan belum ada laporan pendapatan sama sekali dari GAM, jangan anggap minus 100%
      const isPendingEarning = rowDate === dateToday && earning <= 0.01 && gamSubRev <= 0.01;
      if (isPendingEarning) {
        roi = 0;
      } else if (totalSpending >= 100) {
        roi = ((earning - totalSpending) / totalSpending) * 100;
      } else if (totalSpending > 0) {
        roi = Math.min(((earning - totalSpending) / totalSpending) * 100, 999999.99);
      } else if (earning > 0) {
        roi = 999999.99;
      }
      roi = Math.min(Math.max(roi, -100), 999999.99);

      let cpc = 0;
      if (clicks > 0) {
        const rawCpc = spend > 0 ? spend / clicks : earning / clicks;
        cpc = Math.min(rawCpc, 999999.99);
      }

      recordsToUpsert.push({
        date: rowDate,
        sub_domain: subDomain,
        country_code: countryCode,
        country_name: countryName,
        spend: Math.round(spend * 100) / 100,
        impressions,
        clicks,
        cpc: Math.round(cpc * 100) / 100,
        earning: Math.round(earning * 100) / 100,
        profit: Math.round(profit * 100) / 100,
        roi: Math.round(roi * 100) / 100,
      });
    }

    if (recordsToUpsert.length > 0) {
      console.log(`Menyimpan ${recordsToUpsert.length} baris ke tabel Supabase 'country_roi'...`);
      // Upsert dalam batch 500 baris agar aman dari limit payload
      const BATCH_SIZE = 500;
      for (let i = 0; i < recordsToUpsert.length; i += BATCH_SIZE) {
        const batch = recordsToUpsert.slice(i, i + BATCH_SIZE);
        const { error: upsertErr } = await supabase.from("country_roi").upsert(batch, {
          onConflict: "date,sub_domain,country_code",
        });

        if (upsertErr) {
          throw new Error(`Gagal menyimpan batch ${i}: ${upsertErr.message}`);
        }
      }
      console.log(`✅ Berhasil menyimpan ${recordsToUpsert.length} baris ke tabel country_roi.`);
    } else {
      console.log("ℹ️ Tidak ada data negara yang ditemukan.");
    }

    // 6. Catat sukses ke sync_runs
    if (runId) {
      await supabase
        .from("sync_runs")
        .update({
          status: "success",
          completed_at: new Date().toISOString(),
          summary: `Tersinkronisasi ${recordsToUpsert.length} baris negara (${start} s/d ${end})`,
        })
        .eq("id", runId);
    }

    console.log(`🎉 Sinkronisasi Selesai.`);
  } catch (err) {
    console.error(`❌ Error Sinkronisasi ROI per Negara: ${err.message}`);
    if (runId) {
      await supabase
        .from("sync_runs")
        .update({
          status: "failed",
          completed_at: new Date().toISOString(),
          error_message: err.message,
        })
        .eq("id", runId);
    }
    throw err;
  }
}

// Jalankan jika dieksekusi langsung
if (process.argv[1] && process.argv[1].endsWith("sync-country-roi.js")) {
  const startArg = process.argv[2] || null;
  const endArg = process.argv[3] || null;
  runSyncCountryRoi(startArg, endArg)
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
