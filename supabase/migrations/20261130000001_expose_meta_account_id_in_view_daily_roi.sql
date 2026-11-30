-- ==============================================================================
-- MIGRASI: TAMPILKAN KOLOM META_ACCOUNT_ID DI VIEW_DAILY_ROI
-- File: 20261130000001_expose_meta_account_id_in_view_daily_roi.sql
-- Keterangan:
-- Menambahkan kolom meta_account_id pada akhir view_daily_roi agar laporan
-- ROI Founder dapat mencocokkan spending & earning harian langsung ke akun Meta
-- yang bersangkutan (misalnya BD Q 07 vs BD R 16) secara historis per hari,
-- tanpa bergantung sepenuhnya pada state campaign aktif saat ini.
-- ==============================================================================

CREATE OR REPLACE VIEW public.view_daily_roi
WITH (security_invoker = true) AS
WITH site_dates AS (
    SELECT
        date,
        site_code,
        COALESCE(subdomain, '') AS subdomain,
        MAX(updated_at) AS last_updated_at
    FROM public.daily_stats
    WHERE COALESCE(subdomain, '') <> ''
       OR NOT EXISTS (
           SELECT 1 FROM public.daily_stats s2
           WHERE s2.date = daily_stats.date
             AND s2.site_code = daily_stats.site_code
             AND COALESCE(s2.subdomain, '') <> ''
       )
    GROUP BY date, site_code, COALESCE(subdomain, '')
),
aggregated_rev AS (
    SELECT
        date,
        site_code,
        COALESCE(subdomain, '') AS subdomain,
        COALESCE(SUM(CASE WHEN source IN ('gam', 'adsense') THEN revenue ELSE 0 END), 0) AS gam_revenue,
        COALESCE(SUM(CASE WHEN source = 'keitaro' THEN revenue ELSE 0 END), 0) AS tracker_revenue,
        COALESCE(SUM(CASE WHEN source IN ('gam', 'adsense') THEN impressions ELSE 0 END), 0) AS gam_impressions,
        COALESCE(SUM(CASE WHEN source IN ('gam', 'adsense') THEN clicks ELSE 0 END), 0) AS gam_clicks
    FROM public.daily_stats
    GROUP BY date, site_code, COALESCE(subdomain, '')
),
aggregated_spend AS (
    SELECT
        date,
        site_code,
        COALESCE(subdomain, '') AS subdomain,
        COALESCE(SUM(CASE WHEN source = 'meta' THEN spend ELSE 0 END), 0) AS meta_spend,
        COALESCE(SUM(CASE WHEN source = 'keitaro' THEN spend ELSE 0 END), 0) AS tracker_spend,
        COALESCE(SUM(CASE WHEN source = 'meta' THEN clicks ELSE 0 END), 0) AS meta_clicks,
        COALESCE(SUM(CASE WHEN source = 'meta' THEN impressions ELSE 0 END), 0) AS meta_impressions,
        MAX(CASE WHEN source = 'meta' THEN NULLIF(TRIM(meta_account_id), '') ELSE NULL END) AS meta_account_id
    FROM public.daily_stats
    GROUP BY date, site_code, COALESCE(subdomain, '')
),
subdomain_map AS (
    SELECT DISTINCT ON (name)
        site_code,
        name,
        parent_domain,
        pic
    FROM public.subdomains
    ORDER BY name, created_at ASC
),
site_map AS (
    SELECT DISTINCT ON (site_code)
        site_code,
        name,
        parent_domain,
        pic
    FROM public.subdomains
    ORDER BY site_code, created_at ASC
),
calculated_base AS (
    SELECT
        (sd.date || '_' || sd.site_code || '_' || NULLIF(sd.subdomain, '')) AS id,
        sd.date,
        TO_CHAR(COALESCE(sd.last_updated_at, now()) AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS time,
        COALESCE(sd.last_updated_at, now()) AS updated_at,
        sd.site_code,
        COALESCE(NULLIF(sd.subdomain, ''), sm.name, sim.name, sd.site_code) AS site_name,
        COALESCE(NULLIF(sd.subdomain, ''), sm.name, sim.name, sd.site_code) AS sub_domain,
        COALESCE(sd.site_code, '-') AS campaign,
        COALESCE(sm.parent_domain, sim.parent_domain, '-') AS domain,
        COALESCE(sm.pic, sim.pic, '-') AS pic,
        CASE
            WHEN COALESCE(sp.meta_spend, 0) > 0 THEN sp.meta_spend
            ELSE COALESCE(sp.tracker_spend, 0)
        END AS spend_idr,
        CASE
            WHEN COALESCE(rv.gam_revenue, 0) > 0 THEN rv.gam_revenue
            ELSE COALESCE(rv.tracker_revenue, 0)
        END AS raw_revenue,
        1.0 AS fx_rate,
        'IDR' AS currency_code,
        COALESCE(sp.meta_clicks, 0) AS meta_clicks,
        COALESCE(sp.meta_impressions, 0) AS meta_impressions,
        COALESCE(rv.gam_clicks, 0) AS gam_clicks,
        COALESCE(rv.gam_impressions, 0) AS gam_impressions,
        sp.meta_account_id
    FROM site_dates sd
    LEFT JOIN subdomain_map sm ON sm.name = sd.subdomain
    LEFT JOIN site_map sim ON sim.site_code = sd.site_code AND sd.subdomain = ''
    LEFT JOIN aggregated_rev rv ON rv.date = sd.date AND rv.site_code = sd.site_code AND rv.subdomain = sd.subdomain
    LEFT JOIN aggregated_spend sp ON sp.date = sd.date AND sp.site_code = sd.site_code AND sp.subdomain = sd.subdomain
)
SELECT
    b.id,
    b.date,
    b.time,
    b.updated_at,
    b.site_code,
    b.site_name,
    b.sub_domain,
    b.campaign,
    b.domain,
    b.pic,
    b.spend_idr AS spending,
    b.spend_idr AS meta_spend,
    b.spend_idr AS meta_ads,
    ROUND(b.spend_idr * 0.05) AS ad_tax,
    (b.spend_idr + ROUND(b.spend_idr * 0.05)) AS total_spending,
    (b.spend_idr + ROUND(b.spend_idr * 0.05)) AS total_spend,
    ROUND(b.raw_revenue) AS earning,
    b.raw_revenue AS revenue,
    b.raw_revenue AS gross_revenue,
    b.raw_revenue AS gam_revenue,
    b.raw_revenue AS gam_ads,
    0 AS adsense_ads,
    (b.raw_revenue - (b.spend_idr + ROUND(b.spend_idr * 0.05))) AS profit,
    (b.raw_revenue - (b.spend_idr + ROUND(b.spend_idr * 0.05))) AS net_profit,
    CASE
        WHEN (b.spend_idr + ROUND(b.spend_idr * 0.05)) > 0
        THEN ROUND((((b.raw_revenue - (b.spend_idr + ROUND(b.spend_idr * 0.05))) / (b.spend_idr + ROUND(b.spend_idr * 0.05))) * 100)::numeric, 2)
        ELSE 0
    END AS roi,
    b.gam_clicks,
    b.gam_impressions AS impressions,
    b.gam_impressions,
    CASE
        WHEN b.gam_impressions > 0
        THEN ROUND(((b.gam_clicks::numeric / b.gam_impressions::numeric) * 100), 2)
        ELSE 0
    END AS ctr,
    CASE
        WHEN b.gam_clicks > 0
        THEN ROUND((b.raw_revenue / b.gam_clicks)::numeric, 2)
        ELSE 0
    END AS cpc,
    CASE
        WHEN b.gam_impressions > 0
        THEN ROUND(((b.raw_revenue / b.gam_impressions) * 1000)::numeric, 2)
        ELSE 0
    END AS page_rpm,
    CASE
        WHEN b.gam_impressions > 0
        THEN ROUND(((b.raw_revenue / b.gam_impressions) * 1000)::numeric, 2)
        ELSE 0
    END AS ecpm,
    b.meta_clicks AS clicks,
    b.meta_clicks,
    CASE
        WHEN b.meta_clicks > 0
        THEN ROUND(((b.spend_idr + ROUND(b.spend_idr * 0.05)) / b.meta_clicks)::numeric, 2)
        ELSE 0
    END AS cpr,
    'IDR' AS currency,
    1.0 AS fx_rate,
    'GAM' AS source,
    b.meta_account_id
FROM calculated_base b;

GRANT SELECT ON public.view_daily_roi TO anon, authenticated, service_role;
