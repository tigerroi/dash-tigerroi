import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DOMAIN_GAM_TIMEZONES,
  getGamTimezoneForSubdomain,
  getWibCutoffHour,
  resolveGamTargetDate,
  toWibDateTime,
} from "./timezone-cutoff.js";

describe("timezone-cutoff", () => {
  test("menghitung jam cut-off WIB dengan tepat per offset GMT", () => {
    assert.equal(getWibCutoffHour("GMT+5"), 2); // 02:00 WIB
    assert.equal(getWibCutoffHour("GMT+6"), 1); // 01:00 WIB
    assert.equal(getWibCutoffHour("GMT+1"), 6); // 06:00 WIB
    assert.equal(getWibCutoffHour("GMT-3"), 10); // 10:00 WIB
    assert.equal(getWibCutoffHour("GMT+7"), 0); // 00:00 WIB (sama)
    assert.equal(getWibCutoffHour("GMT+8"), 23); // 23:00 WIB
    assert.equal(getWibCutoffHour("America/Denver"), 14); // 14:00 WIB (offset -7)
    assert.equal(getWibCutoffHour("America/New_York"), 12); // 12:00 WIB (offset -5)
  });

  test("mencocokkan zona waktu GAM dari daftar domain resmi", () => {
    assert.equal(getGamTimezoneForSubdomain("menu.tacobellmenuu.us"), "GMT+5");
    assert.equal(getGamTimezoneForSubdomain("careers.tiktokmodapk.net"), "GMT+5");
    assert.equal(getGamTimezoneForSubdomain("decor.trayedit.com"), "GMT+6");
    assert.equal(getGamTimezoneForSubdomain("insurance.uniqueinfo24.com"), "GMT+6");
    assert.equal(getGamTimezoneForSubdomain("fitness.cmhhealths.com"), "GMT+1");
    assert.equal(getGamTimezoneForSubdomain("deals.ihopmenuwithprices.us"), "GMT-3");
    assert.equal(getGamTimezoneForSubdomain("eat.foodsfact.org"), "America/Denver");
    assert.equal(getGamTimezoneForSubdomain("news.bappam-tv.com.in"), "GMT+5");
    assert.equal(getGamTimezoneForSubdomain("finance.velocitytv.com.pk"), "Asia/Karachi");
    assert.equal(getGamTimezoneForSubdomain("fintech.terabox-modapk.com"), "America/Los_Angeles");
  });

  test("resolveGamTargetDate: selalu mempertahankan tanggal kalender WIB hari berjalan", () => {
    // Tanggal transaksi hari berjalan tetap sesuai tanggal aslinya tanpa diundur ke T-1
    assert.equal(resolveGamTargetDate("2026-11-20"), "2026-11-20");
    assert.equal(resolveGamTargetDate("2026-11-19"), "2026-11-19");
    assert.equal(resolveGamTargetDate("2026-11-08"), "2026-11-08");
  });

  test("toWibDateTime: mengonversi jam Denver ke WIB secara akurat", () => {
    // 18:00 (6 sore) Denver tanggal 18 = 08:00 (8 pagi) WIB tanggal 19
    const conv1 = toWibDateTime("2026-11-18", "18", "America/Denver");
    assert.equal(conv1.date, "2026-11-19");
    assert.equal(conv1.hour, "08");
    assert.equal(conv1.time, "08:00");

    // 10:00 (10 pagi) Denver tanggal 18 = 00:00 (tengah malam) WIB tanggal 19
    const conv2 = toWibDateTime("2026-11-18", "10", "America/Denver");
    assert.equal(conv2.date, "2026-11-19");
    assert.equal(conv2.hour, "00");

    // 02:00 (2 subuh) Denver tanggal 18 = 16:00 (4 sore) WIB tanggal 18
    const conv3 = toWibDateTime("2026-11-18", "02", "America/Denver");
    assert.equal(conv3.date, "2026-11-18");
    assert.equal(conv3.hour, "16");

    // 14:00 GMT-3 (ihopmenuwithprices.us) tanggal 1 = 00:00 WIB tanggal 2
    const convIhop = toWibDateTime("2026-12-01", "14", "GMT-3");
    assert.equal(convIhop.date, "2026-12-02");
    assert.equal(convIhop.hour, "00");

    // 22:00 GMT+5 (bappam-tv.com.in) tanggal 1 = 00:00 WIB tanggal 2
    const convBappam = toWibDateTime("2026-12-01", "22", "GMT+5");
    assert.equal(convBappam.date, "2026-12-02");
    assert.equal(convBappam.hour, "00");
  });
});
