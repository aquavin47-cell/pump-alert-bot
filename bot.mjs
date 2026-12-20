#!/usr/bin/env node
// Bot alert Telegram Solana: tipe DLMM (NEW POOL DLMM + PUMP 5M +
// ♻️ REVERSAL/PULLBACK (turun 30-60% dari high 24j, buyer kembali,
// fee tetap tinggi) + 🎣 CURVE (pool matang sideways/range-bound,
// fee tinggi, volatilitas rendah-sedang, panen fee osilasi) +
// 🔄 BID-ASK FLIP (range 15-40% berosilasi, fee tinggi, volatilitas
// sedang-tinggi tanpa tren satu arah, panen dua kaki) + 📉 DUMP
// (peringatan volume besar harga jatuh sell dominan, BUKAN sinyal
// beli; 🚀 pump hanya harga naik sehat buy ratio >50%) + 🟢 MIGRASI
// KUAT DEGEN spot (bukan DLMM: graduated pump.fun + narasi kuat +
// likuiditas/holder/dev/top/bot/sniper sehat + anti-wash ketat,
// discovery scan + DexScreener boosts). Pesan tipe DLMM
// menampilkan skor 💸 printing informatif (estimasi fee/jam untuk
// modal acuan PRINT_MODAL_SOL); skor ini TIDAK mengubah kriteria
// lolos alert mana pun.
// Tipe DLMM melewati gate volume basah (volume 30m >=
// WET_VOL_TVL_30M_MIN_PCT, default 10%, dari active TVL pool; data
// 30m tidak tersedia = ditolak) dan filter anti-slow-rug
// (likuiditas dikuras pelan-pelan: bleed harga+likuiditas, holder
// turun, LP menyusut, riwayat pool di state). Mode --loop untuk PM2
// (tick live tiap 60 detik) atau tick sekali jalan untuk cron, state
// atomik, cooldown per token+jenis, maks 3 alert/scan.
//
// Sumber data:
// - Utama: Meteora Pool Discovery timeframe=5m filter pool_type=dlmm
//   (category=new rentang pool_created_at 30 menit terakhir +
//   category=trending volume>=100 untuk peta pool DLMM per token).
// - Pelengkap data token saja: GMGN OpenAPI rank 5m chain=sol bila
//   GMGN_API_KEY ada (cooldown 429 dihormati) + GeckoTerminal
//   trending_pools. Pool non-DLMM (DAMM/PumpSwap/Raydium) tidak
//   pernah jadi alert; token pump tanpa pool DLMM ditolak tercatat.
// Telegram: token dari env TELEGRAM_BOT_TOKEN, chat dari
// TELEGRAM_CHAT_ID. Token tidak pernah dicetak/ditulis di kode.
// 🟢 MIGRASI KUAT: token pump.fun sudah graduated/migrated, narasi
// kuat (skor narasi >=70), lolos gate fees/TVL + slowrug + pair
// DLMM token/SOL + gate basah + buy ratio sehat; skor total 0-100
// + rincian komponen + detail lengkap di pesan.
// 🔎 Tempel CA di chat Telegram yang sama (mode --loop): bot membalas
// analisis narasi (kata kunci meta + bukti angka, BUKAN sentimen X
// sungguhan), status migrasi pump.fun, dan filter kita (gate fees
// A/TVL B, slowrug, pair SOL/DLMM, printing). Hanya chat yang
// dikonfigurasi yang dilayani; chat lain diabaikan.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(DIR, "state.json");
const LOCK_PATH = path.join(DIR, "bot.lock");

function loadEnv() {
  const out = {};
  try {
    for (const rawLine of fs.readFileSync(path.join(DIR, ".env"), "utf8").split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let v = m[2];
      const q = v.match(/^(["'])(.*)\1$/);
      if (q) v = q[2]; // nilai berkuotasi diambil apa adanya
      else v = v.replace(/\s+#.*$/, ""); // komentar inline nilai tanpa kuotasi
      out[m[1]] = v;
    }
  } catch { /* .env opsional */ }
  return { ...out, ...process.env };
}
// self-test harus deterministik terhadap default kode, bukan .env VPS
// (ambang custom di .env tidak boleh menggagalkan self-test).
const env = process.argv[2] === "self-test" ? {} : loadEnv();
// Env angka tidak valid (typo/komentar) jatuh ke default, bukan NaN:
// NaN membuat semua perbandingan filter false (lolos diam-diam),
// ALERT_MAX_PER_SCAN NaN = alert tanpa batas, LOOP_INTERVAL_SEC NaN =
// loop sibuk menghantam API tanpa jeda.
const numEnv = (name, def, min = 0) => {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(min, v) : def;
};
const boolEnv = (name, def = true) => {
  const raw = String(env[name] ?? "").trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(raw)) return false;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  return def;
};
const GMGN_API_KEY = env.GMGN_API_KEY || "";
const TG_TOKEN = env.TELEGRAM_BOT_TOKEN || "";
const TG_CHAT = env.TELEGRAM_CHAT_ID || "";

const CFG = {
  pumpVol5mMin: numEnv("PUMP_VOL5M_MIN", 25_000), // dilonggarkan Mulyo dari $100rb
  pumpMinLiq: numEnv("PUMP_MIN_LIQ", 10_000),
  pumpMinTx: numEnv("PUMP_MIN_TX", 15),
  // 🚀 arah pump sehat vs 📉 dump: volume besar saja tidak cukup.
  pumpPrice5mMinPct: numEnv("PUMP_PRICE5M_MIN_PCT", 0, -100), // harga 5m harus di atas ini
  pumpBuyRatioMin: numEnv("PUMP_BUY_RATIO_MIN", 50), // buy ratio harus di atas ini
  pumpVolSpikeMin: numEnv("PUMP_VOL_SPIKE_MIN", 1), // vol5m pool vs rata-rata 5m dari vol30m
  dumpVol5mMin: numEnv("DUMP_VOL5M_MIN", 25_000),
  dumpMinLiq: numEnv("DUMP_MIN_LIQ", 10_000),
  dumpMinTx: numEnv("DUMP_MIN_TX", 15),
  dumpPrice5mMaxPct: numEnv("DUMP_PRICE5M_MAX_PCT", -8, -100), // harga 5m di/bawah ini
  dumpPrice1hMaxPct: numEnv("DUMP_PRICE1H_MAX_PCT", -15, -100), // atau 1j di/bawah ini + 5m negatif
  dumpBuyRatioMax: numEnv("DUMP_BUY_RATIO_MAX", 40), // buy ratio di/bawah ini = sell dominan
  dumpLiqChange1hWarnPct: numEnv("DUMP_LIQ_CHANGE_1H_WARN_PCT", -10, -100),
  dumpCooldownMs: numEnv("DUMP_COOLDOWN_MIN", 60) * 60_000,
  dumpMaxPerScan: Math.floor(numEnv("DUMP_MAX_PER_SCAN", 2)),
  washAvgTxMax: numEnv("WASH_AVG_TX_MAX", 10_000), // vol/tx di atas ini = wash
  newPoolMaxAgeMin: numEnv("NEW_POOL_MAX_AGE_MIN", 60, 1),
  newPoolMinLiq: numEnv("NEW_POOL_MIN_LIQ", 5_000),
  newPoolMinTx5m: numEnv("NEW_POOL_MIN_TX5M", 5),
  cooldownMs: numEnv("ALERT_COOLDOWN_MIN", 15) * 60_000,
  maxPerScan: Math.floor(numEnv("ALERT_MAX_PER_SCAN", 3)),
  loopIntervalMs: numEnv("LOOP_INTERVAL_SEC", 60, 10) * 1000,
  pairSolOnly: boolEnv("PAIR_SOL_ONLY", true), // hanya token/SOL, pair stable ditolak
  // ♻️ reversal/pullback
  revDropMinPct: numEnv("REVERSAL_DROP_MIN_PCT", 30),
  revDropMaxPct: numEnv("REVERSAL_DROP_MAX_PCT", 60),
  revVol5mMin: numEnv("REVERSAL_VOL5M_MIN", 5_000),
  revMinLiq: numEnv("REVERSAL_MIN_LIQ", 10_000),
  revMinTx: numEnv("REVERSAL_MIN_TX", 10),
  revMinMcap: numEnv("REVERSAL_MIN_MCAP", 50_000),
  revFeeMinPct: numEnv("REVERSAL_FEE_MIN_PCT", 0.03), // fee/activeTVL %/5m
  revBuyRatioMin: numEnv("REVERSAL_BUY_RATIO_MIN", 50), // harus di atas ini
  revPrice5mMinPct: numEnv("REVERSAL_PRICE5M_MIN_PCT", -5, -100),
  revPrice5mMaxPct: numEnv("REVERSAL_PRICE5M_MAX_PCT", 20),
  revMinPoolAgeMin: numEnv("REVERSAL_MIN_POOL_AGE_MIN", 60),
  revMinHolders: numEnv("REVERSAL_MIN_HOLDERS", 300),
  revTop10Max: numEnv("REVERSAL_TOP10_MAX", 50),
  revDevMax: numEnv("REVERSAL_DEV_MAX", 5),
  revBotsMax: numEnv("REVERSAL_BOTS_MAX", 35),
  revOrganicMin: numEnv("REVERSAL_ORGANIC_MIN", 40),
  revHoldersChangeMinPct: numEnv("REVERSAL_HOLDERS_CHANGE_MIN_PCT", -5, -100),
  revUniqueLpsChangeMinPct: numEnv("REVERSAL_UNIQUE_LPS_CHANGE_MIN_PCT", -20, -100),
  revCooldownMs: numEnv("REVERSAL_COOLDOWN_MIN", 60) * 60_000,
  revMaxPerScan: Math.floor(numEnv("REVERSAL_MAX_PER_SCAN", 2)),
  // 🎣 curve (sideways matang, panen fee osilasi)
  curveMinPoolAgeHours: numEnv("CURVE_MIN_POOL_AGE_HOURS", 24),
  curveMinLiq: numEnv("CURVE_MIN_LIQ", 10_000),
  curveMinActiveTvl: numEnv("CURVE_MIN_ACTIVE_TVL", 5_000),
  curveFee30MinPct: numEnv("CURVE_FEE30_MIN_PCT", 0.15), // fee/activeTVL %/30m
  curvePrice30mMaxAbsPct: numEnv("CURVE_PRICE30M_MAX_ABS_PCT", 5),
  curvePrice1hMaxAbsPct: numEnv("CURVE_PRICE1H_MAX_ABS_PCT", 8),
  curvePrice6hMaxAbsPct: numEnv("CURVE_PRICE6H_MAX_ABS_PCT", 15),
  curvePrice24hMaxAbsPct: numEnv("CURVE_PRICE24H_MAX_ABS_PCT", 20),
  curveVola30Min: numEnv("CURVE_VOLA30_MIN", 0.1),
  curveVola30Max: numEnv("CURVE_VOLA30_MAX", 2.5),
  curveVola24Max: numEnv("CURVE_VOLA24_MAX", 4),
  curveRangePosMin: numEnv("CURVE_RANGE_POS_MIN", 20),
  curveRangePosMax: numEnv("CURVE_RANGE_POS_MAX", 80),
  curveRangeWidth24MaxPct: numEnv("CURVE_RANGE_WIDTH24_MAX_PCT", 80),
  curveVolTvl30MinPct: numEnv("CURVE_VOL_TVL30_MIN_PCT", 0.5),
  curveMinTx30m: numEnv("CURVE_MIN_TX30M", 20),
  curveMinHolders: numEnv("CURVE_MIN_HOLDERS", 500),
  curveMinMcap: numEnv("CURVE_MIN_MCAP", 100_000),
  curveTop10Max: numEnv("CURVE_TOP10_MAX", 50),
  curveDevMax: numEnv("CURVE_DEV_MAX", 5),
  curveBotsMax: numEnv("CURVE_BOTS_MAX", 35),
  curveOrganicMin: numEnv("CURVE_ORGANIC_MIN", 40),
  curveBuyRatioMin: numEnv("CURVE_BUY_RATIO_MIN", 35),
  curveBuyRatioMax: numEnv("CURVE_BUY_RATIO_MAX", 65),
  curveCooldownMs: numEnv("CURVE_COOLDOWN_MIN", 120) * 60_000,
  curveMaxPerScan: Math.floor(numEnv("CURVE_MAX_PER_SCAN", 2)),
  // 🔄 bid-ask flip (range berosilasi, panen kaki turun + kaki naik)
  flipMinPoolAgeHours: numEnv("FLIP_MIN_POOL_AGE_HOURS", 12),
  flipMinLiq: numEnv("FLIP_MIN_LIQ", 10_000),
  flipMinActiveTvl: numEnv("FLIP_MIN_ACTIVE_TVL", 5_000),
  flipFee30MinPct: numEnv("FLIP_FEE30_MIN_PCT", 0.15), // fee/activeTVL %/30m
  flipRangeWidthMinPct: numEnv("FLIP_RANGE_WIDTH_MIN_PCT", 15),
  flipRangeWidthMaxPct: numEnv("FLIP_RANGE_WIDTH_MAX_PCT", 40),
  flipRangePosMin: numEnv("FLIP_RANGE_POS_MIN", 15),
  flipRangePosMax: numEnv("FLIP_RANGE_POS_MAX", 85),
  flipVola30Min: numEnv("FLIP_VOLA30_MIN", 2),
  flipVola30Max: numEnv("FLIP_VOLA30_MAX", 6),
  flipPrice30mMaxAbsPct: numEnv("FLIP_PRICE30M_MAX_ABS_PCT", 15),
  flipPrice1hMaxAbsPct: numEnv("FLIP_PRICE1H_MAX_ABS_PCT", 20),
  flipPrice6hMaxAbsPct: numEnv("FLIP_PRICE6H_MAX_ABS_PCT", 25),
  flipPrice24hMaxAbsPct: numEnv("FLIP_PRICE24H_MAX_ABS_PCT", 30),
  flipVolTvl30MinPct: numEnv("FLIP_VOL_TVL30_MIN_PCT", 1),
  flipMinTx30m: numEnv("FLIP_MIN_TX30M", 30),
  flipMinHolders: numEnv("FLIP_MIN_HOLDERS", 500),
  flipMinMcap: numEnv("FLIP_MIN_MCAP", 100_000),
  flipTop10Max: numEnv("FLIP_TOP10_MAX", 50),
  flipDevMax: numEnv("FLIP_DEV_MAX", 5),
  flipBotsMax: numEnv("FLIP_BOTS_MAX", 35),
  flipOrganicMin: numEnv("FLIP_ORGANIC_MIN", 40),
  flipBuyRatioMin: numEnv("FLIP_BUY_RATIO_MIN", 35),
  flipBuyRatioMax: numEnv("FLIP_BUY_RATIO_MAX", 65),
  flipHoldersChangeMinPct: numEnv("FLIP_HOLDERS_CHANGE_MIN_PCT", -5, -100),
  flipUniqueLpsChangeMinPct: numEnv("FLIP_UNIQUE_LPS_CHANGE_MIN_PCT", -20, -100),
  flipMinBounces: numEnv("FLIP_MIN_BOUNCES", 2),
  flipCooldownMs: numEnv("FLIP_COOLDOWN_MIN", 120) * 60_000,
  flipMaxPerScan: Math.floor(numEnv("FLIP_MAX_PER_SCAN", 2)),
  // anti-slow-rug (semua tipe alert)
  slowrugEnabled: boolEnv("SLOWRUG_ENABLED", true),
  slowrugMinSignals: Math.floor(numEnv("SLOWRUG_MIN_SIGNALS", 2, 1)),
  slowrugOrganicMin: numEnv("SLOWRUG_ORGANIC_MIN", 40),
  slowrugBotsMax: numEnv("SLOWRUG_BOTS_MAX", 35),
  slowrugTop10Max: numEnv("SLOWRUG_TOP10_MAX", 55),
  slowrugDevMax: numEnv("SLOWRUG_DEV_MAX", 5),
  slowrugBuyRatioWeak: numEnv("SLOWRUG_BUY_RATIO_WEAK", 40),
  slowrugHistoryLiqDropPct: numEnv("SLOWRUG_HISTORY_LIQ_DROP_PCT", 20),
  slowrugHistoryPriceDropPct: numEnv("SLOWRUG_HISTORY_PRICE_DROP_PCT", 10),
  slowrugHistoryMinSpanMin: numEnv("SLOWRUG_HISTORY_MIN_SPAN_MIN", 30),
  slowrugSampleMin: numEnv("SLOWRUG_SAMPLE_MIN", 5, 1),
  slowrugHistoryHours: numEnv("SLOWRUG_HISTORY_HOURS", 6, 0.01),
  slowrugHistoryMaxPools: Math.floor(numEnv("SLOWRUG_HISTORY_MAX_POOLS", 300, 1)),
  // 💸 skor printing (informatif di semua pesan, bukan filter lolos)
  printModalSol: numEnv("PRINT_MODAL_SOL", 1),
  printSolPriceUsd: numEnv("PRINT_SOL_PRICE_USD", 0), // fallback bila data pool tanpa harga SOL
  printKuatPctHour: numEnv("PRINT_KUAT_PCT_HOUR", 0.3), // %/jam modal
  printSedangPctHour: numEnv("PRINT_SEDANG_PCT_HOUR", 0.1),
  printActiveRiskMax: numEnv("PRINT_ACTIVE_RISK_MAX", 3_000),
  printActiveSweetMin: numEnv("PRINT_ACTIVE_SWEET_MIN", 5_000),
  printActiveSweetMax: numEnv("PRINT_ACTIVE_SWEET_MAX", 20_000),
  printActiveRemahMin: numEnv("PRINT_ACTIVE_REMAH_MIN", 100_000),
  // 📐 saran range fleksibel (informatif, sama dengan bot paper;
  // pengali/batas per tipe di FLEX_RANGE_DEFAULTS, plafon bin di sini)
  rangeMaxBins: Math.floor(numEnv("RANGE_MAX_BINS", 69, 1)),
  rangeVolaMultScale: numEnv("RANGE_VOLA_MULT_SCALE", 1),
  // 💧 gate volume basah (semua tipe): volume 30m pool minimal
  // sekian persen dari active TVL pool; 0 = mati.
  wetVolTvl30MinPct: numEnv("WET_VOL_TVL_30M_MIN_PCT", 10),
  // 🆕 fetch data 30m per alamat khusus kandidat new pool yang lolos
  // filter lain tapi belum ada di daftar trending 30m.
  newTf30FetchMax: Math.floor(numEnv("NEW_TF30_FETCH_MAX", 8)),
  newTf30CacheMin: numEnv("NEW_TF30_CACHE_MIN", 5),
  // 🧾 Gate fees/TVL (filter Mulyo 20 Des 2026, semua sinyal entry,
  // dump peringatan tidak digate): A total fees >= 1 SOL per $10rb
  // mcap (mcap $100rb -> min 10 SOL, $1jt -> min 100 SOL); B total
  // TVL semua pool Meteora token < 10% mcap (gabungan, bukan 1 pool).
  feesGateEnabled: boolEnv("FEES_GATE_ENABLED", true),
  feesMinSolPer10kMcap: numEnv("FEES_MIN_SOL_PER_10K_MCAP", 1),
  meteoraTvlMaxPctMcap: numEnv("METEORA_TVL_MAX_PCT_MCAP", 10),
  feesGateCacheMin: numEnv("FEES_GATE_CACHE_MIN", 10),
  feesGateMaxPages: Math.floor(numEnv("FEES_GATE_MAX_PAGES", 4, 1)),
  // 🔎 analisis tempel CA di Telegram (mode --loop)
  // 🟢 migrasi kuat DEGEN spot (bukan DLMM): ambang penilaian Ember,
  // semua bisa diubah env. Liq band sehat 3-60% mcap, anti-wash ketat.
  migrasiEnabled: boolEnv("MIGRASI_ENABLED", true),
  migrasiNarrativeMin: numEnv("MIGRASI_NARRATIVE_MIN", 70),
  migrasiScoreMin: numEnv("MIGRASI_SCORE_MIN", 70),
  migrasiVol5mMin: numEnv("MIGRASI_VOL5M_MIN", 5_000),
  migrasiVol1hMin: numEnv("MIGRASI_VOL1H_MIN", 25_000),
  migrasiMinLiq: numEnv("MIGRASI_MIN_LIQ", 20_000),
  migrasiLiqMcapMinPct: numEnv("MIGRASI_LIQ_MCAP_MIN_PCT", 3),
  migrasiLiqMcapMaxPct: numEnv("MIGRASI_LIQ_MCAP_MAX_PCT", 60),
  migrasiLiqChange1hMinPct: numEnv("MIGRASI_LIQ_CHANGE_1H_MIN_PCT", -10, -100),
  migrasiLiqChange24hMinPct: numEnv("MIGRASI_LIQ_CHANGE_24H_MIN_PCT", -25, -100),
  migrasiMcapMin: numEnv("MIGRASI_MCAP_MIN", 50_000),
  migrasiMcapMax: numEnv("MIGRASI_MCAP_MAX", 5_000_000),
  migrasiMinTx: numEnv("MIGRASI_MIN_TX", 20),
  migrasiBuyRatioMin: numEnv("MIGRASI_BUY_RATIO_MIN", 50),
  migrasiBuyRatioMax: numEnv("MIGRASI_BUY_RATIO_MAX", 80),
  migrasiPrice5mMinPct: numEnv("MIGRASI_PRICE5M_MIN_PCT", -5, -100),
  migrasiPrice1hMinPct: numEnv("MIGRASI_PRICE1H_MIN_PCT", -20, -100),
  migrasiMinHolders: numEnv("MIGRASI_MIN_HOLDERS", 500),
  migrasiHolderChange24hMinPct: numEnv("MIGRASI_HOLDER_CHANGE_24H_MIN_PCT", -2, -100),
  migrasiTop10Max: numEnv("MIGRASI_TOP10_MAX", 35),
  migrasiDevMax: numEnv("MIGRASI_DEV_MAX", 3),
  migrasiBotsMax: numEnv("MIGRASI_BOTS_MAX", 25),
  migrasiOrganicMin: numEnv("MIGRASI_ORGANIC_MIN", 55),
  migrasiSniperMax: numEnv("MIGRASI_SNIPER_MAX", 30),
  migrasiSniperPctMax: numEnv("MIGRASI_SNIPER_PCT_MAX", 10),
  migrasiOrganicVolShareMinPct: numEnv("MIGRASI_ORGANIC_VOL_SHARE_MIN_PCT", 20),
  migrasiWashAvgTxMax: numEnv("MIGRASI_WASH_AVG_TX_MAX", 2_500),
  migrasiUniqueTradersMin: numEnv("MIGRASI_UNIQUE_TRADERS_MIN", 15),
  migrasiTpPct: numEnv("MIGRASI_TP_PCT", 40),
  migrasiSlPct: numEnv("MIGRASI_SL_PCT", -20, -100),
  migrasiPositionSol: numEnv("MIGRASI_POSITION_SOL", 0.1),
  migrasiDiscoveryMax: Math.floor(numEnv("MIGRASI_DISCOVERY_MAX", 12)),
  migrasiEnrichMax: Math.floor(numEnv("MIGRASI_ENRICH_MAX", 12)),
  migrasiCacheMin: numEnv("MIGRASI_CACHE_MIN", 10),
  migrasiCooldownMs: numEnv("MIGRASI_COOLDOWN_MIN", 120) * 60_000,
  migrasiMaxPerScan: Math.floor(numEnv("MIGRASI_MAX_PER_SCAN", 2)),
  caEnabled: boolEnv("CA_ANALYSIS_ENABLED", true),
  caPollSec: numEnv("CA_POLL_SEC", 5, 2),
  caMaxPerPoll: Math.floor(numEnv("CA_MAX_PER_POLL", 3, 1)),
};

// Pair SOL saja (perintah Mulyo): satu sisi wrapped SOL, sisi lain
// bukan stablecoin. Stable dikenali dari mint dikenal, tag "stable"
// Jupiter/Meteora, atau simbol stable.
const SOL_MINT = "So11111111111111111111111111111111111111112";
const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
]);
const STABLE_SYMBOLS = new Set(["USDC","USDT","PYUSD","USD1","USDG","FDUSD","DAI","USDS","USDE","USDY","UXD","CASH","USDC.E","USDT.E"]);
const isStableSide = (side) => Boolean(side) && (
  STABLE_MINTS.has(side.mint) ||
  (side.tags || []).includes("stable") ||
  STABLE_SYMBOLS.has(String(side.symbol || "").toUpperCase()));
export function pairReject(pool) {
  if (!CFG.pairSolOnly || !pool) return null;
  const x = pool.pairX, y = pool.pairY;
  if (!x || !y) return "pair pool tidak diketahui";
  const label = (x.symbol || "?") + "/" + (y.symbol || "?");
  const xSol = x.mint === SOL_MINT, ySol = y.mint === SOL_MINT;
  if (xSol === ySol) return "pair bukan token/SOL (" + label + ")";
  const other = xSol ? y : x;
  if (isStableSide(other)) return "pair stable ditolak (" + label + ")";
  return null;
}

// 💧 Gate volume basah (semua tipe, perintah Mulyo): volume 30m pool
// minimal WET_VOL_TVL_30M_MIN_PCT (default 10%) dari active TVL pool
// — pool yang volumenya kering relatif terhadap likuiditas aktifnya
// tidak menghasilkan fee berarti. Volume 30m dari fetch Meteora
// timeframe=30m yang sudah ada (tf30.volume; tipe 5m memakai tf30
// pool DLMM terbaiknya bila pool itu ketemu di daftar 30m).
// Data 30m/active TVL tidak tersedia = DITOLAK (fail-closed),
// konsisten dengan curve/flip yang menolak tanpa data 30m; pool di
// luar daftar trending 30m (volume 30m <$100 atau di luar 200 pool
// teratas) praktis memang kering. Khusus kandidat new pool yang
// lolos filter lain, data 30m diambil per alamat pool
// (fetchNewPoolTf30) supaya pool sangat baru tidak mati hanya
// karena belum masuk daftar trending. WET_VOL_TVL_30M_MIN_PCT=0
// mematikan gate (dan fetch per alamatnya).
export function wetRatioPct(pool) {
  const vol30 = pool?.tf30?.volume, activeTvl = pool?.activeTvl;
  if (vol30 === null || vol30 === undefined ||
      activeTvl === null || activeTvl === undefined || activeTvl <= 0)
    return null;
  return (vol30 / activeTvl) * 100;
}
export function wetReject(pool) {
  if (!(CFG.wetVolTvl30MinPct > 0)) return null;
  const ratio = wetRatioPct(pool);
  if (ratio === null)
    return "data volume 30m/active TVL tidak tersedia (gate basah)";
  if (ratio < CFG.wetVolTvl30MinPct)
    return "volume 30m/active TVL " + ratio.toFixed(1) + "% < " +
      CFG.wetVolTvl30MinPct + "% (pool kering, gate basah)";
  return null;
}

// 🧾 Gate fees/TVL (filter Mulyo 20 Des 2026): selama dua filter
// utama lolos dan ada volume, tabrak. A: total fees (SOL) minimal
// 1 SOL per $10rb mcap. B: total TVL pool Meteora (gabungan semua
// pool token itu, bukan satu pool) di bawah 10% mcap. C (rata-rata
// harga beli top10 holder) TIDAK diterapkan: datanya tidak tersedia
// di API publik yang dipakai (Jupiter audit hanya % top holder,
// tanpa harga beli; GMGN holder butuh key/endpoint lain).
// Sumber A/B terprobe live 20 Des 2026: dlmm.datapi.meteora.ag dan
// damm-v2.datapi.meteora.ag /pools?query=<mint> mengembalikan semua
// pool DLMM/DAMM v2 token itu dengan tvl + cumulative_metrics.fees
// (fee kumulatif seumur pool, USD). PROXY: ini fee pool Meteora
// saja, BUKAN total fees token di semua venue (pump.fun/Raydium
// tidak termasuk; Jupiter field "fees" satuannya tidak jelas,
// pump.fun API mati) — jadi A lebih ketat dari total fees asli.
// Konversi USD->SOL memakai harga SOL data pool. Data tidak
// tersedia/gagal fetch = DITOLAK (fail-closed), konsisten gate lain.
const meteoraTotalsCache = new Map(); // token -> {atMs, totals}
export async function fetchMeteoraTokenTotals(token, nowMs, fetcher = fetchJson) {
  const hit = meteoraTotalsCache.get(token);
  if (hit && CFG.feesGateCacheMin > 0 &&
      nowMs - hit.atMs < CFG.feesGateCacheMin * 60000) return hit.totals;
  let tvlUsd = 0, feesUsd = 0, pools = 0, truncated = false;
  for (const host of ["dlmm.datapi.meteora.ag", "damm-v2.datapi.meteora.ag"]) {
    let total = null, fetched = 0;
    for (let page = 1; page <= CFG.feesGateMaxPages; page++) {
      const data = await fetcher("https://" + host +
        "/pools?page_size=100&page=" + page + "&query=" +
        encodeURIComponent(token), {}, 15000);
      const rows = Array.isArray(data?.data) ? data.data : [];
      total = num(data?.total);
      fetched += rows.length;
      for (const pool of rows) {
        if (!pool || pool.is_blacklisted === true) continue;
        if (pool.token_x?.address !== token && pool.token_y?.address !== token)
          continue; // query bisa cocok nama token lain
        tvlUsd += num(pool.tvl) ?? 0;
        feesUsd += num(pool.cumulative_metrics?.fees) ?? 0;
        pools++;
      }
      if (!rows.length || (total !== null && fetched >= total)) break;
      if (page === CFG.feesGateMaxPages && total !== null && fetched < total)
        truncated = true; // total TVL/fees belum lengkap
    }
  }
  const totals = { tvlUsd, feesUsd, pools, truncated };
  meteoraTotalsCache.set(token, { atMs: nowMs, totals });
  if (meteoraTotalsCache.size > 200)
    for (const k of [...meteoraTotalsCache.keys()].slice(0, meteoraTotalsCache.size - 200))
      meteoraTotalsCache.delete(k);
  return totals;
}
export function feesGateEval(c) {
  if (!CFG.feesGateEnabled) return { reason: null, info: null };
  const mcap = c?.mcap;
  if (mcap === null || mcap === undefined || !(mcap > 0))
    return { reason: "gate fees/TVL: mcap tidak tersedia", info: null };
  const t = c.meteoraTotals;
  if (!t) return { reason: "gate fees/TVL: data total fees/TVL Meteora tidak tersedia", info: null };
  const solPrice = c.dlmm?.solPriceUsd ?? c.solPriceUsd ??
    (CFG.printSolPriceUsd > 0 ? CFG.printSolPriceUsd : null);
  if (!solPrice || !(solPrice > 0))
    return { reason: "gate fees/TVL: harga SOL tidak tersedia", info: null };
  const feesSol = t.feesUsd / solPrice;
  const minFeesSol = mcap / 10_000 * CFG.feesMinSolPer10kMcap;
  const tvlMaxUsd = mcap * CFG.meteoraTvlMaxPctMcap / 100;
  const info = { feesSol, minFeesSol, tvlUsd: t.tvlUsd, tvlMaxUsd,
    pools: t.pools, truncated: t.truncated, solPriceUsd: solPrice };
  c.feesGate = info;
  if (feesSol < minFeesSol)
    return { reason: "gate fees: total fees Meteora " + feesSol.toFixed(2) +
      " SOL < min " + minFeesSol.toFixed(2) + " SOL (" +
      CFG.feesMinSolPer10kMcap + " SOL per $10rb mcap)", info };
  if (t.truncated)
    return { reason: "gate TVL: data pool Meteora tidak lengkap (>" +
      CFG.feesGateMaxPages * 100 + " pool, total TVL belum pasti)", info };
  if (!(t.tvlUsd < tvlMaxUsd))
    return { reason: "gate TVL: total TVL Meteora " + fmtUsd(t.tvlUsd) +
      " >= " + CFG.meteoraTvlMaxPctMcap + "% mcap (" + fmtUsd(tvlMaxUsd) + ")", info };
  return { reason: null, info };
}
export const feesGateReject = (c) => feesGateEval(c).reason;
export function feesGateLine(c) {
  if (!CFG.feesGateEnabled) return "🧾 Gate fees/TVL mati";
  const g = c?.feesGate;
  if (!g) return "🧾 Gate fees/TVL: data tidak tersedia";
  return "🧾 Fees Meteora total " + g.feesSol.toFixed(2) + " SOL (min " +
    g.minFeesSol.toFixed(2) + ") · TVL Meteora total " + fmtUsd(g.tvlUsd) +
    " (maks <" + CFG.meteoraTvlMaxPctMcap + "% mcap = " + fmtUsd(g.tvlMaxUsd) +
    ", " + g.pools + " pool) — lolos gate fees/TVL" +
    " (fee kumulatif pool Meteora saja, bukan semua venue)";
}

// Angka API saja: ""/true/[] bukan 0/1 (Number("")===0 membuat field
// kosong lolos sebagai dev/top/bots 0%).
const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtUsd = (v) => v === null || v === undefined ? "?" :
  v >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "jt" :
  v >= 1e3 ? "$" + (v / 1e3).toFixed(1) + "rb" : "$" + Math.round(v);
const fmtPct = (v) => v === null || v === undefined ? "?" : (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
const fmtAge = (ms) => {
  if (ms === null) return "?";
  const m = Math.floor(ms / 60000);
  if (m < 60) return m + " mnt";
  const h = Math.floor(m / 60);
  return h < 48 ? h + " jam" : Math.floor(h / 24) + " hari";
};

// URL Telegram memuat token bot di path (/bot<TOKEN>/...): jangan
// pernah mencetak URL mentah ke log/error.
export const redactUrl = (url) =>
  String(url).split("?")[0].replace(/\/bot[^/]+\//g, "/bot***/");
async function fetchJson(url, opts = {}, timeoutMs = 20000) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const err = new Error("HTTP " + res.status + " " + redactUrl(url));
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// ------------------------------------------------------------------ state
function loadState() {
  const fresh = { version: 2, alerted: {}, gmgnCooldownUntil: null, ticks: 0, history: {}, tgUpdateOffset: null };
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (!s || typeof s !== "object" || Array.isArray(s)) return fresh;
    // Sanitasi bentuk: state korup/edit manual tidak boleh membuat
    // setiap tick crash (mis. alerted berupa string).
    const alerted = {};
    if (s.alerted && typeof s.alerted === "object" && !Array.isArray(s.alerted))
      for (const [k, v] of Object.entries(s.alerted))
        if (Number.isFinite(v)) alerted[k] = v;
    const history = {};
    // v2: harga riwayat pool token_x=SOL kini dinormalisasi (dibalik);
    // titik lama orientasinya terbalik, buang supaya tidak memicu
    // sinyal slow-rug/bounce palsu sesudah upgrade.
    if (s.version === 2 && s.history && typeof s.history === "object" && !Array.isArray(s.history))
      for (const [k, pts] of Object.entries(s.history))
        if (Array.isArray(pts)) {
          const clean = pts.filter((p) => Array.isArray(p) &&
            Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]));
          if (clean.length) history[k] = clean;
        }
    return {
      version: 2, alerted, history,
      gmgnCooldownUntil: Number.isFinite(s.gmgnCooldownUntil) ? s.gmgnCooldownUntil : null,
      ticks: Number.isFinite(s.ticks) ? s.ticks : 0,
      tgUpdateOffset: Number.isFinite(s.tgUpdateOffset) ? s.tgUpdateOffset : null,
    };
  } catch { /* state baru */ }
  return fresh;
}
function saveState(state) {
  // Tmp unik per proses: dua tick yang lolos lock bersamaan tidak
  // saling menimpa file tmp yang sama. fsync sebelum rename supaya
  // cooldown yang sudah terkirim tidak hilang saat crash/power loss.
  const tmp = STATE_PATH + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify(state, null, 1));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, STATE_PATH);
}
// Lock berisi token pemilik; heartbeat memperbarui mtime selama tick
// jalan (tick sah bisa >3 menit saat API lambat: enrich Jupiter saja
// maks ~40x12 dtk) supaya lock-nya tidak dicuri tick lain. Release
// hanya menghapus lock milik sendiri.
function acquireLock() {
  const token = process.pid + ":" + crypto.randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_PATH, "wx");
      fs.writeFileSync(fd, token);
      fs.closeSync(fd);
      // Verifikasi kepemilikan: proses lain yang mencuri lock basi
      // pada saat yang sama bisa menimpa file ini.
      if (fs.readFileSync(LOCK_PATH, "utf8") === token) return token;
      return null;
    } catch {
      try { // lock basi > 3 menit tanpa heartbeat dibersihkan
        if (Date.now() - fs.statSync(LOCK_PATH).mtimeMs > 180_000) {
          fs.unlinkSync(LOCK_PATH);
          continue;
        }
      } catch { /* abaikan */ }
      return null;
    }
  }
  return null;
}
const lockOwned = (token) => {
  try { return fs.readFileSync(LOCK_PATH, "utf8") === token; } catch { return false; }
};
const touchLock = (token) => {
  try { if (lockOwned(token)) fs.utimesSync(LOCK_PATH, new Date(), new Date()); }
  catch { /* abaikan */ }
};
const releaseLock = (token) => {
  try { if (lockOwned(token)) fs.unlinkSync(LOCK_PATH); } catch { /* abaikan */ }
};

