import { createClient } from "@supabase/supabase-js";
import { fetchAccountCampaigns, fetchAccountOverview, fetchCampaignInsights } from "./meta-client.js";
import { recordRoiSnapshot } from "./snapshot-helper.js";
import { getGamTimezoneForSubdomain, resolveGamTargetDate } from "./timezone-cutoff.js";

/**
 * Job Sinkronisasi Meta Ads ke Supabase TigerROI
 * Dijalankan terjadwal melalui GitHub Actions (.github/workflows/sync-meta.yml) atau lokal.
 */

const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const GLOBAL_META_TOKEN = process.env.META_ACCESS_TOKEN || "";

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("❌ SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib diisi.");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Format tanggal YYYY-MM-DD zona waktu Jakarta (WIB / UTC+7)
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

// Jam saat ini di zona waktu Jakarta (WIB / UTC+7, 0 s/d 23)
function getJakartaHour() {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    hour12: false,
  });
  return parseInt(formatter.format(new Date()), 10) || 0;
}

// Pencocokan nama campaign Meta ke site_code menggunakan tabel subdomains & sites
function matchSiteCode(campaignName, sitesList) {
  const name = String(campaignName || "").trim();
  const nameLower = name.toLowerCase();

  // Ambil token kata pertama (misal: "RHGK" dari "RHGK 01 PROS EU RI CARROU...")
  const firstWord = (name.split(/[\s_-]+/)[0] || "").toLowerCase();

  // 1. Prioritaskan pencocokan pola spesifik (misal kode link Keitaro: "RHGK", "4QCP", "WYJ7")
  // Urutkan pola yang lebih panjang lebih dulu agar "careers-tiktok" menang atas "tiktok"
  const sortedSites = [...sitesList].sort((a, b) => {
    const lenA = (a.campaign_pattern || "").length;
    const lenB = (b.campaign_pattern || "").length;
    return lenB - lenA;
  });

  for (const site of sortedSites) {
    if (!site.campaign_pattern) continue;
    const patterns = String(site.campaign_pattern)
      .split(",")
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);

    for (const pattern of patterns) {
      if (firstWord && firstWord === pattern) {
        return site.site_code;
      }
      if (nameLower.includes(pattern)) {
        return site.site_code;
      }
    }
  }

  // 2. Cek kecocokan langsung site_code di nama campaign
  for (const site of sitesList) {
    if (!site.site_code) continue;
    const code = site.site_code.toLowerCase();
    if (nameLower.includes(code)) {
      return site.site_code;
    }
  }

  return "unmapped";
}

async function sendTelegramAlert(message) {
  // Telegram ditunda sesuai instruksi (docs/deferred-features.md)
  console.warn(`[Alert] ${message}`);
}

