-- ==============================================================================
-- MIGRASI: PEMBERSIHAN DATA OKTOBER 2026 UNTUK 3 DOMAIN YANG MULAI DI NOVEMBER
-- (WORKMONEY24.COM, VELOCITYTV.COM.PK, CMHHEALTHS.COM)
-- File: 20261208000001_clean_october_november_started_domains.sql
--
-- Masalah:
-- Ketiga domain berikut baru mulai berjalan di bulan November 2026, namun
-- masih memiliki sisa baris pendapatan GAM bulan Oktober 2026 di daily_stats
-- (dan kemungkinan di roi_snapshots / country_roi):
-- - tools.workmoney24.com (workmoney24): Rp 804.040
-- - news.velocitytv.com.pk (WRGB): Rp 393.463
-- - comparisons.cmhhealths.com (cmhhealths): Rp 4.082
-- ==============================================================================

BEGIN;

-- 1. Hapus baris Oktober (< 2026-11-01) pada public.daily_stats
DELETE FROM public.daily_stats
WHERE date < '2026-11-01'
  AND (
      site_code ILIKE '%workmoney%'
      OR subdomain ILIKE '%workmoney24%'
      OR site_code ILIKE '%cmh%'
      OR subdomain ILIKE '%cmhhealths%'
      OR site_code ILIKE '%velocity%'
      OR subdomain ILIKE '%velocitytv%'
      OR (site_code IN ('WRGB', 'NYZ6', 'XC93', '65V3') AND (subdomain ILIKE '%velocitytv%' OR subdomain = ''))
  );

-- 2. Hapus baris Oktober (< 2026-11-01) pada public.roi_snapshots
DELETE FROM public.roi_snapshots
WHERE date < '2026-11-01'
  AND (
      site_code ILIKE '%workmoney%'
      OR sub_domain ILIKE '%workmoney24%'
      OR domain ILIKE '%workmoney24%'
      OR site_code ILIKE '%cmh%'
      OR sub_domain ILIKE '%cmhhealths%'
      OR domain ILIKE '%cmhhealths%'
      OR site_code ILIKE '%velocity%'
      OR sub_domain ILIKE '%velocitytv%'
      OR domain ILIKE '%velocitytv%'
      OR (site_code IN ('WRGB', 'NYZ6', 'XC93', '65V3') AND (sub_domain ILIKE '%velocitytv%' OR COALESCE(sub_domain, '') = ''))
  );

-- 3. Hapus baris Oktober (< 2026-11-01) pada public.country_roi
DELETE FROM public.country_roi
WHERE date < '2026-11-01'
  AND (
      sub_domain ILIKE '%workmoney24%'
      OR sub_domain ILIKE '%cmhhealths%'
      OR sub_domain ILIKE '%velocitytv%'
  );

COMMIT;