// ------------------------------------------------------------------ GMGN
export function extractGmgnRank(body) {
  const candidates = [body?.data?.rank, body?.data?.data?.rank, body?.rank, body?.data];
  for (const c of candidates) if (Array.isArray(c)) return c;
  return null;
}
async function fetchGmgnPump() {
  const params = new URLSearchParams({
    chain: "sol", interval: "5m", limit: "100", order_by: "volume",
    timestamp: String(Math.floor(Date.now() / 1000)),
    client_id: crypto.randomUUID(),
  });
  const res = await fetch("https://openapi.gmgn.ai/v1/market/rank?" + params, {
    headers: { "X-APIKEY": GMGN_API_KEY, accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    let code = null, message = null, resetAtMs = null;
    try {
      const body = await res.json();
      code = body?.code ?? body?.error?.code ?? null;
      message = body?.message ?? body?.error?.message ?? body?.msg ?? null;
      const ra = body?.reset_at ?? body?.data?.reset_at ?? body?.error?.reset_at;
      if (ra != null) resetAtMs = Number(ra) > 1e12 ? Number(ra) : Number(ra) * 1000;
    } catch { /* body bukan JSON */ }
    const hdr = res.headers.get("x-ratelimit-reset");
    if (resetAtMs === null && hdr) {
      const n = Number(hdr);
      if (Number.isFinite(n) && n > 0) resetAtMs = n > 1e12 ? n : n * 1000;
    }
    const err = new Error("GMGN HTTP " + res.status +
      (code ? " " + code : "") + (message ? ": " + String(message).slice(0, 120) : ""));
    err.status = res.status; err.resetAtMs = resetAtMs;
    throw err;
  }
  const data = await res.json();
  const rank = extractGmgnRank(data);
  if (!rank) return { candidates: [], status: "rank-tidak-terbaca" };
  const candidates = rank.filter((t) => t && typeof t === "object").map((t) => {
    const buys = num(t.buys ?? t.buy_count), sells = num(t.sells ?? t.sell_count);
    const created = num(t.creation_timestamp ?? t.open_timestamp ?? t.created_timestamp);
    return {
      source: "GMGN", token: t.address || t.token_address || null,
      symbol: t.symbol || "?", pool: null, dex: t.exchange || t.launchpad_platform || "GMGN",
      vol5m: num(t.volume), priceChg5m: num(t.price_change_percent5m ?? t.change5m ?? t.price_change_5m),
      buys, sells, tx: buys !== null && sells !== null ? buys + sells : num(t.swaps ?? t.swap_count),
      mcap: num(t.market_cap ?? t.marketcap), liq: num(t.liquidity),
      holders: num(t.holder_count ?? t.holders),
      sniperCount: num(t.sniper_count ?? t.snipers ?? t.sniperCount),
      sniperPct: num(t.sniper_percentage ?? t.sniper_pct),
      createdAtMs: created ? (created > 1e12 ? created : created * 1000) : null,
    };
  }).filter((c) => c.token);
  return { candidates, status: "aktif:" + candidates.length };
}

// ---------------------------------------------------------- GeckoTerminal
function geckoPool(p) {
  const a = p.attributes || {};
  const baseId = p.relationships?.base_token?.data?.id || "";
  const token = baseId.replace(/^solana_/, "") || null;
  const tx = a.transactions?.m5 || {};
  const buys = num(tx.buys), sells = num(tx.sells);
  return {
    source: "GeckoTerminal", token,
    symbol: (a.name || "?").split(" / ")[0],
    pool: (p.id || "").replace(/^solana_/, "") || null,
    dex: p.relationships?.dex?.data?.id || "?",
    vol5m: num(a.volume_usd?.m5), priceChg5m: num(a.price_change_percentage?.m5),
    buys, sells, tx: buys !== null && sells !== null ? buys + sells : null,
    uniqueTraders: num(tx.unique_traders),
    mcap: num(a.market_cap_usd ?? a.fdv_usd), liq: num(a.reserve_in_usd),
    holders: null,
    createdAtMs: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
  };
}
async function fetchGecko(kind) {
  const data = await fetchJson(
    "https://api.geckoterminal.com/api/v2/networks/solana/" + kind + "?page=1",
    { headers: { accept: "application/json" } });
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((p) => p && typeof p === "object").map(geckoPool).filter((c) => c.token);
}

// ---------------------------------------------------------------- Meteora
// Khusus DLMM: pool_type=dlmm selalu di filter server, dan pool_type
// dicek lagi di klien. fee_active_tvl_ratio dalam persen per 5m,
// bin_step di dlmm_params.bin_step (terprobe live 18 Des 2026).
export function meteoraPool(p) {
  // Orientasi pool tidak selalu token/SOL: sebagian pool token_x=SOL,
  // token_y=token (terprobe live 20 Des 2026: 10/186 pool 30m).
  // Tanpa normalisasi token kandidat jadi SOL (ditolak reversal/
  // curve/flip, atau alert pump/new atas nama SOL), pool tidak
  // ditemukan kandidat token aslinya, holders = holders SOL, dan
  // pool_price/max/min terbalik (pool_price = harga_x/harga_y).
  // Normalisasi: base = sisi non-SOL, harga dibalik ke token/SOL.
  const swapped = p.token_x?.address === SOL_MINT &&
    Boolean(p.token_y?.address) && p.token_y.address !== SOL_MINT;
  const base = swapped ? p.token_y : p.token_x;
  const inv = (v) => { const n = num(v); return n !== null && n > 0 ? 1 / n : null; };
  const chg = num(p.pool_price_change_pct);
  const tags = (t) => Array.isArray(t?.tags) ? t.tags : [];
  return {
    source: "Meteora", token: base?.address || null,
    symbol: base?.symbol || (p.name || "?").split("-")[0],
    pool: p.pool_address || null, dex: "meteora-dlmm", poolType: p.pool_type || null,
    blacklisted: p.is_blacklisted === true,
    vol5m: num(p.volume),
    priceChg5m: swapped && chg !== null && chg > -100
      ? (1 / (1 + chg / 100) - 1) * 100 : chg,
    buys: null, sells: null, tx: num(p.swap_count),
    uniqueTraders: num(p.unique_traders),
    mcap: num(base?.market_cap), liq: num(p.tvl), activeTvl: num(p.active_tvl),
    feeActiveTvlPct: num(p.fee_active_tvl_ratio),
    binStep: num(p.dlmm_params?.bin_step),
    holders: num(base?.holders) ?? (swapped ? null : num(p.base_token_holders)),
    poolPrice: swapped ? inv(p.pool_price) : num(p.pool_price),
    maxPrice: swapped ? inv(p.min_price) : num(p.max_price),
    minPrice: swapped ? inv(p.max_price) : num(p.min_price),
    volatility: num(p.volatility), volumeTvlRatioPct: num(p.volume_tvl_ratio),
    // base_token_holders_change_pct mengacu token_x; bila swapped itu
    // perubahan holder SOL, bukan token: tidak dipakai.
    holdersChangePct: swapped ? null : num(p.base_token_holders_change_pct),
    tvlChangePct: num(p.tvl_change_pct),
    uniqueLpsChangePct: num(p.unique_lps_change_pct),
    topHoldersPct: num(base?.top_holders_pct),
    devBalancePct: num(base?.dev_balance_pct),
    organicScore: num(base?.organic_score),
    createdAtMs: num(p.pool_created_at),
    mintAuthority: base?.has_mint_authority === true,
    freezeAuthority: base?.has_freeze_authority === true,
    pairX: { mint: p.token_x?.address || null, symbol: p.token_x?.symbol || null, tags: tags(p.token_x) },
    pairY: { mint: p.token_y?.address || null, symbol: p.token_y?.symbol || null, tags: tags(p.token_y) },
    // Harga SOL USD dari sisi SOL pool (token_x/token_y.price Meteora,
    // terprobe live 20 Des 2026) untuk estimasi modal skor printing.
    solPriceUsd: p.token_x?.address === SOL_MINT ? num(p.token_x?.price)
      : p.token_y?.address === SOL_MINT ? num(p.token_y?.price) : null,
  };
}
async function fetchMeteoraDlmm(kind, nowMs, timeframe = "5m") {
  const filters = kind === "new"
    ? "pool_type=dlmm&&pool_created_at>=" + (nowMs - CFG.newPoolMaxAgeMin * 60000) +
      "&&pool_created_at<=" + nowMs
    : "pool_type=dlmm&&volume>=" + (timeframe === "24h" ? 1000 : 100);
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=" +
    (timeframe === "5m" ? 100 : timeframe === "24h" ? 500 : 200) +
    "&timeframe=" + timeframe + "&category=" + kind + "&filter_by=" + encodeURIComponent(filters);
  const data = await fetchJson(url);
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((p) => p && typeof p === "object")
    .map(meteoraPool)
    .filter((c) => c.token && c.poolType === "dlmm" && !c.blacklisted);
}

// 🆕 Data 30m per alamat untuk kandidat new pool: pool sangat baru
// jarang masuk daftar trending 30m (volume 30m <$100 / di luar 200
// teratas), sehingga gate basah menolaknya hanya karena data tidak
// tersedia. Endpoint terprobe live 20 Des 2026: filter_by
// pool_address in [addr,...] + timeframe=30m mengembalikan volume
// 30m asli per pool (bukan proxy), bisa batch satu request.
// Hanya kandidat new yang lolos filter lain dan belum punya tf30;
// jumlah alamat dibatasi per tick, hasil di-cache di memori, error/
// 429 = kandidat itu tetap tanpa tf30 (fail-closed di gate basah),
// tipe lain tidak terpengaruh.
const newTf30Cache = new Map(); // pool -> {atMs, tf30, activeTvl}
const POOL_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export async function fetchNewPoolTf30(candidates, nowMs, maxFetch, cacheMin, fetcher = fetchJson) {
  const need = candidates.filter((c) =>
    c && POOL_ADDR_RE.test(c.pool || "") &&
    (c.tf30?.volume === null || c.tf30?.volume === undefined));
  if (!need.length) return { status: "tidak-perlu", fetched: 0, cacheHits: 0 };
  let cacheHits = 0;
  const toFetch = [];
  for (const c of need) {
    const hit = newTf30Cache.get(c.pool);
    if (hit && cacheMin > 0 && nowMs - hit.atMs < cacheMin * 60000) {
      c.tf30 = hit.tf30;
      if ((c.activeTvl === null || c.activeTvl === undefined || c.activeTvl <= 0) && hit.activeTvl > 0)
        c.activeTvl = hit.activeTvl;
      cacheHits++;
    } else toFetch.push(c);
  }
  const batch = toFetch.slice(0, Math.max(0, Math.floor(maxFetch)));
  if (!batch.length)
    return { status: cacheHits ? "cache" : "batas-fetch", fetched: 0, cacheHits };
  const filters = "pool_type=dlmm&&pool_address in [" +
    batch.map((c) => c.pool).join(",") + "]";
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=" +
    batch.length + "&timeframe=30m&category=trending&filter_by=" +
    encodeURIComponent(filters);
  let data;
  try { data = await fetcher(url, {}, 15000); }
  catch (e) {
    // 429/error: jangan retry tick ini, kandidat batch tetap
    // fail-closed; kandidat lain/tipe lain jalan terus.
    return { status: "gagal:" + String(e?.message || e).slice(0, 120),
      fetched: 0, cacheHits };
  }
  const byPool = new Map();
  for (const raw of (Array.isArray(data?.data) ? data.data : [])) {
    if (!raw || typeof raw !== "object") continue;
    const p = meteoraPool(raw);
    if (p.pool && p.poolType === "dlmm" && !p.blacklisted) byPool.set(p.pool, p);
  }
  let fetched = 0;
  for (const c of batch) {
    const p = byPool.get(c.pool);
    if (!p) continue; // tidak ketemu = tetap tanpa tf30, fail-closed
    c.tf30 = {
      feeActiveTvlPct: p.feeActiveTvlPct, volatility: p.volatility,
      priceChgPct: p.priceChg5m, volume: p.vol5m,
      volumeTvlRatioPct: p.volumeTvlRatioPct, swapCount: p.tx,
      source: "per-alamat",
    };
    if ((c.activeTvl === null || c.activeTvl === undefined || c.activeTvl <= 0) && p.activeTvl > 0)
      c.activeTvl = p.activeTvl;
    newTf30Cache.set(c.pool, { atMs: nowMs, tf30: c.tf30, activeTvl: p.activeTvl });
    fetched++;
  }
  if (newTf30Cache.size > 200) // buang entri tertua
    for (const k of [...newTf30Cache.keys()].slice(0, newTf30Cache.size - 200))
      newTf30Cache.delete(k);
  return { status: "ok", fetched, cacheHits, diminta: batch.length,
    dilewatiBatas: toFetch.length - batch.length };
}

// ------------------------------------------------------------------ filter
// Arah harga/volume bersama pump vs dump. Buy ratio dari Jupiter
// (volume) bila ada, fallback hitungan buy/sell tx.
export const buyRatioOf = (c) =>
  c.buyRatio5m !== null && c.buyRatio5m !== undefined ? c.buyRatio5m
  : c.buys !== null && c.buys !== undefined && c.sells !== null && c.sells !== undefined &&
    c.buys + c.sells > 0 ? (c.buys / (c.buys + c.sells)) * 100 : null;
export const price5mOf = (c) =>
  c.priceChg5m !== null && c.priceChg5m !== undefined ? c.priceChg5m
  : c.jup?.stats5m?.priceChange ?? null;
export const price1hOf = (c) => c.jup?.stats1h?.priceChange ?? null;
// 📉 Dump terdeteksi = alasan string; bukan dump = null. Syarat:
// pool DLMM pair token/SOL, volume 5m besar, harga jatuh tajam
// (5m, atau 1j tajam dengan 5m masih negatif), sell dominan.
// Likuiditas menyusut bukan syarat (sering tidak terukur), hanya
// ditampilkan di pesan bila ada.
export function dumpDetect(c) {
  if (!c.dlmm || c.token === SOL_MINT || pairReject(c.dlmm)) return null;
  if (c.vol5m === null || c.vol5m === undefined || c.vol5m < CFG.dumpVol5mMin) return null;
  const liq = c.dlmm.liq ?? c.liq;
  if (liq === null || liq === undefined || liq < CFG.dumpMinLiq) return null;
  if (c.tx === null || c.tx === undefined || c.tx < CFG.dumpMinTx) return null;
  if (c.tx > 0 && c.vol5m / c.tx > CFG.washAvgTxMax) return null;
  const p5 = price5mOf(c), p1 = price1hOf(c), buy = buyRatioOf(c);
  if (p5 === null) return null;
  const jatuh = p5 <= CFG.dumpPrice5mMaxPct ||
    (p1 !== null && p1 <= CFG.dumpPrice1hMaxPct && p5 < 0);
  if (!jatuh) return null;
  if (buy === null || buy > CFG.dumpBuyRatioMax) return null;
  return "dump: harga 5m " + fmtPct(p5) +
    (p1 !== null ? " / 1j " + fmtPct(p1) : "") +
    ", buy ratio 5m " + buy.toFixed(1) + "% (sell dominan), volume 5m " + fmtUsd(c.vol5m);
}
export function pumpReject(c, requireBuyRatio = false) {
  if (!c.dlmm) return "tidak punya pool DLMM";
  if (c.token === SOL_MINT) return "token adalah SOL";
  const pr = pairReject(c.dlmm);
  if (pr) return pr;
  if (c.vol5m === null || c.vol5m < CFG.pumpVol5mMin)
    return "volume 5m " + fmtUsd(c.vol5m) + " < " + fmtUsd(CFG.pumpVol5mMin);
  // Likuiditas yang dinilai pool DLMM-nya, bukan total token dari
  // GMGN/Gecko (token bisa likuid di Raydium tapi pool DLMM-nya
  // remah). Data hilang = tolak, bukan lolos diam-diam.
  const liq = c.dlmm.liq ?? c.liq;
  if (liq === null || liq === undefined || liq < CFG.pumpMinLiq)
    return "likuiditas pool DLMM " + fmtUsd(liq) + " < " + fmtUsd(CFG.pumpMinLiq);
  if (c.tx === null || c.tx === undefined || c.tx < CFG.pumpMinTx)
    return "tx 5m " + (c.tx ?? "?") + " < " + CFG.pumpMinTx + " (wash?)";
  if (c.tx > 0 && c.vol5m / c.tx > CFG.washAvgTxMax)
    return "rata-rata " + fmtUsd(c.vol5m / c.tx) + "/tx (wash)";
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return "mint/freeze authority aktif";
  // Arah sehat: volume besar + harga turun/sell dominan itu dump/
  // distribusi, bukan pump (perintah Mulyo bedain pump dan dump).
  const dump = dumpDetect(c);
  if (dump) return dump + " — bukan pump";
  const p5 = price5mOf(c);
  if (p5 === null) return "harga 5m tidak tersedia (arah pump tidak terverifikasi)";
  if (p5 <= CFG.pumpPrice5mMinPct)
    return "harga 5m " + fmtPct(p5) + " tidak naik sehat (bukan pump)";
  const buy = buyRatioOf(c);
  if (buy === null && requireBuyRatio)
    return "buy ratio 5m tidak tersedia (arah pump tidak terverifikasi)";
  if (buy !== null && buy <= CFG.pumpBuyRatioMin)
    return "buy ratio 5m " + buy.toFixed(1) + "% <= " + CFG.pumpBuyRatioMin +
      "% (sell dominan, bukan pump)";
  // Volume naik: vol 5m pool di atas rata-rata 5m dari volume 30m
  // pool yang sama, bila datanya ada.
  const poolVol5 = c.dlmm.vol5m, vol30 = c.dlmm.tf30?.volume;
  if (poolVol5 !== null && poolVol5 !== undefined && vol30 > 0 &&
      poolVol5 * 6 / vol30 < CFG.pumpVolSpikeMin)
    return "volume 5m pool tidak naik vs rata-rata 30m (spike " +
      (poolVol5 * 6 / vol30).toFixed(2) + "x < " + CFG.pumpVolSpikeMin + "x)";
  const wet = wetReject(c.dlmm);
  if (wet) return wet;
  return null;
}
export function newPoolReject(c, nowMs, skipWet = false) {
  if (c.poolType !== "dlmm") return "bukan pool DLMM";
  if (c.token === SOL_MINT) return "token adalah SOL";
  const pr = pairReject(c);
  if (pr) return pr;
  if (c.createdAtMs === null) return "umur pool tidak diketahui";
  const ageMin = (nowMs - c.createdAtMs) / 60000;
  if (ageMin < 0 || ageMin > CFG.newPoolMaxAgeMin)
    return "umur pool " + ageMin.toFixed(0) + " mnt > " + CFG.newPoolMaxAgeMin + " mnt";
  if (c.liq === null || c.liq < CFG.newPoolMinLiq)
    return "likuiditas " + fmtUsd(c.liq) + " < " + fmtUsd(CFG.newPoolMinLiq);
  if (c.tx === null || c.tx === undefined || c.tx < CFG.newPoolMinTx5m)
    return "tx 5m " + (c.tx ?? "?") + " < " + CFG.newPoolMinTx5m;
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return "mint/freeze authority aktif";
  if (!skipWet) {
    const wet = wetReject(c);
    if (wet) return wet;
  }
  return null;
}

// ---------------------------------------------------------------- Jupiter
// Audit + stats untuk kandidat yang lolos filter dasar saja (hemat
// rate limit): buy ratio 5m dari buyVolume/sellVolume, bots %,
// organic score, dan bleed likuiditas/harga/holder 1j/6j/24j untuk
// deteksi slow rug. Best-effort: gagal = null, filter memakai data
// Meteora/GMGN/Gecko yang ada.
async function fetchJupiterAsset(mint, fetcher = fetchJson) {
  const data = await fetcher(
    "https://datapi.jup.ag/v1/assets/search?query=" + encodeURIComponent(mint), {}, 12000);
  // Hanya hasil yang id-nya persis mint ini. Fallback data[0] bisa
  // menempelkan buy ratio/bots/authority token LAIN ke kandidat.
  return (Array.isArray(data) ? data : [data]).find((x) => x?.id === mint) || null;
}
export function parseJupiter(t) {
  if (!t) return null;
  const bv = num(t.stats5m?.buyVolume), sv = num(t.stats5m?.sellVolume);
  const st = (s) => s ? {
    priceChange: num(s.priceChange), liquidityChange: num(s.liquidityChange),
    holderChange: num(s.holderChange),
  } : null;
  return {
    buyRatio5m: bv !== null && sv !== null && bv + sv > 0 ? (bv / (bv + sv)) * 100 : null,
    botsPct: num(t.audit?.botHoldersPercentage),
    organicScore: num(t.organicScore),
    topHoldersPct: num(t.audit?.topHoldersPercentage),
    authorityActive: t.audit?.mintAuthorityDisabled === false ||
      t.audit?.freezeAuthorityDisabled === false,
    stats5m: st(t.stats5m), stats1h: st(t.stats1h), stats6h: st(t.stats6h), stats24h: st(t.stats24h),
  };
}
async function fetchJupiter(mint) {
  return parseJupiter(await fetchJupiterAsset(mint));
}

// ------------------------------------------------------- ♻️ reversal
// Pullback sehat: turun 30-60% dari high (proxy max_price 24j pool
// DLMM terbaik), volume jual melemah (harga 5m tidak jatuh bebas),
// buyer kembali (buy ratio 5m > 50%), holder stabil, LP tidak
// exodus, fee pool tetap tinggi. Ini tanda probabilitas, bukan
// kepastian reversal.
export function reversalReject(c, nowMs) {
  if (!c.dlmm) return "tidak punya pool DLMM";
  if (c.token === SOL_MINT) return "token adalah SOL";
  const pr = pairReject(c.dlmm);
  if (pr) return pr;
  const d = c.dlmm, tf = d.tf24;
  if (!tf || tf.maxPrice === null || tf.poolPrice === null || tf.maxPrice <= 0)
    return "data high 24j tidak tersedia";
  const drop = (1 - tf.poolPrice / tf.maxPrice) * 100;
  c.dropFromHighPct = drop;
  if (drop < CFG.revDropMinPct)
    return "turun dari high 24j " + drop.toFixed(1) + "% < " + CFG.revDropMinPct + "% (belum pullback)";
  if (drop > CFG.revDropMaxPct)
    return "turun dari high 24j " + drop.toFixed(1) + "% > " + CFG.revDropMaxPct + "% (terlalu dalam, reversal turun?)";
  if (d.createdAtMs === null || d.createdAtMs === undefined)
    return "umur pool tidak diketahui";
  if ((nowMs - d.createdAtMs) / 60000 < CFG.revMinPoolAgeMin)
    return "pool terlalu muda untuk pullback";
  if (c.vol5m === null || c.vol5m < CFG.revVol5mMin)
    return "volume 5m " + fmtUsd(c.vol5m) + " < " + fmtUsd(CFG.revVol5mMin);
  if (d.liq === null || d.liq < CFG.revMinLiq)
    return "likuiditas pool " + fmtUsd(d.liq) + " < " + fmtUsd(CFG.revMinLiq);
  if (c.tx !== null && c.tx < CFG.revMinTx) return "tx 5m " + c.tx + " < " + CFG.revMinTx;
  if (c.tx !== null && c.tx > 0 && c.vol5m / c.tx > CFG.washAvgTxMax)
    return "rata-rata " + fmtUsd(c.vol5m / c.tx) + "/tx (wash)";
  if (c.mcap !== null && c.mcap < CFG.revMinMcap)
    return "mcap " + fmtUsd(c.mcap) + " < " + fmtUsd(CFG.revMinMcap);
  if (d.feeActiveTvlPct === null || d.feeActiveTvlPct < CFG.revFeeMinPct)
    return "fee/activeTVL " + (d.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/5m < " + CFG.revFeeMinPct + "%";
  if (c.priceChg5m !== null && c.priceChg5m < CFG.revPrice5mMinPct)
    return "harga 5m " + fmtPct(c.priceChg5m) + " masih jatuh bebas";
  if (c.priceChg5m !== null && c.priceChg5m > CFG.revPrice5mMaxPct)
    return "harga 5m " + fmtPct(c.priceChg5m) + " sudah kabur naik";
  if (c.buyRatio5m === null || c.buyRatio5m === undefined)
    return "buy ratio 5m tidak tersedia";
  if (c.buyRatio5m <= CFG.revBuyRatioMin)
    return "buy ratio 5m " + c.buyRatio5m.toFixed(1) + "% <= " + CFG.revBuyRatioMin + "% (buyer belum kembali)";
  if (c.holders !== null && c.holders < CFG.revMinHolders)
    return "holders " + c.holders + " < " + CFG.revMinHolders;
  if (tf.holdersChangePct !== null && tf.holdersChangePct < CFG.revHoldersChangeMinPct)
    return "holders 24j " + fmtPct(tf.holdersChangePct) + " (distribusi)";
  if (tf.uniqueLpsChangePct !== null && tf.uniqueLpsChangePct < CFG.revUniqueLpsChangeMinPct)
    return "unique LP 24j " + fmtPct(tf.uniqueLpsChangePct) + " (LP exodus)";
  const top = c.topHoldersPct ?? d.topHoldersPct;
  if (top !== null && top !== undefined && top > CFG.revTop10Max)
    return "top holder " + top.toFixed(1) + "% > " + CFG.revTop10Max + "%";
  if (d.devBalancePct !== null && d.devBalancePct > CFG.revDevMax)
    return "dev balance " + d.devBalancePct.toFixed(2) + "% > " + CFG.revDevMax + "%";
  if (c.botsPct !== null && c.botsPct !== undefined && c.botsPct > CFG.revBotsMax)
    return "bots " + c.botsPct.toFixed(1) + "% > " + CFG.revBotsMax + "%";
  const organic = c.organicScore ?? d.organicScore;
  if (organic !== null && organic !== undefined && organic < CFG.revOrganicMin)
    return "organic score " + organic.toFixed(0) + " < " + CFG.revOrganicMin;
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return "mint/freeze authority aktif";
  const wet = wetReject(c.dlmm);
  if (wet) return wet;
  return null;
}

// ------------------------------------------------------- 🎣 curve
// Curve cocok saat harga sideways/range-bound bolak-balik di tengah
// range: likuiditas menumpuk di tengah, fee osilasi paling deras.
// Syarat: pool matang (>=24 jam), harga 30m/1j/6j/24j bergerak kecil
// (bukan tren kuat, bukan token baru pump), volatilitas 30m band
// rendah-sedang, harga di tengah range 24j (min/max_price), fee/
// activeTVL tinggi >=0,15%/30m (setara rata-rata 0,025%/5m),
// volume/TVL sehat. Bukan jaminan fee > impermanent loss.
export function curveReject(c, nowMs) {
  if (!c.dlmm) return "tidak punya pool DLMM";
  if (c.token === SOL_MINT) return "token adalah SOL";
  const pr = pairReject(c.dlmm);
  if (pr) return pr;
  const d = c.dlmm, t30 = d.tf30, t24 = d.tf24;
  if (!t30) return "data 30m pool tidak tersedia";
  if (!t24 || t24.maxPrice === null || t24.minPrice === null ||
      t24.poolPrice === null || t24.maxPrice <= t24.minPrice || t24.minPrice <= 0)
    return "data range 24j tidak tersedia";
  if (d.createdAtMs === null) return "umur pool tidak diketahui";
  const ageHours = (nowMs - d.createdAtMs) / 3600000;
  if (ageHours < CFG.curveMinPoolAgeHours)
    return "pool umur " + ageHours.toFixed(1) + " jam < " + CFG.curveMinPoolAgeHours + " jam (belum matang)";
  if (d.liq === null || d.liq < CFG.curveMinLiq)
    return "likuiditas pool " + fmtUsd(d.liq) + " < " + fmtUsd(CFG.curveMinLiq);
  if (d.activeTvl !== null && d.activeTvl !== undefined && d.activeTvl < CFG.curveMinActiveTvl)
    return "active TVL " + fmtUsd(d.activeTvl) + " < " + fmtUsd(CFG.curveMinActiveTvl);
  if (t30.feeActiveTvlPct === null || t30.feeActiveTvlPct < CFG.curveFee30MinPct)
    return "fee/activeTVL " + (t30.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/30m < " + CFG.curveFee30MinPct + "%";
  const sideways = (label, v, max) => v !== null && v !== undefined && Math.abs(v) > max
    ? "harga " + label + " " + fmtPct(v) + " (tren, bukan sideways)" : null;
  const trend = sideways("30m", t30.priceChgPct, CFG.curvePrice30mMaxAbsPct) ||
    sideways("24j", t24.priceChgPct, CFG.curvePrice24hMaxAbsPct) ||
    sideways("1j", c.jup?.stats1h?.priceChange, CFG.curvePrice1hMaxAbsPct) ||
    sideways("6j", c.jup?.stats6h?.priceChange, CFG.curvePrice6hMaxAbsPct);
  if (trend) return trend;
  if (t30.volatility === null || t30.volatility < CFG.curveVola30Min)
    return "volatilitas 30m " + (t30.volatility?.toFixed(2) ?? "?") + " < " + CFG.curveVola30Min + " (terlalu mati)";
  if (t30.volatility > CFG.curveVola30Max)
    return "volatilitas 30m " + t30.volatility.toFixed(2) + " > " + CFG.curveVola30Max + " (terlalu liar untuk curve)";
  if (t24.volatility !== null && t24.volatility !== undefined && t24.volatility > CFG.curveVola24Max)
    return "volatilitas 24j " + t24.volatility.toFixed(2) + " > " + CFG.curveVola24Max;
  const rangePos = ((t24.poolPrice - t24.minPrice) / (t24.maxPrice - t24.minPrice)) * 100;
  const rangeWidthPct = (t24.maxPrice / t24.minPrice - 1) * 100;
  c.curveRangePosPct = rangePos;
  c.curveRangeWidthPct = rangeWidthPct;
  if (rangePos < CFG.curveRangePosMin || rangePos > CFG.curveRangePosMax)
    return "harga di " + rangePos.toFixed(0) + "% range 24j (di tepi, bukan tengah)";
  if (rangeWidthPct > CFG.curveRangeWidth24MaxPct)
    return "lebar range 24j " + rangeWidthPct.toFixed(0) + "% > " + CFG.curveRangeWidth24MaxPct + "% (bukan range-bound)";
  if (t30.volumeTvlRatioPct !== null && t30.volumeTvlRatioPct !== undefined &&
      t30.volumeTvlRatioPct < CFG.curveVolTvl30MinPct)
    return "volume/TVL 30m " + t30.volumeTvlRatioPct.toFixed(2) + "% < " + CFG.curveVolTvl30MinPct + "%";
  if (t30.swapCount !== null && t30.swapCount !== undefined && t30.swapCount < CFG.curveMinTx30m)
    return "tx 30m " + t30.swapCount + " < " + CFG.curveMinTx30m;
  if (t30.swapCount > 0 && t30.volume !== null && t30.volume / t30.swapCount > CFG.washAvgTxMax)
    return "rata-rata " + fmtUsd(t30.volume / t30.swapCount) + "/tx 30m (wash)";
  if (c.holders !== null && c.holders !== undefined && c.holders < CFG.curveMinHolders)
    return "holders " + c.holders + " < " + CFG.curveMinHolders;
  if (c.mcap !== null && c.mcap !== undefined && c.mcap < CFG.curveMinMcap)
    return "mcap " + fmtUsd(c.mcap) + " < " + fmtUsd(CFG.curveMinMcap);
  if (t24.holdersChangePct !== null && t24.holdersChangePct !== undefined && t24.holdersChangePct < -5)
    return "holders 24j " + fmtPct(t24.holdersChangePct) + " (distribusi)";
  if (t24.uniqueLpsChangePct !== null && t24.uniqueLpsChangePct !== undefined && t24.uniqueLpsChangePct < -20)
    return "unique LP 24j " + fmtPct(t24.uniqueLpsChangePct) + " (LP exodus)";
  const top = c.topHoldersPct ?? d.topHoldersPct;
  if (top !== null && top !== undefined && top > CFG.curveTop10Max)
    return "top holder " + top.toFixed(1) + "% > " + CFG.curveTop10Max + "%";
  if (d.devBalancePct !== null && d.devBalancePct !== undefined && d.devBalancePct > CFG.curveDevMax)
    return "dev balance " + d.devBalancePct.toFixed(2) + "% > " + CFG.curveDevMax + "%";
  if (c.botsPct !== null && c.botsPct !== undefined && c.botsPct > CFG.curveBotsMax)
    return "bots " + c.botsPct.toFixed(1) + "% > " + CFG.curveBotsMax + "%";
  const organic = c.organicScore ?? d.organicScore;
  if (organic !== null && organic !== undefined && organic < CFG.curveOrganicMin)
    return "organic score " + organic.toFixed(0) + " < " + CFG.curveOrganicMin;
  if (c.buyRatio5m !== null && c.buyRatio5m !== undefined &&
      (c.buyRatio5m < CFG.curveBuyRatioMin || c.buyRatio5m > CFG.curveBuyRatioMax))
    return "buy ratio 5m " + c.buyRatio5m.toFixed(1) + "% (bias arah kuat, bukan osilasi)";
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return "mint/freeze authority aktif";
  const wet = wetReject(c.dlmm);
  if (wet) return wet;
  return null;
}

// ------------------------------------------------------- 🔄 bid-ask flip
// Flip memanen osilasi dua kaki: bid SOL di bawah harga, setelah
// pantul flip jadi ask token di atas harga. Syarat: range 24j jelas
// lebar 15-40% (proxy min/max_price timeframe 24j, BUKAN bukti
// pantulan support-resistance 2-3x persis), fee/activeTVL tinggi
// >=0,15%/30m (tiap flip bayar biaya), volatilitas 30m band 2-6
// (amplitudo cukup, tidak liar), harga 30m/1j/6j/24j tidak bergerak
// satu arah melebihi lebar range (tren membunuh flip), volume dua
// arah (buy ratio 35-65%), likuiditas/holder/unique LP stabil.
// Bila riwayat harga state cukup (>=6 titik, rentang >=60 mnt),
// arah gerak harga harus berganti >= FLIP_MIN_BOUNCES kali — itu
// bukti osilasi terukur; riwayat belum cukup = lolos proxy range
// saja, dinyatakan di pesan. Bukan jaminan fee > biaya flip + IL.
export function countBounces(historyPoints) {
  const pts = (historyPoints || []).filter((p) => p[2] > 0);
  if (pts.length < 6) return null;
  const spanMin = (pts[pts.length - 1][0] - pts[0][0]) / 60000;
  if (spanMin < 60) return null;
  let dir = 0, bounces = 0;
  for (let i = 1; i < pts.length; i++) {
    const chg = (pts[i][2] / pts[i - 1][2] - 1) * 100;
    if (Math.abs(chg) < 0.5) continue; // gerak kecil = noise
    const d = chg > 0 ? 1 : -1;
    if (dir !== 0 && d !== dir) bounces++;
    dir = d;
  }
  return bounces;
}
export function flipReject(c, nowMs, historyPoints) {
  if (!c.dlmm) return "tidak punya pool DLMM";
  if (c.token === SOL_MINT) return "token adalah SOL";
  const pr = pairReject(c.dlmm);
  if (pr) return pr;
  const d = c.dlmm, t30 = d.tf30, t24 = d.tf24;
  if (!t30) return "data 30m pool tidak tersedia";
  if (!t24 || t24.maxPrice === null || t24.minPrice === null ||
      t24.poolPrice === null || t24.maxPrice <= t24.minPrice || t24.minPrice <= 0)
    return "data range 24j tidak tersedia";
  if (d.createdAtMs === null) return "umur pool tidak diketahui";
  const ageHours = (nowMs - d.createdAtMs) / 3600000;
  if (ageHours < CFG.flipMinPoolAgeHours)
    return "pool umur " + ageHours.toFixed(1) + " jam < " + CFG.flipMinPoolAgeHours + " jam (range belum terbukti)";
  if (d.liq === null || d.liq < CFG.flipMinLiq)
    return "likuiditas pool " + fmtUsd(d.liq) + " < " + fmtUsd(CFG.flipMinLiq);
  if (d.activeTvl !== null && d.activeTvl !== undefined && d.activeTvl < CFG.flipMinActiveTvl)
    return "active TVL " + fmtUsd(d.activeTvl) + " < " + fmtUsd(CFG.flipMinActiveTvl);
  if (t30.feeActiveTvlPct === null || t30.feeActiveTvlPct < CFG.flipFee30MinPct)
    return "fee/activeTVL " + (t30.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/30m < " + CFG.flipFee30MinPct + "% (fee habis di biaya flip)";
  const rangePos = ((t24.poolPrice - t24.minPrice) / (t24.maxPrice - t24.minPrice)) * 100;
  const rangeWidthPct = (t24.maxPrice / t24.minPrice - 1) * 100;
  c.flipRangePosPct = rangePos;
  c.flipRangeWidthPct = rangeWidthPct;
  if (rangeWidthPct < CFG.flipRangeWidthMinPct)
    return "lebar range 24j " + rangeWidthPct.toFixed(0) + "% < " + CFG.flipRangeWidthMinPct + "% (amplitudo kurang, tidak layak flip)";
  if (rangeWidthPct > CFG.flipRangeWidthMaxPct)
    return "lebar range 24j " + rangeWidthPct.toFixed(0) + "% > " + CFG.flipRangeWidthMaxPct + "% (bukan range, tren liar)";
  if (rangePos < CFG.flipRangePosMin || rangePos > CFG.flipRangePosMax)
    return "harga di " + rangePos.toFixed(0) + "% range 24j (di tepi ekstrem, lantai/atap bisa jebol)";
  if (t30.volatility === null || t30.volatility < CFG.flipVola30Min)
    return "volatilitas 30m " + (t30.volatility?.toFixed(2) ?? "?") + " < " + CFG.flipVola30Min + " (osilasi terlalu sempit)";
  if (t30.volatility > CFG.flipVola30Max)
    return "volatilitas 30m " + t30.volatility.toFixed(2) + " > " + CFG.flipVola30Max + " (terlalu liar untuk flip)";
  const trend = (label, v, max) => v !== null && v !== undefined && Math.abs(v) > max
    ? "harga " + label + " " + fmtPct(v) + " (tren satu arah, flip nyangkut)" : null;
  const tr = trend("30m", t30.priceChgPct, CFG.flipPrice30mMaxAbsPct) ||
    trend("24j", t24.priceChgPct, Math.min(CFG.flipPrice24hMaxAbsPct, rangeWidthPct)) ||
    trend("1j", c.jup?.stats1h?.priceChange, CFG.flipPrice1hMaxAbsPct) ||
    trend("6j", c.jup?.stats6h?.priceChange, CFG.flipPrice6hMaxAbsPct);
  if (tr) return tr;
  const bounces = countBounces(historyPoints);
  c.flipBounces = bounces;
  if (bounces !== null && bounces < CFG.flipMinBounces)
    return "riwayat harga baru " + bounces + "x ganti arah < " + CFG.flipMinBounces + "x (belum terbukti osilasi)";
  if (t30.volumeTvlRatioPct !== null && t30.volumeTvlRatioPct !== undefined &&
      t30.volumeTvlRatioPct < CFG.flipVolTvl30MinPct)
    return "volume/TVL 30m " + t30.volumeTvlRatioPct.toFixed(2) + "% < " + CFG.flipVolTvl30MinPct + "%";
  if (t30.swapCount !== null && t30.swapCount !== undefined && t30.swapCount < CFG.flipMinTx30m)
    return "tx 30m " + t30.swapCount + " < " + CFG.flipMinTx30m;
  if (t30.swapCount > 0 && t30.volume !== null && t30.volume / t30.swapCount > CFG.washAvgTxMax)
    return "rata-rata " + fmtUsd(t30.volume / t30.swapCount) + "/tx 30m (wash)";
  if (c.holders !== null && c.holders !== undefined && c.holders < CFG.flipMinHolders)
    return "holders " + c.holders + " < " + CFG.flipMinHolders;
  if (c.mcap !== null && c.mcap !== undefined && c.mcap < CFG.flipMinMcap)
    return "mcap " + fmtUsd(c.mcap) + " < " + fmtUsd(CFG.flipMinMcap);
  if (t24.holdersChangePct !== null && t24.holdersChangePct !== undefined &&
      t24.holdersChangePct < CFG.flipHoldersChangeMinPct)
    return "holders 24j " + fmtPct(t24.holdersChangePct) + " (distribusi, lantai range rapuh)";
  if (t24.uniqueLpsChangePct !== null && t24.uniqueLpsChangePct !== undefined &&
      t24.uniqueLpsChangePct < CFG.flipUniqueLpsChangeMinPct)
    return "unique LP 24j " + fmtPct(t24.uniqueLpsChangePct) + " (LP exodus, lantai range rapuh)";
  const top = c.topHoldersPct ?? d.topHoldersPct;
  if (top !== null && top !== undefined && top > CFG.flipTop10Max)
    return "top holder " + top.toFixed(1) + "% > " + CFG.flipTop10Max + "%";
  if (d.devBalancePct !== null && d.devBalancePct !== undefined && d.devBalancePct > CFG.flipDevMax)
    return "dev balance " + d.devBalancePct.toFixed(2) + "% > " + CFG.flipDevMax + "%";
  if (c.botsPct !== null && c.botsPct !== undefined && c.botsPct > CFG.flipBotsMax)
    return "bots " + c.botsPct.toFixed(1) + "% > " + CFG.flipBotsMax + "%";
  const organic = c.organicScore ?? d.organicScore;
  if (organic !== null && organic !== undefined && organic < CFG.flipOrganicMin)
    return "organic score " + organic.toFixed(0) + " < " + CFG.flipOrganicMin;
  if (c.buyRatio5m !== null && c.buyRatio5m !== undefined &&
      (c.buyRatio5m < CFG.flipBuyRatioMin || c.buyRatio5m > CFG.flipBuyRatioMax))
    return "buy ratio 5m " + c.buyRatio5m.toFixed(1) + "% (volume satu arah, bukan osilasi)";
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return "mint/freeze authority aktif";
  const wet = wetReject(c.dlmm);
  if (wet) return wet;
  return null;
}

// ------------------------------------------------------- anti-slow-rug
// Slow rug = likuiditas dikuras bertahap: bleed likuiditas+harga
// 1j/6j/24j (Jupiter), holder turun perlahan, LP menyusut, buy ratio
// lemah, wash (volume besar vs likuiditas tapi harga turun), dan
// riwayat pool di state (likuiditas+harga turun bertahap antar tick).
// Hard reject: organic rendah, bots/top/dev tinggi. Selain itu perlu
// >= SLOWRUG_MIN_SIGNALS sinyal pola. Deteksi permukaan, bukan
// kepastian — tanpa riwayat on-chain penuh.
export function slowrugReject(c, historyPoints, nowMs) {
  if (!CFG.slowrugEnabled) return null;
  const d = c.dlmm || c;
  const organic = c.organicScore ?? d.organicScore;
  if (organic !== null && organic !== undefined && organic < CFG.slowrugOrganicMin)
    return "slowrug: organic score " + organic.toFixed(0) + " < " + CFG.slowrugOrganicMin;
  if (c.botsPct !== null && c.botsPct !== undefined && c.botsPct > CFG.slowrugBotsMax)
    return "slowrug: bots " + c.botsPct.toFixed(1) + "% > " + CFG.slowrugBotsMax + "%";
  const top = c.topHoldersPct ?? d.topHoldersPct;
  if (top !== null && top !== undefined && top > CFG.slowrugTop10Max)
    return "slowrug: top holder " + top.toFixed(1) + "% > " + CFG.slowrugTop10Max + "%";
  if (d.devBalancePct !== null && d.devBalancePct !== undefined && d.devBalancePct > CFG.slowrugDevMax)
    return "slowrug: dev balance " + d.devBalancePct.toFixed(2) + "% > " + CFG.slowrugDevMax + "%";

  const signals = [];
  const poolAgeMin = d.createdAtMs ? (nowMs - d.createdAtMs) / 60000 : null;
  // Bleed likuiditas + harga (satu sinyal terkuat dari 1j/6j/24j).
  const bleed = [[60, c.jup?.stats1h, -15, -10, "1j"], [360, c.jup?.stats6h, -25, -20, "6j"],
    [1440, c.jup?.stats24h, -40, -30, "24j"]];
  for (const [mins, s, liqTh, priceTh, label] of bleed) {
    if (!s || s.liquidityChange === null || s.priceChange === null) continue;
    if (poolAgeMin !== null && poolAgeMin < mins * 0.75) continue;
    if (s.liquidityChange <= liqTh && s.priceChange <= priceTh) {
      signals.push("likuiditas " + label + " " + fmtPct(s.liquidityChange) +
        " + harga " + label + " " + fmtPct(s.priceChange));
      break;
    }
  }
  if (!signals.length && d.tf24 && d.tf24.tvlChangePct !== null &&
      d.tf24.tvlChangePct <= -40 && d.tf24.priceChgPct !== null && d.tf24.priceChgPct <= -30 &&
      (poolAgeMin === null || poolAgeMin >= 1080))
    signals.push("TVL pool 24j " + fmtPct(d.tf24.tvlChangePct) +
      " + harga 24j " + fmtPct(d.tf24.priceChgPct));
  // Holder turun perlahan.
  const hc24 = c.jup?.stats24h?.holderChange, hc6 = c.jup?.stats6h?.holderChange;
  if (hc24 !== null && hc24 !== undefined && hc24 <= -10 && (poolAgeMin === null || poolAgeMin >= 1080))
    signals.push("holders 24j " + fmtPct(hc24));
  else if (hc6 !== null && hc6 !== undefined && hc6 <= -7 && (poolAgeMin === null || poolAgeMin >= 270))
    signals.push("holders 6j " + fmtPct(hc6));
  else if (d.tf24?.holdersChangePct !== null && d.tf24?.holdersChangePct !== undefined &&
      d.tf24.holdersChangePct <= -10 && (poolAgeMin === null || poolAgeMin >= 1080))
    signals.push("holders 24j " + fmtPct(d.tf24.holdersChangePct));
  // LP menyusut berulang (proxy unique LP 24j).
  if (d.tf24?.uniqueLpsChangePct !== null && d.tf24?.uniqueLpsChangePct !== undefined &&
      d.tf24.uniqueLpsChangePct <= -25 && (poolAgeMin === null || poolAgeMin >= 1080))
    signals.push("unique LP 24j " + fmtPct(d.tf24.uniqueLpsChangePct));
  // Buy ratio lemah.
  if (c.buyRatio5m !== null && c.buyRatio5m !== undefined && c.buyRatio5m < CFG.slowrugBuyRatioWeak)
    signals.push("buy ratio 5m " + c.buyRatio5m.toFixed(1) + "% lemah");
  // Wash bleed: volume 5m besar vs likuiditas tapi harga turun.
  const liq = d.liq ?? c.liq;
  if (c.vol5m !== null && liq && c.vol5m / liq >= 0.5 &&
      c.priceChg5m !== null && c.priceChg5m < 0 &&
      (c.buyRatio5m === null || c.buyRatio5m === undefined || c.buyRatio5m < 45))
    signals.push("volume 5m " + (c.vol5m / liq).toFixed(1) + "x likuiditas tapi harga turun (wash?)");
  // Riwayat state: likuiditas + harga turun bertahap.
  const pts = (historyPoints || []).filter((p) => p[1] > 0 && p[2] > 0);
  if (pts.length >= 3) {
    const first = pts[0], last = pts[pts.length - 1];
    const spanMin = (last[0] - first[0]) / 60000;
    const liqChg = (last[1] / first[1] - 1) * 100;
    const priceChg = (last[2] / first[2] - 1) * 100;
    let downSteps = 0, steps = 0;
    for (let i = 1; i < pts.length; i++) {
      steps++;
      if (pts[i][1] < pts[i - 1][1]) downSteps++;
    }
    if (spanMin >= CFG.slowrugHistoryMinSpanMin &&
        liqChg <= -CFG.slowrugHistoryLiqDropPct &&
        priceChg <= -CFG.slowrugHistoryPriceDropPct &&
        steps > 0 && downSteps / steps >= 0.6) {
      signals.push("riwayat " + Math.round(spanMin) + " mnt likuiditas " + fmtPct(liqChg) +
        " bertahap + harga " + fmtPct(priceChg));
      if (liqChg <= -40 && priceChg <= -30) signals.push("kuras riwayat parah");
    }
  }
  if (signals.length >= CFG.slowrugMinSignals)
    return "slowrug: " + signals.join("; ");
  return null;
}

// Riwayat per pool di state: [t, liq, harga, holders], sampel tiap
// SLOWRUG_SAMPLE_MIN menit, dibuang lewat SLOWRUG_HISTORY_HOURS jam,
// maks SLOWRUG_HISTORY_MAX_POOLS pool supaya state tidak membengkak.
function updateHistory(state, pools, nowMs) {
  if (!state.history || typeof state.history !== "object") state.history = {};
  const seen = new Set();
  for (const p of pools) {
    if (!p.pool || p.liq === null || p.poolPrice === null) continue;
    // Pool baru berlikuiditas remah tidak dicatat (hemat state), tapi
    // pool yang sudah punya riwayat terus dicatat walau likuiditasnya
    // anjlok di bawah ambang — justru itu momen kurasnya.
    if (p.liq < 3000 && !state.history[p.pool]) continue;
    if (seen.has(p.pool)) continue;
    seen.add(p.pool);
    const pts = state.history[p.pool] || (state.history[p.pool] = []);
    const last = pts[pts.length - 1];
    if (!last || nowMs - last[0] >= CFG.slowrugSampleMin * 60000)
      pts.push([nowMs, Math.round(p.liq), p.poolPrice, p.holders]);
    while (pts.length > 72) pts.shift();
  }
  const cutoff = nowMs - CFG.slowrugHistoryHours * 3600000;
  for (const k of Object.keys(state.history)) {
    state.history[k] = state.history[k].filter((p) => p[0] >= cutoff);
    if (!state.history[k].length) delete state.history[k];
  }
  const keys = Object.keys(state.history);
  if (keys.length > CFG.slowrugHistoryMaxPools) {
    keys.sort((a, b) =>
      (state.history[a].at(-1)?.[0] || 0) - (state.history[b].at(-1)?.[0] || 0));
    for (const k of keys.slice(0, keys.length - CFG.slowrugHistoryMaxPools))
      delete state.history[k];
  }
}

// ------------------------------------------------------- 💸 printing
// Skor printing informatif untuk SEMUA tipe alert: yang printing =
// fee/activeTVL tinggi + active TVL cukup kecil supaya porsi modal
// berarti (manis $5-20rb untuk 1 SOL; di atas $100rb porsi remah;
// di bawah $3rb risiko rug/slippage) + volume deras (sudah tercermin
// di fee/activeTVL). Estimasi: feeRate/jam dari fee/activeTVL
// timeframe tipe alert (curve/flip %/30m x2, lainnya %/5m x12),
// porsi = modalUSD/(activeTVL+modalUSD), fee/jam modal =
// modalUSD x feeRate/jam x activeTVL/(activeTVL+modalUSD) — asumsi
// modal aktif penuh di bin yang dilewati harga. Harga SOL dari data
// pool Meteora, fallback env PRINT_SOL_PRICE_USD. Skor ini TIDAK
// mengubah kriteria lolos alert; estimasi kasar sebelum IL dan fee
// bisa berhenti kapan saja.
export function printingScore(c, type) {
  const pool = type === "new" ? c : (c.dlmm || c);
  if (!pool) return null;
  let feePct = pool.feeActiveTvlPct, feeMins = 5;
  if ((type === "curve" || type === "flip") &&
      pool.tf30?.feeActiveTvlPct !== null && pool.tf30?.feeActiveTvlPct !== undefined) {
    feePct = pool.tf30.feeActiveTvlPct; feeMins = 30;
  }
  const activeTvl = pool.activeTvl ?? pool.liq;
  if (feePct === null || feePct === undefined || feePct < 0 ||
      activeTvl === null || activeTvl === undefined || activeTvl <= 0 ||
      !(CFG.printModalSol > 0)) return null;
  const solPriceUsd = pool.solPriceUsd > 0 ? pool.solPriceUsd
    : CFG.printSolPriceUsd > 0 ? CFG.printSolPriceUsd : null;
  const solPriceSource = pool.solPriceUsd > 0 ? "data Meteora"
    : CFG.printSolPriceUsd > 0 ? "env PRINT_SOL_PRICE_USD" : null;
  const modalUsd = solPriceUsd ? CFG.printModalSol * solPriceUsd : null;
  const feeRateHourPct = feePct * (60 / feeMins);
  const pctPerHour = modalUsd
    ? feeRateHourPct * activeTvl / (activeTvl + modalUsd) : feeRateHourPct;
  const label = pctPerHour >= CFG.printKuatPctHour ? "KUAT"
    : pctPerHour >= CFG.printSedangPctHour ? "SEDANG" : "TIPIS";
  const activeNote = activeTvl < CFG.printActiveRiskMax
    ? "active TVL kecil, risiko rug/slippage"
    : activeTvl > CFG.printActiveRemahMin ? "active TVL besar, porsi modal remah"
    : activeTvl >= CFG.printActiveSweetMin && activeTvl <= CFG.printActiveSweetMax
      ? "active TVL manis untuk modal ini" : null;
  return {
    label, feePct, feeMins, feeRateHourPct, pctPerHour, activeTvl,
    modalSol: CFG.printModalSol, solPriceUsd, solPriceSource, modalUsd,
    sharePct: modalUsd ? modalUsd / (activeTvl + modalUsd) * 100 : null,
    feeUsdPerHour: modalUsd ? modalUsd * pctPerHour / 100 : null,
    activeNote,
  };
}
const fmtUsdSmall = (v) => v >= 100 ? "$" + v.toFixed(0)
  : v >= 1 ? "$" + v.toFixed(2) : "$" + v.toFixed(3);
export function printingLine(c, type) {
  const p = printingScore(c, type);
  if (!p) return "💸 Printing: data fee/active TVL tidak cukup untuk estimasi fee/jam.";
  const modal = "modal " + p.modalSol + " SOL" +
    (p.modalUsd ? " (" + fmtUsdSmall(p.modalUsd) + ", harga SOL " +
      fmtUsdSmall(p.solPriceUsd) + " dari " + p.solPriceSource + ")"
      : " (harga SOL tidak tersedia)");
  const est = p.feeUsdPerHour !== null
    ? "est. fee ~" + fmtUsdSmall(p.feeUsdPerHour) + "/jam (" +
      p.pctPerHour.toFixed(2) + "%/jam)"
    : "est. fee ~" + p.pctPerHour.toFixed(2) + "%/jam";
  return "💸 Printing " + p.label + " — " + est + " untuk " + modal +
    (p.sharePct !== null ? ", porsi aktif " + p.sharePct.toFixed(2) + "%" : "") +
    " dari active TVL " + fmtUsd(p.activeTvl) +
    (p.activeNote ? " (" + p.activeNote + ")" : "") +
    ". Estimasi kasar sebelum IL, asumsi modal aktif penuh di bin yang dilewati harga; fee bisa berhenti kapan saja.";
}


// ------------------------------------------------------- range fleksibel
// Lebar range TIDAK paten: dihitung per pool dari volatilitas 30m
// (fallback volatilitas pool timeframe 5m, lalu 24j) x pengali per
// tipe, dibatasi min/max persen, lalu dibatasi plafon jumlah bin
// memakai bin_step pool (maks 69 bin, sama seperti gate Meridian).
// Arah tetap sesuai strategi: bid di bawah harga, curve simetris,
// flip bid lalu ask selebar yang sama. Volatilitas tidak tersedia =
// lebar default lama per tipe, dinyatakan di hasil.
const FLEX_RANGE_DEFAULTS = {
  new:      { volaMult: 6,  minWidthPct: 12, maxWidthPct: 45, defaultWidthPct: 30 },
  pump:     { volaMult: 6,  minWidthPct: 12, maxWidthPct: 45, defaultWidthPct: 30 },
  reversal: { volaMult: 5,  minWidthPct: 10, maxWidthPct: 40, defaultWidthPct: 30 },
  curve:    { volaMult: 14, minWidthPct: 12, maxWidthPct: 40, defaultWidthPct: 30 },
  flip:     { volaMult: 6,  minWidthPct: 12, maxWidthPct: 35, defaultWidthPct: 20 },
  migrasi:  { volaMult: 6,  minWidthPct: 12, maxWidthPct: 45, defaultWidthPct: 30 },
};
export function flexRange(type, c, override = {}) {
  const d = { ...(FLEX_RANGE_DEFAULTS[type] || FLEX_RANGE_DEFAULTS.pump), ...override };
  const maxBins = override.maxBins || 69;
  // New-pool dinilai per pool sendiri; c.dlmm bisa pool terbaik lain
  // milik token yang sama. Tipe lain memakai pool DLMM terbaik.
  const pool = type === "new" ? c : (c?.dlmm || c);
  const vola30 = pool?.tf30?.volatility ?? c?.tf30?.volatility ?? null;
  const volaPool = pool?.volatility ?? c?.volatility ?? null;
  const vola24 = pool?.tf24?.volatility ?? c?.tf24?.volatility ?? null;
  const volatility = vola30 ?? volaPool ?? vola24;
  const volaSource = vola30 !== null && vola30 !== undefined ? "30m"
    : volaPool !== null && volaPool !== undefined ? "pool"
    : vola24 !== null && vola24 !== undefined ? "24j" : null;
  const binStep = pool?.binStep ?? c?.binStep ?? null;
  let widthPct = volatility !== null && volatility !== undefined && volatility > 0
    ? Math.min(d.maxWidthPct, Math.max(d.minWidthPct, volatility * d.volaMult))
    : d.defaultWidthPct;
  const shapeOf = (w) => type === "curve" ? [-w / 2, w / 2]
    : type === "reversal" ? [-(w - Math.min(5, w * 0.2)), Math.min(5, w * 0.2)]
    : [-w, 0]; // new/pump/flip bid di bawah harga
  let [loPct, hiPct] = shapeOf(widthPct);
  const binsOf = (lo, hi) => binStep > 0
    ? Math.log((1 + hi / 100) / (1 + lo / 100)) / Math.log(1 + binStep / 10000)
    : null;
  let bins = binsOf(loPct, hiPct);
  let cappedByBins = false;
  if (bins !== null && bins > maxBins) {
    // Kecilkan jarak log dari harga sebanding sampai pas plafon bin.
    const scale = maxBins / bins;
    loPct = (Math.exp(Math.log(1 + loPct / 100) * scale) - 1) * 100;
    hiPct = (Math.exp(Math.log(1 + hiPct / 100) * scale) - 1) * 100;
    widthPct = hiPct - loPct;
    bins = binsOf(loPct, hiPct);
    cappedByBins = true;
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  return { loPct: r2(loPct), hiPct: r2(hiPct), widthPct: r2(widthPct),
    volatility: volatility ?? null, volaSource, binStep: binStep ?? null,
    bins: bins === null ? null : Math.round(bins), maxBins, cappedByBins,
    volaMult: d.volaMult };
}
export function flexRangeLine(type, c, override = {}) {
  const r = flexRange(type, c, override);
  const arah = type === "curve" ? "curve simetris"
    : type === "flip" ? "bid di bawah, flip ask selebar sama di atas"
    : "bid_ask di bawah harga";
  return "📐 Range fleksibel " + r.loPct + "%.." + (r.hiPct >= 0 ? "+" : "") + r.hiPct +
    "% (" + arah + ", lebar " + r.widthPct + "%) dari volatilitas " +
    (r.volatility !== null ? r.volatility.toFixed(2) + " (" + r.volaSource + ") x" + r.volaMult
      : "tidak tersedia, lebar default") +
    (r.bins !== null ? " · ~" + r.bins + " bin, bin_step " + r.binStep +
      (r.cappedByBins ? " (kena plafon " + r.maxBins + " bin)" : "") : "");
}

// ----------------------------------------------------------------- pesan
// Simbol dari API tidak tepercaya: newline/karakter kontrol bisa
// menyisipkan baris palsu ke pesan Telegram, simbol raksasa membuat
// pesan ditolak Telegram (>4096) dan memblokir alert lain.
const safeSymbol = (c) =>
  String(c?.symbol || "?").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 32) || "?";
function links(c) {
  const dex = "https://dexscreener.com/solana/" + encodeURIComponent(c.pool || c.token);
  return "DexScreener: " + dex +
    "\nGMGN: https://gmgn.ai/sol/token/" + encodeURIComponent(c.token);
}
function commonLines(c, nowMs, type) {
  const buyRatio = c.buys !== null && c.sells !== null && c.buys + c.sells > 0
    ? Math.round((c.buys / (c.buys + c.sells)) * 100) + "%" : null;
  // Umur pool DLMM-nya; c.createdAtMs kandidat gabungan bisa umur
  // token dari GMGN, bukan umur pool.
  const poolCreatedAtMs = type === "new" ? c.createdAtMs
    : c.dlmm?.createdAtMs ?? c.createdAtMs;
  const wetRatio = wetRatioPct(type === "new" ? c : c.dlmm || c);
  return [
    "Volume 5m " + fmtUsd(c.vol5m) + " · harga 5m " + fmtPct(c.priceChg5m),
    "Tx 5m " + (c.tx ?? "?") +
      (c.buys !== null ? " (buy " + c.buys + " / sell " + c.sells + ", buy ratio " + buyRatio + ")" : ""),
    "MCap " + fmtUsd(c.mcap) + " · Likuiditas " + fmtUsd(c.liq) +
      (c.holders !== null ? " · Holders " + c.holders : ""),
    "Umur pool " + fmtAge(poolCreatedAtMs ? nowMs - poolCreatedAtMs : null) +
      " · " + c.dex + " · sumber " + c.source,
    ...(c.dlmm ? ["Pool DLMM terbaik fee/activeTVL " +
      (c.dlmm.feeActiveTvlPct !== null ? c.dlmm.feeActiveTvlPct.toFixed(4) + "%/5m" : "?") +
      " · bin_step " + (c.dlmm.binStep ?? "?") +
      " · TVL " + fmtUsd(c.dlmm.liq) + " (aktif " + fmtUsd(c.dlmm.activeTvl) + ")",
      "Pool: " + c.dlmm.pool] : []),
    "💧 Volume 30m/active TVL " +
      (wetRatio !== null ? wetRatio.toFixed(1) + "%" : "?") +
      (CFG.wetVolTvl30MinPct > 0
        ? " (gate basah ≥" + CFG.wetVolTvl30MinPct + "%)" : " (gate basah mati)"),
    ...(type === "dump" ? [] : [
      feesGateLine(c),
      flexRangeLine(type, c, { maxBins: CFG.rangeMaxBins,
        volaMult: (FLEX_RANGE_DEFAULTS[type]?.volaMult || 6) * CFG.rangeVolaMultScale }),
      printingLine(c, type)]),
    "Token: " + c.token,
    links(c),
  ].join("\n");
}
const pumpMessage = (c, nowMs) =>
  "🚀 PUMP 5M DLMM — " + safeSymbol(c) + "\n" +
  "Harga 5m " + fmtPct(price5mOf(c)) + " · buy ratio 5m " +
  (buyRatioOf(c)?.toFixed(1) ?? "?") + "% (naik sehat, bukan dump)\n" +
  commonLines(c, nowMs, "pump");
const dumpMessage = (c, nowMs) => {
  const liqChg = c.jup?.stats1h?.liquidityChange ?? c.jup?.stats5m?.liquidityChange ?? null;
  return "📉 DUMP DLMM — PERINGATAN " + safeSymbol(c) + "\n" +
    "Harga 5m " + fmtPct(price5mOf(c)) + " / 1j " + fmtPct(price1hOf(c)) +
    " · buy ratio 5m " + (buyRatioOf(c)?.toFixed(1) ?? "?") + "% (sell dominan)" +
    (liqChg !== null ? " · likuiditas 1j " + fmtPct(liqChg) +
      (liqChg <= CFG.dumpLiqChange1hWarnPct ? " (menyusut)" : "") : "") + "\n" +
    commonLines(c, nowMs, "dump") +
    "\n⚠️ Ini peringatan dump/distribusi, BUKAN sinyal beli: jangan entry, " +
    "pertimbangkan keluar/kurangi posisi di token ini.";
};
const newPoolMessage = (c, nowMs) =>
  "🆕 NEW POOL DLMM — " + safeSymbol(c) + "\n" + commonLines(c, nowMs, "new");
const reversalMessage = (c, nowMs) =>
  "♻️ REVERSAL/PULLBACK DLMM — " + safeSymbol(c) + "\n" +
  "Turun " + (c.dropFromHighPct?.toFixed(1) ?? "?") + "% dari high 24j (proxy max_price pool)" +
  " · buy ratio 5m " + (c.buyRatio5m?.toFixed(1) ?? "?") + "%" +
  " · fee/activeTVL " + (c.dlmm?.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/5m\n" +
  commonLines(c, nowMs, "reversal") +
  "\nTanda probabilitas pullback sehat, bukan kepastian reversal.";
const curveMessage = (c, nowMs) => {
  const t30 = c.dlmm?.tf30, t24 = c.dlmm?.tf24;
  return "🎣 CURVE DLMM — " + safeSymbol(c) + "\n" +
    "Sideways matang: fee/activeTVL " + (t30?.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/30m" +
    " · volatilitas 30m " + (t30?.volatility?.toFixed(2) ?? "?") +
    " · harga 30m " + fmtPct(t30?.priceChgPct) + " / 24j " + fmtPct(t24?.priceChgPct) + "\n" +
    "Posisi harga " + (c.curveRangePosPct?.toFixed(0) ?? "?") + "% range 24j" +
    " (lebar range " + (c.curveRangeWidthPct?.toFixed(0) ?? "?") + "%)" +
    " · volume/TVL 30m " + (t30?.volumeTvlRatioPct?.toFixed(2) ?? "?") + "%\n" +
    commonLines(c, nowMs, "curve") +
    "\nCurve panen fee osilasi di tengah range; tren kuat keluar range = IL. Bukan jaminan fee > IL.";
};

const flipMessage = (c, nowMs) => {
  const t30 = c.dlmm?.tf30, t24 = c.dlmm?.tf24;
  return "🔄 BID-ASK FLIP DLMM — " + safeSymbol(c) + "\n" +
    "Range 24j lebar " + (c.flipRangeWidthPct?.toFixed(0) ?? "?") + "%" +
    " · harga di " + (c.flipRangePosPct?.toFixed(0) ?? "?") + "% range" +
    " · fee/activeTVL " + (t30?.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/30m" +
    " · volatilitas 30m " + (t30?.volatility?.toFixed(2) ?? "?") + "\n" +
    "Harga 30m " + fmtPct(t30?.priceChgPct) + " / 24j " + fmtPct(t24?.priceChgPct) +
    " · volume/TVL 30m " + (t30?.volumeTvlRatioPct?.toFixed(2) ?? "?") + "%" +
    (c.flipBounces !== null && c.flipBounces !== undefined
      ? " · riwayat " + c.flipBounces + "x ganti arah"
      : " · riwayat osilasi belum cukup, proxy range saja") + "\n" +
    commonLines(c, nowMs, "flip") +
    "\nTiap flip bayar biaya transaksi; tren satu arah atau lantai range jebol = nyangkut token. Bukan jaminan fee > biaya flip + IL.";
};

// ------------------------------------------------------ 🔎 tempel CA
// Mulyo menempel contract address token Solana di chat Telegram bot
// ini; bot membalas narasi + kuat/tidak, status migrasi, dan hasil
// filter kita. JUJUR soal narasi: penilaian dari kata kunci meta di
// nama/simbol/deskripsi/socials (Jupiter + DexScreener) ditambah
// bukti angka (volume, holder, organic). Ini BUKAN membaca sentimen
// X sungguhan dan bukan jaminan narasi akan jalan.
export const CA_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;
export function extractCa(text) {
  const m = String(text || "").match(CA_RE);
  return m ? m[0] : null;
}
// Daftar kata kunci meta. Urutan = prioritas bila seri. Kata pendek
// (ai, cat, dog, usa) dicocokkan sebagai kata utuh / token simbol
// supaya tidak nyangkut di tengah kata lain.
export const NARRATIVE_KEYWORDS = [
  ["AI/agent", ["ai", "agent", "agentic", "gpt", "llm", "neural", "robot",
    "intelligence", "swarm", "virtuals", "sentient", "autonomous"]],
  ["anjing", ["dog", "doge", "shiba", "inu", "puppy", "wif", "bonk",
    "floki", "corgi", "husky", "pepe dog"]],
  ["kucing", ["cat", "kitty", "meow", "popcat", "michi", "neko", "kitten"]],
  ["politik", ["trump", "biden", "maga", "election", "president", "america",
    "usa", "elon", "musk", "kamala", "vance", "liberty"]],
  ["RWA/saham", ["rwa", "stock", "stocks", "equity", "treasury", "gold",
    "silver", "oil", "spacex", "tesla", "nvidia", "nasdaq", "securities",
    "tokenized", "xstock", "backed"]],
  ["DeFi/infra", ["swap", "dex", "yield", "lending", "vault", "liquidity",
    "perp", "perps", "bridge", "staking", "oracle", "rollup", "zk"]],
  ["gaming", ["game", "gaming", "play", "quest", "rpg", "metaverse",
    "nft", "arena", "racing"]],
  ["web/3D/tech", ["three", "3d", "web", "internet", "browser", "render",
    "graphics", "engine", "cloud", "data", "network", "protocol"]],
  ["meme hewan/umum", ["pepe", "frog", "monkey", "ape", "bear", "bull",
    "penguin", "duck", "chill", "moon", "rocket", "diamond"]],
];
const wordTokens = (text) =>
  String(text || "").toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
export function narrativeScore(input) {
  const name = input?.name || "", symbol = input?.symbol || "";
  const desc = input?.description || "";
  const socialText = [input?.website || "", input?.twitter || "",
    ...(input?.socials || [])].join(" ");
  const hay = (name + " " + symbol + " " + desc).toLowerCase();
  const tokens = new Set([...wordTokens(name), ...wordTokens(symbol),
    ...wordTokens(desc)]);
  let best = null;
  for (const [cat, kws] of NARRATIVE_KEYWORDS) {
    const hits = kws.filter((kw) => kw.length <= 3
      ? tokens.has(kw) : hay.includes(kw));
    if (!hits.length) continue;
    // Kena di nama/simbol lebih kuat daripada hanya di deskripsi.
    const inName = hits.some((kw) =>
      (name + " " + symbol).toLowerCase().includes(kw));
    const score = hits.length * 2 + (inName ? 2 : 0);
    if (!best || score > best.score) best = { cat, hits, inName, score };
  }
  const reasons = [];
  let pts = 0;
  if (best) {
    pts += best.hits.length >= 2 || best.inName ? 25 : 15;
    reasons.push("kata kunci " + best.cat + ": " + best.hits.join(", "));
  } else reasons.push("tidak ada kata kunci meta yang terbaca di nama/simbol/deskripsi");
  const hasWeb = Boolean(input?.website), hasSocial = Boolean(input?.twitter) ||
    (input?.socials || []).length > 0;
  if (hasWeb) { pts += 5; reasons.push("website ada"); }
  if (hasSocial) { pts += 5; reasons.push("socials ada"); }
  if (input?.verified) { pts += 5; reasons.push("token terverifikasi Jupiter"); }
  const holders = input?.holders;
  if (holders >= 10_000) { pts += 15; reasons.push("holders " + holders); }
  else if (holders >= 3_000) { pts += 12; reasons.push("holders " + holders); }
  else if (holders >= 1_000) { pts += 9; reasons.push("holders " + holders); }
  else if (holders >= 300) { pts += 5; reasons.push("holders " + holders); }
  else if (holders > 0) pts += 2;
  const volRatio = input?.mcap > 0 && input?.vol24h !== null &&
    input?.vol24h !== undefined ? input.vol24h / input.mcap : null;
  if (volRatio !== null) {
    if (volRatio >= 0.5) { pts += 20; reasons.push("volume 24j " + volRatio.toFixed(2) + "x mcap"); }
    else if (volRatio >= 0.2) { pts += 16; reasons.push("volume 24j " + volRatio.toFixed(2) + "x mcap"); }
    else if (volRatio >= 0.05) { pts += 11; reasons.push("volume 24j " + volRatio.toFixed(2) + "x mcap"); }
    else if (volRatio >= 0.01) { pts += 6; reasons.push("volume 24j tipis " + volRatio.toFixed(2) + "x mcap"); }
    else { pts += 3; reasons.push("volume 24j sangat tipis"); }
  }
  const organic = input?.organicScore;
  if (organic >= 70) { pts += 15; reasons.push("organic score " + organic.toFixed(0)); }
  else if (organic >= 50) { pts += 11; reasons.push("organic score " + organic.toFixed(0)); }
  else if (organic >= 40) { pts += 7; reasons.push("organic score " + organic.toFixed(0)); }
  else if (organic >= 25) pts += 3;
  else if (organic !== null && organic !== undefined)
    reasons.push("organic score rendah " + organic.toFixed(0));
  const hc = input?.holderChange24h;
  if (hc > 0) { pts += 5; reasons.push("holder 24j " + fmtPct(hc)); }
  else if (hc !== null && hc !== undefined && hc >= -2) pts += 2;
  else if (hc !== null && hc !== undefined)
    reasons.push("holder 24j menyusut " + fmtPct(hc));
  // Volume organik kecil dibanding total = sebagian besar volume bot/
  // wash; narasi terlihat ramai tapi bukan pembeli asli.
  const orgShare = input?.organicVolShare24h;
  if (orgShare !== null && orgShare !== undefined) {
    if (orgShare < 10) { pts -= 15; reasons.push("volume organik hanya " + orgShare.toFixed(1) + "% dari total (banyak bot/wash)"); }
    else if (orgShare < 20) { pts -= 8; reasons.push("volume organik " + orgShare.toFixed(1) + "% dari total"); }
    else reasons.push("volume organik " + orgShare.toFixed(1) + "% dari total");
  }
  // Narasi yang sedang didistribusikan bukan narasi kuat saat ini,
  // walau kata kunci dan holder-nya besar.
  if (input?.priceChange24h <= -30) {
    pts -= 10; reasons.push("harga 24j " + fmtPct(input.priceChange24h) + " (distribusi)");
  }
  if (input?.buyRatio5m !== null && input?.buyRatio5m !== undefined &&
      input.buyRatio5m < 40) {
    pts -= 5; reasons.push("buy ratio 5m " + input.buyRatio5m.toFixed(1) + "% (sell dominan)");
  }
  // Tanpa kategori terbaca, angka kuat saja tidak membuat narasi kuat.
  if (!best) pts = Math.min(pts, 59);
  pts = Math.max(0, Math.min(100, Math.round(pts)));
  const label = pts >= 70 ? "KUAT" : pts >= 40 ? "SEDANG" : "LEMAH";
  return { category: best?.cat || "tidak terbaca", keywords: best?.hits || [],
    score: pts, label, reasons };
}
// Status migrasi dari pool yang benar-benar ada + field Jupiter
// (launchpad, graduatedPool, bondingCurve). Sumber dinyatakan.
export function migrationStatus(jupAsset, pairs) {
  const dexes = [...new Set((pairs || []).map((p) => p.dexId).filter(Boolean))];
  const gradPool = jupAsset?.graduatedPool || null;
  const gradPair = gradPool
    ? (pairs || []).find((p) => p.pairAddress === gradPool) : null;
  const bonding = num(jupAsset?.bondingCurve);
  if (gradPool || bonding >= 100) {
    const dest = gradPair?.dexId ||
      (dexes.includes("pumpswap") ? "pumpswap" : null);
    return { migrated: true,
      label: "✅ sudah migrasi/graduated" +
        (jupAsset?.launchpad ? " dari " + jupAsset.launchpad : "") +
        (dest ? " ke " + dest : ""),
      detail: "sumber Jupiter graduatedPool/bondingCurve" +
        (gradPair ? " + pool DexScreener cocok" : "") +
        "; dex terdeteksi: " + (dexes.join(", ") || "?") };
  }
  if (dexes.includes("pumpswap"))
    return { migrated: true, label: "✅ sudah migrasi ke PumpSwap",
      detail: "sumber pool PumpSwap di DexScreener; dex: " + dexes.join(", ") };
  if (jupAsset?.launchpad === "pump.fun" || dexes.includes("pumpfun"))
    return { migrated: false,
      label: "⏳ masih bonding curve pump.fun" +
        (bonding !== null ? " (" + bonding.toFixed(1) + "%)" : "") +
        ", belum migrasi",
      detail: "sumber Jupiter launchpad/bondingCurve + DexScreener" };
  if ((pairs || []).length)
    return { migrated: null,
      label: "sudah punya pool DEX (" + dexes.join(", ") +
        "), bukan/belum terkonfirmasi migrasi pump.fun",
      detail: "sumber DexScreener; Jupiter tidak menyatakan graduated" };
  return { migrated: false, label: "tidak ditemukan pool DEX (belum migrasi / token tidak terdaftar)",
    detail: "DexScreener kosong untuk CA ini" };
}
export function parseDexPairs(data, mint) {
  const rows = Array.isArray(data) ? data : (data?.pairs || []);
  return rows.filter((p) => p && p.chainId === "solana" &&
    (p.baseToken?.address === mint || p.quoteToken?.address === mint))
    .map((p) => ({
      dexId: p.dexId || null,
      labels: Array.isArray(p.labels) ? p.labels : [],
      pairAddress: p.pairAddress || null,
      baseMint: p.baseToken?.address || null,
      baseSymbol: p.baseToken?.symbol || null,
      baseName: p.baseToken?.name || null,
      quoteMint: p.quoteToken?.address || null,
      quoteSymbol: p.quoteToken?.symbol || null,
      liqUsd: num(p.liquidity?.usd),
      vol5m: num(p.volume?.m5), vol1h: num(p.volume?.h1),
      vol24h: num(p.volume?.h24),
      buys5m: num(p.txns?.m5?.buys), sells5m: num(p.txns?.m5?.sells),
      buys1h: num(p.txns?.h1?.buys), sells1h: num(p.txns?.h1?.sells),
      priceChg5m: num(p.priceChange?.m5), priceChg1h: num(p.priceChange?.h1),
      priceChg24h: num(p.priceChange?.h24),
      mcap: num(p.marketCap ?? p.fdv),
      priceUsd: num(p.priceUsd), priceNative: num(p.priceNative),
      pairCreatedAtMs: num(p.pairCreatedAt),
      websites: (p.info?.websites || []).map((w) => w?.url).filter(Boolean),
      socials: (p.info?.socials || []).map((s2) => s2?.url).filter(Boolean),
    }))
    .sort((a, b) => (b.liqUsd || 0) - (a.liqUsd || 0));
}
const safeText = (v, max = 80) =>
  String(v || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
// Analisis satu CA. fetcher bisa diganti di self-test. Semua sumber
// best-effort: satu API gagal tidak menggagalkan analisis, bagian
// yang hilang dinyatakan tidak tersedia.
export async function analyzeCa(mint, nowMs = Date.now(), fetcher = fetchJson) {
  const errors = [];
  const grab = async (label, fn) => {
    try { return await fn(); }
    catch (e) { errors.push(label + ": " + String(e?.message || e).slice(0, 100)); return null; }
  };
  const jupAsset = await grab("Jupiter", () => fetchJupiterAsset(mint, fetcher));
  const jup = parseJupiter(jupAsset);
  const dexData = await grab("DexScreener", () => fetcher(
    "https://api.dexscreener.com/token-pairs/v1/solana/" + encodeURIComponent(mint), {}, 15000));
  const pairs = parseDexPairs(dexData, mint);
  const meteoraTotals = await grab("Meteora totals",
    () => fetchMeteoraTokenTotals(mint, nowMs, fetcher));
  // Pool DLMM pair token/SOL terbaik dari DexScreener, lalu data
  // fee/activeTVL aslinya dari Meteora discovery per alamat pool.
  const dlmmPair = pairs.find((p) => p.dexId === "meteora" &&
    p.labels.includes("DLMM") &&
    ((p.baseMint === mint && p.quoteMint === SOL_MINT) ||
     (p.quoteMint === mint && p.baseMint === SOL_MINT)));
  let dlmm = null;
  if (dlmmPair?.pairAddress && POOL_ADDR_RE.test(dlmmPair.pairAddress)) {
    const filters = "pool_type=dlmm&&pool_address in [" + dlmmPair.pairAddress + "]";
    const data = await grab("Meteora DLMM pool", () => fetcher(
      "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=1" +
      "&timeframe=5m&category=trending&filter_by=" + encodeURIComponent(filters), {}, 15000));
    const raw = (Array.isArray(data?.data) ? data.data : [])
      .find((p) => p?.pool_address === dlmmPair.pairAddress);
    if (raw) {
      dlmm = meteoraPool(raw);
      if (dlmm.token !== mint) dlmm = null; // pool token lain, jangan tempel
      else await grab("Meteora DLMM tf30",
        () => fetchNewPoolTf30([dlmm], nowMs, 1, CFG.newTf30CacheMin, fetcher));
    }
  }
  // Harga SOL untuk konversi gate fees bila pool DLMM tidak ada.
  let solPriceUsd = dlmm?.solPriceUsd || null;
  if (!solPriceUsd) {
    const solAsset = await grab("harga SOL", () => fetchJupiterAsset(SOL_MINT, fetcher));
    solPriceUsd = num(solAsset?.usdPrice);
  }
  const name = safeText(jupAsset?.name || pairs[0]?.baseName || "?");
  const symbol = safeText(jupAsset?.symbol || pairs[0]?.baseSymbol || "?", 32);
  const mcap = num(jupAsset?.mcap ?? jupAsset?.fdv) ?? pairs[0]?.mcap ?? dlmm?.mcap ?? null;
  const holders = num(jupAsset?.holderCount) ?? dlmm?.holders ?? null;
  const vol24hJup = jupAsset?.stats24h
    ? (num(jupAsset.stats24h.buyVolume) || 0) + (num(jupAsset.stats24h.sellVolume) || 0)
    : null;
  const vol24h = vol24hJup || pairs.reduce((a, p) => a + (p.vol24h || 0), 0) || null;
  const orgVol = jupAsset?.stats24h
    ? (num(jupAsset.stats24h.buyOrganicVolume) || 0) +
      (num(jupAsset.stats24h.sellOrganicVolume) || 0) : null;
  const narrative = narrativeScore({
    name, symbol,
    description: jupAsset?.description || "",
    website: jupAsset?.website || pairs[0]?.websites?.[0] || "",
    twitter: jupAsset?.twitter || "",
    socials: pairs[0]?.socials || [],
    verified: jupAsset?.isVerified === true,
    holders, mcap, vol24h,
    organicScore: jup?.organicScore ?? dlmm?.organicScore ?? null,
    holderChange24h: jup?.stats24h?.holderChange ?? null,
    organicVolShare24h: orgVol !== null && vol24hJup > 0
      ? (orgVol / vol24hJup) * 100 : null,
    priceChange24h: jup?.stats24h?.priceChange ?? null,
    buyRatio5m: jup?.buyRatio5m ?? null,
  });
  const migration = migrationStatus(jupAsset, pairs);
  const cand = {
    token: mint, symbol, name, mcap,
    liq: num(jupAsset?.liquidity) ?? pairs[0]?.liqUsd ?? null,
    holders, vol5m: null, tx: null, buys: null, sells: null,
    buyRatio5m: jup?.buyRatio5m ?? null,
    priceChg5m: jup?.stats5m?.priceChange ?? null,
    botsPct: jup?.botsPct ?? null,
    organicScore: jup?.organicScore ?? dlmm?.organicScore ?? null,
    topHoldersPct: jup?.topHoldersPct ?? dlmm?.topHoldersPct ?? null,
    authorityActive: jup?.authorityActive || dlmm?.mintAuthority ||
      dlmm?.freezeAuthority || false,
    jup, dlmm, meteoraTotals, solPriceUsd,
    createdAtMs: jupAsset?.createdAt ? Date.parse(jupAsset.createdAt) : null,
  };
  const gate = feesGateEval(cand);
  const slow = slowrugReject(cand, [], nowMs);
  const pairLine = dlmm
    ? (pairReject(dlmm) ? "pool DLMM ada tapi " + pairReject(dlmm)
      : "pool DLMM token/SOL ada (" + dlmm.pool + "), TVL " +
        fmtUsd(dlmm.liq) + " aktif " + fmtUsd(dlmm.activeTvl) +
        ", fee/activeTVL " +
        (dlmm.feeActiveTvlPct !== null ? dlmm.feeActiveTvlPct.toFixed(4) + "%/5m" : "?"))
    : "tidak ada pool DLMM token/SOL terdeteksi";
  const wet = dlmm ? wetReject(dlmm) : null;
  const filterLolos = !gate.reason && !slow && Boolean(dlmm) &&
    !pairReject(dlmm) && !wet && !cand.authorityActive;
  const lines = [
    "🔎 ANALISIS CA — " + symbol + " (" + name + ")",
    "CA: " + mint,
    "Narasi: " + narrative.category + " — " + narrative.label +
      " (skor " + narrative.score + "/100)",
    "Alasan: " + narrative.reasons.join("; "),
    "Catatan narasi: penilaian kata kunci meta + bukti angka, BUKAN sentimen X sungguhan.",
    "Migrasi: " + migration.label,
    "(" + migration.detail + ")",
    "Angka: mcap " + fmtUsd(mcap) + " · likuiditas " + fmtUsd(cand.liq) +
      " · holders " + (holders ?? "?") + " · volume 24j " + fmtUsd(vol24h),
    "Harga 5m " + fmtPct(jup?.stats5m?.priceChange) + " / 1j " +
      fmtPct(jup?.stats1h?.priceChange) + " / 24j " +
      fmtPct(jup?.stats24h?.priceChange) + " · buy ratio 5m " +
      (cand.buyRatio5m !== null ? cand.buyRatio5m.toFixed(1) + "%" : "?"),
    "Organic " + (cand.organicScore !== null ? cand.organicScore.toFixed(0) : "?") +
      " · top holder " + (cand.topHoldersPct !== null ? cand.topHoldersPct.toFixed(1) + "%" : "?") +
      " · bots " + (cand.botsPct !== null ? cand.botsPct.toFixed(1) + "%" : "?") +
      " · authority " + (cand.authorityActive ? "AKTIF ⚠️" : "mati"),
    "Filter kita:",
    feesGateLine(cand) + (gate.reason ? " — " + gate.reason : ""),
    "Slowrug: " + (slow ? "DITOLAK — " + slow : "lolos"),
    "Pair SOL/DLMM: " + pairLine,
    ...(dlmm ? ["💧 Volume 30m/active TVL " +
      (wetRatioPct(dlmm) !== null ? wetRatioPct(dlmm).toFixed(1) + "%" : "?") +
      (wet ? " — " + wet : " (gate basah lolos)"),
      printingLine(cand, "pump")] : []),
    "Kesimpulan filter: " + (filterLolos
      ? "LOLOS gate fees/TVL + slowrug + pair SOL + basah"
      : "TIDAK LOLOS (lihat alasan di atas)") +
      " — ini saringan, bukan saran beli.",
    ...(errors.length ? ["Sumber gagal sebagian: " + errors.join("; ")] : []),
    links(cand),
  ];
  return { mint, name, symbol, narrative, migration, gate, slow,
    filterLolos, text: lines.join("\n") };
}

// ------------------------------------------------- 🟢 migrasi kuat DEGEN
// Koreksi Mulyo 20 Des 2026: migrasi kuat itu alert DEGEN spot,
// BUKAN DLMM. Tidak wajib pool DLMM token/SOL, tidak ada gate
// basah/printing/range LP. Token pump.fun sudah graduated/migrated
// + narasi KUAT + sehat: gate fees A + TVL B, slowrug, likuiditas
// DEX cukup dan tidak menyusut, sniper/bot/holder/dev/top holder
// sehat, anti-wash ketat. Discovery: scan yang sudah ada (GMGN rank
// bila key ada, GeckoTerminal trending, Meteora DLMM) + DexScreener
// token-boosts latest/top (tanpa key) — token hasil scan DLMM tetap
// boleh dinilai, tapi pool DLMM bukan syarat. Ambang = penilaian
// Ember, semua bisa diubah env/config (lihat README). Skor total
// 0-100 di judul pesan + rincian + detail lengkap. Ini saringan
// degen, BUKAN jaminan; token degen bisa nol.
const migrasiCfg = () => ({
    enabled: CFG.migrasiEnabled, narrativeMin: CFG.migrasiNarrativeMin,
    scoreMin: CFG.migrasiScoreMin, vol5mMin: CFG.migrasiVol5mMin,
    vol1hMin: CFG.migrasiVol1hMin,
    minLiq: CFG.migrasiMinLiq, liqMcapMinPct: CFG.migrasiLiqMcapMinPct,
    liqMcapMaxPct: CFG.migrasiLiqMcapMaxPct,
    liqChange1hMinPct: CFG.migrasiLiqChange1hMinPct,
    liqChange24hMinPct: CFG.migrasiLiqChange24hMinPct,
    mcapMin: CFG.migrasiMcapMin, mcapMax: CFG.migrasiMcapMax,
    minTx: CFG.migrasiMinTx,
    buyRatioMin: CFG.migrasiBuyRatioMin, buyRatioMax: CFG.migrasiBuyRatioMax,
    price5mMinPct: CFG.migrasiPrice5mMinPct,
    price1hMinPct: CFG.migrasiPrice1hMinPct,
    minHolders: CFG.migrasiMinHolders,
    holderChange24hMinPct: CFG.migrasiHolderChange24hMinPct,
    top10Max: CFG.migrasiTop10Max, devMax: CFG.migrasiDevMax,
    botsMax: CFG.migrasiBotsMax, organicMin: CFG.migrasiOrganicMin,
    sniperMax: CFG.migrasiSniperMax, sniperPctMax: CFG.migrasiSniperPctMax,
    organicVolShareMinPct: CFG.migrasiOrganicVolShareMinPct,
    washAvgTxMax: CFG.migrasiWashAvgTxMax,
    uniqueTradersMin: CFG.migrasiUniqueTradersMin,
    cacheMin: CFG.migrasiCacheMin,
    tpPct: CFG.migrasiTpPct, slPct: CFG.migrasiSlPct,
    positionSol: CFG.migrasiPositionSol,
  });
export const dexLiqOf = (c) =>
  c?.dexLiqBest ?? c?.liq ?? c?.dlmm?.liq ?? null;
export const liqMcapPctOf = (c) => {
  const liq = dexLiqOf(c);
  return liq !== null && liq !== undefined && c?.mcap > 0
    ? liq / c.mcap * 100 : null;
};
// Tahap 1 dari data scan yang sudah ada (discovery boost belum punya
// data pasar, langsung enrich). Bukan syarat DLMM/basah/printing.
export function migrasiPreReject(c) {
  const M = migrasiCfg();
  if (!M.enabled) return "alert migrasi kuat mati";
  if (!c?.token || c.token === SOL_MINT) return "token adalah SOL/tidak diketahui";
  if (c.mcap === null || c.mcap === undefined || !(c.mcap > 0))
    return "mcap tidak tersedia (band degen tidak terverifikasi)";
  if (c.mcap < M.mcapMin)
    return "mcap " + fmtUsd(c.mcap) + " < " + fmtUsd(M.mcapMin) + " (di bawah band degen)";
  if (c.mcap > M.mcapMax)
    return "mcap " + fmtUsd(c.mcap) + " > " + fmtUsd(M.mcapMax) + " (di atas band degen)";
  if (c.vol5m === null || c.vol5m === undefined || c.vol5m < M.vol5mMin)
    return "volume 5m " + fmtUsd(c.vol5m) + " < " + fmtUsd(M.vol5mMin) + " (volume belum ada)";
  const liq = dexLiqOf(c);
  if (liq === null || liq === undefined || liq < M.minLiq)
    return "likuiditas DEX " + fmtUsd(liq) + " < " + fmtUsd(M.minLiq) + " (liq tipis)";
  if (c.tx === null || c.tx === undefined || c.tx < M.minTx)
    return "tx 5m " + (c.tx ?? "?") + " < " + M.minTx;
  if (c.tx > 0 && c.vol5m / c.tx > M.washAvgTxMax)
    return "rata-rata " + fmtUsd(c.vol5m / c.tx) + "/tx > " + fmtUsd(M.washAvgTxMax) + " (wash?)";
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return "mint/freeze authority aktif";
  const p5 = price5mOf(c);
  if (p5 !== null && p5 < M.price5mMinPct)
    return "harga 5m " + fmtPct(p5) + " sedang jatuh (bukan migrasi kuat)";
  return null;
}
// Discovery DexScreener boosts (tanpa key): token yang sedang
// dipromosikan/di-boost, banyak yang baru migrasi. Hanya alamat +
// jumlah boost; data pasar diisi enrichMigrasiCandidate (Jupiter +
// DexScreener pairs). Batas: boost = promosi berbayar, bukan bukti
// sehat — semua tetap melewati screening penuh di bawah.
export function parseDexBoosts(data) {
  const rows = Array.isArray(data) ? data : (data?.data || []);
  return rows.filter((r) => r && r.chainId === "solana" &&
      /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.tokenAddress || ""))
    .map((r) => ({ token: r.tokenAddress,
      boostAmount: num(r.amount ?? r.totalAmount) }));
}
export async function fetchDexBoostDiscovery(fetcher = fetchJson) {
  const out = [], seen = new Set();
  const status = [];
  for (const kind of ["top", "latest"]) {
    try {
      const data = await fetcher(
        "https://api.dexscreener.com/token-boosts/" + kind + "/v1", {}, 15000);
      const rows = parseDexBoosts(data);
      status.push(kind + ":" + rows.length);
      for (const r of rows) {
        if (seen.has(r.token)) continue;
        seen.add(r.token);
        out.push({ source: "DexScreenerBoost", token: r.token, symbol: "?",
          name: null, pool: null, dex: "dexscreener-boost", dlmm: null,
          boostAmount: r.boostAmount, vol5m: null, vol1h: null,
          priceChg5m: null, tx: null, buys: null, sells: null,
          buyRatio5m: null, mcap: null, liq: null, holders: null,
          createdAtMs: null });
      }
    } catch (e) { status.push(kind + ":gagal:" + String(e?.message || e).slice(0, 60)); }
  }
  return { candidates: out, status: status.join(" ") };
}
const dexPairsCache = new Map(); // token -> {atMs, pairs}
let solPriceCache = { atMs: 0, price: null };
export async function enrichMigrasiCandidate(c, nowMs, fetcher = fetchJson) {
  const M = migrasiCfg();
  if (!c.jupAsset) {
    try { c.jupAsset = await fetchJupiterAsset(c.token, fetcher); }
    catch { c.jupAsset = null; }
    const j = parseJupiter(c.jupAsset);
    if (j) {
      c.jup = j;
      if (c.botsPct === null || c.botsPct === undefined) c.botsPct = j.botsPct;
      if (c.organicScore === null || c.organicScore === undefined) c.organicScore = j.organicScore;
      if (c.topHoldersPct === null || c.topHoldersPct === undefined) c.topHoldersPct = j.topHoldersPct;
      if (j.authorityActive) c.authorityActive = true;
      if (c.buyRatio5m === null || c.buyRatio5m === undefined) c.buyRatio5m = j.buyRatio5m;
    }
  }
  let pairs = null;
  const hit = dexPairsCache.get(c.token);
  if (hit && M.cacheMin > 0 && nowMs - hit.atMs < M.cacheMin * 60000) pairs = hit.pairs;
  else {
    try {
      const data = await fetcher(
        "https://api.dexscreener.com/token-pairs/v1/solana/" +
        encodeURIComponent(c.token), {}, 15000);
      pairs = parseDexPairs(data, c.token);
    } catch { pairs = []; }
    dexPairsCache.set(c.token, { atMs: nowMs, pairs });
    if (dexPairsCache.size > 200)
      for (const k of [...dexPairsCache.keys()].slice(0, dexPairsCache.size - 200))
        dexPairsCache.delete(k);
  }
  c.dexPairs = pairs;
  const asset = c.jupAsset || {};
  const best = pairs[0] || null; // parseDexPairs urut likuiditas terbesar
  c.name = safeText(asset.name || best?.baseName || c.name || c.symbol || "?");
  if (asset.symbol) c.symbol = safeText(asset.symbol, 32);
  else if (best?.baseSymbol && (c.symbol === "?" || !c.symbol))
    c.symbol = safeText(best.baseSymbol, 32);
  const statVol = (s) => s
    ? (num(s.buyVolume) || 0) + (num(s.sellVolume) || 0) : null;
  if (c.mcap === null || c.mcap === undefined)
    c.mcap = num(asset.mcap ?? asset.fdv) ?? best?.mcap ?? null;
  if (c.holders === null || c.holders === undefined)
    c.holders = num(asset.holderCount) ?? null;
  if (c.vol5m === null || c.vol5m === undefined)
    c.vol5m = statVol(asset.stats5m) || best?.vol5m || null;
  if (c.vol1h === null || c.vol1h === undefined)
    c.vol1h = statVol(asset.stats1h) || best?.vol1h || null;
  if (c.tx === null || c.tx === undefined)
    c.tx = best && best.buys5m !== null && best.sells5m !== null
      ? best.buys5m + best.sells5m : null;
  if ((c.buys === null || c.buys === undefined) && best) c.buys = best.buys5m;
  if ((c.sells === null || c.sells === undefined) && best) c.sells = best.sells5m;
  if (c.priceChg5m === null || c.priceChg5m === undefined)
    c.priceChg5m = num(asset.stats5m?.priceChange) ?? best?.priceChg5m ?? null;
  // Likuiditas DEX: pool terbaik (tempat exit spot) + total semua pair.
  c.dexLiqBest = best?.liqUsd ?? num(asset.liquidity) ?? c.liq ?? null;
  c.dexLiqTotal = pairs.length
    ? pairs.reduce((s, x) => s + (x.liqUsd || 0), 0) : c.dexLiqBest;
  if (c.liq === null || c.liq === undefined) c.liq = c.dexLiqBest;
  c.priceUsd = num(asset.usdPrice) ?? best?.priceUsd ?? c.priceUsd ?? null;
  c.bestDex = best ? { dexId: best.dexId, pairAddress: best.pairAddress,
    liqUsd: best.liqUsd, quoteSymbol: best.quoteSymbol } : null;
  if (!c.pool && best?.pairAddress) c.pool = best.pairAddress;
  // Harga SOL untuk gate fees: dari pair quote SOL, else Jupiter SOL
  // (cache 10 menit, satu fetch untuk semua kandidat).
  if (!c.solPriceUsd && best?.priceUsd > 0 && best?.priceNative > 0 &&
      best.quoteMint === SOL_MINT)
    c.solPriceUsd = best.priceUsd / best.priceNative;
  if (!c.solPriceUsd && c.dlmm?.solPriceUsd) c.solPriceUsd = c.dlmm.solPriceUsd;
  if (!c.solPriceUsd) {
    if (solPriceCache.price > 0 && nowMs - solPriceCache.atMs < 600000)
      c.solPriceUsd = solPriceCache.price;
    else {
      try {
        const solAsset = await fetchJupiterAsset(SOL_MINT, fetcher);
        const p = num(solAsset?.usdPrice);
        if (p > 0) { solPriceCache = { atMs: nowMs, price: p }; c.solPriceUsd = p; }
      } catch { /* gate fees fail-closed tanpa harga SOL */ }
    }
  }
  // Sniper/bundler: hanya bila API benar-benar memberi field-nya
  // (GMGN rank / audit Jupiter). Tidak ada = null, dinyatakan tidak
  // terukur di pesan, proxy-nya top holder + bots.
  const audit = asset.audit || {};
  if (c.sniperCount === null || c.sniperCount === undefined)
    c.sniperCount = num(audit.sniperCount ?? audit.snipers ??
      asset.sniperCount ?? asset.snipers);
  if (c.sniperPct === null || c.sniperPct === undefined)
    c.sniperPct = num(audit.sniperPercentage ?? audit.sniperPct ??
      asset.sniperPercentage);
  if (c.uniqueTraders === null || c.uniqueTraders === undefined)
    c.uniqueTraders = num(asset.stats5m?.uniqueTraders ??
      asset.stats5m?.numTraders ?? asset.stats5m?.traders);
  const vol24Jup = statVol(asset.stats24h);
  const vol24h = vol24Jup || pairs.reduce((s, x) => s + (x.vol24h || 0), 0) || null;
  const orgVol = asset.stats24h
    ? (num(asset.stats24h.buyOrganicVolume) || 0) +
      (num(asset.stats24h.sellOrganicVolume) || 0) : null;
  c.migrasiDetail = {
    vol24h,
    holderChange24h: c.jup?.stats24h?.holderChange ?? null,
    organicVolShare24h: orgVol !== null && vol24Jup > 0 ? orgVol / vol24Jup * 100 : null,
    devPct: num(audit.devBalancePercentage) ?? c.dlmm?.devBalancePct ?? null,
    price1h: num(asset.stats1h?.priceChange) ?? best?.priceChg1h ?? price1hOf(c),
    price24h: num(asset.stats24h?.priceChange) ?? best?.priceChg24h ?? null,
    liqChange1h: c.jup?.stats1h?.liquidityChange ?? null,
    liqChange24h: c.jup?.stats24h?.liquidityChange ?? null,
    dexes: [...new Set(pairs.map((x) => x.dexId).filter(Boolean))],
  };
  if (c.devBalancePct === null || c.devBalancePct === undefined)
    c.devBalancePct = c.migrasiDetail.devPct;
  c.narrative = narrativeScore({
    name: c.name, symbol: c.symbol, description: asset.description || "",
    website: asset.website || best?.websites?.[0] || "",
    twitter: asset.twitter || "", socials: best?.socials || [],
    verified: asset.isVerified === true,
    holders: c.holders, mcap: c.mcap, vol24h,
    organicScore: c.organicScore ?? c.dlmm?.organicScore ?? null,
    holderChange24h: c.migrasiDetail.holderChange24h,
    organicVolShare24h: c.migrasiDetail.organicVolShare24h,
    priceChange24h: c.migrasiDetail.price24h,
    buyRatio5m: buyRatioOf(c),
  });
  c.migration = migrationStatus(c.jupAsset, pairs);
  return c;
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
// Anti-wash ketat (penegasan Mulyo: beneran sehat, lolos wash).
// Bukti dari API agregat Jupiter/DexScreener/Gecko/GMGN: volume
// organik vs total, bots %, rata-rata $/tx, unique trader bila
// tersedia, buy/sell tidak artifisial, organic score. Ini deteksi
// permukaan — TIDAK bisa menjamin 100% bersih dari wash.
export function migrasiWashReject(c) {
  const M = migrasiCfg();
  const orgShare = c.migrasiDetail?.organicVolShare24h ?? null;
  if (orgShare === null)
    return "anti-wash: volume organik Jupiter tidak tersedia (wash tidak terverifikasi)";
  if (orgShare < M.organicVolShareMinPct)
    return "anti-wash: volume organik hanya " + orgShare.toFixed(1) +
      "% dari total < " + M.organicVolShareMinPct + "% (wash/bot)";
  const bots = c.botsPct ?? null;
  if (bots === null) return "anti-wash: bots % tidak tersedia";
  if (bots > M.botsMax)
    return "anti-wash: bots " + bots.toFixed(1) + "% > " + M.botsMax + "%";
  const organic = c.organicScore ?? c.dlmm?.organicScore ?? null;
  if (organic === null) return "anti-wash: organic score tidak tersedia";
  if (organic < M.organicMin)
    return "anti-wash: organic score " + organic.toFixed(0) + " < " + M.organicMin;
  if (c.tx > 0 && c.vol5m / c.tx > M.washAvgTxMax)
    return "anti-wash: rata-rata " + fmtUsd(c.vol5m / c.tx) + "/tx > " +
      fmtUsd(M.washAvgTxMax);
  if (c.uniqueTraders !== null && c.uniqueTraders !== undefined &&
      c.uniqueTraders < M.uniqueTradersMin)
    return "anti-wash: unique trader 5m " + c.uniqueTraders + " < " +
      M.uniqueTradersMin;
  // Buy/sell artifisial: ratio ekstrem atau ukuran rata-rata buy vs
  // sell timpang jauh (satu wallet menggerakkan dua sisi).
  const buy = buyRatioOf(c);
  if (buy !== null && buy > M.buyRatioMax)
    return "anti-wash: buy ratio 5m " + buy.toFixed(1) + "% > " +
      M.buyRatioMax + "% (satu arah artifisial/FOMO puncak)";
  if (c.buys > 0 && c.sells > 0 && buy !== null && buy > 0 && buy < 100) {
    const avgBuy = (c.vol5m * buy / 100) / c.buys;
    const avgSell = (c.vol5m * (100 - buy) / 100) / c.sells;
    const ratio = avgBuy / avgSell;
    if (ratio > 3 || ratio < 1 / 3)
      return "anti-wash: rata-rata buy " + fmtUsd(avgBuy) + " vs sell " +
        fmtUsd(avgSell) + " timpang " + ratio.toFixed(1) + "x";
  }
  return null;
}
// Skor total 0-100 degen: narasi 20 + migrasi 10 + gate fees/TVL 15
// + momentum/volume 15 + likuiditas 15 + keamanan (holder/dev/top/
// bot/sniper) 15 + anti-wash/organic 10.
export function migrasiScore(c) {
  const M = migrasiCfg();
  const nar = c.narrative?.score ?? 0;
  const g = c.feesGate || feesGateEval(c).info;
  const feesRatio = g && g.minFeesSol > 0 ? g.feesSol / g.minFeesSol : 0;
  const tvlShare = g && g.tvlMaxUsd > 0 ? g.tvlUsd / g.tvlMaxUsd : 1;
  const gatePts = g
    ? (5 + 3 * clamp01((feesRatio - 1) / 2)) + (4 + 3 * clamp01(1 - tvlShare))
    : 0;
  const buy = buyRatioOf(c);
  const p5 = price5mOf(c), p1 = c.migrasiDetail?.price1h ?? price1hOf(c);
  const momPts = 5 * clamp01((c.vol5m || 0) / 50_000) +
    4 * clamp01((c.vol1h || 0) / 250_000) +
    (buy === null ? 0 : 3 * clamp01((buy - M.buyRatioMin) / 20)) +
    (p5 === null ? 0 : 1.5 * clamp01((p5 + 5) / 15)) +
    (p1 === null || p1 === undefined ? 0 : 1.5 * clamp01((p1 + 10) / 30));
  const liq = dexLiqOf(c), liqPct = liqMcapPctOf(c);
  const liqChg1 = c.migrasiDetail?.liqChange1h ?? null;
  const liqPts = 6 * clamp01((liq || 0) / 100_000) +
    (liqPct === null ? 0 : 5 * clamp01(liqPct / 15)) +
    (liqChg1 === null ? 2 : 4 * clamp01((liqChg1 + 10) / 20));
  const organic = c.organicScore ?? c.dlmm?.organicScore ?? null;
  const bots = c.botsPct ?? null;
  const top = c.topHoldersPct ?? c.dlmm?.topHoldersPct ?? null;
  const dev = c.migrasiDetail?.devPct ?? c.devBalancePct ?? c.dlmm?.devBalancePct ?? null;
  const sniperPts = c.sniperCount !== null && c.sniperCount !== undefined
    ? 3 * clamp01(1 - c.sniperCount / Math.max(1, M.sniperMax * 2))
    : c.sniperPct !== null && c.sniperPct !== undefined
      ? 3 * clamp01(1 - c.sniperPct / Math.max(1, M.sniperPctMax * 2))
      : 1.5; // tidak terukur: poin tengah, dinyatakan di pesan
  const safetyPts = 4 * clamp01((c.holders || 0) / 5000) +
    (top === null ? 0 : 3 * clamp01(1 - top / 60)) +
    (dev === null ? 0 : 3 * clamp01(1 - dev / 10)) +
    (bots === null ? 0 : 2 * clamp01(1 - bots / 50)) + sniperPts;
  const orgShare = c.migrasiDetail?.organicVolShare24h ?? null;
  const washPts = (orgShare === null ? 0 : 6 * clamp01(orgShare / 60)) +
    (organic === null ? 0 : 4 * clamp01(organic / 100));
  const components = [
    { key: "narasi", label: "Narasi", points: 20 * clamp01(nar / 100), max: 20,
      detail: (c.narrative?.category || "?") + " " + nar + "/100" },
    { key: "migrasi", label: "Migrasi", points: c.migration?.migrated === true ? 10 : 0,
      max: 10, detail: c.migration?.label || "belum terkonfirmasi" },
    { key: "gateFeesTvl", label: "Gate fees/TVL", points: gatePts, max: 15,
      detail: g ? "fees " + g.feesSol.toFixed(2) + "/" + g.minFeesSol.toFixed(2) +
        " SOL · TVL " + fmtUsd(g.tvlUsd) + "/" + fmtUsd(g.tvlMaxUsd) : "data gate tidak ada" },
    { key: "momentum", label: "Momentum/volume", points: momPts, max: 15,
      detail: "vol5m " + fmtUsd(c.vol5m) + " · vol1j " + fmtUsd(c.vol1h) +
        " · buy " + (buy === null ? "?" : buy.toFixed(1) + "%") },
    { key: "likuiditas", label: "Likuiditas", points: liqPts, max: 15,
      detail: "liq DEX " + fmtUsd(liq) + " (" +
        (liqPct === null ? "?" : liqPct.toFixed(1) + "% mcap") + ")" },
    { key: "keamanan", label: "Holder/dev/top/bot/sniper", points: safetyPts, max: 15,
      detail: "holders " + (c.holders ?? "?") + " · top " +
        (top === null ? "?" : top.toFixed(1) + "%") + " · dev " +
        (dev === null ? "?" : dev.toFixed(2) + "%") + " · bots " +
        (bots === null ? "?" : bots.toFixed(1) + "%") + " · sniper " +
        (c.sniperCount ?? (c.sniperPct !== null && c.sniperPct !== undefined
          ? c.sniperPct.toFixed(1) + "%" : "tidak terukur")) },
    { key: "antiwash", label: "Anti-wash/organic", points: washPts, max: 10,
      detail: "volume organik " + (orgShare === null ? "?" : orgShare.toFixed(1) + "%") +
        " · organic " + (organic === null ? "?" : organic.toFixed(0)) },
  ].map((x) => ({ ...x, points: Math.round(x.points * 10) / 10 }));
  const total = Math.max(0, Math.min(100,
    Math.round(components.reduce((s, x) => s + x.points, 0))));
  return { total, components, min: M.scoreMin };
}
export function migrasiReject(c, historyPoints = [], nowMs = Date.now(), opts = {}) {
  const M = migrasiCfg();
  const pre = migrasiPreReject(c);
  if (pre) return pre;
  const p5 = price5mOf(c);
  if (p5 === null) return "harga 5m tidak tersedia (arah tidak terverifikasi)";
  const p1 = c.migrasiDetail?.price1h ?? price1hOf(c);
  if (p1 !== null && p1 !== undefined && p1 < M.price1hMinPct)
    return "harga 1j " + fmtPct(p1) + " < " + M.price1hMinPct + "% (dump/distribusi)";
  if (c.vol1h === null || c.vol1h === undefined || c.vol1h < M.vol1hMin)
    return "volume 1j " + fmtUsd(c.vol1h) + " < " + fmtUsd(M.vol1hMin);
  const buy = buyRatioOf(c);
  if (buy === null) return "buy ratio 5m tidak tersedia";
  if (buy <= M.buyRatioMin)
    return "buy ratio 5m " + buy.toFixed(1) + "% <= " + M.buyRatioMin + "% (belum sehat)";
  // Likuiditas eksplisit: absolut + rasio ke mcap + tidak menyusut.
  const liqPct = liqMcapPctOf(c);
  if (liqPct === null) return "likuiditas/mcap tidak tersedia";
  if (liqPct < M.liqMcapMinPct)
    return "likuiditas " + fmtUsd(dexLiqOf(c)) + " hanya " + liqPct.toFixed(1) +
      "% mcap < " + M.liqMcapMinPct + "% (liq tipis, slippage/rug risk)";
  if (liqPct > M.liqMcapMaxPct)
    return "likuiditas " + liqPct.toFixed(1) + "% mcap > " + M.liqMcapMaxPct +
      "% (di luar band sehat, data/mcap janggal)";
  const liqChg1 = c.migrasiDetail?.liqChange1h ?? c.jup?.stats1h?.liquidityChange ?? null;
  if (liqChg1 !== null && liqChg1 < M.liqChange1hMinPct)
    return "likuiditas 1j " + fmtPct(liqChg1) + " menyusut < " + M.liqChange1hMinPct + "%";
  const liqChg24 = c.migrasiDetail?.liqChange24h ?? c.jup?.stats24h?.liquidityChange ?? null;
  if (liqChg24 !== null && liqChg24 < M.liqChange24hMinPct)
    return "likuiditas 24j " + fmtPct(liqChg24) + " menyusut < " + M.liqChange24hMinPct + "%";
  // Holder/dev/top/bot/sniper eksplisit.
  if (c.holders === null || c.holders === undefined || c.holders < M.minHolders)
    return "holders " + (c.holders ?? "?") + " < " + M.minHolders;
  const hc = c.migrasiDetail?.holderChange24h ?? c.jup?.stats24h?.holderChange ?? null;
  if (hc !== null && hc < M.holderChange24hMinPct)
    return "holders 24j " + fmtPct(hc) + " menyusut < " + M.holderChange24hMinPct + "%";
  const top = c.topHoldersPct ?? c.dlmm?.topHoldersPct ?? null;
  if (top === null || top === undefined) return "top holder % tidak tersedia";
  if (top > M.top10Max)
    return "top holder " + top.toFixed(1) + "% > " + M.top10Max + "% (konsentrasi/sniper proxy)";
  const dev = c.migrasiDetail?.devPct ?? c.devBalancePct ?? c.dlmm?.devBalancePct ?? null;
  if (dev === null || dev === undefined) return "dev balance % tidak tersedia";
  if (dev > M.devMax)
    return "dev balance " + dev.toFixed(2) + "% > " + M.devMax + "%";
  if (c.sniperCount !== null && c.sniperCount !== undefined &&
      c.sniperCount > M.sniperMax)
    return "sniper " + c.sniperCount + " > " + M.sniperMax;
  if (c.sniperPct !== null && c.sniperPct !== undefined &&
      c.sniperPct > M.sniperPctMax)
    return "sniper " + c.sniperPct.toFixed(1) + "% supply > " + M.sniperPctMax + "%";
  const wash = migrasiWashReject(c);
  if (wash) return wash;
  if (!c.migration) return "status migrasi belum dienrich";
  if (c.migration.migrated !== true)
    return "belum migrasi kuat: " + c.migration.label;
  if (!c.narrative) return "narasi belum dienrich";
  if (c.narrative.score < M.narrativeMin)
    return "narasi " + c.narrative.category + " skor " + c.narrative.score +
      " < " + M.narrativeMin + " (belum kuat)";
  if (!opts.externalGates) {
    const slow = slowrugReject(c, historyPoints, nowMs);
    if (slow) return slow;
    const gate = feesGateReject(c);
    if (gate) return gate;
  }
  c.migrasiScore = migrasiScore(c);
  if (!opts.externalGates && c.migrasiScore.total < M.scoreMin)
    return "skor total migrasi " + c.migrasiScore.total + " < " + M.scoreMin;
  return null;
}
export function migrasiMessage(c, nowMs) {
  const M = migrasiCfg();
  const s = c.migrasiScore || migrasiScore(c);
  c.migrasiScore = s;
  const d = c.migrasiDetail || {};
  const liq = dexLiqOf(c), liqPct = liqMcapPctOf(c);
  const top = c.topHoldersPct ?? c.dlmm?.topHoldersPct ?? null;
  const organic = c.organicScore ?? c.dlmm?.organicScore ?? null;
  const orgShare = d.organicVolShare24h ?? null;
  const avgTx = c.tx > 0 && c.vol5m ? c.vol5m / c.tx : null;
  const sniperTxt = c.sniperCount !== null && c.sniperCount !== undefined
    ? String(c.sniperCount)
    : c.sniperPct !== null && c.sniperPct !== undefined
      ? c.sniperPct.toFixed(1) + "% supply"
      : "tidak terukur dari API publik (proxy top holder + bots)";
  const lines = [
    "🟢 MIGRASI KUAT DEGEN — SKOR " + s.total + "/100 — " + safeSymbol(c) +
      (c.name && c.name !== c.symbol ? " (" + safeText(c.name) + ")" : ""),
    "Rincian skor: " + s.components.map((x) =>
      x.label + " " + x.points + "/" + x.max).join(" · "),
    "Narasi: " + (c.narrative?.category || "?") + " — " +
      (c.narrative?.label || "?") + " (skor narasi " +
      (c.narrative?.score ?? "?") + "/100)" +
      ((c.narrative?.keywords || []).length
        ? " · kata kunci: " + c.narrative.keywords.join(", ") : ""),
    "Alasan narasi: " + ((c.narrative?.reasons || []).join("; ") || "?") +
      " (kata kunci meta + angka, bukan sentimen X sungguhan)",
    "Migrasi: " + (c.migration?.label || "?") +
      (c.migration?.detail ? " (" + c.migration.detail + ")" : "") +
      " · sumber discovery: " + (c.source || "?"),
    "MCap " + fmtUsd(c.mcap) + " (band degen " + fmtUsd(M.mcapMin) + "–" +
      fmtUsd(M.mcapMax) + ") · harga " +
      (c.priceUsd ? "$" + c.priceUsd.toPrecision(4) : "?") +
      " · holders " + (c.holders ?? "?") +
      (d.holderChange24h !== null && d.holderChange24h !== undefined
        ? " (" + fmtPct(d.holderChange24h) + " 24j)" : ""),
    "Harga 5m " + fmtPct(price5mOf(c)) + " / 1j " + fmtPct(d.price1h ?? price1hOf(c)) +
      " / 24j " + fmtPct(d.price24h ?? c.jup?.stats24h?.priceChange) +
      " · buy ratio 5m " + (buyRatioOf(c)?.toFixed(1) ?? "?") + "%",
    "Volume 5m " + fmtUsd(c.vol5m) + " / 1j " + fmtUsd(c.vol1h) +
      " / 24j " + fmtUsd(d.vol24h) + " · tx 5m " + (c.tx ?? "?") +
      (c.buys !== null && c.buys !== undefined ? " (buy " + c.buys + " / sell " + c.sells + ")" : "") +
      (c.uniqueTraders !== null && c.uniqueTraders !== undefined
        ? " · unique trader 5m " + c.uniqueTraders : " · unique trader tidak terukur"),
    "💧 Likuiditas DEX terbaik " + fmtUsd(liq) + " (" +
      (liqPct === null ? "?" : liqPct.toFixed(1) + "% mcap") +
      ", band sehat " + M.liqMcapMinPct + "–" + M.liqMcapMaxPct + "% mcap, min " +
      fmtUsd(M.minLiq) + ") · total DEX " + fmtUsd(c.dexLiqTotal ?? liq) +
      " · liq 1j " + fmtPct(d.liqChange1h) + " / 24j " + fmtPct(d.liqChange24h) +
      (c.bestDex ? " · pool terbaik " + c.bestDex.dexId + " " + c.bestDex.pairAddress : ""),
    "Top holder " + (top === null ? "?" : top.toFixed(1) + "%") +
      " · dev " + (d.devPct === null || d.devPct === undefined ? "?" : d.devPct.toFixed(2) + "%") +
      " · bots " + (c.botsPct === null || c.botsPct === undefined ? "?" : c.botsPct.toFixed(1) + "%") +
      " · sniper " + sniperTxt +
      " · organic " + (organic === null ? "?" : organic.toFixed(0)) +
      " · authority " + (c.authorityActive || c.mintAuthority || c.freezeAuthority ? "AKTIF ⚠️" : "mati"),
    "🧼 Anti-wash: volume organik " +
      (orgShare === null ? "?" : orgShare.toFixed(1) + "%") + " dari total 24j" +
      " · bots " + (c.botsPct === null || c.botsPct === undefined ? "?" : c.botsPct.toFixed(1) + "%") +
      " · rata-rata " + (avgTx === null ? "?" : fmtUsd(avgTx)) + "/tx" +
      " · organic score " + (organic === null ? "?" : organic.toFixed(0)) +
      " (deteksi API agregat, bukan jaminan 100% bersih)",
    feesGateLine(c),
    "Slowrug: lolos",
    "🎯 Saran degen spot (bukan DLMM/LP): entry bertahap 2–3 tranche, " +
      "ukuran kecil maks ~" + M.positionSol + " SOL, TP saran +" + M.tpPct +
      "% bertahap, SL " + M.slPct + "%, jangan all-in/kejar candle hijau. " +
      "Token degen bisa nol/rug walau lolos saringan.",
    "Kesimpulan: LOLOS saringan migrasi kuat degen (skor " + s.total +
      "/100, ambang " + s.min + ") — saringan sehat, bukan jaminan/saran beli pasti.",
    "CA: " + c.token,
    links(c),
  ];
  return lines.join("\n");
}

// Satu update Telegram -> aksi. Hanya chat yang dikonfigurasi yang
// dilayani; chat lain dan pesan tanpa CA diabaikan.
export function telegramUpdateAction(update, configuredChat) {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  if (chatId === undefined || chatId === null)
    return { action: "ignore", reason: "tanpa chat" };
  if (String(chatId) !== String(configuredChat))
    return { action: "ignore", reason: "chat asing" };
  const mint = extractCa(msg.text || msg.caption || "");
  if (!mint) return { action: "ignore", reason: "bukan CA" };
  return { action: "analyze", mint, chatId };
}
// Polling getUpdates sekali. Offset persisten di state.tgUpdateOffset
// (disimpan pemanggil sesudah fungsi ini, dan di sini tiap update
// supaya analisis gagal tidak mengulang update yang sama selamanya).
// Error polling dilempar ke pemanggil loop untuk dicatat; alert tick
// tidak terpengaruh.
export async function pollTelegramCa(state, deps = {}) {
  const fetcher = deps.fetcher || fetchJson;
  const analyzer = deps.analyzer || ((mint) => analyzeCa(mint));
  const sender = deps.sender || ((text, chatId) => sendTelegram(text, chatId));
  const save = deps.save || (() => saveState(state));
  if (!deps.fetcher && (!TG_TOKEN || !TG_CHAT))
    return { status: "tanpa-telegram", analyzed: 0 };
  const params = new URLSearchParams({
    timeout: "0", allowed_updates: JSON.stringify(["message"]),
  });
  if (state.tgUpdateOffset !== null && state.tgUpdateOffset !== undefined)
    params.set("offset", String(state.tgUpdateOffset));
  const data = await fetcher(
    "https://api.telegram.org/bot" + TG_TOKEN + "/getUpdates?" + params, {}, 15000);
  const updates = Array.isArray(data?.result) ? data.result : [];
  let analyzed = 0, ignored = 0;
  for (const u of updates) {
    if (Number.isFinite(u?.update_id)) {
      state.tgUpdateOffset = u.update_id + 1;
      save();
    }
    const act = telegramUpdateAction(u, deps.chatId ?? TG_CHAT);
    if (act.action !== "analyze") { ignored++; continue; }
    if (analyzed >= CFG.caMaxPerPoll) { ignored++; continue; }
    analyzed++;
    try {
      const res = await analyzer(act.mint);
      await sender(typeof res === "string" ? res : res.text, act.chatId);
    } catch (e) {
      console.error(JSON.stringify({ ts: new Date().toISOString(),
        ca: "analisis-gagal", mint: act.mint,
        error: String(e?.message || e).slice(0, 200) }));
      try {
        await sender("🔎 Analisis CA " + act.mint +
          " gagal: " + String(e?.message || e).slice(0, 200), act.chatId);
      } catch { /* kirim pun gagal, jangan matikan polling */ }
    }
  }
  return { status: "ok", updates: updates.length, analyzed, ignored };
}

// ---------------------------------------------------------------- telegram
async function sendTelegram(text, chatId = TG_CHAT) {
  if (!TG_TOKEN || !TG_CHAT) throw new Error("TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID belum diisi di .env");
  const body = JSON.stringify({
    chat_id: chatId, text: String(text).slice(0, 4096),
    disable_web_page_preview: true,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("https://api.telegram.org/bot" + TG_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) return;
    // 429: hormati retry_after Telegram sekali bila singkat.
    const retryAfter = num(data?.parameters?.retry_after);
    if (res.status === 429 && attempt === 0 && retryAfter !== null && retryAfter <= 10) {
      await sleep(Math.max(1, retryAfter) * 1000);
      continue;
    }
    throw new Error("Telegram HTTP " + res.status + " " + (data?.description || ""));
  }
}

// -------------------------------------------------------------------- tick
async function runTick(dryRun) {
  const nowMs = Date.now();
  const lockToken = acquireLock();
  if (!lockToken) { console.log(JSON.stringify({ ts: new Date(nowMs).toISOString(), locked: true })); return; }
  const heartbeat = setInterval(() => touchLock(lockToken), 30_000);
  heartbeat.unref?.();
  let state = null;
  try {
    state = loadState();
    state.ticks += 1;
    const sources = {};
    let all = [];

    // GMGN pump (hormati cooldown 429)
    if (!GMGN_API_KEY) sources.gmgn = "tanpa-key";
    else if (state.gmgnCooldownUntil && nowMs < state.gmgnCooldownUntil)
      sources.gmgn = "cooldown sampai " + new Date(state.gmgnCooldownUntil).toISOString();
    else {
      try {
        const { candidates, status } = await fetchGmgnPump();
        sources.gmgn = status;
        all.push(...candidates);
        state.gmgnCooldownUntil = null;
      } catch (e) {
        sources.gmgn = "gagal:" + e.message;
        if (e.status === 429)
          state.gmgnCooldownUntil = e.resetAtMs && e.resetAtMs > nowMs ? e.resetAtMs : nowMs + 600_000;
      }
    }
    // Meteora DLMM (utama) + GeckoTerminal trending (pelengkap token).
    // Kegagalan satu sumber tidak mematikan tick.
    for (const [name, fn] of [
      ["meteoraNewDlmm", () => fetchMeteoraDlmm("new", nowMs)],
      ["meteoraTrendingDlmm", () => fetchMeteoraDlmm("trending", nowMs)],
      ["geckoTrending", () => fetchGecko("trending_pools")],
    ]) {
      try {
        const list = await fn();
        sources[name] = list.length;
        all.push(...list);
      } catch (e) { sources[name] = "gagal:" + e.message; }
      await sleep(1200); // jaga rate limit GeckoTerminal
    }
    // Meteora 24j terpisah: max_price 24j (proxy high leg) + perubahan
    // holder/TVL/unique LP 24j per pool, untuk reversal & slow rug.
    // Volume di timeframe ini volume 24j, jadi tidak dicampur ke `all`.
    const tf24ByPool = new Map();
    try {
      const list24 = await fetchMeteoraDlmm("trending", nowMs, "24h");
      sources.meteora24hDlmm = list24.length;
      for (const p of list24) tf24ByPool.set(p.pool, {
        maxPrice: p.maxPrice, minPrice: p.minPrice, poolPrice: p.poolPrice,
        priceChgPct: p.priceChg5m, // pool_price_change_pct timeframe 24j
        volatility: p.volatility,
        holdersChangePct: p.holdersChangePct, tvlChangePct: p.tvlChangePct,
        uniqueLpsChangePct: p.uniqueLpsChangePct,
      });
    } catch (e) { sources.meteora24hDlmm = "gagal:" + e.message; }
    // Meteora 30m terpisah untuk 🎣 curve: fee/activeTVL %/30m,
    // volatilitas 30m, perubahan harga 30m, volume/TVL per pool.
    // Volume di timeframe ini volume 30m, jadi tidak dicampur ke `all`;
    // pool-nya jadi kandidat curve per pool.
    const tf30ByPool = new Map();
    let curvePoolList = [];
    try {
      curvePoolList = await fetchMeteoraDlmm("trending", nowMs, "30m");
      sources.meteora30mDlmm = curvePoolList.length;
      for (const p of curvePoolList) tf30ByPool.set(p.pool, {
        feeActiveTvlPct: p.feeActiveTvlPct, // persen per 30m di timeframe ini
        volatility: p.volatility, priceChgPct: p.priceChg5m,
        volume: p.vol5m, volumeTvlRatioPct: p.volumeTvlRatioPct,
        swapCount: p.tx,
      });
    } catch (e) { sources.meteora30mDlmm = "gagal:" + e.message; }
    for (const c of all)
      if (c.poolType === "dlmm") {
        c.tf24 = tf24ByPool.get(c.pool) || null;
        c.tf30 = tf30ByPool.get(c.pool) || null;
      }
    // Mint harus base58 valid; string liar dari API tidak boleh
    // masuk pesan Telegram/link/cooldown key.
    const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    all = all.filter((c) => MINT_RE.test(c.token || ""));
    curvePoolList = curvePoolList.filter((c) => MINT_RE.test(c.token || ""));
    // Riwayat pool untuk deteksi kuras bertahap (slow rug) + bukti
    // osilasi flip. Pool curve/flip dari daftar 30m WAJIB ikut:
    // pool matang sideways jarang masuk trending 5m, tanpa ini
    // riwayatnya tidak pernah terkumpul.
    updateHistory(state,
      [...all.filter((c) => c.poolType === "dlmm"), ...curvePoolList], nowMs);

    // Gabung per token: ambil vol5m terbesar, lengkapi field kosong.
    const byToken = new Map();
    for (const c of all) {
      const prev = byToken.get(c.token);
      if (!prev) { byToken.set(c.token, c); continue; }
      const [big, small] = (c.vol5m ?? 0) > (prev.vol5m ?? 0) ? [c, prev] : [prev, c];
      for (const k of Object.keys(small)) if (big[k] === null || big[k] === undefined) big[k] = small[k];
      byToken.set(c.token, big);
    }
    // Pool DLMM terbaik per token = fee/activeTVL 5m tertinggi.
    const dlmmByToken = new Map();
    for (const c of all) {
      if (c.poolType !== "dlmm") continue;
      const prev = dlmmByToken.get(c.token);
      const cOk = !pairReject(c), prevOk = prev ? !pairReject(prev) : false;
      if (!prev || (cOk && !prevOk) ||
          (cOk === prevOk && (c.feeActiveTvlPct ?? -1) > (prev.feeActiveTvlPct ?? -1)))
        dlmmByToken.set(c.token, c);
    }
    for (const c of byToken.values()) c.dlmm = dlmmByToken.get(c.token) || null;
    // Kandidat new-pool dinilai per pool DLMM, bukan per token gabungan.
    const newPoolCandidates = all.filter((c) => c.poolType === "dlmm");
    for (const c of newPoolCandidates) c.dlmm = dlmmByToken.get(c.token) || c;
    const uniq = [...byToken.values()];

    const alerts = [], rejected = { pump: {}, newPool: {}, reversal: {}, curve: {}, flip: {}, dump: {}, migrasi: {} };
    const bump = (bag, reason) => { const k = reason.replace(/[0-9][0-9.,]*/g, "N"); bag[k] = (bag[k] || 0) + 1; };
    // Tahap 1: filter dasar per tipe. Reversal tahap 1 tanpa buy ratio
    // (butuh Jupiter), dinilai penuh setelah enrich.
    const pumpPass = [], newPass = [], revPre = [];
    for (const c of uniq) {
      const pr = pumpReject(c);
      if (!pr) pumpPass.push(c); else bump(rejected.pump, pr);
    }
    // 📉 Kandidat dump tahap 1: volume besar + harga jatuh; buy ratio
    // final sesudah enrich Jupiter (sell dominan wajib terukur).
    const dumpPre = uniq.filter((c) => c.dlmm && !pairReject(c.dlmm) &&
      c.vol5m !== null && c.vol5m >= CFG.dumpVol5mMin &&
      price5mOf(c) !== null && price5mOf(c) < 0)
      .sort((a, b) => (b.vol5m ?? 0) - (a.vol5m ?? 0));
    const seenNewPool = new Set();
    const newPreWet = [];
    for (const c of newPoolCandidates) {
      if (seenNewPool.has(c.pool)) continue;
      seenNewPool.add(c.pool);
      const nr = newPoolReject(c, nowMs, true);
      if (!nr) newPreWet.push(c); else bump(rejected.newPool, nr);
    }
    // 🆕 Kandidat new lolos filter lain tapi belum punya data 30m:
    // ambil per alamat (batch, terbatas, cache) sebelum gate basah.
    if (CFG.wetVolTvl30MinPct > 0) {
      const needTf30 = newPreWet
        .filter((c) => c.tf30?.volume === null || c.tf30?.volume === undefined)
        .sort((a, b) => (b.liq ?? 0) - (a.liq ?? 0));
      if (needTf30.length) {
        const r = await fetchNewPoolTf30(needTf30, nowMs,
          CFG.newTf30FetchMax, CFG.newTf30CacheMin);
        sources.newPoolTf30 = r.status + " fetched=" + r.fetched +
          " cache=" + r.cacheHits + " perlu=" + needTf30.length;
      }
    }
    for (const c of newPreWet) {
      const nr = newPoolReject(c, nowMs);
      if (!nr) newPass.push(c); else bump(rejected.newPool, nr);
    }
    const revInBand = [];
    for (const c of uniq) {
      const rr = reversalReject({ ...c, buyRatio5m: 100 }, nowMs);
      const tf = c.dlmm?.tf24;
      if (tf?.maxPrice > 0 && tf?.poolPrice !== null && tf?.poolPrice !== undefined) {
        const drop = (1 - tf.poolPrice / tf.maxPrice) * 100;
        if (drop >= CFG.revDropMinPct && drop <= CFG.revDropMaxPct)
          revInBand.push({ c, drop, reason: rr });
      }
      if (!rr) { c.dropFromHighPct = (1 - c.dlmm.tf24.poolPrice / c.dlmm.tf24.maxPrice) * 100; revPre.push(c); }
      else bump(rejected.reversal, rr);
    }
    revPre.sort((a, b) => (b.vol5m ?? 0) - (a.vol5m ?? 0));
    // 🎣 Curve dinilai per pool dari daftar 30m (pool matang sideways
    // sering tidak masuk trending 5m), digabung data token 5m bila ada.
    // Satu kandidat per token: pool fee30 tertinggi yang lolos tahap 1.
    const curvePre = [], curveNear = [], flipPre = [], flipNear = [];
    const seenCurvePool = new Set();
    for (const p of curvePoolList) {
      if (seenCurvePool.has(p.pool)) continue;
      seenCurvePool.add(p.pool);
      const u = byToken.get(p.token);
      const dlmm5 = u?.dlmm?.pool === p.pool ? u.dlmm : null;
      const c = {
        token: p.token, symbol: p.symbol, pool: p.pool, dex: p.dex,
        source: "Meteora30m",
        vol5m: u?.vol5m ?? null, priceChg5m: u?.priceChg5m ?? null,
        tx: u?.tx ?? null, buys: u?.buys ?? null, sells: u?.sells ?? null,
        mcap: p.mcap ?? u?.mcap ?? null, liq: p.liq,
        holders: p.holders ?? u?.holders ?? null,
        createdAtMs: p.createdAtMs,
        mintAuthority: p.mintAuthority, freezeAuthority: p.freezeAuthority,
        topHoldersPct: p.topHoldersPct, organicScore: p.organicScore,
        dlmm: { ...p,
          feeActiveTvlPct: dlmm5?.feeActiveTvlPct ?? null, // %/5m bila pool sama ada di 5m
          tf30: tf30ByPool.get(p.pool) || null,
          tf24: tf24ByPool.get(p.pool) || null },
      };
      const cr = curveReject(c, nowMs);
      if (!cr) curvePre.push(c);
      else {
        bump(rejected.curve, cr);
        // Kandidat terdekat: fee30 tinggi + matang, gagal di syarat lain.
        if ((c.dlmm.tf30?.feeActiveTvlPct ?? 0) >= CFG.curveFee30MinPct &&
            c.token !== SOL_MINT && !pairReject(c.dlmm) &&
            c.createdAtMs && (nowMs - c.createdAtMs) / 3600000 >= CFG.curveMinPoolAgeHours)
          curveNear.push({ c, reason: cr });
      }
      // 🔄 Flip dinilai dari daftar pool 30m yang sama; kandidat
      // terpisah (clone) supaya field range/riwayat tidak campur curve.
      const fc = { ...c };
      const fr = flipReject(fc, nowMs, state.history?.[p.pool]);
      if (!fr) flipPre.push(fc);
      else {
        bump(rejected.flip, fr);
        if ((fc.dlmm.tf30?.feeActiveTvlPct ?? 0) >= CFG.flipFee30MinPct &&
            (fc.dlmm.liq ?? 0) >= CFG.flipMinLiq &&
            fc.token !== SOL_MINT && !pairReject(fc.dlmm) &&
            fc.createdAtMs && (nowMs - fc.createdAtMs) / 3600000 >= CFG.flipMinPoolAgeHours)
          flipNear.push({ c: fc, reason: fr });
      }
    }
    curvePre.sort((a, b) =>
      (b.dlmm.tf30.feeActiveTvlPct ?? 0) - (a.dlmm.tf30.feeActiveTvlPct ?? 0));
    const curvePreDedup = [...new Map(curvePre.map((c) => [c.token, c])).values()];
    flipPre.sort((a, b) =>
      (b.dlmm.tf30.feeActiveTvlPct ?? 0) - (a.dlmm.tf30.feeActiveTvlPct ?? 0));
    const flipPreDedup = [...new Map(flipPre.map((c) => [c.token, c])).values()];
    // 🟢 Kandidat migrasi kuat DEGEN: tahap 1 dari scan yang sama
    // (GMGN rank bila key ada, GeckoTerminal, Meteora — pool DLMM
    // BUKAN syarat) + discovery DexScreener token-boosts latest/top
    // tanpa key (token promosi/baru migrasi; boost bukan bukti sehat,
    // semua screening penuh). Stub boost belum punya data pasar,
    // langsung enrich Jupiter + DexScreener pairs.
    const migrasiScanPre = uniq.filter((c) => !migrasiPreReject(c))
      .sort((x, y) => (y.vol5m ?? 0) - (x.vol5m ?? 0));
    let migrasiBoost = [];
    if (CFG.migrasiEnabled && CFG.migrasiDiscoveryMax > 0) {
      const disc = await fetchDexBoostDiscovery();
      const known = new Set(uniq.map((c) => c.token));
      migrasiBoost = disc.candidates.filter((c) => !known.has(c.token))
        .slice(0, CFG.migrasiDiscoveryMax);
      sources.migrasiDiscovery = "dexscreener-boosts " + disc.status +
        " baru=" + migrasiBoost.length + " scanPre=" + migrasiScanPre.length;
    }
    const migrasiPre = [...migrasiScanPre, ...migrasiBoost];
    // Enrich Jupiter hanya kandidat yang lolos tahap 1: buy ratio,
    // bots, organic, bleed untuk slow rug semua tipe. Kuota per tipe
    // (total maks 40) supaya pump/new yang ramai tidak menghabiskan
    // jatah reversal/curve/flip (reversal tanpa buy ratio = ditolak,
    // curve/flip tanpa bots/buy-ratio = lolos tanpa cek itu).
    const enrichTokens = [...new Map(
      [...pumpPass.slice(0, 12), ...dumpPre.slice(0, 6), ...newPass.slice(0, 8), ...revPre.slice(0, 8),
        ...curvePreDedup.slice(0, 6), ...flipPreDedup.slice(0, 6),
        ...migrasiPre.slice(0, CFG.migrasiEnrichMax)]
        .map((c) => [c.token, c])).values()];
    let jupOk = 0;
    for (const c of enrichTokens) {
      let rateLimited = false;
      try {
        const asset = await fetchJupiterAsset(c.token);
        const j = parseJupiter(asset);
        if (j) {
          jupOk++;
          c.jupAsset = asset;
          c.jup = j; c.botsPct = j.botsPct; c.organicScore = j.organicScore;
          c.topHoldersPct = j.topHoldersPct; c.authorityActive = j.authorityActive;
          c.buyRatio5m = j.buyRatio5m;
        }
      } catch (e) { if (e?.status === 429) rateLimited = true; /* selain itu best-effort */ }
      if (c.buyRatio5m === null || c.buyRatio5m === undefined)
        c.buyRatio5m = c.buys !== null && c.sells !== null && c.buys + c.sells > 0
          ? (c.buys / (c.buys + c.sells)) * 100 : null;
      if (rateLimited) break; // 429 Jupiter: berhenti, jangan hantam sisa antrean
      await sleep(150);
    }
    sources.jupiterEnrich = jupOk + "/" + enrichTokens.length;
    // 🧾 Total fees/TVL Meteora per token hanya untuk kandidat tahap
    // 1 yang sama (hemat API); gagal/429 = kandidat itu fail-closed
    // di gate, tipe lain jalan terus. Dump tidak digate, tapi token
    // dump yang juga kandidat entry tetap butuh datanya.
    if (CFG.feesGateEnabled) {
      let ok = 0;
      for (const c of enrichTokens) {
        try {
          c.meteoraTotals = await fetchMeteoraTokenTotals(c.token, nowMs);
          ok++;
        } catch (e) {
          if (e?.status === 429) { sources.feesGate = "429 di " + ok + "/" + enrichTokens.length; break; }
        }
        await sleep(150);
      }
      if (!sources.feesGate) sources.feesGate = ok + "/" + enrichTokens.length;
    }
    // New-pool dinilai per pool; salin data enrich token ke pool-nya.
    const enrichedByToken = new Map(enrichTokens.map((c) => [c.token, c]));
    for (const c of [...newPass, ...curvePreDedup, ...flipPreDedup]) {
      const e = enrichedByToken.get(c.token);
      if (e && e !== c) for (const k of ["jup", "botsPct", "organicScore", "topHoldersPct", "authorityActive", "buyRatio5m", "meteoraTotals"])
        if (c[k] === null || c[k] === undefined) c[k] = e[k];
    }
    // 🟢 Enrich narasi/migrasi hanya kandidat migrasi tahap 1
    // (terbatas + cache DexScreener); gagal = kandidat itu ditolak
    // di penilaian narasi/migrasi, tipe lain jalan terus.
    let migrasiEnrichOk = 0;
    for (const c of migrasiPre.slice(0, CFG.migrasiEnrichMax)) {
      try { await enrichMigrasiCandidate(c, nowMs); migrasiEnrichOk++; }
      catch { /* best-effort, dinilai dari data yang ada */ }
      await sleep(150);
    }
    sources.migrasiEnrich = migrasiEnrichOk + "/" +
      Math.min(migrasiPre.length, CFG.migrasiEnrichMax);
    sources.migrasiTersaring = migrasiPre.slice(0, CFG.migrasiEnrichMax)
      .filter((c) => c.migration?.migrated === true).length +
      " token sudah migrasi dari " +
      Math.min(migrasiPre.length, CFG.migrasiEnrichMax) + " kandidat dienrich";
    // Tahap 2: slow rug untuk SEMUA tipe + reversal penuh.
    let slowrugDitolak = 0, feesGateDitolak = 0;
    const feesGateOf = (c) => {
      const r = feesGateReject(c);
      if (r) feesGateDitolak++;
      return r;
    };
    const slowrugOf = (c, poolOverride) => {
      const pool = poolOverride || c.dlmm?.pool || c.pool;
      const r = slowrugReject(c, pool ? state.history?.[pool] : null, nowMs);
      if (r) slowrugDitolak++;
      return r;
    };
    // Tahap 2 pump/new dinilai ulang penuh: data Jupiter (authority)
    // baru ada sesudah enrich.
    // 📉 Dump dinilai dulu: token dump tidak boleh alert tipe lain
    // scan yang sama (jangan entry ke token yang sedang didistribusi).
    const dumpTokens = new Set();
    for (const c of dumpPre) {
      const dr = dumpDetect(c);
      if (!dr) { bump(rejected.dump, "volume besar harga turun tapi bukan dump terkonfirmasi"); continue; }
      if (dumpTokens.has(c.token)) continue;
      dumpTokens.add(c.token);
      alerts.push({ type: "dump", c, text: dumpMessage(c, nowMs) });
    }
    // 🟢 Migrasi kuat dinilai sebelum tipe entry lain: token yang
    // lolos mendapat alert detail ini, bukan alert pump/reversal
    // yang lebih tipis di scan yang sama. Token dump ditekan.
    const migrasiTokens = new Set();
    let migrasiTerdekat = null;
    for (const c of migrasiPre.slice(0, CFG.migrasiEnrichMax)) {
      if (dumpTokens.has(c.token)) { bump(rejected.migrasi, "dump terdeteksi"); continue; }
      const mr = migrasiReject(c, state.history?.[c.dlmm?.pool] || [], nowMs,
        { externalGates: true }) || slowrugOf(c) || feesGateOf(c) ||
        (c.migrasiScore = migrasiScore(c),
         c.migrasiScore.total < CFG.migrasiScoreMin
           ? "skor total migrasi " + c.migrasiScore.total + " < " + CFG.migrasiScoreMin
           : null);
      if (mr) {
        bump(rejected.migrasi, mr);
        if (!migrasiTerdekat) migrasiTerdekat = { symbol: c.symbol,
          narasi: c.narrative?.score ?? null,
          migrasi: c.migration?.label || null,
          skor: c.migrasiScore?.total ?? null, alasan: mr };
      } else {
        migrasiTokens.add(c.token);
        alerts.push({ type: "migrasi", c, text: migrasiMessage(c, nowMs) });
      }
    }
    for (const c of pumpPass) {
      if (dumpTokens.has(c.token)) { bump(rejected.pump, "dump terdeteksi, bukan pump"); continue; }
      if (migrasiTokens.has(c.token)) { bump(rejected.pump, "sudah alert migrasi kuat"); continue; }
      const sr = pumpReject(c, true) || slowrugOf(c) || feesGateOf(c);
      if (sr) bump(rejected.pump, sr);
      else alerts.push({ type: "pump", c, text: pumpMessage(c, nowMs) });
    }
    for (const c of newPass) {
      if (dumpTokens.has(c.token)) { bump(rejected.newPool, "dump terdeteksi"); continue; }
      if (migrasiTokens.has(c.token)) { bump(rejected.newPool, "sudah alert migrasi kuat"); continue; }
      const sr = newPoolReject(c, nowMs) || slowrugOf(c, c.pool) || feesGateOf(c);
      if (sr) bump(rejected.newPool, sr);
      else alerts.push({ type: "new", c, text: newPoolMessage(c, nowMs) });
    }
    const pumpTokens = new Set(alerts.filter((a) => a.type === "pump").map((a) => a.c.token));
    let reversalTerdekat = null;
    for (const c of revPre) {
      const rr = reversalReject(c, nowMs) || slowrugOf(c) || feesGateOf(c);
      if (rr) {
        bump(rejected.reversal, rr);
        if (!reversalTerdekat)
          reversalTerdekat = { symbol: c.symbol, turunDariHighPct: +c.dropFromHighPct.toFixed(1),
            vol5m: Math.round(c.vol5m ?? 0), alasan: rr };
      } else if (!pumpTokens.has(c.token) && !migrasiTokens.has(c.token) &&
          !dumpTokens.has(c.token))
        alerts.push({ type: "reversal", c, text: reversalMessage(c, nowMs) });
    }
    if (!reversalTerdekat && revInBand.length) {
      revInBand.sort((a, b) => (b.c.vol5m ?? 0) - (a.c.vol5m ?? 0));
      const n = revInBand[0];
      reversalTerdekat = { symbol: n.c.symbol, turunDariHighPct: +n.drop.toFixed(1),
        vol5m: Math.round(n.c.vol5m ?? 0), alasan: n.reason || "lolos tahap 1" };
    }
    // 🎣 Curve tahap 2: cek penuh (Jupiter 1j/6j, bots, buy ratio) +
    // slow rug; ditekan bila token sama sudah alert tipe lain scan ini.
    const alertedTokens = new Set(alerts.map((a) => a.c.token));
    let curveTerdekat = null;
    for (const c of curvePreDedup) {
      const cr = curveReject(c, nowMs) || slowrugOf(c) || feesGateOf(c);
      if (cr) {
        bump(rejected.curve, cr);
        if (!curveTerdekat) curveTerdekat = { symbol: c.symbol,
          fee30Pct: +(c.dlmm.tf30.feeActiveTvlPct ?? 0).toFixed(4), alasan: cr };
      } else if (!alertedTokens.has(c.token))
        alerts.push({ type: "curve", c, text: curveMessage(c, nowMs) });
    }
    if (!curveTerdekat && curveNear.length) {
      curveNear.sort((a, b) =>
        (b.c.dlmm.tf30.feeActiveTvlPct ?? 0) - (a.c.dlmm.tf30.feeActiveTvlPct ?? 0));
      const n = curveNear[0];
      curveTerdekat = { symbol: n.c.symbol,
        fee30Pct: +(n.c.dlmm.tf30.feeActiveTvlPct ?? 0).toFixed(4), alasan: n.reason };
    }
    // 🔄 Flip tahap 2: cek penuh (Jupiter 1j/6j, bots, buy ratio dua
    // arah) + slow rug; ditekan bila token sama sudah alert tipe lain.
    const alertedTokens2 = new Set(alerts.map((a) => a.c.token));
    let flipTerdekat = null;
    for (const c of flipPreDedup) {
      const fr = flipReject(c, nowMs, state.history?.[c.dlmm.pool]) || slowrugOf(c) || feesGateOf(c);
      if (fr) {
        bump(rejected.flip, fr);
        if (!flipTerdekat) flipTerdekat = { symbol: c.symbol,
          fee30Pct: +(c.dlmm.tf30.feeActiveTvlPct ?? 0).toFixed(4),
          lebarRangePct: +(c.flipRangeWidthPct ?? 0).toFixed(1), alasan: fr };
      } else if (!alertedTokens2.has(c.token))
        alerts.push({ type: "flip", c, text: flipMessage(c, nowMs) });
    }
    if (!flipTerdekat && flipNear.length) {
      flipNear.sort((a, b) =>
        (b.c.dlmm.tf30.feeActiveTvlPct ?? 0) - (a.c.dlmm.tf30.feeActiveTvlPct ?? 0));
      const n = flipNear[0];
      flipTerdekat = { symbol: n.c.symbol,
        fee30Pct: +(n.c.dlmm.tf30.feeActiveTvlPct ?? 0).toFixed(4),
        lebarRangePct: +(n.c.flipRangeWidthPct ?? 0).toFixed(1), alasan: n.reason };
    }
    // Token pump tanpa pool DLMM tercatat sebagai reject, bukan diam.
    for (const c of uniq)
      if (!c.dlmm && c.vol5m !== null && c.vol5m >= CFG.pumpVol5mMin)
        bump(rejected.pump, "tidak punya pool DLMM");
    const sortKey = (a) => (a.type === "dump" ? 1e12 : a.type === "migrasi" ? 5e11 : 0) +
      (a.c.migrasiScore?.total || 0) * 1000 +
      (a.c.vol5m ?? (a.type === "curve" || a.type === "flip" ? 20_000 : 0));
    alerts.sort((a, b) => sortKey(b) - sortKey(a));

    let sent = 0, gagalKirim = 0, skippedCooldown = 0,
      sentReversal = 0, sentCurve = 0, sentFlip = 0, sentDump = 0, sentMigrasi = 0;
    for (const a of alerts) {
      if (sent >= CFG.maxPerScan) break;
      // Telegram sedang gagal (token/chat/429): jangan coba semua
      // alert satu per satu, cukup sejumlah maks per scan.
      if (gagalKirim >= Math.max(1, CFG.maxPerScan)) break;
      if (a.type === "reversal" && sentReversal >= CFG.revMaxPerScan) continue;
      if (a.type === "curve" && sentCurve >= CFG.curveMaxPerScan) continue;
      if (a.type === "flip" && sentFlip >= CFG.flipMaxPerScan) continue;
      if (a.type === "dump" && sentDump >= CFG.dumpMaxPerScan) continue;
      if (a.type === "migrasi" && sentMigrasi >= CFG.migrasiMaxPerScan) continue;
      const key = a.type + ":" + (a.type === "new" ? a.c.pool : a.c.token);
      const cooldown = a.type === "reversal" ? CFG.revCooldownMs
        : a.type === "curve" ? CFG.curveCooldownMs
        : a.type === "flip" ? CFG.flipCooldownMs
        : a.type === "dump" ? CFG.dumpCooldownMs
        : a.type === "migrasi" ? CFG.migrasiCooldownMs : CFG.cooldownMs;
      if (state.alerted[key] && nowMs - state.alerted[key] < cooldown) { skippedCooldown++; continue; }
      if (dryRun) {
        // Dry-run TIDAK menulis cooldown: alert yang sama harus tetap
        // terkirim oleh tick live berikutnya.
        console.log("--- DRY-RUN ALERT ---\n" + a.text);
      } else {
        try {
          await sendTelegram(a.text);
        } catch (e) {
          // Satu kiriman gagal tidak memblokir alert lain dan tidak
          // membuang cooldown alert yang sudah terkirim sebelumnya;
          // alert ini dicoba lagi tick berikutnya (cooldown belum
          // dicatat).
          gagalKirim++;
          console.error(JSON.stringify({
            ts: new Date().toISOString(), kirimGagal: a.type,
            error: String(e?.message || e).slice(0, 300),
          }));
          continue;
        }
        state.alerted[key] = nowMs;
        // Persist segera: crash sesudah kirim tidak mengulang alert.
        try { saveState(state); } catch { /* simpan akhir tick menyusul */ }
      }
      sent++;
      if (a.type === "reversal") sentReversal++;
      if (a.type === "curve") sentCurve++;
      if (a.type === "flip") sentFlip++;
      if (a.type === "dump") sentDump++;
      if (a.type === "migrasi") sentMigrasi++;
    }
    // Bersihkan cooldown lama.
    for (const k of Object.keys(state.alerted))
      if (nowMs - state.alerted[k] >
          Math.max(CFG.cooldownMs, CFG.revCooldownMs, CFG.curveCooldownMs, CFG.flipCooldownMs, CFG.dumpCooldownMs, CFG.migrasiCooldownMs) * 4)
        delete state.alerted[k];
    saveState(state);

    console.log(JSON.stringify({
      ts: new Date(nowMs).toISOString(), tick: state.ticks, dryRun,
      sources, kandidatUnik: uniq.length,
      lolosPump: alerts.filter((a) => a.type === "pump").length,
      lolosNewPool: alerts.filter((a) => a.type === "new").length,
      lolosReversal: alerts.filter((a) => a.type === "reversal").length,
      lolosCurve: alerts.filter((a) => a.type === "curve").length,
      lolosFlip: alerts.filter((a) => a.type === "flip").length,
      lolosDump: alerts.filter((a) => a.type === "dump").length,
      lolosMigrasi: alerts.filter((a) => a.type === "migrasi").length,
      migrasiTerdekat,
      slowrugDitolak, feesGateDitolak, reversalTerdekat, curveTerdekat, flipTerdekat,
      poolRiwayat: Object.keys(state.history || {}).length,
      terkirim: sent, gagalKirim, skipCooldown: skippedCooldown, rejected,
    }));
  } catch (e) {
    // Simpan state parsial (cooldown GMGN 429, alert yang sudah
    // terkirim, riwayat) supaya tick berikutnya tidak mengulang
    // kiriman/cooldown yang sama, lalu lempar error aslinya.
    if (state) { try { saveState(state); } catch { /* abaikan */ } }
    throw e;
  } finally {
    clearInterval(heartbeat);
    releaseLock(lockToken);
  }
}

// -------------------------------------------------------------------- loop
// Mode PM2: tick live tiap LOOP_INTERVAL_SEC (default 60) terus-menerus.
// Error satu tick dicatat, loop lanjut. SIGTERM/SIGINT: tick yang sedang
// jalan diselesaikan dulu (state/lock tetap aman), lalu keluar bersih.
async function runLoop() {
  let stopping = false;
  let wake = null;
  const onSignal = (sig) => {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ ts: new Date().toISOString(), loop: "berhenti", sinyal: sig }));
    if (wake) wake();
  };
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
  console.log(JSON.stringify({
    ts: new Date().toISOString(), loop: "mulai",
    intervalDetik: CFG.loopIntervalMs / 1000, pid: process.pid,
  }));
  while (!stopping) {
    const started = Date.now();
    try { await runTick(false); }
    catch (e) {
      console.error(JSON.stringify({
        ts: new Date().toISOString(), loop: "tick-gagal",
        error: String(e?.message || e).slice(0, 300),
      }));
    }
    if (stopping) break;
    // Tick yang lebih lama dari interval tidak langsung disusul tick
    // berikutnya tanpa jeda (menghantam API terus-menerus).
    const waitMs = Math.max(5_000, CFG.loopIntervalMs - (Date.now() - started));
    // Sela antar-tick dipakai polling tempel CA (getUpdates) supaya
    // balasan analisis tidak menunggu tick berikutnya. Polling hanya
    // di sela ini (tick tidak jalan) + pegang lock yang sama, jadi
    // state/offset tidak balapan dengan tick. Error polling dicatat,
    // tidak mematikan loop alert.
    const waitUntil = Date.now() + waitMs;
    while (!stopping && Date.now() < waitUntil) {
      if (CFG.caEnabled && TG_TOKEN && TG_CHAT) {
        const caLock = acquireLock();
        if (caLock) {
          try {
            const st = loadState();
            const r = await pollTelegramCa(st);
            if (r.analyzed)
              console.log(JSON.stringify({ ts: new Date().toISOString(),
                ca: "dianalisis", jumlah: r.analyzed }));
          } catch (e) {
            console.error(JSON.stringify({ ts: new Date().toISOString(),
              ca: "polling-gagal",
              error: String(e?.message || e).slice(0, 200) }));
          } finally { releaseLock(caLock); }
        }
      }
      const chunkMs = Math.min(CFG.caPollSec * 1000,
        Math.max(0, waitUntil - Date.now()));
      if (chunkMs <= 0) break;
      await new Promise((resolve) => {
        const timer = setTimeout(() => { wake = null; resolve(); }, chunkMs);
        wake = () => { clearTimeout(timer); wake = null; resolve(); };
      });
    }
  }
  console.log(JSON.stringify({ ts: new Date().toISOString(), loop: "selesai" }));
}

// --------------------------------------------------------------------- CLI
const cmd = process.argv[2] || "tick";
if (cmd === "--loop" || cmd === "loop") await runLoop();
else if (cmd === "tick") await runTick(false);
else if (cmd === "--dry-run" || cmd === "dry-run") await runTick(true);
else if (cmd === "analyze-ca" || cmd === "--analyze-ca") {
  const mint = extractCa(process.argv[3] || "");
  if (!mint) { console.error("Pakai: node bot.mjs analyze-ca <CA token Solana>"); process.exit(1); }
  console.log((await analyzeCa(mint)).text);
}
else if (cmd === "--test" || cmd === "test") {
  await sendTelegram("✅ Tes bot alert pump Solana — koneksi Telegram OK.");
  console.log("pesan tes terkirim");
} else if (cmd === "--get-chat-id" || cmd === "get-chat-id") {
  if (!TG_TOKEN) { console.error("TELEGRAM_BOT_TOKEN belum diisi di .env"); process.exit(1); }
  const data = await fetchJson("https://api.telegram.org/bot" + TG_TOKEN + "/getUpdates");
  const chats = new Map();
  for (const u of data.result || []) {
    const chat = u.message?.chat || u.channel_post?.chat;
    if (chat) chats.set(chat.id, (chat.title || chat.username || chat.first_name || "") + " (" + chat.type + ")");
  }
  if (!chats.size) console.log("Belum ada chat. Kirim pesan apa pun ke bot dulu, lalu ulangi.");
  for (const [id, name] of chats) console.log(id + " " + name);
} else if (cmd === "self-test") {
  let pass = 0, fail = 0;
  const eq = (name, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) pass++;
    else { fail++; console.log("GAGAL", name, "dapat", JSON.stringify(got), "mau", JSON.stringify(want)); }
  };
  eq("rank data.rank", extractGmgnRank({ data: { rank: [1] } }), [1]);
  eq("rank bersarang", extractGmgnRank({ data: { data: { rank: [2] } } }), [2]);
  eq("rank top", extractGmgnRank({ rank: [3] }), [3]);
  eq("data array", extractGmgnRank({ data: [4] }), [4]);
  eq("rank rusak", extractGmgnRank({ data: {} }), null);
  const solSide = { mint: SOL_MINT, symbol: "SOL", tags: [] };
  const tokSide = { mint: "TokenMint1111111111111111111111111111111111", symbol: "TOK", tags: [] };
  const usdcSide = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", tags: ["stable"] };
  const base = { vol5m: 150_000, liq: 50_000, tx: 100, poolType: "dlmm",
    priceChg5m: 6, buys: 70, sells: 30, buyRatio5m: 65,
    pairX: tokSide, pairY: solSide,
    activeTvl: 40_000, tf30: { volume: 8_000 }, // gate basah 20%
    dlmm: { feeActiveTvlPct: 0.01, binStep: 20, pairX: tokSide, pairY: solSide,
      activeTvl: 40_000, tf30: { volume: 8_000 } },
    createdAtMs: Date.now() - 600_000 };
  eq("pair token/SOL diterima", pairReject(base), null);
  eq("pair USDC/SOL ditolak", pairReject({ pairX: usdcSide, pairY: solSide }) !== null, true);
  eq("pair token/USDC ditolak", pairReject({ pairX: tokSide, pairY: usdcSide }) !== null, true);
  eq("pump USDC/SOL ditolak", pumpReject({ ...base, dlmm: { ...base.dlmm, pairX: usdcSide } }) !== null, true);
  eq("new token/USDC ditolak", newPoolReject({ ...base, pairY: usdcSide }, Date.now()) !== null, true);
  eq("pump tanpa DLMM", pumpReject({ ...base, dlmm: null }), "tidak punya pool DLMM");
  eq("new bukan DLMM", newPoolReject({ ...base, poolType: "damm_v2" }, Date.now()), "bukan pool DLMM");
  eq("pump lolos", pumpReject(base), null);
  eq("pump vol kurang", pumpReject({ ...base, vol5m: 24_999 }) !== null, true);
  eq("pump wash", pumpReject({ ...base, tx: 10 }) !== null, true);
  // 🚀 vs 📉: volume besar harga jatuh sell dominan = dump, bukan pump.
  const dumpBase = { ...base, priceChg5m: -18, buys: 20, sells: 80, buyRatio5m: 25,
    jup: { stats1h: { priceChange: -30, liquidityChange: -20 } } };
  eq("dump terdeteksi", dumpDetect(dumpBase) !== null, true);
  eq("dump tidak jadi pump", pumpReject(dumpBase) !== null, true);
  eq("pump sehat bukan dump", dumpDetect(base), null);
  eq("pump harga turun ditolak", pumpReject({ ...base, priceChg5m: -3 }) !== null, true);
  eq("pump sell dominan ditolak", pumpReject({ ...base, buyRatio5m: 35 }) !== null, true);
  eq("pump buy ratio hilang tahap2 ditolak",
    pumpReject({ ...base, buyRatio5m: null, buys: null, sells: null }, true) !== null, true);
  eq("dump 1j tajam 5m negatif terdeteksi", dumpDetect({ ...base, priceChg5m: -2,
    buyRatio5m: 30, jup: { stats1h: { priceChange: -25 } } }) !== null, true);
  eq("turun kecil buy kuat bukan dump", dumpDetect({ ...base, priceChg5m: -10,
    buyRatio5m: 70 }), null);
  eq("new lolos", newPoolReject(base, Date.now()), null);
  eq("new tua", newPoolReject({ ...base, createdAtMs: Date.now() - 61 * 60000 }, Date.now()) !== null, true);
  eq("new liq kurang", newPoolReject({ ...base, liq: 4_999 }, Date.now()) !== null, true);
  // ♻️ reversal: turun 40% dari high 24j, buyer kembali, fee tinggi.
  const nowT = Date.now();
  const revBase = { ...base, vol5m: 20_000, tx: 80, priceChg5m: 2, mcap: 500_000,
    holders: 2000, buyRatio5m: 62, botsPct: 10, organicScore: 70, topHoldersPct: 25,
    dlmm: { ...base.dlmm, liq: 40_000, activeTvl: 30_000, tf30: { volume: 6_000 },
      feeActiveTvlPct: 0.08, devBalancePct: 0.5,
      organicScore: 70, topHoldersPct: 25, createdAtMs: nowT - 12 * 3600000,
      tf24: { maxPrice: 10, poolPrice: 6, priceChgPct: -20, holdersChangePct: 2,
        tvlChangePct: -10, uniqueLpsChangePct: 0 } } };
  eq("reversal lolos", reversalReject({ ...revBase }, nowT), null);
  eq("reversal belum pullback", reversalReject({ ...revBase,
    dlmm: { ...revBase.dlmm, tf24: { ...revBase.dlmm.tf24, poolPrice: 9 } } }, nowT) !== null, true);
  eq("reversal terlalu dalam", reversalReject({ ...revBase,
    dlmm: { ...revBase.dlmm, tf24: { ...revBase.dlmm.tf24, poolPrice: 3 } } }, nowT) !== null, true);
  eq("reversal buyer belum kembali", reversalReject({ ...revBase, buyRatio5m: 45 }, nowT) !== null, true);
  eq("reversal masih jatuh", reversalReject({ ...revBase, priceChg5m: -12 }, nowT) !== null, true);
  eq("reversal fee rendah", reversalReject({ ...revBase,
    dlmm: { ...revBase.dlmm, feeActiveTvlPct: 0.01 } }, nowT) !== null, true);
  eq("reversal LP exodus", reversalReject({ ...revBase,
    dlmm: { ...revBase.dlmm, tf24: { ...revBase.dlmm.tf24, uniqueLpsChangePct: -40 } } }, nowT) !== null, true);
  eq("reversal pair stable ditolak", reversalReject({ ...revBase,
    dlmm: { ...revBase.dlmm, pairX: usdcSide } }, nowT) !== null, true);
  // 🎣 curve: pool matang 3 hari, sideways, fee30 tinggi, harga tengah range.
  const curveBase = { ...base, vol5m: 8_000, tx: 60, priceChg5m: 0.5, mcap: 2_000_000,
    holders: 5000, buyRatio5m: 52, botsPct: 10, organicScore: 75, topHoldersPct: 20,
    jup: { stats1h: { priceChange: 2 }, stats6h: { priceChange: -4 } },
    dlmm: { ...base.dlmm, liq: 80_000, activeTvl: 60_000, devBalancePct: 0.2,
      organicScore: 75, topHoldersPct: 20, createdAtMs: nowT - 3 * 24 * 3600000,
      tf30: { feeActiveTvlPct: 0.22, volatility: 0.8, priceChgPct: 1.5,
        volume: 40_000, volumeTvlRatioPct: 50, swapCount: 200 },
      tf24: { maxPrice: 12, minPrice: 8, poolPrice: 10, priceChgPct: 6, volatility: 1.8,
        holdersChangePct: 1, tvlChangePct: 3, uniqueLpsChangePct: 0 } } };
  eq("curve lolos", curveReject({ ...curveBase }, nowT), null);
  eq("curve tren kuat ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, tf30: { ...curveBase.dlmm.tf30, priceChgPct: 18 } } }, nowT) !== null, true);
  eq("curve tren 24j ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, tf24: { ...curveBase.dlmm.tf24, priceChgPct: 55 } } }, nowT) !== null, true);
  eq("curve fee rendah ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, tf30: { ...curveBase.dlmm.tf30, feeActiveTvlPct: 0.02 } } }, nowT) !== null, true);
  eq("curve pool muda ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, createdAtMs: nowT - 5 * 3600000 } }, nowT) !== null, true);
  eq("curve harga di tepi ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, tf24: { ...curveBase.dlmm.tf24, poolPrice: 11.8 } } }, nowT) !== null, true);
  eq("curve volatilitas liar ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, tf30: { ...curveBase.dlmm.tf30, volatility: 6 } } }, nowT) !== null, true);
  eq("curve pair stable ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, pairX: usdcSide } }, nowT) !== null, true);
  // 🔄 flip: range 24j lebar 30%, fee30 tinggi, vola 3,5, tanpa tren.
  const flipBase = { ...curveBase, buyRatio5m: 55,
    jup: { stats1h: { priceChange: 6 }, stats6h: { priceChange: -8 } },
    dlmm: { ...curveBase.dlmm, createdAtMs: nowT - 2 * 24 * 3600000,
      tf30: { feeActiveTvlPct: 0.25, volatility: 3.5, priceChgPct: 4,
        volume: 60_000, volumeTvlRatioPct: 75, swapCount: 300 },
      tf24: { maxPrice: 10.4, minPrice: 8, poolPrice: 9.2, priceChgPct: 5, volatility: 3,
        holdersChangePct: 1, tvlChangePct: 2, uniqueLpsChangePct: 0 } } };
  const histOsc = [9, 9.5, 9.1, 9.6, 9.2, 9.7, 9.3]
    .map((p, i) => [nowT - (6 - i) * 20 * 60000, 80000, p, 5000]);
  const histTrend = [8, 8.4, 8.8, 9.2, 9.6, 10, 10.4]
    .map((p, i) => [nowT - (6 - i) * 20 * 60000, 80000, p, 5000]);
  eq("flip lolos proxy range", flipReject({ ...flipBase }, nowT, []), null);
  eq("flip lolos osilasi riwayat", flipReject({ ...flipBase }, nowT, histOsc), null);
  eq("flip range sempit ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf24: { ...flipBase.dlmm.tf24, maxPrice: 8.8, poolPrice: 8.4 } } }, nowT, []) !== null, true);
  eq("flip range lebar ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf24: { ...flipBase.dlmm.tf24, maxPrice: 13, poolPrice: 10 } } }, nowT, []) !== null, true);
  eq("flip tren 30m ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf30: { ...flipBase.dlmm.tf30, priceChgPct: 25 } } }, nowT, []) !== null, true);
  eq("flip fee rendah ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf30: { ...flipBase.dlmm.tf30, feeActiveTvlPct: 0.05 } } }, nowT, []) !== null, true);
  eq("flip vola sempit ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf30: { ...flipBase.dlmm.tf30, volatility: 0.8 } } }, nowT, []) !== null, true);
  eq("flip vola liar ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf30: { ...flipBase.dlmm.tf30, volatility: 9 } } }, nowT, []) !== null, true);
  eq("flip buy ratio satu arah ditolak", flipReject({ ...flipBase, buyRatio5m: 80 }, nowT, []) !== null, true);
  eq("flip riwayat satu arah ditolak", flipReject({ ...flipBase }, nowT, histTrend) !== null, true);
  eq("flip pair stable ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, pairX: usdcSide } }, nowT, []) !== null, true);
  // Anti-slow-rug: sehat lolos, kuras bertahap ditolak.
  const healthy = { ...revBase, jup: { stats1h: { priceChange: 3, liquidityChange: 5, holderChange: 1 },
    stats6h: { priceChange: 10, liquidityChange: 8, holderChange: 3 },
    stats24h: { priceChange: -5, liquidityChange: 2, holderChange: 4 } } };
  eq("slowrug sehat lolos", slowrugReject(healthy, [], nowT), null);
  const bleeding = { ...healthy, buyRatio5m: 35, jup: {
    stats1h: { priceChange: -18, liquidityChange: -22, holderChange: -3 },
    stats6h: { priceChange: -35, liquidityChange: -30, holderChange: -9 },
    stats24h: { priceChange: -55, liquidityChange: -48, holderChange: -15 } } };
  eq("slowrug bleed ditolak", (slowrugReject(bleeding, [], nowT) || "").startsWith("slowrug:"), true);
  eq("slowrug organic rendah", (slowrugReject({ ...healthy, organicScore: 20 }, [], nowT) || "")
    .startsWith("slowrug:"), true);
  eq("slowrug bots tinggi", (slowrugReject({ ...healthy, botsPct: 60 }, [], nowT) || "")
    .startsWith("slowrug:"), true);
  const hist = [[nowT - 3600000, 100000, 10, 2000], [nowT - 2400000, 90000, 9.2, 1980],
    [nowT - 1200000, 82000, 8.4, 1950], [nowT, 74000, 7.6, 1920]];
  eq("slowrug riwayat kuras ditolak", (slowrugReject(
    { ...healthy, buyRatio5m: 38 }, hist, nowT) || "").startsWith("slowrug:"), true);
  const histOk = [[nowT - 3600000, 100000, 10, 2000], [nowT - 1800000, 105000, 10.5, 2050],
    [nowT, 110000, 11, 2100]];
  eq("slowrug riwayat sehat lolos", slowrugReject(healthy, histOk, nowT), null);
  // 💸 printing: hitungan fee/jam, label, catatan active TVL.
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const printKuat = printingScore({ dlmm: { activeTvl: 5000, solPriceUsd: 100,
    tf30: { feeActiveTvlPct: 0.3 } } }, "curve");
  eq("printing kuat label", printKuat.label, "KUAT");
  eq("printing kuat %/jam", r3(printKuat.pctPerHour), 0.588);
  eq("printing kuat fee $/jam", r3(printKuat.feeUsdPerHour), 0.588);
  eq("printing kuat porsi %", r3(printKuat.sharePct), 1.961);
  eq("printing kuat active manis", printKuat.activeNote.includes("manis"), true);
  const printSedang = printingScore({ dlmm: { activeTvl: 10000, solPriceUsd: 100,
    feeActiveTvlPct: 0.025 } }, "pump");
  eq("printing pump 5m ke jam label", printSedang.label, "SEDANG");
  eq("printing pump %/jam", r3(printSedang.pctPerHour), 0.297);
  const printTipis = printingScore({ dlmm: { activeTvl: 50000, solPriceUsd: 100,
    feeActiveTvlPct: 0.001 } }, "reversal");
  eq("printing tipis label", printTipis.label, "TIPIS");
  const printRemah = printingScore({ dlmm: { activeTvl: 150000, solPriceUsd: 100,
    tf30: { feeActiveTvlPct: 0.2 } } }, "flip");
  eq("printing active besar remah", printRemah.activeNote.includes("remah"), true);
  const printKecil = printingScore({ activeTvl: 2000, solPriceUsd: 100,
    feeActiveTvlPct: 0.05 }, "new");
  eq("printing new pool sendiri + risiko", printKecil.activeNote.includes("risiko rug"), true);
  eq("printing tanpa data null", printingScore({ dlmm: { activeTvl: 5000 } }, "pump"), null);
  const printLine = printingLine({ dlmm: { activeTvl: 5000, solPriceUsd: 100,
    tf30: { feeActiveTvlPct: 0.3 } } }, "curve");
  eq("printing baris pesan", printLine.startsWith("💸 Printing KUAT") &&
    printLine.includes("sebelum IL") && printLine.includes("data Meteora"), true);
  // 📐 range fleksibel sama dengan bot paper.
  const flexCand = (vola, binStep) => ({ dlmm: { binStep,
    tf30: { volatility: vola } } });
  eq("flex vola rendah sempit",
    flexRange("pump", flexCand(1, 20)).widthPct <
    flexRange("pump", flexCand(5, 20)).widthPct, true);
  const flexHigh = flexRange("pump", flexCand(20, 10));
  eq("flex vola tinggi plafon bin", flexHigh.cappedByBins &&
    flexHigh.bins <= 69, true);
  eq("flex bin_step besar bin sedikit",
    flexRange("pump", flexCand(5, 100)).bins <
    flexRange("pump", flexCand(5, 20)).bins, true);
  eq("flex baris pesan", flexRangeLine("curve", flexCand(1, 20))
    .startsWith("📐 Range fleksibel"), true);
  // Audit 20 Des 2026: normalisasi pool token_x=SOL, fail-closed
  // data hilang, authority Jupiter, redaksi token di log.
  const swappedPool = meteoraPool({
    pool_address: "Pool111111111111111111111111111111111111111", pool_type: "dlmm",
    name: "SOL-HYPE", volume: 50000, pool_price_change_pct: -10, swap_count: 100,
    tvl: 80000, active_tvl: 60000, fee_active_tvl_ratio: 0.05,
    dlmm_params: { bin_step: 10 }, base_token_holders: 3820662,
    base_token_holders_change_pct: 0, pool_price: 0.9, max_price: 1.0, min_price: 0.8,
    volatility: 2, pool_created_at: nowT - 86400000, is_blacklisted: false,
    token_x: { address: SOL_MINT, symbol: "SOL", price: 60, holders: 3820662,
      market_cap: 3e10, top_holders_pct: 10, dev_balance_pct: 0, organic_score: 100,
      has_mint_authority: false, has_freeze_authority: false, tags: [] },
    token_y: { address: "HypeMint11111111111111111111111111111111111", symbol: "HYPE",
      price: 66.7, holders: 88055, market_cap: 4.4e7, top_holders_pct: 22,
      dev_balance_pct: 0.1, organic_score: 92,
      has_mint_authority: false, has_freeze_authority: false, tags: [] },
  });
  eq("pool swapped token jadi token_y", swappedPool.symbol, "HYPE");
  eq("pool swapped holders token_y", swappedPool.holders, 88055);
  eq("pool swapped harga dibalik", Math.round(swappedPool.poolPrice * 1000), 1111);
  eq("pool swapped max dari min dibalik", Math.round(swappedPool.maxPrice * 1000), 1250);
  eq("pool swapped min dari max dibalik", swappedPool.minPrice, 1);
  eq("pool swapped priceChg tanda dibalik", swappedPool.priceChg5m > 11, true);
  eq("pool swapped holdersChange tidak dipakai", swappedPool.holdersChangePct, null);
  eq("pool swapped pair tetap lolos", pairReject(swappedPool), null);
  eq("pump token SOL ditolak", pumpReject({ ...base, token: SOL_MINT }) !== null, true);
  eq("new token SOL ditolak", newPoolReject({ ...base, token: SOL_MINT }, nowT) !== null, true);
  eq("pump liq DLMM remah ditolak walau liq total besar",
    pumpReject({ ...base, liq: 900_000, dlmm: { ...base.dlmm, liq: 5_000 } }) !== null, true);
  eq("pump tx hilang ditolak", pumpReject({ ...base, tx: null }) !== null, true);
  eq("new tx hilang ditolak", newPoolReject({ ...base, tx: null }, nowT) !== null, true);
  eq("pump authority Jupiter ditolak",
    pumpReject({ ...base, authorityActive: true }) !== null, true);
  eq("new authority Jupiter ditolak",
    newPoolReject({ ...base, authorityActive: true }, nowT) !== null, true);
  eq("reversal umur pool hilang ditolak", reversalReject({ ...revBase,
    dlmm: { ...revBase.dlmm, createdAtMs: null } }, nowT) !== null, true);
  eq("redactUrl token telegram",
    redactUrl("https://api.telegram.org/bot123456:RAHASIA/getUpdates?offset=1"),
    "https://api.telegram.org/bot***/getUpdates");
  eq("self-test pakai default CFG", CFG.pumpVol5mMin, 25_000);
  // 💧 gate volume basah: volume 30m >= 10% active TVL, lima tipe.
  eq("wet default 10%", CFG.wetVolTvl30MinPct, 10);
  eq("wet rasio hitung", wetRatioPct({ activeTvl: 40_000, tf30: { volume: 8_000 } }), 20);
  eq("wet rasio data hilang null", wetRatioPct({ activeTvl: 40_000 }), null);
  eq("wet lolos persis 10%", wetReject({ activeTvl: 40_000, tf30: { volume: 4_000 } }), null);
  eq("wet kering ditolak",
    (wetReject({ activeTvl: 40_000, tf30: { volume: 3_999 } }) || "").includes("gate basah"), true);
  eq("wet data hilang ditolak",
    (wetReject({ activeTvl: 40_000 }) || "").includes("tidak tersedia"), true);
  const dryDlmm = (d) => ({ ...d, tf30: { ...(d.tf30 || {}), volume: 100 } });
  eq("wet pump kering ditolak",
    pumpReject({ ...base, dlmm: dryDlmm(base.dlmm) }) !== null, true);
  eq("wet pump tanpa data 30m ditolak",
    pumpReject({ ...base, dlmm: { ...base.dlmm, tf30: null } }) !== null, true);
  eq("wet new kering ditolak",
    newPoolReject({ ...base, tf30: { volume: 100 } }, nowT) !== null, true);
  eq("wet new tanpa data 30m ditolak",
    newPoolReject({ ...base, tf30: null }, nowT) !== null, true);
  eq("wet reversal kering ditolak",
    reversalReject({ ...revBase, dlmm: dryDlmm(revBase.dlmm) }, nowT) !== null, true);
  eq("wet curve kering ditolak", curveReject({ ...curveBase,
    dlmm: { ...curveBase.dlmm, tf30: { ...curveBase.dlmm.tf30, volume: 100 } } }, nowT) !== null, true);
  eq("wet flip kering ditolak", flipReject({ ...flipBase,
    dlmm: { ...flipBase.dlmm, tf30: { ...flipBase.dlmm.tf30, volume: 100 } } }, nowT, []) !== null, true);
  // 🆕 fetch 30m per alamat: batch terbatas, cache, fail-closed.
  eq("new skipWet lolos tanpa tf30",
    newPoolReject({ ...base, tf30: null }, nowT, true), null);
  const fakeAddr = (i) => "1".repeat(31) + String(i + 2);
  const fakePoolRaw = (addr, vol) => ({
    pool_address: addr, pool_type: "dlmm", name: "FAKE-SOL",
    token_x: { address: fakeAddr(50), symbol: "FAKE", tags: [] },
    token_y: { address: SOL_MINT, symbol: "SOL", tags: [], price: 60 },
    volume: vol, tvl: 20000, active_tvl: 10000, fee_active_tvl_ratio: 0.2,
    swap_count: 40, pool_created_at: nowT - 600000,
    dlmm_params: { bin_step: 80 },
  });
  let fakeCalls = 0, fakeUrl = "";
  const fakeFetcher = async (url) => {
    fakeCalls++; fakeUrl = url;
    return { data: [fakePoolRaw(fakeAddr(0), 5000)] };
  };
  const candA = { pool: fakeAddr(0), tf30: null, activeTvl: 10000, liq: 20000 };
  const candB = { pool: fakeAddr(1), tf30: null, activeTvl: 10000, liq: 20000 };
  const rFetch = await fetchNewPoolTf30([candA, candB], nowT, 1, 5, fakeFetcher);
  eq("new tf30 fetch batch kena batas", rFetch.diminta, 1);
  eq("new tf30 volume per alamat", candA.tf30?.volume, 5000);
  eq("new tf30 sumber per-alamat", candA.tf30?.source, "per-alamat");
  eq("new tf30 di luar batas tetap kosong", candB.tf30, null);
  eq("new tf30 url timeframe 30m", fakeUrl.includes("timeframe=30m"), true);
  const candA2 = { pool: fakeAddr(0), tf30: null, activeTvl: null, liq: 20000 };
  const rCache = await fetchNewPoolTf30([candA2], nowT + 60000, 8, 5, fakeFetcher);
  eq("new tf30 cache hit tanpa fetch", rCache.cacheHits, 1);
  eq("new tf30 cache tidak panggil API", fakeCalls, 1);
  eq("new tf30 cache volume", candA2.tf30?.volume, 5000);
  const candC = { pool: fakeAddr(2), tf30: null, activeTvl: 10000, liq: 20000 };
  const rErr = await fetchNewPoolTf30([candC], nowT, 8, 5,
    async () => { const e = new Error("HTTP 429"); e.status = 429; throw e; });
  eq("new tf30 429 fail-closed", candC.tf30, null);
  eq("new tf30 429 status gagal", rErr.status.startsWith("gagal:"), true);
  const candBad = { pool: "bukan-alamat!!", tf30: null, activeTvl: 1, liq: 1 };
  const rBad = await fetchNewPoolTf30([candBad], nowT, 8, 5, fakeFetcher);
  eq("new tf30 alamat liar tidak difetch", rBad.status, "tidak-perlu");
  // 🧾 Gate fees/TVL contoh persis Mulyo (harga SOL $100 biar bersih).
  const fg = (mcap, feesUsd, tvlUsd, extra = {}) => feesGateEval({
    mcap, dlmm: { solPriceUsd: 100 },
    meteoraTotals: { feesUsd, tvlUsd, pools: 2, truncated: false, ...extra } });
  eq("gate fees mcap 100k fees 10 SOL lolos", fg(100_000, 1000, 9_900).reason, null);
  eq("gate fees mcap 100k fees 9,9 SOL gagal",
    (fg(100_000, 990, 9_900).reason || "").includes("gate fees"), true);
  eq("gate fees mcap 1jt fees 100 SOL lolos", fg(1_000_000, 10_000, 99_000).reason, null);
  eq("gate fees mcap 1jt fees 99 SOL gagal",
    (fg(1_000_000, 9_900, 99_000).reason || "").includes("gate fees"), true);
  eq("gate TVL mcap 100k total 9,9k lolos", fg(100_000, 1000, 9_900).reason, null);
  eq("gate TVL mcap 100k total 10k gagal (harus di bawah)",
    (fg(100_000, 1000, 10_000).reason || "").includes("gate TVL"), true);
  eq("gate TVL mcap 1jt total 100k gagal",
    (fg(1_000_000, 10_000, 100_000).reason || "").includes("gate TVL"), true);
  eq("gate fees data hilang ditolak",
    (feesGateEval({ mcap: 100_000, dlmm: { solPriceUsd: 100 } }).reason || "")
      .includes("tidak tersedia"), true);
  eq("gate fees mcap hilang ditolak",
    (feesGateEval({ dlmm: { solPriceUsd: 100 },
      meteoraTotals: { feesUsd: 1000, tvlUsd: 1, pools: 1 } }).reason || "")
      .includes("mcap"), true);
  // Gabungan multi-pool dijumlah (DLMM + DAMM v2), pool token lain
  // dan blacklist tidak ikut.
  const fgTok = fakeAddr(60);
  const fgPool = (tvl, fees, tok = fgTok, black = false) => ({
    tvl, cumulative_metrics: { fees }, is_blacklisted: black,
    token_x: { address: tok }, token_y: { address: SOL_MINT } });
  const fgFetcher = async (url) => url.includes("damm-v2")
    ? { total: 1, data: [fgPool(3_000, 400)] }
    : { total: 3, data: [fgPool(4_000, 400), fgPool(2_900, 200),
        fgPool(999_999, 999_999, fakeAddr(61)), fgPool(999_999, 999_999, fgTok, true)] };
  const fgTotals = await fetchMeteoraTokenTotals(fgTok, nowT, fgFetcher);
  eq("gate totals TVL gabungan multi-pool", fgTotals.tvlUsd, 9_900);
  eq("gate totals fees gabungan multi-pool", fgTotals.feesUsd, 1000);
  eq("gate totals jumlah pool", fgTotals.pools, 3);
  eq("gate totals gabungan lolos contoh Mulyo",
    feesGateEval({ mcap: 100_000, dlmm: { solPriceUsd: 100 },
      meteoraTotals: fgTotals }).reason, null);
  const fgCand = { mcap: 100_000, dlmm: { solPriceUsd: 100 }, meteoraTotals: fgTotals };
  feesGateEval(fgCand);
  eq("gate baris pesan tampil", feesGateLine(fgCand).includes("lolos gate fees/TVL"), true);

  // 🔎 tempel CA: ekstraksi, chat asing, narasi, migrasi, polling.
  const caMint = "FeMbDoX7R1Psc4GEcvJdsbNbZA3bfztcyDCatJVJpump";
  eq("ca valid dikenali", extractCa("cek ini " + caMint + " dong"), caMint);
  eq("ca dari link dikenali",
    extractCa("https://dexscreener.com/solana/" + caMint), caMint);
  eq("bukan ca diabaikan", extractCa("halo bot, apa kabar?"), null);
  eq("ca terlalu pendek diabaikan", extractCa("abc123"), null);
  eq("update chat sendiri dianalisis",
    telegramUpdateAction({ update_id: 1, message: { chat: { id: 999 },
      text: caMint } }, "999").action, "analyze");
  eq("update chat asing ditolak",
    telegramUpdateAction({ update_id: 2, message: { chat: { id: 111 },
      text: caMint } }, "999").reason, "chat asing");
  eq("update bukan ca diabaikan",
    telegramUpdateAction({ update_id: 3, message: { chat: { id: 999 },
      text: "halo" } }, "999").reason, "bukan CA");
  const narAi = narrativeScore({ name: "Agent Swarm AI", symbol: "SWARM",
    website: "https://x.example", twitter: "https://x.com/x", verified: true,
    holders: 20000, mcap: 1_000_000, vol24h: 800_000, organicScore: 85,
    holderChange24h: 5, organicVolShare24h: 45, priceChange24h: 20,
    buyRatio5m: 62 });
  eq("narasi ai kategori", narAi.category, "AI/agent");
  eq("narasi ai kuat", narAi.label, "KUAT");
  const narLemah = narrativeScore({ name: "Token Biasa", symbol: "BIASA",
    holders: 40, mcap: 20_000, vol24h: 100, organicScore: 10,
    holderChange24h: -20, organicVolShare24h: 2, priceChange24h: -60,
    buyRatio5m: 20 });
  eq("narasi tanpa kata kunci lemah", narLemah.label, "LEMAH");
  eq("narasi tanpa kategori tidak terbaca", narLemah.category, "tidak terbaca");
  const narDog = narrativeScore({ name: "Doge Puppy", symbol: "PUP",
    holders: 5000, mcap: 500_000, vol24h: 100_000, organicScore: 60,
    holderChange24h: 1, organicVolShare24h: 30 });
  eq("narasi anjing kategori", narDog.category, "anjing");
  const migGrad = migrationStatus(
    { launchpad: "pump.fun", graduatedPool: "PoolGrad111", bondingCurve: 100 },
    [{ dexId: "pumpswap", pairAddress: "PoolGrad111" },
     { dexId: "meteora", pairAddress: "PoolDlmm111" }]);
  eq("migrasi graduated pumpswap", migGrad.migrated, true);
  eq("migrasi graduated label", migGrad.label.includes("PumpSwap") ||
    migGrad.label.includes("pumpswap"), true);
  const migCurve = migrationStatus(
    { launchpad: "pump.fun", bondingCurve: 42.5 },
    [{ dexId: "pumpfun", pairAddress: "Curve111" }]);
  eq("migrasi masih bonding curve", migCurve.migrated, false);
  eq("migrasi bonding label", migCurve.label.includes("bonding curve"), true);
  const migDex = migrationStatus({}, [{ dexId: "raydium", pairAddress: "R1" }]);
  eq("migrasi dex tanpa pumpfun", migDex.migrated, null);
  eq("migrasi tanpa pool", migrationStatus({}, []).migrated, false);
  // Polling: offset maju, chat asing/bukan CA diabaikan, balasan ke
  // chat yang sama, error analisis tidak menghentikan polling.
  const pollState = { tgUpdateOffset: 10 };
  const sentCa = [];
  let pollUrl = "";
  const pollRes = await pollTelegramCa(pollState, {
    chatId: "999",
    fetcher: async (url) => { pollUrl = url; return { result: [
      { update_id: 10, message: { chat: { id: 111 }, text: caMint } },
      { update_id: 11, message: { chat: { id: 999 }, text: "halo" } },
      { update_id: 12, message: { chat: { id: 999 }, text: caMint } },
    ] }; },
    analyzer: async (mint) => ({ text: "analisis " + mint }),
    sender: async (text, chatId) => { sentCa.push([text, chatId]); },
    save: () => {},
  });
  eq("polling offset di url", pollUrl.includes("offset=10"), true);
  eq("polling offset maju", pollState.tgUpdateOffset, 13);
  eq("polling satu dianalisis", pollRes.analyzed, 1);
  eq("polling balasan chat sama", sentCa, [["analisis " + caMint, 999]]);
  const pollState2 = { tgUpdateOffset: null };
  const sentErr = [];
  const pollErr = await pollTelegramCa(pollState2, {
    chatId: "999",
    fetcher: async () => ({ result: [
      { update_id: 20, message: { chat: { id: 999 }, text: caMint } }] }),
    analyzer: async () => { throw new Error("API meledak"); },
    sender: async (text) => { sentErr.push(text); },
    save: () => {},
  });
  eq("polling error analisis tetap jalan", pollErr.analyzed, 1);
  eq("polling error dibalas", sentErr[0].includes("gagal"), true);
  eq("polling error offset tetap maju", pollState2.tgUpdateOffset, 21);

  // 🟢 migrasi kuat: migrated + narasi kuat + semua filter + skor.
  const migBase = { ...revBase, token: fakeAddr(70), symbol: "SWARM",
    name: "Agent Swarm AI", vol5m: 80_000, vol1h: 300_000, tx: 120, buys: 80, sells: 40,
    liq: 80_000, dexLiqBest: 80_000, dexLiqTotal: 95_000, priceUsd: 0.001,
    solPriceUsd: 100, uniqueTraders: 60, sniperCount: null, sniperPct: null,
    priceChg5m: 4, buyRatio5m: 66, mcap: 1_000_000, holders: 20000,
    botsPct: 8, organicScore: 85, topHoldersPct: 18,
    narrative: narrativeScore({ name: "Agent Swarm AI", symbol: "SWARM",
      website: "https://x.example", twitter: "https://x.com/x", verified: true,
      holders: 20000, mcap: 1_000_000, vol24h: 800_000, organicScore: 85,
      holderChange24h: 5, organicVolShare24h: 45, priceChange24h: 20,
      buyRatio5m: 66 }),
    migration: migrationStatus(
      { launchpad: "pump.fun", graduatedPool: "PoolGrad111", bondingCurve: 100 },
      [{ dexId: "pumpswap", pairAddress: "PoolGrad111" }]),
    migrasiDetail: { vol24h: 800_000, holderChange24h: 5,
      organicVolShare24h: 45, devPct: 0.5, price1h: 8, price24h: 20,
      liqChange1h: 4, liqChange24h: 8,
      dexes: ["pumpswap", "meteora"] },
    jup: { stats1h: { priceChange: 8, liquidityChange: 4, holderChange: 1 },
      stats6h: { priceChange: 12, liquidityChange: 6, holderChange: 3 },
      stats24h: { priceChange: 20, liquidityChange: 8, holderChange: 5 } },
    meteoraTotals: { feesUsd: 20_000, tvlUsd: 40_000, pools: 3, truncated: false },
    dlmm: { ...revBase.dlmm, pool: fakeAddr(71), liq: 60_000, activeTvl: 50_000,
      solPriceUsd: 100, feeActiveTvlPct: 0.05, binStep: 20,
      tf30: { volume: 25_000, volatility: 3 } } };
  eq("migrasi narasi kuat", migBase.narrative.score >= 70, true);
  eq("migrasi lolos", migrasiReject({ ...migBase }, [], nowT), null);
  eq("migrasi lolos tanpa DLMM", migrasiReject(
    { ...migBase, dlmm: null, pool: null }, [], nowT), null);
  eq("migrasi liq tipis ditolak", (migrasiReject({ ...migBase,
    liq: 5_000, dexLiqBest: 5_000 }, [], nowT) || "").includes("likuiditas"), true);
  eq("migrasi liq rasio tipis ditolak", (migrasiReject({ ...migBase,
    mcap: 4_000_000, meteoraTotals: { feesUsd: 200_000, tvlUsd: 40_000, pools: 3, truncated: false } },
    [], nowT) || "").includes("% mcap"), true);
  eq("migrasi liq menyusut ditolak", (migrasiReject({ ...migBase,
    migrasiDetail: { ...migBase.migrasiDetail, liqChange1h: -30 } }, [], nowT) || "")
    .includes("menyusut"), true);
  eq("migrasi wash organik ditolak", (migrasiReject({ ...migBase,
    migrasiDetail: { ...migBase.migrasiDetail, organicVolShare24h: 3 } }, [], nowT) || "")
    .includes("anti-wash"), true);
  eq("migrasi wash avg tx ditolak", (migrasiReject({ ...migBase,
    vol5m: 400_000, tx: 40, buys: 26, sells: 14 }, [], nowT) || "")
    .includes("wash"), true);
  eq("migrasi bots tinggi ditolak", (migrasiReject({ ...migBase,
    botsPct: 60 }, [], nowT) || "").includes("bots"), true);
  eq("migrasi top holder ditolak", (migrasiReject({ ...migBase,
    topHoldersPct: 55 }, [], nowT) || "").includes("top holder"), true);
  eq("migrasi dev tinggi ditolak", (migrasiReject({ ...migBase,
    devBalancePct: 9, migrasiDetail: { ...migBase.migrasiDetail, devPct: 9 } },
    [], nowT) || "").includes("dev"), true);
  eq("migrasi holders sedikit ditolak", (migrasiReject({ ...migBase,
    holders: 120 }, [], nowT) || "").includes("holders"), true);
  eq("migrasi holder menyusut ditolak", (migrasiReject({ ...migBase,
    migrasiDetail: { ...migBase.migrasiDetail, holderChange24h: -20 } }, [], nowT) || "")
    .includes("holders 24j"), true);
  eq("migrasi sniper ditolak", (migrasiReject({ ...migBase,
    sniperCount: 90 }, [], nowT) || "").includes("sniper"), true);
  eq("migrasi buy artifisial ditolak", (migrasiReject({ ...migBase,
    buyRatio5m: 95 }, [], nowT) || "").includes("anti-wash"), true);
  const migScore = migrasiScore({ ...migBase, feesGate: null });
  eq("migrasi skor total 0-100", migScore.total >= 70 && migScore.total <= 100, true);
  eq("migrasi skor komponen 7", migScore.components.length, 7);
  eq("migrasi skor komponen maks 100",
    migScore.components.reduce((s, x) => s + x.max, 0), 100);
  eq("migrasi belum migrasi ditolak", (migrasiReject({ ...migBase,
    migration: migrationStatus({ launchpad: "pump.fun", bondingCurve: 42 },
      [{ dexId: "pumpfun", pairAddress: "Curve111" }]) }, [], nowT) || "")
    .includes("belum migrasi"), true);
  eq("migrasi narasi lemah ditolak", (migrasiReject({ ...migBase,
    narrative: narrativeScore({ name: "Token Biasa", symbol: "BIASA",
      holders: 40, mcap: 20_000, vol24h: 100, organicScore: 10 }) }, [], nowT) || "")
    .includes("narasi"), true);
  eq("migrasi dump ditekan", migrasiReject({ ...migBase, priceChg5m: -18,
    buyRatio5m: 25, jup: { stats1h: { priceChange: -30 } } }, [], nowT) !== null, true);
  eq("migrasi buy ratio lemah ditolak",
    migrasiReject({ ...migBase, buyRatio5m: 45 }, [], nowT) !== null, true);
  const migMsg = migrasiMessage({ ...migBase }, nowT);
  eq("migrasi pesan judul skor", migMsg.split("\n")[0].startsWith("🟢 MIGRASI KUAT DEGEN — SKOR "), true);
  eq("migrasi pesan detail lengkap", ["Rincian skor:", "Narasi:", "kata kunci:",
    "Migrasi:", "MCap", "Harga 5m", "Volume 5m", "Top holder", "Fees Meteora total",
    "Slowrug: lolos", "Likuiditas DEX terbaik", "% mcap", "Anti-wash:",
    "volume organik", "sniper tidak terukur", "Saran degen spot",
    "entry bertahap", "TP saran", "bisa nol",
    "Kesimpulan:", "CA: "].every((x) => migMsg.includes(x)), true);
  eq("migrasi pesan tanpa DLMM", ["Printing", "Range fleksibel",
    "Pool DLMM terbaik"].every((x) => !migMsg.includes(x)), true);
  console.log("self-test: " + pass + " lolos, " + fail + " gagal");
  if (fail) process.exit(1);
} else {
  console.error("Pakai: node bot.mjs --loop | tick | --dry-run | --test | --get-chat-id | analyze-ca <CA> | self-test");
  process.exit(1);
}