export async function runSyncMeta() {
  const startedAt = new Date().toISOString();
  console.log(`[${startedAt}] Memulai Sinkronisasi Meta Ads ke Supabase...`);

  let runId = null;

  try {
    // 1. Query ringan ke Supabase untuk menjaga project Free Tier tetap aktif (tidak pause)
    const { count, error: pingError } = await supabase
      .from("sync_runs")
      .select("*", { count: "exact", head: true });

    if (pingError) {
      console.warn(`[keep-alive] Ping Supabase menghasilkan: ${pingError.message}`);
    } else {
      console.log(`[keep-alive] Koneksi Supabase aktif (total sync runs tercatat: ${count})`);
    }

    // 2. Buat entri run baru di tabel sync_runs
    const { data: runRecord, error: startError } = await supabase
      .from("sync_runs")
      .insert({
        job_name: "sync-meta",
        status: "running",
        started_at: startedAt,
      })
      .select("id")
      .single();

    if (runRecord) runId = runRecord.id;
    if (startError)
      console.warn("Peringatan: Gagal mencatat start ke sync_runs:", startError.message);

    // 3. Ambil daftar pemetaan sites, subdomains, dan akun GAM (untuk zona waktu per domain)
    const [{ data: sitesList, error: sitesError }, { data: subdomainsList }, { data: gamAccountsList }] = await Promise.all([
      supabase.from("sites").select("site_code, campaign_pattern, is_active").eq("is_active", true),
      supabase.from("subdomains").select("id, name, parent_domain, site_code, pic, pic_user_id, campaign_codes"),
      supabase.from("gam_accounts").select("name, network_code, report_time_zone"),
    ]);

    if (sitesError) throw new Error(`Gagal membaca tabel sites: ${sitesError.message}`);
    const sites = sitesList || [];
    const subdomains = subdomainsList || [];
    const gamAccounts = gamAccountsList || [];
    console.log(`Memuat ${sites.length} site, ${subdomains.length} subdomain, dan ${gamAccounts.length} network GAM.`);

    // 4. Ambil daftar akun Meta aktif dari meta_accounts
    const { data: accountsList, error: accountsError } = await supabase
      .from("meta_accounts")
      .select("id, account_id, name, access_token, currency, is_active")
      .eq("is_active", true);

    if (accountsError)
      throw new Error(`Gagal membaca tabel meta_accounts: ${accountsError.message}`);

    const accounts = accountsList || [];
    if (accounts.length === 0) {
      console.log(
        "ℹ️ Tidak ada akun aktif di meta_accounts. Memeriksa ad_accounts...",
      );
      try {
        const { data: adAccList } = await supabase
          .from("ad_accounts")
          .select("id, account_id, act_id, name, currency, status, sync_disabled")
          .or("status.eq.ACTIVE,sync_disabled.eq.false");
        if (adAccList && adAccList.length > 0) {
          console.log(`ℹ️ Menemukan ${adAccList.length} akun aktif dari ad_accounts.`);
          for (const a of adAccList) {
            const actId = a.account_id || a.act_id;
            if (actId) {
              accounts.push({
                id: a.id,
                account_id: actId,
                name: a.name || actId,
                access_token: null,
                currency: a.currency || "IDR",
                is_active: true,
              });
            }
          }
        }
      } catch (err) {
        console.warn(`Gagal memeriksa ad_accounts: ${err.message}`);
      }
    }

    if (accounts.length === 0) {
      console.log(
        "ℹ️ Memeriksa META_ACCOUNT_ID dari environment...",
      );
      if (process.env.META_ACCOUNT_ID && GLOBAL_META_TOKEN) {
        accounts.push({
          id: "env-account",
          account_id: process.env.META_ACCOUNT_ID,
          name: "Default Env Account",
          access_token: null,
          is_active: true,
        });
      }
    }

    console.log(`Memproses ${accounts.length} akun Meta Ads...`);

    const dateToday = getJakartaDate(0);
    const currentMonthStart = dateToday.slice(0, 7) + "-01";
    const daysBack = process.env.DAYS_BACK && Number(process.env.DAYS_BACK) > 0
      ? Number(process.env.DAYS_BACK)
      : Math.max(1, Math.ceil((Date.now() - new Date(currentMonthStart).getTime()) / (24 * 60 * 60 * 1000)));

    let dateSince = getJakartaDate(daysBack);
    if (!process.env.ALLOW_PAST_MONTHS && dateSince < currentMonthStart) {
      dateSince = currentMonthStart;
    }
    const dateRange = { since: dateSince, until: dateToday };
    console.log(
      `Rentang Penarikan Meta Ads: ${dateRange.since} s/d ${dateRange.until} (${daysBack} hari ke belakang, batas bulan: ${currentMonthStart})...`,
    );

    let totalSyncedRows = 0;
    const errors = [];

    // Map agregasi: key `${date}_${site_code}` -> { date, site_code, spend, impressions, clicks, campaignCount }
    const dailyMap = new Map();

    // Ambil daftar profil tim untuk penampungan campaign armada seluruh akun iklan
    const { data: profilesList } = await supabase
      .from("profiles")
      .select("id, name, email, role, campaigns");

    const allUserCampaignsMap = new Map();
    for (const p of profilesList || []) {
      allUserCampaignsMap.set(p.id, []);
    }

    const superadminProfile = (profilesList || []).find((p) => 
      (p.role || "").includes("superadmin") || (p.email || "").includes("superadmin")
    );

    for (const account of accounts) {
      // Prioritaskan token dari environment GitHub Secrets (GLOBAL_META_TOKEN) di atas database
      const token = GLOBAL_META_TOKEN || account.access_token;
      if (!token) {
        const msg = `Akun ${account.name} (${account.account_id}) tidak memiliki access token (baik di env maupun DB).`;
        console.error(`❌ ${msg}`);
        errors.push(msg);
        continue;
      }

      console.log(`\n--> Menarik data untuk: ${account.name} (${account.account_id})...`);
      console.log(`    Menggunakan token: ${GLOBAL_META_TOKEN ? "GitHub Secret (META_ACCESS_TOKEN)" : "Database Supabase"}`);

      try {
        // A. Ambil status dan saldo akun
        const overview = await fetchAccountOverview(account.account_id, token);
        console.log(
          `    Saldo/Limit: ${overview.currency} ${overview.remainingBudget.toLocaleString()} | Spent: ${overview.amountSpent}`,
        );

        // B. Ambil insights campaign (spend harian Meta Ads 30 hari)
        const insights = await fetchCampaignInsights(account.account_id, token, dateRange);
        console.log(`    Ditemukan ${insights.length} baris insights campaign.`);

        let accountSpendToday = 0;
        const campaignSpendTodayMap = new Map();
        for (const ins of insights) {
          if (ins.date === dateToday) {
            const sp = Number(ins.spend || 0);
            accountSpendToday += sp;
            const cId = String(ins.campaignId || "");
            if (cId) {
              campaignSpendTodayMap.set(cId, (campaignSpendTodayMap.get(cId) || 0) + sp);
            }
          }
        }

        // Update informasi saldo & spend hari ini di meta_accounts & ad_accounts jika baris ada di database
        if (account.id !== "env-account") {
          await supabase
            .from("meta_accounts")
            .update({
              currency: overview.currency,
              balance: overview.balance,
              spend_cap: overview.spendCap,
              amount_spent: overview.amountSpent,
              spend_today: accountSpendToday,
              last_synced_at: new Date().toISOString(),
              last_error: null,
            })
            .eq("account_id", account.account_id);

          try {
            await supabase
              .from("ad_accounts")
              .update({
                currency: overview.currency,
                balance: overview.balance,
                spend_cap: overview.spendCap,
                amount_spent: overview.amountSpent,
                spend_today: accountSpendToday,
                status: "ACTIVE",
                updated_at: new Date().toISOString(),
              })
              .or(`account_id.eq.${account.account_id},act_id.eq.${account.account_id}`);
          } catch {
            // Lanjutkan jika tabel ad_accounts belum diperbarui
          }
        }

        for (const row of insights) {
          const nameLower = String(row.campaignName || "").toLowerCase();
          const firstWord = (nameLower.split(/[\s_-]+/)[0] || "").toLowerCase();

          // Cari kecocokan subdomain spesifik (prioritaskan campaign_codes, lalu nama FQDN maupun slug depannya)
          let matchedSubName = "";
          let matchedSiteCode = "";

          // Prioritas 1: Cocokkan kode campaign dari subdomains.campaign_codes
          if (firstWord) {
            for (const sub of subdomains) {
              if (!sub.campaign_codes) continue;
              const codes = String(sub.campaign_codes)
                .split(/[^A-Za-z0-9]+/)
                .map((k) => k.trim().toLowerCase())
                .filter(Boolean);
              if (codes.includes(firstWord)) {
                matchedSubName = sub.name;
                matchedSiteCode = sub.site_code || "";
                break;
              }
            }
          }

          // Prioritas 2: Cocokkan nama FQDN atau slug di campaign name
          if (!matchedSubName) {
            for (const sub of subdomains) {
              if (!sub.name) continue;
              const subName = sub.name.toLowerCase();
              const slug = subName.split(".")[0];
              const regex = new RegExp(`(^|[^a-z0-9])(${subName}|${slug})([^a-z0-9]|$)`, "i");
              if (regex.test(nameLower)) {
                matchedSubName = sub.name;
                matchedSiteCode = sub.site_code || "";
                break;
              }
            }
          }

          const siteCode = matchedSiteCode || matchSiteCode(row.campaignName, sites);

          if (!matchedSubName && siteCode && siteCode !== "unmapped") {
            const matchingSubs = subdomains.filter((s) => s.site_code === siteCode);
            const suffix = siteCode.split("-").pop();
            const defaultSub = matchingSubs.find((s) => s.name.toLowerCase().startsWith(suffix)) || matchingSubs[0];
            matchedSubName = defaultSub ? defaultSub.name : "";
          }

          // Pastikan domain utama tidak masuk sebagai subdomain
          const ROOT_DOMAINS = new Set([
            "tiktokmodapk.net",
            "tacobellmenuu.us",
            "ihopmenuwithprices.us",
            "cmhhealths.com",
            "uniqueinfo24.com",
            "ziperto.org",
            "foodsfact.org",
            "trayedit.com",
            "bappam-tv.com.in",
            "terabox-modapk.com",
          ]);
          if (matchedSubName && ROOT_DOMAINS.has(matchedSubName.toLowerCase())) {
            const fallbackSub = subdomains.find((s) => s.site_code === siteCode && !ROOT_DOMAINS.has(s.name.toLowerCase()));
            matchedSubName = fallbackSub ? fallbackSub.name : "";
          }

          // Selaraskan tanggal spending Meta dengan siklus cut-off zona waktu GAM masing-masing domain
          const currentHourWib = getJakartaHour();
          const tzGam = getGamTimezoneForSubdomain(matchedSubName, subdomains, gamAccounts);
          const targetDate = resolveGamTargetDate(row.date, dateToday, currentHourWib, tzGam);

          const aggKey = `${targetDate}__${siteCode}__${matchedSubName}`;

          if (!dailyMap.has(aggKey)) {
            dailyMap.set(aggKey, {
              date: targetDate,
              site_code: siteCode,
              subdomain: matchedSubName,
              source: "meta",
              spend: 0,
              impressions: 0,
              clicks: 0,
              campaign_count: 0,
              meta_account_id: account.account_id,
            });
          }

          const current = dailyMap.get(aggKey);
          current.spend += row.spend;
          current.impressions += row.impressions;
          current.clicks += row.clicks;
          current.campaign_count += 1;
        }

        // C. Ambil daftar seluruh campaign Meta untuk halaman Campaign Fleet
        try {
          const rawCampaigns = await fetchAccountCampaigns(account.account_id, token);
          console.log(`    Ditemukan ${rawCampaigns.length} campaign Meta pada armada.`);

          // Daftar subdomain sudah dimuat di awal
          const dbSubdomains = subdomains;

          for (const c of rawCampaigns) {
            const firstToken = c.campaign.split(/[\s_-]+/)[0] || "";
            const firstTokenLower = firstToken.toLowerCase();
            const nameLower = String(c.campaign || "").toLowerCase();

            // 1. Prioritaskan pencocokan dari kode campaign (subdomains.campaign_codes)
            let matchedSub = null;
            if (firstTokenLower && dbSubdomains && dbSubdomains.length > 0) {
              for (const sub of dbSubdomains) {
                if (!sub.campaign_codes) continue;
                const codes = String(sub.campaign_codes)
                  .split(/[^A-Za-z0-9]+/)
                  .map((k) => k.trim().toLowerCase())
                  .filter(Boolean);
                if (codes.includes(firstTokenLower)) {
                  matchedSub = sub;
                  break;
                }
              }
            }

            // 2. Jika belum cocok kode, cari kecocokan nama subdomain spesifik (contoh: "careers", "mod", "deals", "burrito")
            if (!matchedSub && dbSubdomains && dbSubdomains.length > 0) {
              const sorted = [...dbSubdomains].sort((a, b) => (b.name || "").length - (a.name || "").length);
              for (const sub of sorted) {
                if (!sub.name) continue;
                const subNameLower = sub.name.toLowerCase();
                const slug = subNameLower.split(".")[0];
                const regex = new RegExp(`(^|[^a-z0-9])(${subNameLower}|${slug})([^a-z0-9]|$)`, "i");
                if (regex.test(nameLower)) {
                  matchedSub = sub;
                  break;
                }
              }
            }

            const siteCode = matchedSub?.site_code || matchSiteCode(c.campaign, sites);

            // 3. Fallback jika tidak cocok kata spesifik, cari subdomain dengan site_code yang sama
            if (!matchedSub && siteCode && siteCode !== "unmapped" && dbSubdomains) {
              const matchingBySite = dbSubdomains.filter((s) => s.site_code === siteCode);
              const suffix = siteCode.split("-").pop();
              matchedSub = matchingBySite.find((s) => s.name.toLowerCase().startsWith(suffix)) || matchingBySite[0] || null;
            }

            const picName = matchedSub?.pic || null;
            const subName = matchedSub?.name || (siteCode !== "unmapped" ? siteCode : "");

            const campSpendToday = campaignSpendTodayMap.get(String(c.campaignId || "")) || 0;

            const enriched = {
              ...c,
              spend: campSpendToday,
              spendToday: campSpendToday,
              account: account.name || "Meta Ads",
              subDomain: subName || "unmapped",
              campaignCode: firstToken,
              subDomainSource: (subName && subName !== "unmapped") ? "otomatis" : "",
              pic: picName,
              owner: picName ? picName : "Belum ada PIC",
            };

            // 2. Hubungkan ke user profil advertiser yang sesuai
            let targetUserId = null;
            if (picName) {
              const matchedProf = (profilesList || []).find((p) => {
                const pName = (p.name || "").toLowerCase();
                const pEmail = (p.email || "").toLowerCase();
                const targetPic = picName.toLowerCase();
                return pName.includes(targetPic) || pEmail.includes(targetPic);
              });
              if (matchedProf) targetUserId = matchedProf.id;
            }

            // Jika campaign belum ada PIC-nya (atau PIC profil tidak ditemukan),
            // letakkan di profil Superadmin dengan penanda "Belum ada PIC"
            if (!targetUserId && superadminProfile) {
              targetUserId = superadminProfile.id;
            }

            if (targetUserId && allUserCampaignsMap.has(targetUserId)) {
              allUserCampaignsMap.get(targetUserId).push(enriched);
            }
          }

          console.log(`    ✅ Menambahkan ${rawCampaigns.length} campaign akun ${account.name} ke antrean armada.`);
        } catch (campErr) {
          console.warn(`    ⚠️ Gagal memperbarui daftar campaign armada: ${campErr.message}`);
        }
      } catch (accErr) {
        const errorMsg = `Akun ${account.name}: ${accErr.message}`;
        console.error(`    ❌ ${errorMsg}`);
        errors.push(errorMsg);

        if (account.id !== "env-account") {
          await supabase
            .from("meta_accounts")
            .update({ last_error: accErr.message })
            .eq("id", account.id);
        }
      }
    }

    // Simpan seluruh pembagian campaign armada lintas semua akun iklan ke database Supabase
    for (const [profId, camps] of allUserCampaignsMap.entries()) {
      await supabase
        .from("profiles")
        .update({
          campaigns: camps,
          updated_at: new Date().toISOString(),
        })
        .eq("id", profId);
    }
    console.log(`✅ Berhasil mendistribusikan seluruh campaign armada ke profil PIC.`);

    // 5. Upsert hasil agregasi ke tabel daily_stats
    const upsertRows = Array.from(dailyMap.values()).map((row) => ({
      date: row.date,
      site_code: row.site_code,
      subdomain: row.subdomain || "",
      source: "meta",
      spend: Math.round(row.spend * 100) / 100,
      impressions: row.impressions,
      clicks: row.clicks,
      cpc: row.clicks > 0 ? Math.round((row.spend / row.clicks) * 10000) / 10000 : 0,
      campaign_count: row.campaign_count,
      meta_account_id: row.meta_account_id,
      updated_at: new Date().toISOString(),
    }));

    if (upsertRows.length > 0) {
      console.log(`\nMelakukan upsert ${upsertRows.length} baris per subdomain ke tabel daily_stats...`);
      const { error: upsertError } = await supabase
        .from("daily_stats")
        .upsert(upsertRows, { onConflict: "date,site_code,subdomain,source" });

      if (upsertError) {
        throw new Error(`Gagal upsert ke daily_stats: ${upsertError.message}`);
      }
      totalSyncedRows = upsertRows.length;
      console.log(`✅ Berhasil upsert ${totalSyncedRows} baris daily_stats per subdomain.`);
    } else {
      console.log("ℹ️ Tidak ada data spend campaign baru untuk di-upsert.");
    }

    // 5b. Catat snapshot ROI realtime untuk jam sync ini
    try {
      await recordRoiSnapshot(supabase);
    } catch (snapErr) {
      console.warn(`⚠️ Gagal mencatat roi_snapshots: ${snapErr.message}`);
    }

    // 6. Catat keberhasilan ke sync_runs
    const finishedAt = new Date().toISOString();
    const isSuccess = errors.length === 0 || totalSyncedRows > 0;
    const status = isSuccess ? "success" : "failed";

    if (runId) {
      await supabase
        .from("sync_runs")
        .update({
          status,
          finished_at: finishedAt,
          rows_synced: totalSyncedRows,
          error_message: errors.length ? errors.join("; ") : null,
          details: {
            accounts_processed: accounts.length,
            errors_count: errors.length,
          },
        })
        .eq("id", runId);
    }

    console.log(
      `\n[${finishedAt}] Selesai. Status: ${status}, Baris Disinkronkan: ${totalSyncedRows}`,
    );

    if (errors.length && !isSuccess) {
      const alertText = `Sync Meta Gagal:\n${errors.join("\n")}`;
      await sendTelegramAlert(alertText);
      process.exit(1);
    }
  } catch (fatalErr) {
    console.error("\n❌ Fatal Error pada job sync-meta:", fatalErr.message);

    if (runId) {
      await supabase
        .from("sync_runs")
        .update({
          status: "failed",
          finished_at: new Date().toISOString(),
          error_message: fatalErr.message,
        })
        .eq("id", runId);
    }

    await sendTelegramAlert(`Fatal error saat menjalankan sync-meta: ${fatalErr.message}`);
    process.exit(1);
  }
}

// Jalankan otomatis jika dipanggil langsung via CLI
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}`) {
  runSyncMeta();
}
