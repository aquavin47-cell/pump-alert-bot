#!/usr/bin/env node
// 🌿 Bot alert TRENCHES + 🆕 NEW POOL DLMM/DLMM Pro Solana -> Telegram.
//
// Kriteria Mulyo (21 Des 2026): token trenches, terutama Meteora
// DBC dan pool baru, pair token/SOL saja. Dinilai "relatif sehat"
// (risiko rug lebih rendah dari kebanyakan token baru), BUKAN aman
// 100%. Kesimpulan alert: Relatif Sehat / Perlu Hati-hati dengan
// skor 0-100. Red Flag Tinggi tidak dikirim, hanya dicatat di log.
//
// Discovery (terprobe live 20 Des 2026 ~00:57 WIB, tanpa key):
// - Meteora Pool Discovery category trending+new, pool_type
//   damm_v2 dan dlmm (pool_type=dbc kosong di API ini; token DBC
//   yang graduated muncul sebagai pool damm_v2).
// - GeckoTerminal new_pools + trending_pools Solana (dex
//   meteora-dbc terlihat di new_pools).
// - DexScreener token-boosts latest/top + token-profiles latest
//   (daftar token saja, metrik diambil saat enrich).
// Enrich kandidat tahap awal (dibatasi ENRICH_MAX):
// - DexScreener token-pairs: pair SOL terbaik (likuiditas,
//   volume 5m/1j, tx 5m, umur pair, mcap, harga 5m/1j).
// - Jupiter datapi assets: launchpad (met-dbc/pump.fun),
//   bondingCurve % (progress DBC), audit authority/top holders/
//   dev/bots/bundler/sniper/insider, organic score, holders.
// - RugCheck summary: skor + risiko; level danger ditolak,
//   warn jadi hati-hati, gagal fetch dinyatakan tidak terukur.
// - Cluster proxy data gratis (bundler/insider/sniper/konsentrasi/
//   bots/wash) di pesan alert + cek CA; BUKAN peta cluster
//   BubbleMaps. Cek CA juga mengambil RugCheck report penuh
//   (top-10 + insider di top holders), alert scan summary saja.
// - GMGN rank hanya bila GMGN_API_KEY ada (sniper/bundler);
//   tanpa key dan tanpa field Jupiter, sniper dinyatakan tidak
//   terukur, tidak dikarang.
//
// Telegram: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID dari .env (nama
// sama dengan bot alert lama). State state-trenches.json. Mode:
//   node bot.mjs --loop     scan tiap LOOP_INTERVAL_SEC (PM2) +
//                           polling Telegram untuk fitur cek CA
//   node bot.mjs            sekali jalan, kirim bila ada yang lolos
//   node bot.mjs --dry-run  sekali jalan tanpa kirim, tanpa tulis state
//   node bot.mjs --check-ca <CA>  analisis satu CA, cetak, tanpa kirim
//   node bot.mjs --wet-digest     digest pool basah sekarang, cetak
//   node bot.mjs self-test  uji logika, tanpa jaringan
//
// Fitur cek CA: pemilik (chat id = TELEGRAM_CHAT_ID) mengirim CA
// token Solana ke bot, bot membalas analisis kriteria trenches +
// RugCheck + pool DLMM/DLMM Pro token itu. Hasil selalu dibalas,
// termasuk Red Flag Tinggi, dengan alasan tolak disebut jelas.
// Chat lain diabaikan diam-diam.
//
// Digest 💧 POOL BASAH (21 Des 2026): tiap WET_DIGEST_INTERVAL_MIN
// menit (default 30) kirim daftar 5 pool DLMM/DLMM Pro pair SOL
// terbasah dengan skor. Info saja, bukan saran masuk. Jadwal
// disimpan di state (wetDigestLastSentAt) agar restart tidak spam:
// kirim pertama 30 menit setelah bot start pertama kali, sesudah
// restart kirim pada tick pertama bila sudah lewat interval dari
// kiriman terakhir (sekali, bukan mengejar ketinggalan).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(DIR, "state-trenches.json");
const LOCK_PATH = path.join(DIR, "trenches.lock");

function loadEnv() {
  const out = {};
  try {
    for (const rawLine of fs.readFileSync(path.join(DIR, ".env"), "utf8").split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let v = m[2];
      const q = v.match(/^(["'])(.*)\1$/);
      if (q) v = q[2];
      else v = v.replace(/\s+#.*$/, "");
      out[m[1]] = v;
    }
  } catch { /* .env opsional */ }
  return { ...out, ...process.env };
}
// Self-test deterministik terhadap default kode, bukan .env VPS.
const env = process.argv[2] === "self-test" ? {} : loadEnv();
const numEnv = (name, def, min = 0) => {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(min, v) : def;
};
const TG_TOKEN = env.TELEGRAM_BOT_TOKEN || "";
const TG_CHAT = env.TELEGRAM_CHAT_ID || "";
const GMGN_API_KEY = env.GMGN_API_KEY || "";

// Kriteria Mulyo, semua bisa diubah via .env.
const CFG = {
  loopIntervalMs: numEnv("LOOP_INTERVAL_SEC", 60, 15) * 1000,
  cooldownMs: numEnv("ALERT_COOLDOWN_MIN", 60) * 60_000,
  maxPerScan: Math.floor(numEnv("ALERT_MAX_PER_SCAN", 3)),
  enrichMax: Math.floor(numEnv("ENRICH_MAX", 12)),
  liqMinUsd: numEnv("LIQ_MIN_USD", 10_000),
  liqStrongUsd: numEnv("LIQ_STRONG_USD", 20_000),
  mcapMinUsd: numEnv("MCAP_MIN_USD", 20_000),
  mcapMaxUsd: numEnv("MCAP_MAX_USD", 500_000),
  vol5mMinUsd: numEnv("VOL5M_MIN_USD", 2_000),
  vol1hMinUsd: numEnv("VOL1H_MIN_USD", 10_000),
  tx5mMin: numEnv("TX5M_MIN", 30),
  ageMinMin: numEnv("AGE_MIN_MINUTES", 10),
  ageMaxHours: numEnv("AGE_MAX_HOURS", 48),
  dbcProgressMinPct: numEnv("DBC_PROGRESS_MIN_PCT", 20),
  dbcProgressMaxPct: numEnv("DBC_PROGRESS_MAX_PCT", 80),
  topHoldersMaxPct: numEnv("TOP_HOLDERS_MAX_PCT", 50),
  topHoldersStrongPct: numEnv("TOP_HOLDERS_STRONG_PCT", 40),
  volLiqRatioMax: numEnv("VOL1H_LIQ_RATIO_MAX", 10),
  volLiqRatioCaution: numEnv("VOL1H_LIQ_RATIO_CAUTION", 5),
  bundlerHoldMaxPct: numEnv("BUNDLER_HOLD_MAX_PCT", 20),
  sniperMaxPct: numEnv("SNIPER_MAX_PCT", 10),
  insiderMaxPct: numEnv("INSIDER_MAX_PCT", 20),
  botsMaxPct: numEnv("BOTS_MAX_PCT", 35),
  botsCautionPct: numEnv("BOTS_CAUTION_PCT", 25),
  devMaxPct: numEnv("DEV_MAX_PCT", 10),
  devCautionPct: numEnv("DEV_CAUTION_PCT", 5),
  organicMin: numEnv("ORGANIC_MIN", 30),
  organicCaution: numEnv("ORGANIC_CAUTION", 50),
  pumpDump1hMinPct: numEnv("PUMP_DUMP_1H_MIN_PCT", 100),
  pumpDump5mMaxPct: numEnv("PUMP_DUMP_5M_MAX_PCT", -1000) === -1000
    ? -15 : numEnv("PUMP_DUMP_5M_MAX_PCT", -15, -1000),
  dump5mMaxPct: numEnv("DUMP_5M_MAX_PCT", -1000) === -1000
    ? -25 : numEnv("DUMP_5M_MAX_PCT", -25, -1000),
  vertical5mCautionPct: numEnv("VERTICAL_5M_CAUTION_PCT", 50),
  scoreMin: numEnv("SCORE_MIN", 55),
  scoreHealthyMin: numEnv("SCORE_HEALTHY_MIN", 70),
  // 🆕 NEW POOL DLMM (tipe kedua, 21 Des 2026)
  newPoolAgeMaxMin: numEnv("NEWPOOL_AGE_MAX_MINUTES", 60),
  newPoolLiqMinUsd: numEnv("NEWPOOL_LIQ_MIN_USD", 1_500),
  newPoolTx5mMin: numEnv("NEWPOOL_TX5M_MIN", 5),
  newPoolVol5mMinUsd: numEnv("NEWPOOL_VOL5M_MIN_USD", 500),
  newPoolMcapMinUsd: numEnv("NEWPOOL_MCAP_MIN_USD", 20_000),
  newPoolTopHoldersMaxPct: numEnv("NEWPOOL_TOP_HOLDERS_MAX_PCT", 50),
  newPoolBotsMaxPct: numEnv("NEWPOOL_BOTS_MAX_PCT", 60),
  newPoolCooldownMs: numEnv("NEWPOOL_COOLDOWN_MIN", 60) * 60_000,
  newPoolMaxPerScan: Math.floor(numEnv("NEWPOOL_MAX_PER_SCAN", 2)),
  newPoolEnrichMax: Math.floor(numEnv("NEWPOOL_ENRICH_MAX", 12)),
  newPoolScoreMin: numEnv("NEWPOOL_SCORE_MIN", 50),
  newPoolScoreStrongMin: numEnv("NEWPOOL_SCORE_STRONG_MIN", 70),
  // 💧 Digest pool basah tiap 30 menit (info saja)
  wetDigestIntervalMs: numEnv("WET_DIGEST_INTERVAL_MIN", 30, 1) * 60_000,
  wetDigestTopN: Math.max(1, Math.floor(numEnv("WET_DIGEST_TOP_N", 5))),
  wetPrintingFeePct: numEnv("WET_PRINTING_FEE_PCT", 0.15),
  wetTvlMinUsd: numEnv("WET_TVL_MIN_USD", 10_000),
  wetActiveTvlMinUsd: numEnv("WET_ACTIVE_TVL_MIN_USD", 5_000),
  wetVol30MinUsd: numEnv("WET_VOL30_MIN_USD", 5_000),
};

const SOL_MINT = "So11111111111111111111111111111111111111112";
const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
]);
const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USD1", "USDG",
  "FDUSD", "DAI", "USDS", "USDE", "USDY", "UXD", "CASH", "USDC.E", "USDT.E"]);
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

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
const fmtPct = (v, digits = 1) => v === null || v === undefined ? "?" :
  (v >= 0 ? "+" : "") + v.toFixed(digits) + "%";
const fmtAgeMin = (m) => {
  if (m === null || m === undefined || m < 0) return "?";
  if (m < 60) return Math.floor(m) + " mnt";
  const h = m / 60;
  return h < 48 ? h.toFixed(1) + " jam" : (h / 24).toFixed(1) + " hari";
};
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
  const fresh = { version: 1, alerted: {}, alertedNewPool: {}, ticks: 0,
    tgOffset: 0, wetDigestLastSentAt: 0 };
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (!s || typeof s !== "object" || Array.isArray(s)) return fresh;
    const pick = (obj) => {
      const out = {};
      if (obj && typeof obj === "object" && !Array.isArray(obj))
        for (const [k, v] of Object.entries(obj))
          if (Number.isFinite(v)) out[k] = v;
      return out;
    };
    return { version: 1, alerted: pick(s.alerted),
      alertedNewPool: pick(s.alertedNewPool),
      ticks: Number.isFinite(s.ticks) ? s.ticks : 0,
      tgOffset: Number.isFinite(s.tgOffset) && s.tgOffset > 0
        ? Math.floor(s.tgOffset) : 0,
      wetDigestLastSentAt: Number.isFinite(s.wetDigestLastSentAt) &&
        s.wetDigestLastSentAt > 0 ? s.wetDigestLastSentAt : 0 };
  } catch { /* state baru */ }
  return fresh;
}
function saveState(state) {
  const tmp = STATE_PATH + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify(state, null, 1));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, STATE_PATH);
}
// Offset polling Telegram disimpan terpisah dari tick scan: baca-
// ubah-tulis agar cooldown alert di state tidak tertimpa, dan tick
// scan mempertahankan offset terbaru dari disk sebelum menyimpan.
function persistTgOffset(offset) {
  try {
    const s = loadState();
    if (offset > s.tgOffset) { s.tgOffset = offset; saveState(s); }
  } catch (e) {
    console.error("gagal simpan offset telegram: " +
      String(e?.message || e).slice(0, 120));
  }
}
function acquireLock() {
  const token = process.pid + ":" + crypto.randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_PATH, "wx");
      fs.writeFileSync(fd, token);
      fs.closeSync(fd);
      if (fs.readFileSync(LOCK_PATH, "utf8") === token) return token;
      return null;
    } catch {
      try {
        if (Date.now() - fs.statSync(LOCK_PATH).mtimeMs > 240_000) {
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
export const inCooldown = (state, c, nowMs) =>
  nowMs - (state.alerted[c.token] || 0) < CFG.cooldownMs;
export const inCooldownNewPool = (state, c, nowMs) =>
  nowMs - ((state.alertedNewPool || {})[c.pool] || 0) < CFG.newPoolCooldownMs;

// ------------------------------------------------------------- kandidat
// Bentuk kandidat ternormalisasi dari semua sumber discovery.
export function blankCandidate(token) {
  return {
    token, symbol: null, name: null, pool: null, dex: null,
    sources: [], pairSol: null, // true/false/null(belum diketahui)
    liq: null, mcap: null, vol5m: null, vol1h: null,
    tx5m: null, buys5m: null, sells5m: null,
    price5m: null, price1h: null, createdAtMs: null,
    holders: null, topHoldersPct: null, topHoldersSource: null,
    devPct: null, botsPct: null, organicScore: null,
    organicVolShare1hPct: null,
    mintAuthority: null, freezeAuthority: null, // true=aktif
    launchpad: null, bondingCurvePct: null, graduatedPool: null,
    bundlerHoldPct: null, bundlerNowPct: null, bundlerCount: null,
    sniperPct: null, sniperCount: null, insiderPct: null,
    // RugCheck summary: risks null = belum/gagal terukur.
    rugScore: null, rugRisks: null, rugLpLockedPct: null,
    rugFailed: false,
    // RugCheck report penuh (cek CA saja): top-10 + insider.
    rugTop10Pct: null, rugInsiderCount: null, rugInsiderPct: null,
    rugReportFailed: false,
    // Pool DLMM (tipe 🆕 new pool)
    poolType: null, binStep: null, activeTvl: null,
    vol30m: null, tx30m: null, fee30mUsd: null,
    feeActiveTvl30mPct: null, price30m: null, volatility30m: null,
    poolCreatedAtMs: null, priceUsd: null,
  };
}
const isStableToken = (c) => STABLE_MINTS.has(c.token) ||
  STABLE_SYMBOLS.has(String(c.symbol || "").toUpperCase());
// Gabung field: nilai pertama yang tidak null menang, kecuali
// likuiditas/volume ambil yang terbesar antar sumber discovery
// (pool berbeda bisa melaporkan sebagian saja).
export function mergeCandidate(dst, src) {
  for (const k of Object.keys(src)) {
    if (k === "sources") {
      for (const s of src.sources) if (!dst.sources.includes(s)) dst.sources.push(s);
      continue;
    }
    if (src[k] === null || src[k] === undefined) continue;
    if (dst[k] === null || dst[k] === undefined) { dst[k] = src[k]; continue; }
    if (["liq", "vol5m", "vol1h", "tx5m"].includes(k) && src[k] > dst[k])
      dst[k] = src[k];
    if (k === "createdAtMs" && src[k] < dst[k]) dst[k] = src[k];
    if (k === "pairSol" && src[k] === true) dst[k] = true;
  }
  return dst;
}

// -------------------------------------------------------------- discovery
// Meteora Pool Discovery: pool_type=dbc kosong di API ini (terprobe
// 21 Des 2026); DBC yang graduated muncul damm_v2. Token DBC yang
// masih bonding curve ditemukan lewat GeckoTerminal (dex
// meteora-dbc) + Jupiter launchpad met-dbc saat enrich.
export function meteoraPool(p, timeframe) {
  const x = p.token_x, y = p.token_y;
  const swapped = x?.address === SOL_MINT &&
    Boolean(y?.address) && y.address !== SOL_MINT;
  const base = swapped ? y : x;
  const quote = swapped ? x : y;
  const c = blankCandidate(base?.address || null);
  c.symbol = base?.symbol || null;
  c.name = base?.name || null;
  c.pool = p.pool_address || null;
  c.poolType = p.pool_type || null;
  c.dex = "meteora-" + String(p.pool_type || "?").replace("_", "-");
  c.sources = ["Meteora"];
  c.pairSol = quote?.address === SOL_MINT &&
    base?.address !== SOL_MINT && !STABLE_MINTS.has(base?.address);
  c.liq = num(p.tvl);
  c.activeTvl = num(p.active_tvl);
  c.binStep = num(p.dlmm_params?.bin_step);
  c.priceUsd = num(base?.price);
  c.mcap = num(base?.market_cap) || num(base?.fdv);
  const vol = num(p.volume), tx = num(p.swap_count);
  if (timeframe === "5m") { c.vol5m = vol; c.tx5m = tx; }
  if (timeframe === "30m") {
    c.vol30m = vol; c.tx30m = tx;
    c.fee30mUsd = num(p.fee);
    c.feeActiveTvl30mPct = num(p.fee_active_tvl_ratio);
    c.volatility30m = num(p.volatility);
  }
  if (timeframe === "1h") { c.vol1h = vol; }
  const chg = num(p.pool_price_change_pct);
  const adjChg = swapped && chg !== null && chg > -100
    ? (1 / (1 + chg / 100) - 1) * 100 : chg;
  if (timeframe === "5m") c.price5m = adjChg;
  if (timeframe === "30m") c.price30m = adjChg;
  if (timeframe === "1h") c.price1h = adjChg;
  c.createdAtMs = num(p.pool_created_at);
  c.poolCreatedAtMs = c.createdAtMs;
  c.holders = num(base?.holders);
  c.topHoldersPct = num(base?.top_holders_pct);
  if (c.topHoldersPct !== null) c.topHoldersSource = "Meteora top_holders_pct";
  c.devPct = num(base?.dev_balance_pct);
  c.organicScore = num(base?.organic_score);
  c.mintAuthority = typeof base?.has_mint_authority === "boolean"
    ? base.has_mint_authority : null;
  c.freezeAuthority = typeof base?.has_freeze_authority === "boolean"
    ? base.has_freeze_authority : null;
  if (p.is_blacklisted === true) c.blacklisted = true;
  return c;
}
async function fetchMeteora(poolType, category, timeframe, fetcher) {
  const volMin = timeframe === "5m" ? 500 : 2000;
  const filters = category === "trending"
    ? "pool_type=" + poolType + "&&volume>=" + volMin
    : "pool_type=" + poolType;
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=200" +
    "&timeframe=" + timeframe + "&category=" + category +
    "&filter_by=" + encodeURIComponent(filters);
  const data = await fetcher(url);
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((p) => p && typeof p === "object")
    .map((p) => meteoraPool(p, timeframe))
    .filter((c) => c.token && MINT_RE.test(c.token) && !c.blacklisted);
}
// Pool DLMM/DLMM Pro benar-benar baru: category=new tanpa filter
// umur mengembalikan 200 pool campuran umur; filter pool_created_at
// membatasi ke jendela umur new pool. Terprobe live 21 Des 2026,
// termasuk pool_type=dlmm_pro (dlmm_params kosong, bin step tidak
// terukur untuk tipe itu).
async function fetchMeteoraNewDlmm(timeframe, fetcher, poolType = "dlmm") {
  const since = Date.now() - CFG.newPoolAgeMaxMin * 60000;
  const filters = "pool_type=" + poolType + "&&pool_created_at>=" + since;
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=200" +
    "&timeframe=" + timeframe + "&category=new" +
    "&filter_by=" + encodeURIComponent(filters);
  const data = await fetcher(url);
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((p) => p && typeof p === "object")
    .map((p) => meteoraPool(p, timeframe))
    .filter((c) => c.token && MINT_RE.test(c.token) && !c.blacklisted);
}
// Data 30m satu pool DLMM per alamat (pool baru sering belum masuk
// daftar trending 30m). Terprobe live 21 Des 2026.
export async function fetchMeteoraPool30m(pool, fetcher) {
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=5" +
    "&timeframe=30m&category=trending&filter_by=" +
    encodeURIComponent("pool_address=" + pool);
  const data = await fetcher(url);
  const p = (Array.isArray(data?.data) ? data.data : [])
    .find((x) => x?.pool_address === pool);
  return p ? meteoraPool(p, "30m") : null;
}
export function applyMeteora30m(c, src) {
  if (!src) return c;
  for (const k of ["vol30m", "tx30m", "fee30mUsd", "feeActiveTvl30mPct",
      "price30m", "volatility30m", "activeTvl", "binStep"])
    if (src[k] !== null && src[k] !== undefined) c[k] = src[k];
  if (src.liq !== null) c.liq = src.liq;
  if (c.mcap === null) c.mcap = src.mcap;
  return c;
}

// Pool Meteora satu token untuk fitur cek CA. Filter token_x/token_y
// terprobe live 21 Des 2026 (token_x=<CA> mengembalikan semua pool
// token itu, termasuk yang kecil). Ambil timeframe 5m + 30m lalu
// gabung per pool: volume5m dari 5m, volume30m/fee dari 30m.
// Mengembalikan null bila semua fetch gagal (tidak terukur), []
// bila memang tidak ada pool DLMM/DLMM Pro pair SOL.
export async function fetchMeteoraTokenPools(token, fetcher) {
  const byPool = new Map();
  let ok = 0;
  const jobs = [];
  for (const side of ["token_x", "token_y"])
    for (const tf of ["5m", "30m"])
      jobs.push([side, tf]);
  const settled = await Promise.allSettled(jobs.map(([side, tf]) => {
    const url = "https://pool-discovery-api.datapi.meteora.ag/pools" +
      "?page_size=50&timeframe=" + tf + "&category=trending&filter_by=" +
      encodeURIComponent(side + "=" + token);
    return fetcher(url).then((data) => ({ tf, data }));
  }));
  for (const r of settled) {
    if (r.status !== "fulfilled") continue;
    ok++;
    for (const p of (Array.isArray(r.value.data?.data) ? r.value.data.data : [])) {
      if (!p || typeof p !== "object") continue;
      const c = meteoraPool(p, r.value.tf);
      if (c.token !== token || !c.pool || c.pairSol !== true) continue;
      if (!NEW_POOL_TYPES.has(c.poolType)) continue;
      if (!byPool.has(c.pool)) byPool.set(c.pool, c);
      else mergeCandidate(byPool.get(c.pool), c);
    }
  }
  if (!ok) return null;
  return [...byPool.values()]
    .sort((a, b) => (b.vol30m || 0) - (a.vol30m || 0) ||
      (b.vol5m || 0) - (a.vol5m || 0))
    .slice(0, 3);
}

export function geckoPool(p) {
  const a = p.attributes || {};
  const baseId = p.relationships?.base_token?.data?.id || "";
  const quoteId = p.relationships?.quote_token?.data?.id || "";
  const c = blankCandidate(baseId.replace(/^solana_/, "") || null);
  c.symbol = (a.name || "").split(" / ")[0] || null;
  c.pool = (p.id || "").replace(/^solana_/, "") || null;
  c.dex = p.relationships?.dex?.data?.id || null;
  c.sources = ["GeckoTerminal"];
  c.pairSol = quoteId === "solana_" + SOL_MINT;
  c.liq = num(a.reserve_in_usd);
  c.mcap = num(a.market_cap_usd) || num(a.fdv_usd);
  c.vol5m = num(a.volume_usd?.m5);
  c.vol1h = num(a.volume_usd?.h1);
  const tx = a.transactions?.m5 || {};
  c.buys5m = num(tx.buys); c.sells5m = num(tx.sells);
  c.tx5m = c.buys5m !== null && c.sells5m !== null
    ? c.buys5m + c.sells5m : null;
  c.price5m = num(a.price_change_percentage?.m5);
  c.price1h = num(a.price_change_percentage?.h1);
  c.createdAtMs = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  if (c.dex === "meteora-dbc") c.launchpad = "met-dbc";
  return c;
}
async function fetchGecko(kind, fetcher) {
  const data = await fetcher(
    "https://api.geckoterminal.com/api/v2/networks/solana/" + kind + "?page=1",
    { headers: { accept: "application/json" } });
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((p) => p && typeof p === "object")
    .map(geckoPool)
    .filter((c) => c.token && MINT_RE.test(c.token));
}

export function dexTokenList(body, source) {
  return (Array.isArray(body) ? body : [])
    .filter((t) => t && t.chainId === "solana" &&
      typeof t.tokenAddress === "string" && MINT_RE.test(t.tokenAddress))
    .map((t) => {
      const c = blankCandidate(t.tokenAddress);
      c.sources = [source];
      return c;
    });
}
async function fetchDexTokens(fetcher) {
  const out = [];
  const jobs = [
    ["DexScreener boosts", "https://api.dexscreener.com/token-boosts/latest/v1"],
    ["DexScreener boosts-top", "https://api.dexscreener.com/token-boosts/top/v1"],
    ["DexScreener profiles", "https://api.dexscreener.com/token-profiles/latest/v1"],
  ];
  for (const [source, url] of jobs) {
    try { out.push(...dexTokenList(await fetcher(url), source)); }
    catch { /* sumber ini gagal, yang lain jalan */ }
  }
  return out;
}

// GMGN rank hanya bila key ada: sniper/bundler per token.
export function extractGmgnRank(body) {
  const candidates = [body?.data?.rank, body?.data?.data?.rank, body?.rank, body?.data];
  for (const c of candidates) if (Array.isArray(c)) return c;
  return null;
}
async function fetchGmgn(fetcher) {
  if (!GMGN_API_KEY) return { byToken: new Map(), status: "tanpa-key" };
  const params = new URLSearchParams({
    chain: "sol", interval: "5m", limit: "100", order_by: "volume",
    timestamp: String(Math.floor(Date.now() / 1000)),
    client_id: crypto.randomUUID(),
  });
  try {
    const data = await fetcher("https://openapi.gmgn.ai/v1/market/rank?" + params, {
      headers: { "X-APIKEY": GMGN_API_KEY, accept: "application/json" },
    }, 15000);
    const rank = extractGmgnRank(data) || [];
    const byToken = new Map();
    for (const t of rank) {
      const token = t?.address || t?.token_address;
      if (!token) continue;
      byToken.set(token, {
        sniperCount: num(t.sniper_count ?? t.snipers ?? t.sniperCount),
        sniperPct: num(t.sniper_percentage ?? t.sniper_pct),
        bundlerHoldPct: num(t.bundler_percentage ?? t.bundler_pct ??
          t.bundle_percentage),
      });
    }
    return { byToken, status: "aktif:" + byToken.size };
  } catch (e) {
    return { byToken: new Map(), status: "gagal:" + String(e?.message || e).slice(0, 80) };
  }
}

// ----------------------------------------------------------------- enrich
export function dexBestSolPair(pairs, token) {
  const sol = (Array.isArray(pairs) ? pairs : []).filter((p) =>
    p && p.chainId === "solana" &&
    p.baseToken?.address === token &&
    p.quoteToken?.address === SOL_MINT);
  sol.sort((a, b) => (num(b.liquidity?.usd) || 0) - (num(a.liquidity?.usd) || 0));
  return sol[0] || null;
}
export function applyDexPair(c, p) {
  if (!p) { c.pairSol = false; return c; }
  c.pairSol = true;
  c.pool = p.pairAddress || c.pool;
  c.dex = p.dexId || c.dex;
  c.symbol = p.baseToken?.symbol || c.symbol;
  c.name = p.baseToken?.name || c.name;
  c.liq = num(p.liquidity?.usd) ?? c.liq;
  c.mcap = num(p.marketCap) || num(p.fdv) || c.mcap;
  c.vol5m = num(p.volume?.m5) ?? c.vol5m;
  c.vol1h = num(p.volume?.h1) ?? c.vol1h;
  c.buys5m = num(p.txns?.m5?.buys) ?? c.buys5m;
  c.sells5m = num(p.txns?.m5?.sells) ?? c.sells5m;
  c.tx5m = c.buys5m !== null && c.sells5m !== null
    ? c.buys5m + c.sells5m : c.tx5m;
  c.price5m = num(p.priceChange?.m5) ?? c.price5m;
  c.price1h = num(p.priceChange?.h1) ?? c.price1h;
  c.createdAtMs = num(p.pairCreatedAt) ?? c.createdAtMs;
  if (String(p.dexId || "").includes("dbc")) c.launchpad = c.launchpad || "met-dbc";
  return c;
}
export function applyJupiter(c, t) {
  if (!t) return c;
  c.symbol = t.symbol || c.symbol;
  c.name = t.name || c.name;
  c.launchpad = t.launchpad || c.launchpad;
  c.bondingCurvePct = num(t.bondingCurve) ?? c.bondingCurvePct;
  c.graduatedPool = t.graduatedPool || c.graduatedPool;
  c.holders = num(t.holderCount) ?? c.holders;
  c.mcap = num(t.mcap) || num(t.fdv) || c.mcap;
  if (c.liq === null) c.liq = num(t.liquidity);
  c.organicScore = num(t.organicScore) ?? c.organicScore;
  const a = t.audit || {};
  if (typeof a.mintAuthorityDisabled === "boolean")
    c.mintAuthority = !a.mintAuthorityDisabled;
  if (typeof a.freezeAuthorityDisabled === "boolean")
    c.freezeAuthority = !a.freezeAuthorityDisabled;
  const top = num(a.topHoldersPercentage);
  if (top !== null) {
    c.topHoldersPct = top;
    c.topHoldersSource = "Jupiter audit.topHoldersPercentage";
  }
  c.devPct = num(a.devBalancePercentage) ?? c.devPct;
  c.botsPct = num(a.botHoldersPercentage) ?? c.botsPct;
  c.sniperPct = num(a.sniperPct) ?? c.sniperPct;
  c.insiderPct = num(a.insiderPct) ?? c.insiderPct;
  if (a.bundlerStats && typeof a.bundlerStats === "object") {
    c.bundlerHoldPct = num(a.bundlerStats.holdingPctATH) ?? c.bundlerHoldPct;
    c.bundlerNowPct = num(a.bundlerStats.holdingPct) ?? c.bundlerNowPct;
    c.bundlerCount = num(a.bundlerStats.totalBundles) ?? c.bundlerCount;
  }
  const s5 = t.stats5m, s1 = t.stats1h;
  if (c.vol5m === null && s5)
    c.vol5m = (num(s5.buyVolume) || 0) + (num(s5.sellVolume) || 0) || null;
  if (c.vol1h === null && s1)
    c.vol1h = (num(s1.buyVolume) || 0) + (num(s1.sellVolume) || 0) || null;
  if (c.tx5m === null && s5 && num(s5.numBuys) !== null && num(s5.numSells) !== null) {
    c.buys5m = num(s5.numBuys); c.sells5m = num(s5.numSells);
    c.tx5m = c.buys5m + c.sells5m;
  }
  if (c.price5m === null) c.price5m = num(s5?.priceChange);
  if (c.price1h === null) c.price1h = num(s1?.priceChange);
  if (s1) {
    const tot = (num(s1.buyVolume) || 0) + (num(s1.sellVolume) || 0);
    const org = (num(s1.buyOrganicVolume) || 0) + (num(s1.sellOrganicVolume) || 0);
    if (tot > 0 && (s1.buyOrganicVolume !== undefined ||
        s1.sellOrganicVolume !== undefined))
      c.organicVolShare1hPct = (org / tot) * 100;
  }
  return c;
}
async function fetchJupiter(c, fetcher) {
  try {
    const data = await fetcher("https://datapi.jup.ag/v1/assets/search?query=" +
      encodeURIComponent(c.token), {}, 12000);
    applyJupiter(c,
      (Array.isArray(data) ? data : [data]).find((x) => x?.id === c.token) || null);
  } catch { c.jupEnrichFailed = true; }
  return c;
}
export function applyRugCheck(c, data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.risks))
    throw new Error("respons RugCheck tidak dikenal");
  c.rugScore = num(data.score_normalised);
  c.rugRisks = data.risks
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      name: String(r.name || "risiko tanpa nama").slice(0, 80),
      level: String(r.level || "tidak diketahui").toLowerCase(),
    }));
  c.rugLpLockedPct = num(data.lpLockedPct);
  c.rugFailed = false;
  return c;
}
export async function fetchRugCheck(c, fetcher) {
  try {
    const data = await fetcher(
      "https://api.rugcheck.xyz/v1/tokens/" +
      encodeURIComponent(c.token) + "/report/summary", {}, 12000);
    applyRugCheck(c, data);
  } catch { c.rugFailed = true; }
  return c;
}
// RugCheck report penuh, khusus cek CA: top-10 holder % dan
// wallet insider di daftar top holders. Alert scan tetap summary
// saja agar ringan. Gagal = data kurang, summary tetap dipakai.
export function applyRugCheckReport(c, data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.topHolders))
    throw new Error("respons RugCheck report tidak dikenal");
  const holders = data.topHolders.filter((h) => h && typeof h === "object");
  c.rugTop10Pct = holders.slice(0, 10)
    .reduce((sum, h) => sum + (num(h.pct) || 0), 0);
  const insiders = holders.filter((h) => h.insider === true);
  c.rugInsiderCount = insiders.length;
  c.rugInsiderPct = insiders.reduce((sum, h) => sum + (num(h.pct) || 0), 0);
  // Summary gagal tapi report berhasil: isi skor/risiko dari report,
  // tanpa menimpa LP terkunci summary dengan null dari report.
  if (!Array.isArray(c.rugRisks) && Array.isArray(data.risks)) {
    c.rugScore = num(data.score_normalised) ?? c.rugScore;
    c.rugRisks = data.risks
      .filter((r) => r && typeof r === "object")
      .map((r) => ({
        name: String(r.name || "risiko tanpa nama").slice(0, 80),
        level: String(r.level || "tidak diketahui").toLowerCase(),
      }));
    c.rugFailed = false;
  }
  if (c.rugLpLockedPct === null) c.rugLpLockedPct = num(data.lpLockedPct);
  c.rugReportFailed = false;
  return c;
}
export async function fetchRugCheckReport(c, fetcher) {
  try {
    const data = await fetcher(
      "https://api.rugcheck.xyz/v1/tokens/" +
      encodeURIComponent(c.token) + "/report", {}, 15000);
    applyRugCheckReport(c, data);
  } catch { c.rugReportFailed = true; }
  return c;
}
// Gate RugCheck: danger = tolak, warn = hati-hati, tidak terukur
// dinyatakan apa adanya. Skor tidak mengubah skor alert.
function rugCheckGate(c, rejects, cautions, missing) {
  if (!Array.isArray(c.rugRisks)) {
    cautions.push("RugCheck tidak terukur");
    missing.push("RugCheck");
    return;
  }
  for (const r of c.rugRisks) {
    if (r.level === "danger") rejects.push("RugCheck danger: " + r.name);
    else if (r.level === "warn") cautions.push("RugCheck warn: " + r.name);
    else cautions.push("RugCheck " + r.level + ": " + r.name);
  }
}
async function enrich(c, fetcher) {
  const jobs = [
    fetcher("https://api.dexscreener.com/token-pairs/v1/solana/" +
      encodeURIComponent(c.token), {}, 15000)
      .then((pairs) => applyDexPair(c, dexBestSolPair(pairs, c.token)))
      .catch(() => { c.dexEnrichFailed = true; }),
    fetchJupiter(c, fetcher),
    fetchRugCheck(c, fetcher),
  ];
  await Promise.all(jobs);
  return c;
}
// Enrich new pool: Jupiter (bots/authority/top) + data 30m pool ini
// per alamat. DexScreener sengaja tidak dipakai supaya likuiditas
// yang dinilai tetap TVL pool DLMM ini, bukan pair lain.
async function enrichNewPool(c, fetcher) {
  await Promise.all([
    fetchJupiter(c, fetcher),
    fetchRugCheck(c, fetcher),
    fetchMeteoraPool30m(c.pool, fetcher)
      .then((src) => applyMeteora30m(c, src))
      .catch(() => { c.meteora30mFailed = true; }),
  ]);
  return c;
}

// -------------------------------------------------------------- penilaian
const logPts = (v, lo, hi, max) => {
  if (v === null || v === undefined || !(v > 0)) return 0;
  const t = (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  return Math.max(0, Math.min(1, t)) * max;
};
export function ageMinOf(c, nowMs) {
  return c.createdAtMs ? (nowMs - c.createdAtMs) / 60000 : null;
}
export function isDbc(c) {
  return c.launchpad === "met-dbc" ||
    String(c.dex || "").includes("dbc");
}
// Skor 0-100: likuiditas 20, mcap 15, volume 20, tx 10,
// umur/progress 10, konsentrasi holder 15, organik/bots/dev 10.
export function scoreOf(c, nowMs) {
  const liq = logPts(c.liq, CFG.liqMinUsd, 60_000, 20);
  let mcap = 0;
  if (c.mcap !== null && c.mcap >= CFG.mcapMinUsd && c.mcap <= CFG.mcapMaxUsd) {
    // Puncak di tengah band trenches, turun ke tepi.
    const mid = Math.sqrt(CFG.mcapMinUsd * CFG.mcapMaxUsd);
    const dist = Math.abs(Math.log(c.mcap / mid)) /
      Math.log(CFG.mcapMaxUsd / mid);
    mcap = 15 * (1 - 0.5 * Math.min(1, dist));
  }
  const vol = logPts(c.vol5m, CFG.vol5mMinUsd, 25_000, 10) +
    logPts(c.vol1h, CFG.vol1hMinUsd, 100_000, 10);
  const tx = logPts(c.tx5m, CFG.tx5mMin, 200, 10);
  const age = ageMinOf(c, nowMs);
  let agePts = 0;
  if (age !== null && age > CFG.ageMinMin) {
    agePts = age <= 360 ? 6 : age <= 1440 ? 5 : 3;
    if (isDbc(c) && c.bondingCurvePct !== null &&
        c.bondingCurvePct >= CFG.dbcProgressMinPct &&
        c.bondingCurvePct <= CFG.dbcProgressMaxPct) agePts += 4;
    else if (!isDbc(c) || c.graduatedPool) agePts += 2;
  }
  let holder = 0;
  if (c.topHoldersPct !== null)
    holder = c.topHoldersPct <= CFG.topHoldersStrongPct
      ? 10 + (1 - c.topHoldersPct / CFG.topHoldersStrongPct) * 5
      : Math.max(0, 10 * (1 - (c.topHoldersPct - CFG.topHoldersStrongPct) /
          Math.max(1, CFG.topHoldersMaxPct - CFG.topHoldersStrongPct)));
  let organic = 0;
  if (c.organicScore !== null)
    organic += Math.max(0, Math.min(1, c.organicScore / 100)) * 5;
  if (c.botsPct !== null)
    organic += Math.max(0, 1 - c.botsPct / CFG.botsMaxPct) * 3;
  if (c.devPct !== null)
    organic += Math.max(0, 1 - c.devPct / CFG.devMaxPct) * 2;
  const parts = {
    likuiditas: Math.round(liq), mcap: Math.round(mcap),
    volume: Math.round(vol), tx: Math.round(tx),
    umurProgress: Math.round(agePts), holder: Math.round(holder),
    organik: Math.round(organic),
  };
  const total = Math.max(0, Math.min(100,
    Object.values(parts).reduce((a, b) => a + b, 0)));
  return { total, parts };
}

// Saringan kriteria Mulyo. rejects = Red Flag Tinggi / tidak lolos
// (tidak dikirim). cautions = lolos tapi Perlu Hati-hati.
export function evaluate(c, nowMs) {
  const rejects = [], cautions = [], reasons = [], missing = [];
  const age = ageMinOf(c, nowMs);
  if (c.token === SOL_MINT || isStableToken(c))
    rejects.push("token SOL/stable, bukan trenches");
  if (c.pairSol === false)
    rejects.push("tidak ada pair token/SOL");
  else if (c.pairSol === null) missing.push("pair SOL belum terkonfirmasi");

  if (c.liq === null) { rejects.push("likuiditas tidak diketahui"); missing.push("likuiditas"); }
  else if (c.liq < CFG.liqMinUsd)
    rejects.push("likuiditas " + fmtUsd(c.liq) + " < " + fmtUsd(CFG.liqMinUsd));
  else reasons.push("likuiditas " + fmtUsd(c.liq) +
    (c.liq >= CFG.liqStrongUsd ? " (kuat)" : ""));

  if (c.mcap === null) { rejects.push("mcap tidak diketahui"); missing.push("mcap"); }
  else if (c.mcap < CFG.mcapMinUsd || c.mcap > CFG.mcapMaxUsd)
    rejects.push("mcap " + fmtUsd(c.mcap) + " di luar band " +
      fmtUsd(CFG.mcapMinUsd) + "-" + fmtUsd(CFG.mcapMaxUsd));
  else reasons.push("mcap " + fmtUsd(c.mcap) + " di band trenches");

  if (c.vol5m === null) { rejects.push("volume 5m tidak diketahui"); missing.push("volume 5m"); }
  else if (c.vol5m < CFG.vol5mMinUsd)
    rejects.push("volume 5m " + fmtUsd(c.vol5m) + " < " + fmtUsd(CFG.vol5mMinUsd) +
      " (tidak ada aktivitas nyata)");
  if (c.vol1h === null) { rejects.push("volume 1j tidak diketahui"); missing.push("volume 1j"); }
  else if (c.vol1h < CFG.vol1hMinUsd)
    rejects.push("volume 1j " + fmtUsd(c.vol1h) + " < " + fmtUsd(CFG.vol1hMinUsd));
  if (c.vol5m !== null && c.vol1h !== null &&
      c.vol5m >= CFG.vol5mMinUsd && c.vol1h >= CFG.vol1hMinUsd)
    reasons.push("volume nyata 5m " + fmtUsd(c.vol5m) + " / 1j " + fmtUsd(c.vol1h));

  if (c.tx5m === null) { rejects.push("tx 5m tidak diketahui"); missing.push("tx 5m"); }
  else if (c.tx5m < CFG.tx5mMin)
    rejects.push("tx 5m " + c.tx5m + " < " + CFG.tx5mMin + " (bukan puluhan)");
  else reasons.push("tx 5m " + c.tx5m);

  if (age === null) { rejects.push("umur pair tidak diketahui"); missing.push("umur pair"); }
  else if (age <= CFG.ageMinMin)
    rejects.push("pair age " + fmtAgeMin(age) + " <= " + CFG.ageMinMin +
      " mnt (terlalu baru)");
  else if (age > CFG.ageMaxHours * 60)
    rejects.push("pair age " + fmtAgeMin(age) + " > " + CFG.ageMaxHours +
      " jam (bukan trenches lagi)");
  else reasons.push("pair age " + fmtAgeMin(age));

  // Progress DBC hanya bila token/pool DBC.
  if (isDbc(c)) {
    if (c.graduatedPool || (c.bondingCurvePct !== null && c.bondingCurvePct >= 100))
      reasons.push("DBC sudah graduated/migrasi" +
        (c.graduatedPool ? " ke pool " + c.graduatedPool.slice(0, 8) + "…" : ""));
    else if (c.bondingCurvePct === null) {
      cautions.push("token DBC tapi progress bonding curve tidak terukur");
      missing.push("progress DBC");
    } else if (c.bondingCurvePct < CFG.dbcProgressMinPct ||
        c.bondingCurvePct > CFG.dbcProgressMaxPct)
      rejects.push("progress DBC " + c.bondingCurvePct.toFixed(1) +
        "% di luar " + CFG.dbcProgressMinPct + "-" + CFG.dbcProgressMaxPct + "%");
    else reasons.push("progress DBC " + c.bondingCurvePct.toFixed(1) + "%");
  }

  if (c.mintAuthority === null || c.freezeAuthority === null) {
    rejects.push("mint/freeze authority tidak diketahui");
    missing.push("authority");
  } else if (c.mintAuthority || c.freezeAuthority)
    rejects.push("mint/freeze authority AKTIF (mint " +
      (c.mintAuthority ? "ya" : "no") + ", freeze " +
      (c.freezeAuthority ? "ya" : "no") + ")");
  else reasons.push("mint+freeze authority mati");

  if (c.topHoldersPct === null) {
    rejects.push("konsentrasi top holders tidak diketahui");
    missing.push("top holders %");
  } else if (c.topHoldersPct > CFG.topHoldersMaxPct)
    rejects.push("top holders " + c.topHoldersPct.toFixed(1) + "% > " +
      CFG.topHoldersMaxPct + "% (konsentrasi tinggi)");
  else {
    reasons.push("top holders " + c.topHoldersPct.toFixed(1) + "%" +
      (c.topHoldersPct <= CFG.topHoldersStrongPct ? " (kuat)" : ""));
    if (c.topHoldersPct > CFG.topHoldersStrongPct)
      cautions.push("top holders " + c.topHoldersPct.toFixed(1) +
        "% di atas ambang kuat " + CFG.topHoldersStrongPct + "%");
  }

  // Red flag: likuiditas kecil dibanding volume.
  if (c.liq !== null && c.liq > 0 && c.vol1h !== null) {
    const ratio = c.vol1h / c.liq;
    if (ratio > CFG.volLiqRatioMax)
      rejects.push("volume 1j " + ratio.toFixed(1) + "x likuiditas" +
        " (likuiditas terlalu kecil dibanding volume)");
    else if (ratio > CFG.volLiqRatioCaution)
      cautions.push("volume 1j " + ratio.toFixed(1) + "x likuiditas");
  }
  // Red flag: bundler/sniper/insider bila terukur.
  if (c.bundlerHoldPct !== null && c.bundlerHoldPct > CFG.bundlerHoldMaxPct)
    rejects.push("bundler pegang " + c.bundlerHoldPct.toFixed(1) + "% supply (ATH) > " +
      CFG.bundlerHoldMaxPct + "%");
  if (c.sniperPct !== null && c.sniperPct > CFG.sniperMaxPct)
    rejects.push("sniper " + c.sniperPct.toFixed(1) + "% > " + CFG.sniperMaxPct + "%");
  if (c.insiderPct !== null && c.insiderPct > CFG.insiderMaxPct)
    rejects.push("insider " + c.insiderPct.toFixed(1) + "% > " + CFG.insiderMaxPct + "%");
  if (c.sniperPct === null && c.sniperCount === null)
    missing.push("sniper tidak terukur dari API yang dipakai");
  if (c.bundlerHoldPct === null) missing.push("bundler tidak terukur");
  // Red flag: vertikal lalu dump.
  if (c.price1h !== null && c.price5m !== null &&
      c.price1h >= CFG.pumpDump1hMinPct && c.price5m <= CFG.pumpDump5mMaxPct)
    rejects.push("chart naik " + fmtPct(c.price1h) + " (1j) lalu dump " +
      fmtPct(c.price5m) + " (5m)");
  else if (c.price5m !== null && c.price5m <= CFG.dump5mMaxPct)
    rejects.push("dump " + fmtPct(c.price5m) + " dalam 5m");
  else if (c.price5m !== null && c.price5m >= CFG.vertical5mCautionPct)
    cautions.push("naik vertikal " + fmtPct(c.price5m) + " dalam 5m, rawan dump");
  // Red flag: tidak ada aktivitas organik.
  if (c.organicScore !== null && c.organicScore < CFG.organicMin)
    rejects.push("organic score " + c.organicScore.toFixed(0) + " < " +
      CFG.organicMin + " (aktivitas organik lemah)");
  else if (c.organicScore !== null && c.organicScore < CFG.organicCaution)
    cautions.push("organic score " + c.organicScore.toFixed(0));
  else if (c.organicScore === null) missing.push("organic score");
  if (c.organicVolShare1hPct !== null && c.organicVolShare1hPct < 5)
    cautions.push("volume organik 1j hanya " +
      c.organicVolShare1hPct.toFixed(1) + "% dari total (banyak bot/wash)");
  if (c.botsPct !== null && c.botsPct > CFG.botsMaxPct)
    rejects.push("bots (Jupiter) " + c.botsPct.toFixed(1) + "% > " + CFG.botsMaxPct + "%");
  else if (c.botsPct !== null && c.botsPct > CFG.botsCautionPct)
    cautions.push("bots (Jupiter) " + c.botsPct.toFixed(1) + "%");
  else if (c.botsPct === null) missing.push("bots (Jupiter) %");
  if (c.devPct !== null && c.devPct > CFG.devMaxPct)
    rejects.push("dev pegang " + c.devPct.toFixed(2) + "% > " + CFG.devMaxPct + "%");
  else if (c.devPct !== null && c.devPct > CFG.devCautionPct)
    cautions.push("dev pegang " + c.devPct.toFixed(2) + "%");
  else if (c.devPct === null) missing.push("dev %");
  if (c.holders === null) missing.push("holders");
  rugCheckGate(c, rejects, cautions, missing);

  const score = scoreOf(c, nowMs);
  let verdict;
  if (rejects.length) verdict = "Red Flag Tinggi";
  else if (score.total < CFG.scoreMin) {
    verdict = "Red Flag Tinggi";
    rejects.push("skor " + score.total + " < " + CFG.scoreMin);
  } else if (score.total >= CFG.scoreHealthyMin && cautions.length === 0)
    verdict = "Relatif Sehat";
  else verdict = "Perlu Hati-hati";
  const suggestion = verdict === "Relatif Sehat" ? "Bisa dipantau"
    : verdict === "Perlu Hati-hati" ? "Hanya untuk pantau volume"
    : "Hindari";
  return { verdict, score, reasons, cautions, rejects, missing, suggestion, ageMin: age };
}

// Tahap awal sebelum enrich: longgar, buang yang jelas di luar
// trenches supaya enrich terbatas untuk yang masuk akal.
export function stage1Reject(c, nowMs) {
  if (!c.token || !MINT_RE.test(c.token)) return "token tidak valid";
  if (c.token === SOL_MINT || isStableToken(c)) return "SOL/stable";
  if (c.pairSol === false) return "pair bukan token/SOL";
  const age = ageMinOf(c, nowMs);
  if (age !== null && age > CFG.ageMaxHours * 60) return "pair terlalu tua";
  if (c.liq !== null && c.liq < CFG.liqMinUsd / 2) return "likuiditas jauh di bawah ambang";
  if (c.mcap !== null && (c.mcap < CFG.mcapMinUsd / 2 || c.mcap > CFG.mcapMaxUsd * 2))
    return "mcap jauh di luar band";
  return null;
}
const stage1Rank = (c) =>
  (c.vol1h || 0) + (c.vol5m || 0) * 6 + (c.liq || 0) / 10;

// ------------------------------------------------- 🆕 NEW POOL DLMM
// Tipe kedua: pool DLMM baru <=60 menit pair token/SOL. Kriteria
// trenches umur >10 menit TIDAK dipakai di sini.
export function poolAgeMinOf(c, nowMs) {
  const t = c.poolCreatedAtMs ?? c.createdAtMs;
  return t ? (nowMs - t) / 60000 : null;
}
export const NEW_POOL_TYPES = new Set(["dlmm", "dlmm_pro"]);
export const poolTypeLabel = (c) =>
  c.poolType === "dlmm_pro" ? "DLMM Pro" : "DLMM";
export function newPoolStage1Reject(c, nowMs) {
  if (!c.token || !MINT_RE.test(c.token) || !c.pool) return "token/pool tidak valid";
  if (!NEW_POOL_TYPES.has(c.poolType)) return "bukan DLMM/DLMM Pro";
  if (c.token === SOL_MINT || isStableToken(c)) return "SOL/stable";
  if (c.pairSol !== true) return "pair bukan token/SOL";
  const age = poolAgeMinOf(c, nowMs);
  if (age === null) return "umur pool tidak diketahui";
  if (age < 0 || age > CFG.newPoolAgeMaxMin) return "pool tidak baru";
  if (c.liq !== null && c.liq < CFG.newPoolLiqMinUsd) return "likuiditas pool kecil";
  if (c.tx5m !== null && c.tx5m < CFG.newPoolTx5mMin) return "tx5m sedikit";
  if (c.vol5m !== null && c.vol5m < CFG.newPoolVol5mMinUsd) return "volume5m lemah";
  if (c.mcap !== null && c.mcap < CFG.newPoolMcapMinUsd) return "mcap kecil";
  return null;
}
const newPoolRank = (c) => (c.vol5m || 0) * 6 + (c.liq || 0) / 10 +
  (c.tx5m || 0) * 20;
// Skor new pool 0-100: likuiditas 20, volume 20, tx 15, fee 15,
// mcap 10, keamanan 20.
export function newPoolScoreOf(c) {
  const liq = logPts(c.liq, CFG.newPoolLiqMinUsd, 60_000, 20);
  const vol = logPts(c.vol5m, CFG.newPoolVol5mMinUsd, 20_000, 10) +
    logPts(c.vol30m, 2_000, 60_000, 10);
  const tx = logPts(c.tx5m, CFG.newPoolTx5mMin, 150, 15);
  const fee = c.feeActiveTvl30mPct === null ? 0
    : Math.max(0, Math.min(1, c.feeActiveTvl30mPct / 0.5)) * 15;
  const mcap = logPts(c.mcap, CFG.newPoolMcapMinUsd, 500_000, 10);
  let sec = 0;
  if (c.mintAuthority === false && c.freezeAuthority === false) sec += 8;
  if (c.topHoldersPct !== null)
    sec += Math.max(0, 1 - c.topHoldersPct / CFG.newPoolTopHoldersMaxPct) * 5;
  if (c.botsPct !== null)
    sec += Math.max(0, 1 - c.botsPct / CFG.newPoolBotsMaxPct) * 4;
  if (c.organicScore !== null)
    sec += Math.max(0, Math.min(1, c.organicScore / 100)) * 3;
  const parts = {
    likuiditas: Math.round(liq), volume: Math.round(vol),
    tx: Math.round(tx), fee: Math.round(fee),
    mcap: Math.round(mcap), keamanan: Math.round(sec),
  };
  const total = Math.max(0, Math.min(100,
    Object.values(parts).reduce((a, b) => a + b, 0)));
  return { total, parts };
}
// Range bid-ask fleksibel: lebar dari volatilitas 30m x6,
// plafon 69 bin memakai bin_step pool.
export function newPoolRange(c) {
  const vola = c.volatility30m;
  let widthPct = vola !== null && vola > 0
    ? Math.max(10, Math.min(60, vola * 6)) : 25;
  let bins = null;
  if (c.binStep !== null && c.binStep > 0) {
    bins = Math.min(69, Math.max(10,
      Math.ceil(widthPct / (c.binStep / 100))));
    widthPct = bins * (c.binStep / 100);
  }
  return { widthPct, bins, vola };
}
export function evaluateNewPool(c, nowMs) {
  const rejects = [], cautions = [], reasons = [], missing = [];
  const age = poolAgeMinOf(c, nowMs);
  if (!NEW_POOL_TYPES.has(c.poolType)) rejects.push("bukan pool DLMM/DLMM Pro");
  else reasons.push("tipe pool " + poolTypeLabel(c));
  if (c.token === SOL_MINT || isStableToken(c))
    rejects.push("token SOL/stable");
  if (c.pairSol !== true) rejects.push("pair bukan token/SOL");
  if (age === null) { rejects.push("umur pool tidak diketahui"); missing.push("umur pool"); }
  else if (age < 0 || age > CFG.newPoolAgeMaxMin)
    rejects.push("umur pool " + fmtAgeMin(age) + " > " +
      CFG.newPoolAgeMaxMin + " mnt (bukan new pool)");
  else reasons.push("pool baru umur " + age.toFixed(0) + " mnt");

  if (c.liq === null) { rejects.push("likuiditas pool tidak diketahui"); missing.push("likuiditas pool"); }
  else if (c.liq < CFG.newPoolLiqMinUsd)
    rejects.push("likuiditas pool " + fmtUsd(c.liq) + " < " + fmtUsd(CFG.newPoolLiqMinUsd));
  else reasons.push("likuiditas pool " + fmtUsd(c.liq));
  if (c.tx5m === null) { rejects.push("tx5m tidak diketahui"); missing.push("tx5m"); }
  else if (c.tx5m < CFG.newPoolTx5mMin)
    rejects.push("tx5m " + c.tx5m + " < " + CFG.newPoolTx5mMin);
  else reasons.push("tx5m " + c.tx5m);
  if (c.vol5m === null) { rejects.push("volume5m tidak diketahui"); missing.push("volume5m"); }
  else if (c.vol5m < CFG.newPoolVol5mMinUsd)
    rejects.push("volume5m " + fmtUsd(c.vol5m) + " < " + fmtUsd(CFG.newPoolVol5mMinUsd));
  else reasons.push("volume5m " + fmtUsd(c.vol5m));
  if (c.mcap === null) { rejects.push("mcap tidak diketahui"); missing.push("mcap"); }
  else if (c.mcap < CFG.newPoolMcapMinUsd)
    rejects.push("mcap " + fmtUsd(c.mcap) + " < " + fmtUsd(CFG.newPoolMcapMinUsd));
  else reasons.push("mcap " + fmtUsd(c.mcap));

  // Authority wajib mati bila terukur; tidak diketahui = hati-hati.
  if (c.mintAuthority === true || c.freezeAuthority === true)
    rejects.push("mint/freeze authority AKTIF (mint " +
      (c.mintAuthority ? "ya" : "no") + ", freeze " +
      (c.freezeAuthority ? "ya" : "no") + ")");
  else if (c.mintAuthority === null || c.freezeAuthority === null) {
    cautions.push("mint/freeze authority tidak diketahui");
    missing.push("authority");
  } else reasons.push("mint+freeze authority mati");
  if (c.topHoldersPct === null) {
    cautions.push("top holders tidak terukur"); missing.push("top holders %");
  } else if (c.topHoldersPct > CFG.newPoolTopHoldersMaxPct)
    rejects.push("top holders " + c.topHoldersPct.toFixed(1) + "% > " +
      CFG.newPoolTopHoldersMaxPct + "%");
  else reasons.push("top holders " + c.topHoldersPct.toFixed(1) + "%");
  if (c.botsPct === null) {
    cautions.push("bots (Jupiter) tidak terukur"); missing.push("bots (Jupiter) %");
  } else if (c.botsPct > CFG.newPoolBotsMaxPct)
    rejects.push("bots (Jupiter) " + c.botsPct.toFixed(1) + "% > " + CFG.newPoolBotsMaxPct + "%");
  else reasons.push("bots (Jupiter) " + c.botsPct.toFixed(1) + "%");
  if (c.vol30m === null) missing.push("volume30m");
  if (c.feeActiveTvl30mPct === null) missing.push("fee/activeTVL 30m");
  if (c.holders === null) missing.push("holders");
  if (c.devPct === null) missing.push("dev %");
  if (c.organicScore === null) missing.push("organic score");
  rugCheckGate(c, rejects, cautions, missing);

  const score = newPoolScoreOf(c);
  let label = null;
  if (!rejects.length && score.total < CFG.newPoolScoreMin)
    rejects.push("skor " + score.total + " < " + CFG.newPoolScoreMin);
  if (!rejects.length)
    label = score.total >= CFG.newPoolScoreStrongMin && cautions.length === 0
      ? "KUAT" : "BIASA";
  return { label, score, reasons, cautions, rejects, missing, ageMin: age,
    range: newPoolRange(c) };
}

// ------------------------------------------------------------------ pesan
// Format Telegram parse_mode HTML: judul/section bold, bullet per baris,
// CA dan Pool dalam <code> agar gampang disalin, link jadi teks tautan.
// Semua teks dinamis di-escape agar simbol aneh tidak merusak pesan.
const safeText = (v, max = 40) =>
  String(v ?? "?").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) || "?";
export const escHtml = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");
const escText = (v, max = 40) => escHtml(safeText(v, max));
const bullet = (text) => "• " + text;
const bullets = (items) => items.map((x) => bullet(escHtml(x))).join("\n");
const section = (title, body) => "<b>" + title + "</b>\n" + body;
const linkLine = (links) => links
  .map(([label, url]) => '<a href="' + escHtml(url) + '">' + label + "</a>")
  .join(" · ");
// Jaga pesan < 4000 karakter tanpa memotong di tengah tag: tiap blok
// tag-nya tertutup sendiri, jadi pemotongan hanya membuang bullet/blok utuh.
function fitMessage(blocks) {
  const arr = [...blocks];
  const joined = () => arr.join("\n\n");
  while (joined().length > 3950) {
    const idx = arr.findIndex((b) => b.startsWith("<b>Kenapa lolos</b>") ||
      b.startsWith("<b>Hati-hati</b>") ||
      b.startsWith("<b>Alasan tolak</b>"));
    if (idx < 0) break;
    const lines = arr[idx].split("\n");
    const hasNote = lines[lines.length - 1].includes("dipotong");
    if (lines.length - 1 - (hasNote ? 1 : 0) <= 1) {
      arr.splice(idx, 1); continue;
    }
    lines.splice(lines.length - (hasNote ? 2 : 1), 1);
    if (!hasNote) lines.push("• …(sebagian dipotong agar muat)");
    arr[idx] = lines.join("\n");
  }
  while (joined().length > 3950 && arr.length > 3)
    arr.splice(arr.length - 2, 1);
  return joined();
}

// Cluster proxy dari data gratis: gabungan bundler, insider,
// sniper, konsentrasi top holder, bots, dan wash (volume organik
// kecil). Ini info saja, tidak mengubah skor/gate alert; gate lama
// (bundler >20%, top >50%, bots >35% tolak) tetap berlaku.
// Bukan peta cluster BubbleMaps: tidak ada graf siapa-mendanai-siapa.
export function clusterAssessment(c) {
  let points = 0, measured = 0;
  const reasons = [];
  const bundler = c.bundlerHoldPct ?? c.bundlerNowPct;
  if (bundler !== null && bundler !== undefined) {
    measured++;
    if (bundler > CFG.bundlerHoldMaxPct) {
      points += 3; reasons.push("bundler ATH " + bundler.toFixed(1) + "%");
    } else if (bundler > 10) {
      points += 2; reasons.push("bundler ATH " + bundler.toFixed(1) + "%");
    } else if (bundler > 5) {
      points += 1; reasons.push("bundler ATH " + bundler.toFixed(1) + "%");
    }
  }
  const insider = Math.max(c.insiderPct ?? -1, c.rugInsiderPct ?? -1);
  if (insider >= 0) {
    measured++;
    if (insider > CFG.insiderMaxPct) {
      points += 3; reasons.push("insider " + insider.toFixed(1) + "%");
    } else if (insider > 10) {
      points += 2; reasons.push("insider " + insider.toFixed(1) + "%");
    } else if (insider > 5) {
      points += 1; reasons.push("insider " + insider.toFixed(1) + "%");
    }
  }
  if (c.sniperPct !== null && c.sniperPct !== undefined) {
    measured++;
    if (c.sniperPct > CFG.sniperMaxPct) {
      points += 2; reasons.push("sniper " + c.sniperPct.toFixed(1) + "%");
    } else if (c.sniperPct > 5) {
      points += 1; reasons.push("sniper " + c.sniperPct.toFixed(1) + "%");
    }
  }
  const top = Math.max(c.topHoldersPct ?? -1, c.rugTop10Pct ?? -1);
  if (top >= 0) {
    measured++;
    if (top > CFG.topHoldersMaxPct) {
      points += 3; reasons.push("top holder " + top.toFixed(1) + "%");
    } else if (top > CFG.topHoldersStrongPct) {
      points += 2; reasons.push("top holder " + top.toFixed(1) + "%");
    } else if (top > 30) {
      points += 1; reasons.push("top holder " + top.toFixed(1) + "%");
    }
  }
  if (c.botsPct !== null && c.botsPct !== undefined) {
    measured++;
    if (c.botsPct > CFG.botsMaxPct) {
      points += 2; reasons.push("bots (Jupiter) " + c.botsPct.toFixed(1) + "%");
    } else if (c.botsPct > 25) {
      points += 1; reasons.push("bots (Jupiter) " + c.botsPct.toFixed(1) + "%");
    }
  }
  if (c.organicVolShare1hPct !== null &&
      c.organicVolShare1hPct !== undefined) {
    measured++;
    if (c.organicVolShare1hPct < 5) {
      points += 2;
      reasons.push("volume organik 1j hanya " +
        c.organicVolShare1hPct.toFixed(1) + "% (wash)");
    } else if (c.organicVolShare1hPct < 15) {
      points += 1;
      reasons.push("volume organik 1j " +
        c.organicVolShare1hPct.toFixed(1) + "%");
    }
  }
  if (measured < 2)
    return { level: "Tidak terukur", points, measured,
      reasons: ["data cluster kurang"] };
  const level = points >= 4 ? "Tinggi" : points >= 2 ? "Sedang" : "Rendah";
  return { level, points, measured,
    reasons: reasons.length ? reasons : ["tidak ada sinyal cluster kuat"] };
}
const pctOr = (v) => v !== null && v !== undefined
  ? v.toFixed(1) + "%" : "tidak terukur";
// Section cluster untuk pesan. rugReport=true hanya cek CA (report
// penuh diambil); alert scan summary saja, jadi baris insider/top-10
// RugCheck tidak ditampilkan di sana.
export function clusterSection(c, rugReport = false) {
  const a = clusterAssessment(c);
  const bundler = c.bundlerCount === null && c.bundlerNowPct === null &&
      c.bundlerHoldPct === null
    ? "tidak terukur"
    : (c.bundlerCount !== null ? c.bundlerCount + " bundle · " : "") +
      "pegang sekarang " + pctOr(c.bundlerNowPct) +
      " · ATH " + pctOr(c.bundlerHoldPct);
  let insider = "Jupiter " + pctOr(c.insiderPct);
  if (rugReport)
    insider += c.rugInsiderCount !== null
      ? " · RugCheck top holders: " + c.rugInsiderCount +
        " wallet insider, total " + pctOr(c.rugInsiderPct)
      : " · RugCheck report tidak terukur";
  const sniper = c.sniperPct !== null ? c.sniperPct.toFixed(1) + "%"
    : c.sniperCount !== null ? c.sniperCount + " wallet"
    : "tidak terukur";
  let konsentrasi = "top holders " + pctOr(c.topHoldersPct) + " (" +
    escText(c.topHoldersSource || "sumber tidak diketahui", 48) + ")";
  if (rugReport)
    konsentrasi += " · top-10 RugCheck " + pctOr(c.rugTop10Pct);
  return section("Cluster (proxy data gratis)", [
    bullet("Kesimpulan: <b>" + a.level + "</b> — " +
      escHtml(a.reasons.join("; ")) +
      ". Proxy dari data gratis, bukan peta cluster BubbleMaps."),
    bullet("Bundler (Jupiter): " + bundler),
    bullet("Insider: " + insider + " · Sniper: " + sniper),
    bullet("Konsentrasi: " + konsentrasi),
    bullet("Bots (Jupiter): " + pctOr(c.botsPct) +
      " · Volume organik 1j: " + pctOr(c.organicVolShare1hPct) +
      (c.organicVolShare1hPct !== null && c.organicVolShare1hPct < 5
        ? " (wash/bot dominan)" : "")),
  ].join("\n"));
}
function rugCheckLine(c) {
  if (!Array.isArray(c.rugRisks)) return "RugCheck: tidak terukur";
  const score = c.rugScore !== null
    ? "skor " + Math.round(c.rugScore) + "/100 (makin kecil makin aman)"
    : "skor tidak terukur";
  const risks = c.rugRisks.length
    ? c.rugRisks.map((r) => r.name + " (" + r.level + ")").join("; ")
    : "tidak ada risiko tercatat";
  return "RugCheck: " + score + " · risiko: " + risks +
    (c.rugLpLockedPct !== null
      ? " · LP terkunci " + c.rugLpLockedPct.toFixed(1) + "%" : "");
}
export function alertMessage(c, ev, nowMs) {
  const icon = ev.verdict === "Relatif Sehat" ? "🟢" : "🟡";
  const p = ev.score.parts;
  const authority = c.mintAuthority === null || c.freezeAuthority === null
    ? "tidak diketahui"
    : "mint " + (c.mintAuthority ? "AKTIF" : "No") +
      " · freeze " + (c.freezeAuthority ? "AKTIF" : "No");
  const dbcLine = isDbc(c)
    ? "Progress DBC: " + (c.graduatedPool ||
        (c.bondingCurvePct !== null && c.bondingCurvePct >= 100)
        ? "sudah graduated/migrasi"
        : c.bondingCurvePct !== null
        ? c.bondingCurvePct.toFixed(1) + "% (band sehat " +
          CFG.dbcProgressMinPct + "-" + CFG.dbcProgressMaxPct + "%)"
        : "tidak terukur dari API")
    : "Progress DBC: bukan token DBC" +
      (c.launchpad ? " (launchpad " + safeText(c.launchpad, 24) + ")" : "");
  const blocks = [
    "<b>" + icon + " TRENCHES — " + escHtml(ev.verdict.toUpperCase()) +
      " · SKOR " + ev.score.total + "/100 · " + escText(c.symbol, 32) + "</b>\n" +
      "<i>Skor: likuiditas " + p.likuiditas + "/20 · mcap " + p.mcap +
      "/15 · volume " + p.volume + "/20 · tx " + p.tx +
      "/10 · umur/progress " + p.umurProgress + "/10 · holder " +
      p.holder + "/15 · organik " + p.organik + "/10</i>",
    section("Saran", bullet(escHtml(ev.suggestion) +
      " — relatif sehat = risiko rug lebih rendah, BUKAN aman 100%")),
    section("Kenapa lolos", bullets(ev.reasons.length ? ev.reasons : ["-"])),
  ];
  if (ev.cautions.length)
    blocks.push(section("Hati-hati", bullets(ev.cautions)));
  blocks.push(
    section("Data kunci", [
      bullet("Likuiditas: " + fmtUsd(c.liq) + " · Mcap: " + fmtUsd(c.mcap)),
      bullet("Volume: 5m " + fmtUsd(c.vol5m) + " / 1j " + fmtUsd(c.vol1h)),
      bullet("Transaksi 5m: " + (c.tx5m ?? "?") +
        (c.buys5m !== null && c.sells5m !== null
          ? " (buy " + c.buys5m + " / sell " + c.sells5m + ")" : "")),
      bullet("Pair age: " + fmtAgeMin(ev.ageMin) + " · Dex: " +
        escText(c.dex, 24)),
      bullet("Harga: 5m " + fmtPct(c.price5m) + " / 1j " + fmtPct(c.price1h)),
      bullet(escHtml(dbcLine)),
    ].join("\n")),
    section("Keamanan", [
      bullet("Authority: " + authority),
      bullet("Top holders: " + (c.topHoldersPct?.toFixed(1) ?? "?") + "% (" +
        escText(c.topHoldersSource || "sumber tidak diketahui", 48) +
        "; API tidak menyatakan jumlah holder-nya, bukan klaim top10)"),
      bullet("Holders: " + (c.holders ?? "?") +
        " · Dev: " + (c.devPct?.toFixed(2) ?? "?") + "%" +
        " · Bots (Jupiter): " + (c.botsPct?.toFixed(1) ?? "?") + "%" +
        " · Organic: " + (c.organicScore?.toFixed(0) ?? "?")),
      bullet("Red flag dicek: likuiditas vs volume, konsentrasi holder, " +
        "bundler/sniper, vertikal-lalu-dump, aktivitas organik, bots/dev."),
      bullet(escHtml(rugCheckLine(c))),
    ].join("\n")),
    clusterSection(c),
    section("CA / Pool", [
      bullet("CA: <code>" + escHtml(c.token) + "</code>"),
      ...(c.pool ? [bullet("Pool: <code>" + escHtml(c.pool) + "</code>")] : []),
    ].join("\n")),
  );
  const links = [
    ["DexScreener", "https://dexscreener.com/solana/" +
      encodeURIComponent(c.pool || c.token)],
    ["GMGN", "https://gmgn.ai/sol/token/" + encodeURIComponent(c.token)],
  ];
  if (String(c.dex || "").startsWith("meteora") && c.pool)
    links.push(["Meteora", "https://app.meteora.ag/" +
      (String(c.dex).includes("dlmm") ? "dlmm/" : "pools/") +
      encodeURIComponent(c.pool)]);
  blocks.push(
    section("Link", linkLine(links)),
    section("Sumber &amp; data kurang", [
      bullet("Sumber: " + escHtml(c.sources.join("+")) +
        " + enrich DexScreener/Jupiter"),
      bullet("Data masih kurang: " +
        escHtml(ev.missing.length ? ev.missing.join("; ") : "tidak ada")),
    ].join("\n")),
    "⚠️ Saringan trenches, bukan saran beli. Token baru bisa rug walau lolos.",
  );
  return fitMessage(blocks);
}

export function newPoolMessage(c, ev, nowMs) {
  const p = ev.score.parts;
  const authority = c.mintAuthority === null || c.freezeAuthority === null
    ? "tidak diketahui (hati-hati)"
    : "mint " + (c.mintAuthority ? "AKTIF" : "No") +
      " · freeze " + (c.freezeAuthority ? "AKTIF" : "No");
  const r = ev.range;
  const blocks = [
    "<b>🆕 NEW POOL " + poolTypeLabel(c) + " — " + escHtml(ev.label) +
      " · SKOR " + ev.score.total + "/100 · " + escText(c.symbol, 32) + "</b>\n" +
      "<i>Skor: likuiditas " + p.likuiditas + "/20 · volume " + p.volume +
      "/20 · tx " + p.tx + "/15 · fee " + p.fee + "/15 · mcap " +
      p.mcap + "/10 · keamanan " + p.keamanan + "/20</i>",
    section("Kenapa lolos", bullets(ev.reasons.length ? ev.reasons : ["-"])),
  ];
  if (ev.cautions.length)
    blocks.push(section("Hati-hati", bullets(ev.cautions)));
  blocks.push(
    section("Data kunci", [
      bullet("Tipe pool: " + poolTypeLabel(c) + " · Umur pool: " +
        (ev.ageMin?.toFixed(0) ?? "?") + " mnt · Bin step: " +
        (c.binStep ?? "tidak terukur")),
      bullet("Likuiditas/TVL: " + fmtUsd(c.liq) +
        " · ActiveTVL: " + fmtUsd(c.activeTvl) + " · Mcap: " + fmtUsd(c.mcap)),
      bullet("Volume: 5m " + fmtUsd(c.vol5m) + " / 30m " + fmtUsd(c.vol30m)),
      bullet("Transaksi: 5m " + (c.tx5m ?? "?") +
        (c.tx30m !== null ? " · 30m " + c.tx30m : "")),
      bullet("Fee/activeTVL: " +
        (c.feeActiveTvl30mPct !== null
          ? c.feeActiveTvl30mPct.toFixed(4) + "%/30m" : "?") +
        (c.fee30mUsd !== null ? " (fee 30m " + fmtUsd(c.fee30mUsd) + ")" : "")),
      bullet("Harga: " + (c.priceUsd !== null ? "$" + c.priceUsd.toPrecision(4) : "?") +
        " · 5m " + fmtPct(c.price5m) + " / 30m " + fmtPct(c.price30m) +
        " · Volatilitas30m: " +
        (c.volatility30m !== null ? c.volatility30m.toFixed(2) : "?")),
    ].join("\n")),
    section("Keamanan", [
      bullet("Authority: " + authority),
      bullet("Top holders: " + (c.topHoldersPct?.toFixed(1) ?? "?") + "% (" +
        escText(c.topHoldersSource || "sumber tidak diketahui", 48) + ")"),
      bullet("Holders: " + (c.holders ?? "?") +
        " · Dev: " + (c.devPct?.toFixed(2) ?? "?") + "%" +
        " · Bots (Jupiter): " + (c.botsPct?.toFixed(1) ?? "?") + "%" +
        " · Organic: " + (c.organicScore?.toFixed(0) ?? "?")),
      bullet(escHtml(rugCheckLine(c))),
    ].join("\n")),
    clusterSection(c),
    section("Saran range", bullet(
      "Bid-ask SOL di bawah harga: -" + r.widthPct.toFixed(1) + "%..0%" +
      (r.bins !== null ? " (~" + r.bins + " bin, plafon 69)"
        : " (bin step tidak terukur, lebar % saja)") +
      (r.vola !== null ? ", dari volatilitas30m x6"
        : " (volatilitas tidak terukur, lebar default)"))),
    section("CA / Pool", [
      bullet("CA: <code>" + escHtml(c.token) + "</code>"),
      bullet("Pool: <code>" + escHtml(c.pool) + "</code>"),
    ].join("\n")),
    section("Link", linkLine([
      ["DexScreener", "https://dexscreener.com/solana/" +
        encodeURIComponent(c.pool || c.token)],
      ["GMGN", "https://gmgn.ai/sol/token/" + encodeURIComponent(c.token)],
      ["Meteora", "https://app.meteora.ag/dlmm/" + encodeURIComponent(c.pool || "")],
    ])),
    section("Sumber &amp; data kurang", [
      bullet("Sumber: Meteora new dlmm/dlmm_pro + data 30m per alamat pool + enrich Jupiter/RugCheck"),
      bullet("Data masih kurang: " +
        escHtml(ev.missing.length ? ev.missing.join("; ") : "tidak ada")),
    ].join("\n")),
    "⚠️ Pool baru risiko tinggi: bisa rug/dump dalam menit. Saringan, bukan saran beli.",
  );
  return fitMessage(blocks);
}

// ---------------------------------------------------------- cek CA
// Balasan fitur cek CA: kesimpulan sama seperti alert trenches,
// tapi selalu dibalas termasuk Red Flag Tinggi, alasan tolak
// disebut jelas, plus pool DLMM/DLMM Pro token itu.
export function checkCaMessage(c, ev, pools, nowMs) {
  const icon = ev.verdict === "Relatif Sehat" ? "🟢"
    : ev.verdict === "Perlu Hati-hati" ? "🟡" : "🔴";
  const p = ev.score.parts;
  const authority = c.mintAuthority === null || c.freezeAuthority === null
    ? "tidak diketahui"
    : "mint " + (c.mintAuthority ? "AKTIF" : "No") +
      " · freeze " + (c.freezeAuthority ? "AKTIF" : "No");
  const dbcLine = isDbc(c)
    ? "Progress DBC: " + (c.graduatedPool ||
        (c.bondingCurvePct !== null && c.bondingCurvePct >= 100)
        ? "sudah graduated/migrasi"
        : c.bondingCurvePct !== null
        ? c.bondingCurvePct.toFixed(1) + "% (band sehat " +
          CFG.dbcProgressMinPct + "-" + CFG.dbcProgressMaxPct + "%)"
        : "tidak terukur dari API")
    : "Progress DBC: bukan token DBC" +
      (c.launchpad ? " (launchpad " + safeText(c.launchpad, 24) + ")" : "");
  const blocks = [
    "<b>🔍 CEK CA " + icon + " " + escHtml(ev.verdict.toUpperCase()) +
      " · SKOR " + ev.score.total + "/100 · " + escText(c.symbol, 32) + "</b>\n" +
      "<i>Skor: likuiditas " + p.likuiditas + "/20 · mcap " + p.mcap +
      "/15 · volume " + p.volume + "/20 · tx " + p.tx +
      "/10 · umur/progress " + p.umurProgress + "/10 · holder " +
      p.holder + "/15 · organik " + p.organik + "/10</i>",
    section("Saran", bullet(escHtml(ev.suggestion) +
      " — relatif sehat = risiko rug lebih rendah, BUKAN aman 100%")),
  ];
  if (ev.rejects.length)
    blocks.push(section("Alasan tolak", bullets(ev.rejects)));
  if (ev.reasons.length)
    blocks.push(section("Kenapa lolos", bullets(ev.reasons)));
  if (ev.cautions.length)
    blocks.push(section("Hati-hati", bullets(ev.cautions)));
  blocks.push(
    section("Data kunci", [
      bullet("Likuiditas: " + fmtUsd(c.liq) + " · Mcap: " + fmtUsd(c.mcap)),
      bullet("Volume: 5m " + fmtUsd(c.vol5m) + " / 1j " + fmtUsd(c.vol1h)),
      bullet("Transaksi 5m: " + (c.tx5m ?? "?") +
        (c.buys5m !== null && c.sells5m !== null
          ? " (buy " + c.buys5m + " / sell " + c.sells5m + ")" : "")),
      bullet("Pair age: " + fmtAgeMin(ev.ageMin) + " · Dex: " +
        escText(c.dex, 24)),
      bullet("Harga: 5m " + fmtPct(c.price5m) + " / 1j " + fmtPct(c.price1h)),
      bullet(escHtml(dbcLine)),
    ].join("\n")),
    section("Keamanan", [
      bullet("Authority: " + authority),
      bullet("Top holders: " + (c.topHoldersPct?.toFixed(1) ?? "?") + "% (" +
        escText(c.topHoldersSource || "sumber tidak diketahui", 48) +
        "; API tidak menyatakan jumlah holder-nya, bukan klaim top10)"),
      bullet("Holders: " + (c.holders ?? "?") +
        " · Dev: " + (c.devPct?.toFixed(2) ?? "?") + "%" +
        " · Bots (Jupiter): " + (c.botsPct?.toFixed(1) ?? "?") + "%" +
        " · Organic: " + (c.organicScore?.toFixed(0) ?? "?")),
      bullet(escHtml(rugCheckLine(c))),
    ].join("\n")),
    clusterSection(c, true),
  );
  if (pools === null)
    blocks.push(section("Pool DLMM/DLMM Pro",
      bullet("Tidak terukur: API Meteora gagal dihubungi.")));
  else if (!pools.length)
    blocks.push(section("Pool DLMM/DLMM Pro",
      bullet("Tidak ada pool DLMM/DLMM Pro pair SOL tercatat di Meteora.")));
  else
    blocks.push(section("Pool DLMM/DLMM Pro (teratas volume)",
      pools.map((pool) => bullet(
        poolTypeLabel(pool) + " · umur " +
        fmtAgeMin(poolAgeMinOf(pool, nowMs)) +
        " · likuiditas " + fmtUsd(pool.liq) +
        " · activeTVL " + fmtUsd(pool.activeTvl) +
        " · vol 5m " + fmtUsd(pool.vol5m) + " / 30m " + fmtUsd(pool.vol30m) +
        " · fee/activeTVL " + (pool.feeActiveTvl30mPct !== null
          ? pool.feeActiveTvl30mPct.toFixed(4) + "%/30m" : "?") +
        " · bin step " + (pool.binStep ?? "tidak terukur") +
        "\n  Pool: <code>" + escHtml(pool.pool) + "</code>")).join("\n")));
  blocks.push(
    section("CA / Pool", [
      bullet("CA: <code>" + escHtml(c.token) + "</code>"),
      ...(c.pool ? [bullet("Pool pair terbaik: <code>" +
        escHtml(c.pool) + "</code>")] : []),
    ].join("\n")),
  );
  const links = [
    ["DexScreener", "https://dexscreener.com/solana/" +
      encodeURIComponent(c.pool || c.token)],
    ["GMGN", "https://gmgn.ai/sol/token/" + encodeURIComponent(c.token)],
    ["BubbleMaps", "https://app.bubblemaps.io/sol/token/" +
      encodeURIComponent(c.token)],
  ];
  if (pools && pools.length)
    links.push(["Meteora", "https://app.meteora.ag/dlmm/" +
      encodeURIComponent(pools[0].pool)]);
  blocks.push(
    section("Link", linkLine(links)),
    section("Sumber &amp; data kurang", [
      bullet("Sumber: DexScreener pair SOL terbaik + Jupiter + RugCheck + Meteora pool discovery"),
      bullet("Data masih kurang: " +
        escHtml(ev.missing.length ? ev.missing.join("; ") : "tidak ada")),
    ].join("\n")),
    "⚠️ Hasil cek CA, bukan saran beli. Token baru bisa rug walau lolos.",
  );
  return fitMessage(blocks);
}

// Analisis satu CA untuk fitur cek CA: enrich sama seperti alert
// trenches + RugCheck report penuh (cluster) + pool Meteora token
// itu, nilai dengan evaluate yang sama. Selalu menghasilkan
// pesan, walau red flag.
export async function analyzeCa(ca, fetcher = fetchJson, nowMs = Date.now()) {
  const c = blankCandidate(ca);
  c.sources = ["Cek CA"];
  const [, , pools] = await Promise.all([
    enrich(c, fetcher),
    fetchRugCheckReport(c, fetcher),
    fetchMeteoraTokenPools(ca, fetcher).catch(() => null),
  ]);
  const ev = evaluate(c, nowMs);
  if (c.rugReportFailed && !ev.missing.includes("RugCheck report (cluster)"))
    ev.missing.push("RugCheck report (cluster)");
  return { c, ev, pools, message: checkCaMessage(c, ev, pools, nowMs) };
}

// Ekstrak CA Solana dari teks/link. Base58 32-44 karakter yang
// berdiri sendiri (bukan potongan string lebih panjang), hasil
// decode tepat 32 byte. Link GMGN/BubbleMaps /token/<CA> dan
// DexScreener didahulukan urutan kemunculannya di teks.
const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function isValidMint(s) {
  if (typeof s !== "string" || !MINT_RE.test(s)) return false;
  let bytes = [0];
  for (const ch of s) {
    let carry = B58_ALPHABET.indexOf(ch);
    if (carry < 0) return false;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  let leading = 0;
  while (leading < s.length && s[leading] === "1") leading++;
  return leading + bytes.length === 32 ||
    (leading > 0 && leading + bytes.length - 1 === 32 && bytes[bytes.length - 1] === 0);
}
export function extractCa(text) {
  const matches = String(text || "")
    .match(/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g) || [];
  for (const m of matches) if (isValidMint(m)) return m;
  return null;
}

export const HELP_TEXT =
  "Kirim CA token Solana, kubalas analisis trenches + RugCheck + pool DLMM.\n" +
  "Boleh CA polos atau link DexScreener/GMGN yang memuat CA-nya.";

// Proses satu update Telegram. Hanya pemilik (chat id sama dengan
// tujuan alert) yang dilayani; chat lain diabaikan diam-diam.
// deps bisa diinjeksi untuk self-test.
export async function handleTelegramUpdate(update, deps = {}) {
  const ownerChat = String(deps.ownerChat ?? TG_CHAT);
  const send = deps.send || ((text) => sendTelegram(text));
  const analyze = deps.analyze || ((ca) => analyzeCa(ca));
  const nowMs = deps.nowMs ?? Date.now();
  const lastCaAt = deps.lastCaAt || new Map();
  const msg = update?.message || update?.edited_message;
  if (!msg || String(msg.chat?.id ?? "") !== ownerChat || !ownerChat)
    return "abaikan";
  const text = String(msg.text || msg.caption || "").trim();
  const ca = extractCa(text);
  if (!ca) {
    await send(HELP_TEXT);
    return "bantuan";
  }
  if (nowMs - (lastCaAt.get(ca) || 0) < 10_000) return "rate-limit";
  lastCaAt.set(ca, nowMs);
  try {
    const { message } = await analyze(ca);
    await send(message);
    return "cek-ca";
  } catch (e) {
    console.error("cek CA gagal: " +
      String(e?.message || e).slice(0, 200));
    await send("Cek CA gagal: data token tidak bisa diambil sekarang. " +
      "Coba lagi sebentar lagi.");
    return "gagal";
  }
}

// ------------------------------------------------- 💧 digest pool basah
// Daftar pool DLMM/DLMM Pro pair SOL terbasah tiap 30 menit.
// Universe: TVL >= $10rb, activeTVL >= $5rb, volume30 >= $5rb,
// fee/activeTVL terukur. Skor 0-100: fee/activeTVL 40 (bobot
// terbesar), volume30/activeTVL 20, tx30 15, activeTVL sweet
// spot 10, stabilitas harga 30m 15 (sideways dapat poin,
// trending ekstrem kurang). Info saja, bukan saran masuk.
export function wetPoolScore(c) {
  const fee = logPts(c.feeActiveTvl30mPct, 0.01, 1.0, 40);
  const ratio = c.vol30m !== null && c.activeTvl
    ? c.vol30m / c.activeTvl : null;
  const volRatio = logPts(ratio, 0.05, 1.0, 20);
  const tx = logPts(c.tx30m, 30, 1000, 15);
  let active = 0;
  if (c.activeTvl !== null && c.activeTvl > 0) {
    active = c.activeTvl <= 50_000
      ? logPts(c.activeTvl, CFG.wetActiveTvlMinUsd, 20_000, 10)
      : Math.max(3, 10 - Math.log10(c.activeTvl / 50_000) * 6);
  }
  let stability = 0;
  if (c.price30m !== null) {
    const a = Math.abs(c.price30m);
    stability += a <= 2 ? 8 : a <= 5 ? 6.5 : a <= 10 ? 4 : a <= 20 ? 1.5 : 0;
  }
  if (c.volatility30m !== null) {
    const v = c.volatility30m;
    stability += v <= 1 ? 7 : v <= 3 ? 5.5 : v <= 5 ? 3 : v <= 8 ? 1 : 0;
  }
  const parts = {
    fee: Math.round(fee), volume: Math.round(volRatio),
    tx: Math.round(tx), activeTvl: Math.round(active),
    stabilitas: Math.round(stability),
  };
  const total = Math.max(0, Math.min(100,
    Object.values(parts).reduce((a, b) => a + b, 0)));
  return { total, parts };
}
export function wetPoolLabels(c) {
  const printing = c.feeActiveTvl30mPct !== null &&
    c.feeActiveTvl30mPct >= CFG.wetPrintingFeePct;
  const sideways = c.price30m !== null && Math.abs(c.price30m) <= 5 &&
    c.volatility30m !== null && c.volatility30m <= 3;
  const label = printing && sideways ? "SIDEWAYS BASAH"
    : printing ? "PRINTING" : sideways ? "SIDEWAYS" : "TRENDING";
  return { printing, sideways, label };
}
export function rankWetPools(list, topN = CFG.wetDigestTopN) {
  const universe = list.filter((c) =>
    c.token && MINT_RE.test(c.token) && c.pool &&
    NEW_POOL_TYPES.has(c.poolType) && c.pairSol === true &&
    !isStableToken(c) &&
    c.liq !== null && c.liq >= CFG.wetTvlMinUsd &&
    c.activeTvl !== null && c.activeTvl >= CFG.wetActiveTvlMinUsd &&
    c.vol30m !== null && c.vol30m >= CFG.wetVol30MinUsd &&
    c.feeActiveTvl30mPct !== null);
  const ranked = universe
    .map((c) => ({ c, score: wetPoolScore(c), labels: wetPoolLabels(c) }))
    .sort((a, b) => b.score.total - a.score.total ||
      (b.c.feeActiveTvl30mPct || 0) - (a.c.feeActiveTvl30mPct || 0));
  return { universe: universe.length, ranked: ranked.slice(0, topN),
    printing: ranked.filter((r) => r.labels.printing).length };
}
export async function fetchWetPools(fetcher = fetchJson) {
  const jobs = ["dlmm", "dlmm_pro"].map((poolType) => {
    const filters = "pool_type=" + poolType + "&&volume>=" +
      CFG.wetVol30MinUsd;
    const url = "https://pool-discovery-api.datapi.meteora.ag/pools" +
      "?page_size=200&timeframe=30m&category=trending&filter_by=" +
      encodeURIComponent(filters);
    return fetcher(url);
  });
  const settled = await Promise.allSettled(jobs);
  const byPool = new Map();
  let ok = 0;
  for (const r of settled) {
    if (r.status !== "fulfilled") continue;
    ok++;
    for (const p of (Array.isArray(r.value?.data) ? r.value.data : [])) {
      if (!p || typeof p !== "object") continue;
      const c = meteoraPool(p, "30m");
      if (!c.token || !MINT_RE.test(c.token) || !c.pool) continue;
      if (!byPool.has(c.pool)) byPool.set(c.pool, c);
      else mergeCandidate(byPool.get(c.pool), c);
    }
  }
  if (!ok) return null;
  return [...byPool.values()];
}
const fmtWib = (nowMs) => new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit",
  hour12: false,
}).format(new Date(nowMs)).replace(":", ".");
export function wetDigestMessage(result, nowMs) {
  const { universe, ranked, printing } = result;
  const blocks = [
    "<b>💧 POOL BASAH — TOP " + ranked.length + " · " +
      fmtWib(nowMs) + " WIB</b>\n" +
      "<i>DLMM/DLMM Pro pair SOL · TVL ≥ " + fmtUsd(CFG.wetTvlMinUsd) +
      " · activeTVL ≥ " + fmtUsd(CFG.wetActiveTvlMinUsd) +
      " · vol30 ≥ " + fmtUsd(CFG.wetVol30MinUsd) +
      " · universe " + universe + " pool</i>",
  ];
  if (!ranked.length) {
    blocks.push("Tidak ada pool yang memenuhi universe digest sekarang " +
      "(TVL/activeTVL/volume30 di bawah ambang atau fee tidak terukur).");
  } else {
    if (!printing)
      blocks.push("Belum ada yang printing (fee/activeTVL semua di bawah " +
        CFG.wetPrintingFeePct + "%/30m); ini daftar teratas apa adanya.");
    ranked.forEach((r, i) => {
      const c = r.c;
      const lines = [
        (i + 1) + ". <b>" + escText(c.symbol, 24) + "-SOL</b> · skor <b>" +
          r.score.total + "</b>/100 · <b>" + r.labels.label + "</b> · " +
          poolTypeLabel(c),
        bullet("fee/activeTVL " +
          (c.feeActiveTvl30mPct !== null
            ? c.feeActiveTvl30mPct.toFixed(4) + "%/30m" : "?") +
          " · vol30 " + fmtUsd(c.vol30m) +
          " · tx30 " + (c.tx30m ?? "?") +
          " · harga30m " + fmtPct(c.price30m) +
          " · volatilitas " +
          (c.volatility30m !== null ? c.volatility30m.toFixed(2) : "?")),
        bullet("TVL " + fmtUsd(c.liq) + " · activeTVL " +
          fmtUsd(c.activeTvl) + " · mcap " + fmtUsd(c.mcap) +
          " · bin step " + (c.binStep ?? "tidak terukur") +
          " · " + linkLine([["Meteora",
            "https://app.meteora.ag/dlmm/" + encodeURIComponent(c.pool)]])),
      ];
      if (i === 0)
        lines.push(bullet("CA: <code>" + escHtml(c.token) + "</code>"));
      blocks.push(lines.join("\n"));
    });
  }
  blocks.push("⚠️ Digest info saja, bukan saran masuk. Pool basah yang " +
    "lagi trending bisa dump; fee tinggi sering berarti harga bergerak keras.");
  return fitMessage(blocks);
}
// Jadwal digest: belum pernah kirim (0) = belum jatuh tempo, tick
// pertama memasang baseline waktu start; sesudah itu jatuh tempo
// tiap interval dari kiriman terakhir di state.
export const wetDigestDue = (lastSentAt, nowMs,
  intervalMs = CFG.wetDigestIntervalMs) =>
  intervalMs > 0 && lastSentAt > 0 && nowMs - lastSentAt >= intervalMs;
export async function buildWetDigest(nowMs, fetcher = fetchJson) {
  const pools = await fetchWetPools(fetcher);
  if (pools === null) return null;
  const result = rankWetPools(pools);
  return { result, message: wetDigestMessage(result, nowMs) };
}

// --------------------------------------------------------------- Telegram
// Teks polos dari pesan HTML untuk fallback: link dipertahankan sebagai
// "Label: URL", tag lain dibuang, entity dikembalikan.
export function stripHtml(html) {
  return String(html)
    .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, "$2: $1")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}
async function postTelegram(payload, fetcher, token) {
  return fetcher("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
}
async function sendTelegram(text, fetcher = fetch, token = TG_TOKEN, chat = TG_CHAT) {
  if (!token || !chat) throw new Error("TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID belum diisi");
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await postTelegram(
        { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true },
        fetcher, token);
      if (res.ok) return true;
      if (res.status === 400) {
        // Telegram menolak HTML-nya: kirim ulang teks polos agar notif
        // tidak hilang.
        const plain = await postTelegram(
          { chat_id: chat, text: stripHtml(text), disable_web_page_preview: true },
          fetcher, token);
        if (plain.ok) return true;
        throw new Error("Telegram HTTP " + plain.status + " (fallback polos)");
      }
      throw new Error("Telegram HTTP " + res.status);
    } catch (e) { lastErr = e; await sleep(1000); }
  }
  throw lastErr;
}

// Polling Telegram untuk fitur cek CA. Jalan bersamaan loop scan
// dalam satu proses PM2; lock scan tidak dipakai di sini dan
// polling tidak menghalangi scan. Offset disimpan di state agar
// pesan lama tidak diproses ulang setelah restart. Token tidak
// pernah dicetak (redactUrl).
export async function pollTelegramOnce(offset, deps = {}) {
  const token = deps.token ?? TG_TOKEN;
  const fetcher = deps.fetcher || fetch;
  const handle = deps.handle ||
    ((u) => handleTelegramUpdate(u, deps.handleDeps));
  const url = "https://api.telegram.org/bot" + token +
    "/getUpdates?timeout=25&allowed_updates=" +
    encodeURIComponent(JSON.stringify(["message"])) +
    (offset > 0 ? "&offset=" + offset : "");
  const res = await fetcher(url, { signal: AbortSignal.timeout(35_000) });
  if (!res.ok) {
    const err = new Error("Telegram getUpdates HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const updates = Array.isArray(data?.result) ? data.result : [];
  let next = offset;
  for (const u of updates) {
    if (Number.isFinite(u?.update_id)) next = Math.max(next, u.update_id + 1);
    try { await handle(u); }
    catch (e) {
      console.error("proses update telegram gagal: " +
        String(e?.message || e).slice(0, 200));
    }
  }
  return next;
}
async function pollingLoop(stopState) {
  if (!TG_TOKEN || !TG_CHAT) {
    console.log("polling cek CA mati: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID belum diisi");
    return;
  }
  let offset = loadState().tgOffset || 0;
  const lastCaAt = new Map();
  let backoffMs = 5_000;
  console.log("polling cek CA mulai, offset " + offset);
  while (!stopState.stop) {
    try {
      const next = await pollTelegramOnce(offset, {
        handleDeps: { lastCaAt },
      });
      if (next !== offset) { offset = next; persistTgOffset(offset); }
      backoffMs = 5_000;
    } catch (e) {
      const status = e?.status;
      console.error("polling telegram gagal" +
        (status ? " HTTP " + status : "") + ": " +
        String(e?.message || e).slice(0, 160) +
        " — coba lagi " + Math.round(backoffMs / 1000) + " dtk");
      // 409 = ada poller lain memakai bot yang sama; mundur lebih lama.
      await sleep(status === 409 ? Math.max(backoffMs, 30_000) : backoffMs);
      backoffMs = Math.min(60_000, backoffMs * 2);
    }
  }
  console.log("polling cek CA berhenti");
}

// ------------------------------------------------------------------- scan
export async function scan(nowMs, fetcher = fetchJson) {
  const jobs = [
    ["meteora-damm_v2-trending-1h", () => fetchMeteora("damm_v2", "trending", "1h", fetcher)],
    ["meteora-damm_v2-trending-5m", () => fetchMeteora("damm_v2", "trending", "5m", fetcher)],
    ["meteora-dlmm-trending-1h", () => fetchMeteora("dlmm", "trending", "1h", fetcher)],
    ["meteora-dlmm-trending-5m", () => fetchMeteora("dlmm", "trending", "5m", fetcher)],
    ["meteora-damm_v2-new-1h", () => fetchMeteora("damm_v2", "new", "1h", fetcher)],
    ["meteora-dlmm-new-1h", () => fetchMeteora("dlmm", "new", "1h", fetcher)],
    ["meteora-dlmm-newpool-1h", () => fetchMeteoraNewDlmm("1h", fetcher, "dlmm")],
    ["meteora-dlmm-newpool-5m", () => fetchMeteoraNewDlmm("5m", fetcher, "dlmm")],
    ["meteora-dlmm_pro-newpool-1h", () => fetchMeteoraNewDlmm("1h", fetcher, "dlmm_pro")],
    ["meteora-dlmm_pro-newpool-5m", () => fetchMeteoraNewDlmm("5m", fetcher, "dlmm_pro")],
    ["gecko-new", () => fetchGecko("new_pools", fetcher)],
    ["gecko-trending", () => fetchGecko("trending_pools", fetcher)],
    ["dex-tokens", () => fetchDexTokens(fetcher)],
  ];
  const settled = await Promise.allSettled(jobs.map(([, fn]) => fn()));
  const discovery = {};
  const byToken = new Map();
  const newPoolByPool = new Map();
  settled.forEach((r, i) => {
    const name = jobs[i][0];
    if (r.status !== "fulfilled") {
      discovery[name] = "gagal:" + String(r.reason?.message || r.reason).slice(0, 60);
      return;
    }
    discovery[name] = r.value.length;
    for (const c of r.value) {
      // Salinan per pool untuk tipe new pool, sebelum merge per token.
      if (name.includes("-newpool-") && c.pool) {
        const copy = { ...c, sources: [...c.sources] };
        if (!newPoolByPool.has(c.pool)) newPoolByPool.set(c.pool, copy);
        else mergeCandidate(newPoolByPool.get(c.pool), copy);
      }
      if (!byToken.has(c.token)) byToken.set(c.token, c);
      else mergeCandidate(byToken.get(c.token), c);
    }
  });
  const gmgn = await fetchGmgn(fetcher);
  discovery.gmgn = gmgn.status;
  const all = [...byToken.values()];
  const stage1 = [];
  const stage1Rejected = {};
  for (const c of all) {
    const r = stage1Reject(c, nowMs);
    if (r) stage1Rejected[r] = (stage1Rejected[r] || 0) + 1;
    else stage1.push(c);
  }
  stage1.sort((a, b) => stage1Rank(b) - stage1Rank(a));
  const toEnrich = stage1.slice(0, CFG.enrichMax);
  for (const c of toEnrich) {
    await enrich(c, fetcher);
    const g = gmgn.byToken.get(c.token);
    if (g) {
      c.sniperPct = c.sniperPct ?? g.sniperPct;
      c.sniperCount = c.sniperCount ?? g.sniperCount;
      c.bundlerHoldPct = c.bundlerHoldPct ?? g.bundlerHoldPct;
    }
    c.ev = evaluate(c, nowMs);
  }
  const passed = toEnrich
    .filter((c) => c.ev.verdict !== "Red Flag Tinggi")
    .sort((a, b) => b.ev.score.total - a.ev.score.total);
  const rejected = toEnrich.filter((c) => c.ev.verdict === "Red Flag Tinggi");
  const reasonCounts = {};
  for (const c of rejected) {
    const first = c.ev.rejects[0] || "red flag";
    const cat = first.split(" ")[0].toLowerCase();
    reasonCounts[cat] = (reasonCounts[cat] || 0) + 1;
  }
  const nearest = rejected
    .slice()
    .sort((a, b) => b.ev.score.total - a.ev.score.total)[0] || null;

  // 🆕 NEW POOL DLMM/DLMM Pro: dinilai per pool dari discovery new.
  const npAll = [...newPoolByPool.values()];
  const npStage1 = [];
  const npStage1Rejected = {};
  for (const c of npAll) {
    const r = newPoolStage1Reject(c, nowMs);
    if (r) npStage1Rejected[r] = (npStage1Rejected[r] || 0) + 1;
    else npStage1.push(c);
  }
  npStage1.sort((a, b) => newPoolRank(b) - newPoolRank(a));
  const npEnrich = npStage1.slice(0, CFG.newPoolEnrichMax);
  for (const c of npEnrich) {
    await enrichNewPool(c, fetcher);
    const g = gmgn.byToken.get(c.token);
    if (g) {
      c.sniperPct = c.sniperPct ?? g.sniperPct;
      c.sniperCount = c.sniperCount ?? g.sniperCount;
      c.bundlerHoldPct = c.bundlerHoldPct ?? g.bundlerHoldPct;
    }
    c.npEv = evaluateNewPool(c, nowMs);
  }
  const npPassed = npEnrich
    .filter((c) => c.npEv.label !== null)
    .sort((a, b) => b.npEv.score.total - a.npEv.score.total);
  const npRejected = npEnrich.filter((c) => c.npEv.label === null);
  const npReasonCounts = {};
  for (const c of npRejected) {
    const cat = (c.npEv.rejects[0] || "ditolak").split(" ")[0].toLowerCase();
    npReasonCounts[cat] = (npReasonCounts[cat] || 0) + 1;
  }
  const npNearest = npRejected.slice()
    .sort((a, b) => b.npEv.score.total - a.npEv.score.total)[0] || null;
  const npNearestStage1 = npAll
    .filter((c) => c.pairSol === true && newPoolStage1Reject(c, nowMs) !== null)
    .sort((a, b) => newPoolRank(b) - newPoolRank(a))[0] || null;
  if (npNearestStage1)
    npNearestStage1.npStage1Reason = newPoolStage1Reject(npNearestStage1, nowMs);
  const newPool = { candidates: npAll.length, stage1: npStage1.length,
    stage1Rejected: npStage1Rejected, enriched: npEnrich.length,
    passed: npPassed, rejected: npRejected,
    reasonCounts: npReasonCounts, nearest: npNearest,
    nearestStage1: npNearestStage1 };
  return { discovery, candidates: all.length, stage1: stage1.length,
    stage1Rejected, enriched: toEnrich.length, passed, rejected,
    reasonCounts, nearest, newPool };
}

async function tick({ dryRun = false } = {}) {
  const nowMs = Date.now();
  const state = loadState();
  const r = await scan(nowMs);
  const disc = Object.entries(r.discovery)
    .map(([k, v]) => k + "=" + v).join(" ");
  const reasons = Object.entries(r.reasonCounts)
    .sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([k, v]) => k + "=" + v).join(" ");
  const near = r.nearest
    ? " · terdekat " + safeText(r.nearest.symbol, 24) + " skor " +
      r.nearest.ev.score.total + " liq " + fmtUsd(r.nearest.liq) +
      " mcap " + fmtUsd(r.nearest.mcap) + " vol5m " + fmtUsd(r.nearest.vol5m) +
      " vol1j " + fmtUsd(r.nearest.vol1h) + " tx5m " + (r.nearest.tx5m ?? "?") +
      " age " + fmtAgeMin(r.nearest.ev.ageMin) +
      " ditolak: " + r.nearest.ev.rejects.join("; ")
    : "";
  const np = r.newPool;
  const npReasons = Object.entries({ ...np.stage1Rejected, ...np.reasonCounts })
    .sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([k, v]) => k + "=" + v).join(" ");
  const npNear = np.nearest
    ? " · terdekat " + safeText(np.nearest.symbol, 24) + " skor " +
      np.nearest.npEv.score.total + " umur " +
      np.nearest.npEv.ageMin?.toFixed(0) + "mnt liq " + fmtUsd(np.nearest.liq) +
      " mcap " + fmtUsd(np.nearest.mcap) + " vol5m " + fmtUsd(np.nearest.vol5m) +
      " tx5m " + (np.nearest.tx5m ?? "?") +
      " ditolak: " + np.nearest.npEv.rejects.join("; ")
    : np.nearestStage1
    ? " · terdekat " + safeText(np.nearestStage1.symbol, 24) + " umur " +
      poolAgeMinOf(np.nearestStage1, nowMs)?.toFixed(0) + "mnt liq " +
      fmtUsd(np.nearestStage1.liq) + " mcap " + fmtUsd(np.nearestStage1.mcap) +
      " vol5m " + fmtUsd(np.nearestStage1.vol5m) +
      " tx5m " + (np.nearestStage1.tx5m ?? "?") +
      " ditolak tahap awal: " + np.nearestStage1.npStage1Reason
    : "";
  console.log(new Date(nowMs).toISOString() + " scan discovery[" + disc +
    "] kandidat=" + r.candidates + " tahap1=" + r.stage1 +
    " enrich=" + r.enriched + " lolos=" + r.passed.length +
    " redflag=" + r.rejected.length + " alasan: " + reasons + near);
  console.log("newpool kandidat=" + np.candidates + " tahap1=" + np.stage1 +
    " enrich=" + np.enriched + " lolos=" + np.passed.length +
    " ditolak=" + np.rejected.length + " alasan: " + npReasons + npNear);
  const toSend = r.passed
    .filter((c) => dryRun || !inCooldown(state, c, nowMs))
    .slice(0, CFG.maxPerScan);
  // Token sama tidak dobel: trenches didahulukan, new pool token
  // yang lolos trenches scan ini ditekan.
  const trenchesTokens = new Set(r.passed.map((c) => c.token));
  const npToSend = np.passed
    .filter((c) => !trenchesTokens.has(c.token))
    .filter((c) => dryRun || !inCooldownNewPool(state, c, nowMs))
    .slice(0, CFG.newPoolMaxPerScan);
  if (dryRun) {
    for (const c of toSend)
      console.log("--- DRY-RUN alert trenches (tidak dikirim) ---\n" +
        alertMessage(c, c.ev, nowMs));
    for (const c of npToSend)
      console.log("--- DRY-RUN alert new pool (tidak dikirim) ---\n" +
        newPoolMessage(c, c.npEv, nowMs));
    try {
      const digest = await buildWetDigest(nowMs);
      console.log("--- DRY-RUN digest pool basah (tidak dikirim) ---\n" +
        (digest ? digest.message : "digest tidak terukur: API Meteora gagal"));
    } catch (e) {
      console.log("--- DRY-RUN digest pool basah gagal: " +
        String(e?.message || e).slice(0, 160));
    }
    return r;
  }
  let sent = 0;
  for (const c of toSend) {
    try {
      await sendTelegram(alertMessage(c, c.ev, nowMs));
      state.alerted[c.token] = nowMs;
      sent++;
      console.log("alert terkirim " + safeText(c.symbol, 24) + " " +
        c.ev.verdict + " skor " + c.ev.score.total);
    } catch (e) {
      console.error("gagal kirim alert " + safeText(c.symbol, 24) + ": " +
        String(e?.message || e).slice(0, 200));
    }
  }
  for (const c of npToSend) {
    try {
      await sendTelegram(newPoolMessage(c, c.npEv, nowMs));
      state.alertedNewPool[c.pool] = nowMs;
      sent++;
      console.log("alert new pool terkirim " + safeText(c.symbol, 24) + " " +
        c.npEv.label + " skor " + c.npEv.score.total);
    } catch (e) {
      console.error("gagal kirim alert new pool " + safeText(c.symbol, 24) + ": " +
        String(e?.message || e).slice(0, 200));
    }
  }
  // 💧 Digest pool basah tiap interval. Belum pernah kirim:
  // pasang baseline sekarang, kirim pertama satu interval lagi.
  // Gagal fetch/kirim: jadwal tidak dimajukan, dicoba tick berikut.
  if (!state.wetDigestLastSentAt) {
    state.wetDigestLastSentAt = nowMs;
    console.log("digest pool basah: baseline dipasang, kirim pertama " +
      Math.round(CFG.wetDigestIntervalMs / 60000) + " mnt lagi");
  } else if (wetDigestDue(state.wetDigestLastSentAt, nowMs)) {
    try {
      const digest = await buildWetDigest(nowMs);
      if (!digest) {
        console.error("digest pool basah gagal: API Meteora tidak menjawab");
      } else {
        await sendTelegram(digest.message);
        state.wetDigestLastSentAt = nowMs;
        sent++;
        console.log("digest pool basah terkirim: universe " +
          digest.result.universe + " pool, printing " +
          digest.result.printing + ", teratas " +
          (digest.result.ranked[0]
            ? safeText(digest.result.ranked[0].c.symbol, 24) + " skor " +
              digest.result.ranked[0].score.total
            : "tidak ada"));
      }
    } catch (e) {
      console.error("gagal kirim digest pool basah: " +
        String(e?.message || e).slice(0, 200));
    }
  }
  for (const [k, v] of Object.entries(state.alerted))
    if (nowMs - v > CFG.cooldownMs * 4) delete state.alerted[k];
  for (const [k, v] of Object.entries(state.alertedNewPool))
    if (nowMs - v > CFG.newPoolCooldownMs * 4) delete state.alertedNewPool[k];
  state.ticks++;
  const disk = loadState();
  state.tgOffset = Math.max(state.tgOffset || 0, disk.tgOffset || 0);
  state.wetDigestLastSentAt = Math.max(state.wetDigestLastSentAt || 0,
    disk.wetDigestLastSentAt || 0);
  saveState(state);
  return { ...r, sent };
}

async function loop() {
  const stopState = { stop: false };
  process.on("SIGTERM", () => { stopState.stop = true; });
  process.on("SIGINT", () => { stopState.stop = true; });
  console.log("loop mulai, scan tiap " + CFG.loopIntervalMs / 1000 + " detik");
  // Polling cek CA jalan bersamaan, tidak menunggu lock scan.
  const polling = pollingLoop(stopState)
    .catch((e) => console.error("polling cek CA berhenti karena error: " +
      String(e?.message || e).slice(0, 200)));
  while (!stopState.stop) {
    const lock = acquireLock();
    if (!lock) console.log("tick dilewati: lock dipegang proses lain");
    else {
      const heartbeat = setInterval(() => touchLock(lock), 30_000);
      try { await tick(); }
      catch (e) { console.error("tick gagal: " + String(e?.message || e).slice(0, 300)); }
      finally { clearInterval(heartbeat); releaseLock(lock); }
    }
    for (let waited = 0; waited < CFG.loopIntervalMs && !stopState.stop; waited += 500)
      await sleep(Math.min(500, CFG.loopIntervalMs - waited));
  }
  console.log("loop berhenti bersih");
  // Polling long-poll bisa butuh sampai 25 dtk untuk sadar stop;
  // jangan tahan shutdown PM2 lebih dari itu.
  await Promise.race([polling, sleep(26_000)]);
}

// -------------------------------------------------------------- self-test
async function selfTest() {
  let pass = 0, fail = 0;
  const eq = (name, got, want) => {
    if (got === want) pass++;
    else { fail++; console.log("GAGAL " + name + ": dapat " +
      JSON.stringify(got) + ", mau " + JSON.stringify(want)); }
  };
  const now = 1_800_000_000_000;
  const good = () => {
    const c = blankCandidate("TokenMint1111111111111111111111111111111111");
    Object.assign(c, {
      symbol: "TOK", pool: "Pool111111111111111111111111111111111111111",
      dex: "meteora-dbc", sources: ["GeckoTerminal"], pairSol: true,
      liq: 30_000, mcap: 150_000, vol5m: 8_000, vol1h: 60_000,
      tx5m: 120, buys5m: 70, sells5m: 50, price5m: 4, price1h: 25,
      createdAtMs: now - 90 * 60000, holders: 900,
      topHoldersPct: 30, topHoldersSource: "Jupiter audit.topHoldersPercentage",
      devPct: 2, botsPct: 10, organicScore: 80,
      mintAuthority: false, freezeAuthority: false,
      launchpad: "met-dbc", bondingCurvePct: 55,
      bundlerHoldPct: 5, bundlerNowPct: 2, bundlerCount: 3,
      sniperPct: 2, insiderPct: 3, organicVolShare1hPct: 50,
      rugScore: 10, rugRisks: [], rugLpLockedPct: 80,
    });
    return c;
  };
  const evGood = evaluate(good(), now);
  eq("kandidat sehat lolos", evGood.verdict, "Relatif Sehat");
  eq("skor sehat >=70", evGood.score.total >= 70, true);
  eq("saran sehat", evGood.suggestion, "Bisa dipantau");
  eq("komponen skor maks", evGood.score.parts.likuiditas <= 20 &&
    evGood.score.parts.mcap <= 15 && evGood.score.parts.volume <= 20 &&
    evGood.score.parts.tx <= 10 && evGood.score.parts.umurProgress <= 10 &&
    evGood.score.parts.holder <= 15 && evGood.score.parts.organik <= 10, true);

  const cases = [
    ["likuiditas kecil", (c) => { c.liq = 5_000; }],
    ["mcap di bawah band", (c) => { c.mcap = 10_000; }],
    ["mcap di atas band", (c) => { c.mcap = 900_000; }],
    ["volume 5m lemah", (c) => { c.vol5m = 500; }],
    ["volume 1j lemah", (c) => { c.vol1h = 5_000; }],
    ["tx sedikit", (c) => { c.tx5m = 10; }],
    ["pair terlalu baru", (c) => { c.createdAtMs = now - 5 * 60000; }],
    ["pair terlalu tua", (c) => { c.createdAtMs = now - 72 * 3600000; }],
    ["progress DBC rendah", (c) => { c.bondingCurvePct = 10; }],
    ["progress DBC tinggi", (c) => { c.bondingCurvePct = 90; }],
    ["mint authority aktif", (c) => { c.mintAuthority = true; }],
    ["freeze authority aktif", (c) => { c.freezeAuthority = true; }],
    ["authority tidak diketahui", (c) => { c.mintAuthority = null; }],
    ["top holders konsentrasi", (c) => { c.topHoldersPct = 65; }],
    ["top holders tidak diketahui", (c) => { c.topHoldersPct = null; }],
    ["likuiditas kecil vs volume", (c) => { c.liq = 10_000; c.vol1h = 200_000; }],
    ["bundler besar", (c) => { c.bundlerHoldPct = 35; }],
    ["sniper besar", (c) => { c.sniperPct = 20; }],
    ["insider besar", (c) => { c.insiderPct = 40; }],
    ["vertikal lalu dump", (c) => { c.price1h = 180; c.price5m = -20; }],
    ["dump 5m", (c) => { c.price5m = -40; }],
    ["organik lemah", (c) => { c.organicScore = 10; }],
    ["bots tinggi", (c) => { c.botsPct = 60; }],
    ["dev besar", (c) => { c.devPct = 25; }],
    ["pair bukan SOL", (c) => { c.pairSol = false; }],
    ["RugCheck danger", (c) => {
      c.rugRisks = [{ name: "Mint Authority still enabled", level: "danger" }]; }],
  ];
  for (const [name, mutate] of cases) {
    const c = good(); mutate(c);
    eq(name + " -> Red Flag Tinggi", evaluate(c, now).verdict, "Red Flag Tinggi");
  }
  // Perlu hati-hati: lolos keras tapi ada caution / skor sedang.
  const caution = good(); caution.topHoldersPct = 45;
  eq("top holders 45% hati-hati", evaluate(caution, now).verdict, "Perlu Hati-hati");
  eq("saran hati-hati", evaluate(caution, now).suggestion, "Hanya untuk pantau volume");
  const dbcUnknown = good(); dbcUnknown.bondingCurvePct = null;
  const evDbc = evaluate(dbcUnknown, now);
  eq("DBC progress tidak terukur hati-hati", evDbc.verdict, "Perlu Hati-hati");
  eq("DBC progress masuk data kurang",
    evDbc.missing.includes("progress DBC"), true);
  const graduated = good();
  graduated.bondingCurvePct = 100;
  graduated.graduatedPool = "GradPool11111111111111111111111111111111111";
  eq("DBC graduated tidak ditolak progress",
    evaluate(graduated, now).rejects.length, 0);
  const nonDbc = good();
  nonDbc.launchpad = "pump.fun"; nonDbc.dex = "pumpswap";
  nonDbc.bondingCurvePct = 95;
  eq("non-DBC progress tidak dipakai",
    evaluate(nonDbc, now).rejects.length, 0);
  const noSniper = good(); noSniper.sniperPct = null; noSniper.sniperCount = null;
  eq("sniper tidak terukur dinyatakan",
    evaluate(noSniper, now).missing.some((m) => m.includes("sniper tidak terukur")), true);
  // RugCheck: warn = hati-hati, gagal fetch = data kurang.
  const rugWarn = good();
  rugWarn.rugScore = 16; rugWarn.rugLpLockedPct = 46.7;
  rugWarn.rugRisks = [{ name: "Low amount of LP Providers", level: "warn" }];
  const evRugWarn = evaluate(rugWarn, now);
  eq("RugCheck warn hati-hati", evRugWarn.verdict, "Perlu Hati-hati");
  eq("RugCheck warn jadi caution",
    evRugWarn.cautions.some((x) => x.includes("RugCheck warn")), true);
  const rugFail = good(); rugFail.rugRisks = null; rugFail.rugScore = null;
  await fetchRugCheck(rugFail, async () => { throw new Error("HTTP 500"); });
  eq("RugCheck fetch gagal ditandai", rugFail.rugFailed, true);
  const evRugFail = evaluate(rugFail, now);
  eq("RugCheck tidak terukur caution",
    evRugFail.cautions.includes("RugCheck tidak terukur"), true);
  eq("RugCheck tidak terukur data kurang",
    evRugFail.missing.includes("RugCheck"), true);
  const rugParsed = good();
  applyRugCheck(rugParsed, { score_normalised: 16, lpLockedPct: 46.68,
    risks: [{ name: "Low amount of LP Providers", level: "warn" }] });
  eq("RugCheck parse skor", rugParsed.rugScore, 16);
  eq("RugCheck parse risiko", rugParsed.rugRisks[0].level, "warn");
  // Cluster proxy data gratis: kesimpulan + report penuh cek CA.
  eq("cluster rendah kandidat sehat", clusterAssessment(good()).level, "Rendah");
  const clusterSedang = good(); clusterSedang.topHoldersPct = 45;
  eq("cluster sedang top 45%", clusterAssessment(clusterSedang).level, "Sedang");
  const clusterTinggi = good();
  clusterTinggi.bundlerHoldPct = 40.3; clusterTinggi.botsPct = 27.1;
  clusterTinggi.organicVolShare1hPct = 3.1;
  eq("cluster tinggi bundler+bots+wash",
    clusterAssessment(clusterTinggi).level, "Tinggi");
  eq("cluster alasan bundler ATH",
    clusterAssessment(clusterTinggi).reasons.some((r) =>
      r.includes("bundler ATH 40.3%")), true);
  eq("cluster data hilang tidak terukur",
    clusterAssessment(blankCandidate(good().token)).level, "Tidak terukur");
  const rugReport = good();
  applyRugCheckReport(rugReport, {
    score_normalised: 16, risks: [],
    topHolders: [
      { pct: 6.8, insider: true }, { pct: 4.7, insider: false },
      { pct: 2.8, insider: true }, { pct: 2.8, insider: false },
      { pct: 2.4, insider: false }, { pct: 2.0, insider: false },
      { pct: 1.8, insider: false }, { pct: 1.6, insider: false },
      { pct: 1.5, insider: false }, { pct: 1.4, insider: false },
      { pct: 1.2, insider: true },
    ],
  });
  eq("RugCheck report top-10 %",
    Math.round(rugReport.rugTop10Pct * 10) / 10, 27.8);
  eq("RugCheck report insider count", rugReport.rugInsiderCount, 3);
  eq("RugCheck report insider %",
    Math.round(rugReport.rugInsiderPct * 10) / 10, 10.8);
  const rugReportFail = good();
  await fetchRugCheckReport(rugReportFail,
    async () => { throw new Error("HTTP 500"); });
  eq("RugCheck report gagal ditandai", rugReportFail.rugReportFailed, true);
  const clusterMsg = clusterSection(rugReport, true);
  eq("cluster section judul proxy",
    clusterMsg.includes("<b>Cluster (proxy data gratis)</b>"), true);
  eq("cluster section bukan BubbleMaps",
    clusterMsg.includes("bukan peta cluster BubbleMaps"), true);
  eq("cluster section bundler sekarang+ATH",
    clusterMsg.includes("3 bundle") &&
    clusterMsg.includes("pegang sekarang 2.0%") &&
    clusterMsg.includes("ATH 5.0%"), true);
  eq("cluster section insider RugCheck",
    clusterMsg.includes("3 wallet insider, total 10.8%"), true);
  eq("cluster section top-10 RugCheck",
    clusterMsg.includes("top-10 RugCheck 27.8%"), true);
  eq("cluster section alert tanpa report RugCheck",
    clusterSection(good()).includes("RugCheck top holders"), false);
  eq("cluster section data hilang dinyatakan",
    clusterSection(blankCandidate(good().token), true)
      .includes("tidak terukur"), true);

  // Parser discovery/enrich.
  const met = meteoraPool({
    pool_address: "PoolX", pool_type: "damm_v2", tvl: 20000, volume: 30000,
    swap_count: 90, pool_price_change_pct: 5, pool_created_at: now - 3600000,
    token_x: { address: "TokenMint1111111111111111111111111111111111",
      symbol: "TOK", market_cap: 100000, holders: 500,
      top_holders_pct: 25, dev_balance_pct: 1, organic_score: 70,
      has_mint_authority: false, has_freeze_authority: false },
    token_y: { address: SOL_MINT, symbol: "SOL" },
  }, "1h");
  eq("meteora pair SOL", met.pairSol, true);
  eq("meteora vol1h", met.vol1h, 30000);
  const gecko = geckoPool({
    id: "solana_PoolY",
    attributes: { name: "TOK / SOL", reserve_in_usd: "15000",
      fdv_usd: "80000", volume_usd: { m5: "3000", h1: "20000" },
      transactions: { m5: { buys: 20, sells: 15 } },
      price_change_percentage: { m5: "2", h1: "10" },
      pool_created_at: new Date(now - 3600000).toISOString() },
    relationships: {
      base_token: { data: { id: "solana_TokenMint1111111111111111111111111111111111" } },
      quote_token: { data: { id: "solana_" + SOL_MINT } },
      dex: { data: { id: "meteora-dbc" } } },
  });
  eq("gecko tx5m", gecko.tx5m, 35);
  eq("gecko dex dbc launchpad", gecko.launchpad, "met-dbc");
  const dexList = dexTokenList([
    { chainId: "solana", tokenAddress: "TokenMint1111111111111111111111111111111111" },
    { chainId: "ethereum", tokenAddress: "0xabc" },
  ], "DexScreener boosts");
  eq("dex token list filter chain", dexList.length, 1);
  const pair = dexBestSolPair([
    { chainId: "solana", dexId: "raydium", pairAddress: "P1",
      baseToken: { address: good().token }, quoteToken: { address: "USDCmint" },
      liquidity: { usd: 99999 } },
    { chainId: "solana", dexId: "meteora-dbc", pairAddress: "P2",
      baseToken: { address: good().token, symbol: "TOK" },
      quoteToken: { address: SOL_MINT }, liquidity: { usd: 25000 },
      volume: { m5: 4000, h1: 30000 }, txns: { m5: { buys: 30, sells: 20 } },
      priceChange: { m5: 3, h1: 12 }, pairCreatedAt: now - 7200000,
      marketCap: 120000 },
  ], good().token);
  eq("dex pair SOL terbaik", pair?.pairAddress, "P2");
  const enriched = good();
  applyJupiter(enriched, {
    id: enriched.token, symbol: "TOK", launchpad: "met-dbc",
    bondingCurve: 55, holderCount: 900, mcap: 150000, organicScore: 80,
    audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true,
      topHoldersPercentage: 30, devBalancePercentage: 2,
      botHoldersPercentage: 10, sniperPct: 2, insiderPct: 3,
      bundlerStats: { totalBundles: 3, holdingPct: 2, holdingPctATH: 5 } },
    stats5m: { buyVolume: 5000, sellVolume: 3000, numBuys: 70, numSells: 50 },
    stats1h: { buyVolume: 35000, sellVolume: 25000,
      buyOrganicVolume: 20000, sellOrganicVolume: 10000, priceChange: 25 },
  });
  eq("jupiter authority mati", enriched.mintAuthority, false);
  eq("jupiter bundler ATH", enriched.bundlerHoldPct, 5);
  eq("jupiter bundler sekarang", enriched.bundlerNowPct, 2);
  eq("jupiter organic vol share",
    Math.round(enriched.organicVolShare1hPct), 50);

  eq("stage1 pair stable ditolak",
    stage1Reject(Object.assign(good(), { pairSol: false }), now) !== null, true);
  eq("stage1 kandidat bagus lolos", stage1Reject(good(), now), null);
  const msg = alertMessage(good(), evGood, now);
  eq("pesan judul kesimpulan+skor",
    msg.startsWith("<b>🟢 TRENCHES — RELATIF SEHAT · SKOR " + evGood.score.total + "/100"), true);
  eq("pesan bukan aman 100%", msg.includes("BUKAN aman 100%"), true);
  eq("pesan progress DBC", msg.includes("Progress DBC: 55.0%"), true);
  eq("pesan top holders bukan klaim top10",
    msg.includes("bukan klaim top10"), true);
  eq("pesan data kurang", msg.includes("Data masih kurang:"), true);
  eq("pesan saran", msg.includes("<b>Saran</b>") && msg.includes("Bisa dipantau"), true);
  eq("pesan RugCheck skor", msg.includes(
    "RugCheck: skor 10/100 (makin kecil makin aman)"), true);
  eq("pesan RugCheck LP terkunci", msg.includes("LP terkunci 80.0%"), true);
  eq("pesan label Bots (Jupiter)", msg.includes("Bots (Jupiter): 10.0%"), true);
  eq("pesan alert section cluster",
    msg.includes("<b>Cluster (proxy data gratis)</b>") &&
    msg.includes("Kesimpulan: <b>Rendah</b>"), true);
  const rugWarnMsg = alertMessage(rugWarn, evRugWarn, now);
  eq("pesan RugCheck warn tampil", rugWarnMsg.includes(
    "Low amount of LP Providers (warn)"), true);
  const st = { alerted: { [good().token]: now - 1000 } };
  eq("cooldown aktif", inCooldown(st, good(), now), true);
  eq("cooldown lewat", inCooldown(st, good(), now + CFG.cooldownMs + 1), false);
  // 🆕 NEW POOL DLMM
  const goodPool = () => {
    const c = blankCandidate("TokenMint1111111111111111111111111111111111");
    Object.assign(c, {
      symbol: "NEW", pool: "NewPool111111111111111111111111111111111111",
      poolType: "dlmm", dex: "meteora-dlmm", sources: ["Meteora"],
      pairSol: true, liq: 25_000, activeTvl: 20_000, binStep: 50,
      mcap: 200_000, vol5m: 6_000, vol30m: 25_000, tx5m: 80, tx30m: 300,
      fee30mUsd: 60, feeActiveTvl30mPct: 0.3, price5m: 5, price30m: 20,
      volatility30m: 3, priceUsd: 0.001,
      createdAtMs: now - 20 * 60000, poolCreatedAtMs: now - 20 * 60000,
      holders: 600, topHoldersPct: 30,
      topHoldersSource: "Jupiter audit.topHoldersPercentage",
      devPct: 2, botsPct: 10, organicScore: 80,
      mintAuthority: false, freezeAuthority: false,
      rugScore: 10, rugRisks: [], rugLpLockedPct: 80,
    });
    return c;
  };
  const evPool = evaluateNewPool(goodPool(), now);
  eq("new pool lolos label KUAT", evPool.label, "KUAT");
  eq("new pool skor >=70", evPool.score.total >= 70, true);
  eq("new pool stage1 lolos", newPoolStage1Reject(goodPool(), now), null);
  const poolCases = [
    ["pool tua 61 mnt", (c) => { c.poolCreatedAtMs = now - 61 * 60000; }],
    ["likuiditas pool kecil", (c) => { c.liq = 1_000; }],
    ["tx5m sedikit", (c) => { c.tx5m = 4; }],
    ["volume5m lemah", (c) => { c.vol5m = 400; }],
    ["RugCheck danger", (c) => {
      c.rugRisks = [{ name: "Freeze Authority still enabled", level: "danger" }]; }],
    ["mcap kecil", (c) => { c.mcap = 15_000; }],
    ["authority aktif", (c) => { c.mintAuthority = true; }],
    ["top holders tinggi", (c) => { c.topHoldersPct = 60; }],
    ["bots tinggi", (c) => { c.botsPct = 65; }],
    ["pair bukan SOL", (c) => { c.pairSol = false; }],
    ["bukan DLMM", (c) => { c.poolType = "damm_v2"; }],
  ];
  for (const [name, mutate] of poolCases) {
    const c = goodPool(); mutate(c);
    eq("new pool " + name + " ditolak", evaluateNewPool(c, now).label, null);
  }
  const poolLoose = goodPool();
  poolLoose.liq = 2_000; poolLoose.botsPct = 55;
  eq("new pool liq $2rb bots 55% lolos gate longgar",
    evaluateNewPool(poolLoose, now).label !== null, true);
  eq("new pool liq $2rb stage1 lolos",
    newPoolStage1Reject(poolLoose, now), null);
  const trenchesBots = good(); trenchesBots.botsPct = 55;
  eq("trenches bots 55% tetap ditolak",
    evaluate(trenchesBots, now).verdict, "Red Flag Tinggi");
  const poolUnknownAuth = goodPool();
  poolUnknownAuth.mintAuthority = null; poolUnknownAuth.freezeAuthority = null;
  const evUnknownAuth = evaluateNewPool(poolUnknownAuth, now);
  eq("new pool authority tidak diketahui tetap lolos BIASA",
    evUnknownAuth.label, "BIASA");
  eq("new pool authority tidak diketahui dinyatakan",
    evUnknownAuth.cautions.some((x) => x.includes("authority tidak diketahui")), true);
  const poolRugWarn = goodPool();
  poolRugWarn.rugRisks = [{ name: "Low amount of LP Providers", level: "warn" }];
  const evPoolRugWarn = evaluateNewPool(poolRugWarn, now);
  eq("new pool RugCheck warn tetap lolos BIASA", evPoolRugWarn.label, "BIASA");
  eq("new pool RugCheck warn jadi caution",
    evPoolRugWarn.cautions.some((x) => x.includes("RugCheck warn")), true);
  const poolRugFail = goodPool();
  poolRugFail.rugRisks = null; poolRugFail.rugScore = null;
  const evPoolRugFail = evaluateNewPool(poolRugFail, now);
  eq("new pool RugCheck tidak terukur caution",
    evPoolRugFail.cautions.includes("RugCheck tidak terukur"), true);
  eq("new pool RugCheck tidak terukur data kurang",
    evPoolRugFail.missing.includes("RugCheck"), true);
  const poolYoung = goodPool();
  poolYoung.poolCreatedAtMs = now - 2 * 60000;
  eq("new pool umur 2 mnt tidak kena kriteria trenches",
    evaluateNewPool(poolYoung, now).label !== null, true);
  const poolPro = goodPool();
  poolPro.poolType = "dlmm_pro"; poolPro.dex = "meteora-dlmm-pro";
  poolPro.binStep = null;
  eq("new pool dlmm_pro stage1 lolos", newPoolStage1Reject(poolPro, now), null);
  const evPro = evaluateNewPool(poolPro, now);
  eq("new pool dlmm_pro lolos label", evPro.label !== null, true);
  eq("new pool dlmm_pro alasan tipe",
    evPro.reasons.some((x) => x.includes("tipe pool DLMM Pro")), true);
  const poolProMsg = newPoolMessage(poolPro, evPro, now);
  eq("pesan dlmm_pro judul", poolProMsg.startsWith(
    "<b>🆕 NEW POOL DLMM Pro — " + evPro.label + " · SKOR "), true);
  eq("pesan dlmm_pro bin step tidak terukur",
    poolProMsg.includes("bin step tidak terukur"), true);
  eq("pesan dlmm_pro range tanpa bin karangan",
    poolProMsg.includes("lebar % saja") && !poolProMsg.includes("~"), true);
  const range = newPoolRange(goodPool());
  eq("range bins plafon 69", range.bins <= 69, true);
  eq("range lebar dari volatilitas", Math.round(range.widthPct), 18);
  const poolMsg = newPoolMessage(goodPool(), evPool, now);
  eq("pesan new pool judul", poolMsg.startsWith(
    "<b>🆕 NEW POOL DLMM — KUAT · SKOR " + evPool.score.total + "/100"), true);
  eq("pesan new pool risiko tinggi", poolMsg.includes("Pool baru risiko tinggi"), true);
  eq("pesan new pool bin step", poolMsg.includes("Bin step: 50"), true);
  eq("pesan new pool section cluster",
    poolMsg.includes("<b>Cluster (proxy data gratis)</b>"), true);
  eq("pesan new pool range", poolMsg.includes("<b>Saran range</b>") && poolMsg.includes("Bid-ask SOL"), true);
  eq("pesan new pool fee", poolMsg.includes("Fee/activeTVL: 0.3000%/30m"), true);
  eq("pesan new pool RugCheck skor", poolMsg.includes(
    "RugCheck: skor 10/100 (makin kecil makin aman)"), true);
  eq("pesan new pool label Bots (Jupiter)",
    poolMsg.includes("Bots (Jupiter): 10.0%"), true);
  const stPool = { alertedNewPool: { [goodPool().pool]: now - 1000 } };
  eq("cooldown new pool aktif", inCooldownNewPool(stPool, goodPool(), now), true);
  eq("cooldown new pool lewat",
    inCooldownNewPool(stPool, goodPool(), now + CFG.newPoolCooldownMs + 1), false);
  const met30 = meteoraPool({
    pool_address: "PoolZ", pool_type: "dlmm", tvl: 30000, active_tvl: 25000,
    volume: 40000, swap_count: 500, fee: 80, fee_active_tvl_ratio: 0.32,
    volatility: 2.5, pool_price_change_pct: 10,
    pool_created_at: now - 1800000,
    dlmm_params: { bin_step: 100 },
    token_x: { address: "TokenMint1111111111111111111111111111111111",
      symbol: "NEW", price: 0.002, market_cap: 250000, holders: 700,
      top_holders_pct: 28, dev_balance_pct: 1, organic_score: 75,
      has_mint_authority: false, has_freeze_authority: false },
    token_y: { address: SOL_MINT, symbol: "SOL" },
  }, "30m");
  eq("meteora 30m vol30m", met30.vol30m, 40000);
  eq("meteora 30m bin step", met30.binStep, 100);
  eq("meteora 30m fee ratio", met30.feeActiveTvl30mPct, 0.32);
  eq("meteora 30m poolType", met30.poolType, "dlmm");

  // Format HTML: escape, code CA/pool, link teks, section, bullet.
  const evil = good();
  evil.symbol = 'A<B>&"C';
  const evilMsg = alertMessage(evil, evGood, now);
  eq("pesan escape simbol", evilMsg.includes("A&lt;B&gt;&amp;&quot;C") &&
    !evilMsg.includes("A<B>"), true);
  eq("pesan CA dalam code",
    msg.includes("<code>" + good().token + "</code>"), true);
  eq("pesan link jadi teks tautan",
    msg.includes(">DexScreener</a>") && msg.includes(">GMGN</a>") &&
    !msg.includes("DexScreener: https://"), true);
  eq("pesan section dan bullet",
    msg.includes("<b>Kenapa lolos</b>\n• ") &&
    msg.includes("<b>Data kunci</b>") && msg.includes("<b>Keamanan</b>"), true);
  eq("pesan new pool pool dalam code",
    poolMsg.includes("<code>" + goodPool().pool + "</code>"), true);
  const longEv = { ...evGood,
    reasons: Array.from({ length: 40 }, (_, i) => "alasan " + i + " " + "x".repeat(180)),
    cautions: Array.from({ length: 20 }, (_, i) => "hati-hati " + i + " " + "y".repeat(180)) };
  const longMsg = alertMessage(good(), longEv, now);
  const countTag = (t, tag) => t.split(tag).length - 1;
  eq("pesan panjang tetap <4000", longMsg.length < 4000, true);
  eq("pesan panjang tag tertutup",
    countTag(longMsg, "<b>") === countTag(longMsg, "</b>") &&
    countTag(longMsg, "<code>") === countTag(longMsg, "</code>") &&
    countTag(longMsg, "<a ") === countTag(longMsg, "</a>"), true);
  eq("stripHtml link dipertahankan",
    stripHtml('<b>X</b> <a href="https://a.b/c">DexScreener</a> &lt;tag&gt;'),
    "X DexScreener: https://a.b/c <tag>");
  // sendTelegram: parse_mode HTML, fallback polos bila HTTP 400.
  const sentBodies = [];
  const fakeFetch400 = async (url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return sentBodies.length === 1 ? { ok: false, status: 400 } : { ok: true, status: 200 };
  };
  eq("telegram fallback 400 terkirim",
    await sendTelegram(msg, fakeFetch400, "token-uji", "chat-uji"), true);
  eq("telegram kirim pertama HTML", sentBodies[0].parse_mode, "HTML");
  eq("telegram fallback tanpa parse_mode", sentBodies[1].parse_mode, undefined);
  eq("telegram fallback teks polos",
    !sentBodies[1].text.includes("<b>") &&
    sentBodies[1].text.includes("DexScreener: https://dexscreener.com/solana/"), true);
  const okBodies = [];
  const fakeFetchOk = async (url, opts) => {
    okBodies.push(JSON.parse(opts.body));
    return { ok: true, status: 200 };
  };
  eq("telegram HTML sukses sekali kirim",
    await sendTelegram(poolMsg, fakeFetchOk, "token-uji", "chat-uji") &&
    okBodies.length === 1 && okBodies[0].parse_mode === "HTML", true);

  // Fitur cek CA: ekstrak CA, pemilik saja, offset, red flag dibalas.
  const caSolc = "9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC";
  eq("cek CA ekstrak CA polos", extractCa(caSolc), caSolc);
  eq("cek CA ekstrak dari teks", extractCa("tolong cek " + caSolc + " ya"), caSolc);
  eq("cek CA ekstrak link GMGN",
    extractCa("https://gmgn.ai/sol/token/" + caSolc), caSolc);
  eq("cek CA ekstrak link DexScreener",
    extractCa("https://dexscreener.com/solana/" + caSolc), caSolc);
  eq("cek CA ekstrak link BubbleMaps",
    extractCa("https://app.bubblemaps.io/sol/token/" + caSolc), caSolc);
  eq("cek CA teks tanpa CA", extractCa("halo bot"), null);
  eq("cek CA string panjang bukan CA",
    extractCa(caSolc + "abc"), null);
  eq("cek CA mint valid", isValidMint(caSolc), true);
  eq("cek CA mint tidak valid", isValidMint("bukan-ca"), false);
  const sentCa = [];
  const fakeDeps = {
    ownerChat: "12345",
    nowMs: now,
    lastCaAt: new Map(),
    send: async (t) => { sentCa.push(t); },
    analyze: async (ca) => ({ message: "analisis " + ca }),
  };
  eq("cek CA chat bukan pemilik diabaikan",
    await handleTelegramUpdate(
      { update_id: 1, message: { chat: { id: 999 }, text: caSolc } },
      fakeDeps), "abaikan");
  eq("cek CA bukan pemilik tidak dibalas", sentCa.length, 0);
  eq("cek CA pemilik dilayani",
    await handleTelegramUpdate(
      { update_id: 2, message: { chat: { id: 12345 }, text: caSolc } },
      fakeDeps), "cek-ca");
  eq("cek CA balasan terkirim", sentCa[0], "analisis " + caSolc);
  eq("cek CA rate limit 10 dtk",
    await handleTelegramUpdate(
      { update_id: 3, message: { chat: { id: 12345 }, text: caSolc } },
      { ...fakeDeps, nowMs: now + 5_000 }), "rate-limit");
  eq("cek CA tanpa CA dibalas bantuan",
    await handleTelegramUpdate(
      { update_id: 4, message: { chat: { id: 12345 }, text: "/start" } },
      fakeDeps), "bantuan");
  eq("cek CA bantuan cara pakai",
    sentCa[sentCa.length - 1].includes("Kirim CA token Solana"), true);
  // Offset maju melewati update yang diproses.
  const handledIds = [];
  const fakePollFetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ ok: true, result: [
      { update_id: 41, message: { chat: { id: 12345 }, text: "halo" } },
      { update_id: 43, message: { chat: { id: 12345 }, text: caSolc } },
    ] }),
  });
  eq("polling offset maju",
    await pollTelegramOnce(40, { token: "token-uji", fetcher: fakePollFetch,
      handle: async (u) => { handledIds.push(u.update_id); } }), 44);
  eq("polling semua update diproses", handledIds.join(","), "41,43");
  // Red flag tetap dibalas dengan alasan tolak + pool.
  const redCa = good();
  redCa.token = caSolc; redCa.mcap = 900_000;
  redCa.rugRisks = [{ name: "Freeze Authority still enabled", level: "danger" }];
  const evRedCa = evaluate(redCa, now);
  eq("cek CA red flag verdict", evRedCa.verdict, "Red Flag Tinggi");
  const redMsg = checkCaMessage(redCa, evRedCa, [goodPool()], now);
  eq("cek CA pesan judul red flag",
    redMsg.startsWith("<b>🔍 CEK CA 🔴 RED FLAG TINGGI · SKOR "), true);
  eq("cek CA pesan alasan tolak mcap",
    redMsg.includes("<b>Alasan tolak</b>") &&
    redMsg.includes("di luar band"), true);
  eq("cek CA pesan alasan RugCheck danger",
    redMsg.includes("RugCheck danger: Freeze Authority still enabled"), true);
  eq("cek CA pesan saran hindari", redMsg.includes("Hindari"), true);
  eq("cek CA pesan pool DLMM",
    redMsg.includes("<b>Pool DLMM/DLMM Pro (teratas volume)</b>") &&
    redMsg.includes("fee/activeTVL 0.3000%/30m"), true);
  eq("cek CA pesan link BubbleMaps",
    redMsg.includes(">BubbleMaps</a>") &&
    redMsg.includes("https://app.bubblemaps.io/sol/token/" + caSolc), true);
  eq("cek CA pesan section cluster",
    redMsg.includes("<b>Cluster (proxy data gratis)</b>"), true);
  eq("cek CA pesan CA dalam code",
    redMsg.includes("<code>" + caSolc + "</code>"), true);
  const noPoolMsg = checkCaMessage(good(), evGood, [], now);
  eq("cek CA tanpa pool dinyatakan apa adanya",
    noPoolMsg.includes("Tidak ada pool DLMM/DLMM Pro pair SOL"), true);
  const poolFailMsg = checkCaMessage(good(), evGood, null, now);
  eq("cek CA pool tidak terukur dinyatakan",
    poolFailMsg.includes("Tidak terukur: API Meteora gagal"), true);
  // Pool token: filter dlmm/dlmm_pro pair SOL, gabung 5m+30m, urut volume.
  const poolRow = (type, addr, vol, extra = {}) => ({
    pool_address: addr, pool_type: type, tvl: 20000, active_tvl: 18000,
    volume: vol, swap_count: 50, fee: 10, fee_active_tvl_ratio: 0.2,
    pool_created_at: now - 3600000,
    dlmm_params: type === "dlmm" ? { bin_step: 50 } : null,
    token_x: { address: caSolc, symbol: "SOLC", market_cap: 600000 },
    token_y: { address: SOL_MINT, symbol: "SOL" },
    ...extra,
  });
  const fakePoolFetcher = async (url) => {
    const tf = url.includes("timeframe=5m") ? "5m" : "30m";
    const sideY = url.includes(encodeURIComponent("token_y="));
    if (sideY) return { total: 0, data: [] };
    return { total: 3, data: tf === "5m"
      ? [poolRow("dlmm", "PoolA1111111111111111111111111111111111111", 1000),
         poolRow("dlmm_pro", "PoolB1111111111111111111111111111111111111", 500),
         poolRow("damm_v2", "PoolC1111111111111111111111111111111111111", 9999)]
      : [poolRow("dlmm", "PoolA1111111111111111111111111111111111111", 9000),
         poolRow("dlmm_pro", "PoolB1111111111111111111111111111111111111", 20000),
         poolRow("damm_v2", "PoolC1111111111111111111111111111111111111", 99999)] };
  };
  const tokenPools = await fetchMeteoraTokenPools(caSolc, fakePoolFetcher);
  eq("pool token hanya dlmm/dlmm_pro", tokenPools.length, 2);
  eq("pool token urut volume30m", tokenPools[0].poolType, "dlmm_pro");
  eq("pool token vol5m dan vol30m tergabung",
    tokenPools[0].vol5m === 500 && tokenPools[0].vol30m === 20000, true);
  eq("pool token fetch gagal semua null",
    await fetchMeteoraTokenPools(caSolc,
      async () => { throw new Error("HTTP 500"); }), null);

  // 💧 Digest pool basah: skor, label, urutan, jadwal, format.
  const wetPool = (symbol, over = {}) => {
    const c = blankCandidate("WetToken" + symbol + "1111111111111111111111111");
    Object.assign(c, {
      symbol, pool: "WetPool" + symbol + "111111111111111111111111",
      poolType: "dlmm", pairSol: true, liq: 30_000, activeTvl: 25_000,
      vol30m: 15_000, tx30m: 400, feeActiveTvl30mPct: 0.3,
      price30m: 1.5, volatility30m: 1.2, mcap: 300_000, binStep: 50,
    }, over);
    return c;
  };
  const wetSideways = wetPool("SIDE");
  eq("digest label sideways basah",
    wetPoolLabels(wetSideways).label, "SIDEWAYS BASAH");
  eq("digest label printing trending",
    wetPoolLabels(wetPool("MIRIN", { feeActiveTvl30mPct: 2.72,
      price30m: 5.1, volatility30m: 6.99 })).label, "PRINTING");
  eq("digest label sideways kering",
    wetPoolLabels(wetPool("PENA", { feeActiveTvl30mPct: 0.073,
      price30m: 0.4, volatility30m: 0.21 })).label, "SIDEWAYS");
  eq("digest label trending kering",
    wetPoolLabels(wetPool("DUMP", { feeActiveTvl30mPct: 0.05,
      price30m: -18.9, volatility30m: 8.6 })).label, "TRENDING");
  eq("digest skor fee besar lebih tinggi",
    wetPoolScore(wetPool("A", { feeActiveTvl30mPct: 1.2 })).total >
    wetPoolScore(wetPool("B", { feeActiveTvl30mPct: 0.05 })).total, true);
  eq("digest skor sideways lebih tinggi dari trending ekstrem",
    wetPoolScore(wetPool("A")).total >
    wetPoolScore(wetPool("B", { price30m: -25, volatility30m: 9 })).total,
    true);
  eq("digest skor activeTVL raksasa tidak menang tanpa batas",
    wetPoolScore(wetPool("A", { activeTvl: 25_000 })).parts.activeTvl >=
    wetPoolScore(wetPool("B", { activeTvl: 5_000_000 })).parts.activeTvl,
    true);
  const wetList = [
    wetPool("KERANG", { feeActiveTvl30mPct: 0.05 }),
    wetPool("BASAH", { feeActiveTvl30mPct: 1.5 }),
    wetPool("SEDANG", { feeActiveTvl30mPct: 0.3 }),
    wetPool("KECUT", { liq: 5_000 }),
    wetPool("SEPA", { vol30m: 1_000 }),
    wetPool("BUKAN", { pairSol: false }),
    wetPool("DAMM", { poolType: "damm_v2" }),
    wetPool("PRX", { poolType: "dlmm_pro", feeActiveTvl30mPct: 0.8,
      binStep: null }),
  ];
  const wetRanked = rankWetPools(wetList, 5);
  eq("digest universe filter", wetRanked.universe, 4);
  eq("digest urutan teratas paling basah",
    wetRanked.ranked[0].c.symbol, "BASAH");
  eq("digest printing terhitung", wetRanked.printing, 3);
  eq("digest topN dibatasi", rankWetPools(wetList, 2).ranked.length, 2);
  const wetMsg = wetDigestMessage(wetRanked, now);
  eq("digest pesan judul", wetMsg.includes("💧 POOL BASAH — TOP 4"), true);
  eq("digest pesan skor dan label",
    wetMsg.includes("skor <b>") && wetMsg.includes("SIDEWAYS BASAH"), true);
  eq("digest pesan fee tampil", wetMsg.includes("fee/activeTVL 1.5000%/30m"), true);
  eq("digest pesan link meteora",
    wetMsg.includes("https://app.meteora.ag/dlmm/WetPoolBASAH"), true);
  eq("digest pesan CA teratas dalam code",
    wetMsg.includes("<code>WetTokenBASAH"), true);
  eq("digest pesan peringatan info saja",
    wetMsg.includes("bukan saran masuk"), true);
  eq("digest pesan di bawah 4000", wetMsg.length < 4000, true);
  const dryRanked = rankWetPools(
    [wetPool("PENA", { feeActiveTvl30mPct: 0.073, price30m: 0.4,
      volatility30m: 0.21 })], 5);
  eq("digest belum printing dinyatakan jujur",
    wetDigestMessage(dryRanked, now).includes("Belum ada yang printing"),
    true);
  eq("digest universe kosong dinyatakan",
    wetDigestMessage(rankWetPools([], 5), now)
      .includes("Tidak ada pool yang memenuhi universe"), true);
  eq("digest jadwal belum pernah kirim belum tempo",
    wetDigestDue(0, now), false);
  eq("digest jadwal sebelum interval belum tempo",
    wetDigestDue(now, now + 29 * 60000), false);
  eq("digest jadwal tepat interval tempo",
    wetDigestDue(now, now + 30 * 60000), true);
  eq("digest jadwal restart lewat interval tempo sekali",
    wetDigestDue(now, now + 5 * 3600000), true);
  const wetFetch = async (url) => {
    const pro = url.includes(encodeURIComponent("pool_type=dlmm_pro"));
    const row = (addr, type) => ({
      pool_address: addr, pool_type: type, tvl: 30000, active_tvl: 25000,
      volume: 15000, swap_count: 400, fee: 75, fee_active_tvl_ratio: 0.3,
      pool_price_change_pct: 1.5, volatility: 1.2,
      dlmm_params: type === "dlmm" ? { bin_step: 50 } : null,
      token_x: { address: caSolc, symbol: "SOLC", market_cap: 600000 },
      token_y: { address: SOL_MINT, symbol: "SOL" },
    });
    return { data: pro
      ? [row("WetProPool111111111111111111111111111111", "dlmm_pro")]
      : [row("WetDlmmPool11111111111111111111111111111", "dlmm")] };
  };
  const wetFetched = await fetchWetPools(wetFetch);
  eq("digest fetch dlmm dan dlmm_pro", wetFetched.length, 2);
  eq("digest fetch gagal semua null",
    await fetchWetPools(async () => { throw new Error("HTTP 500"); }), null);

  eq("redact token telegram",
    redactUrl("https://api.telegram.org/bot123:RAHASIA/sendMessage"),
    "https://api.telegram.org/bot***/sendMessage");
  console.log("self-test: " + pass + " lolos, " + fail + " gagal");
  if (fail) process.exitCode = 1;
}

// ------------------------------------------------------------------- main
const isMain = (process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) ||
  process.argv.slice(2).some((a) =>
    ["--loop", "--dry-run", "dry-run", "self-test", "--check-ca",
     "--wet-digest"].includes(a));
if (isMain) {
  const arg = process.argv[2] || "";
  if (arg === "self-test") await selfTest();
  else if (arg === "--loop") await loop();
  else if (arg === "--check-ca") {
    const ca = extractCa(process.argv[3] || "");
    if (!ca) {
      console.error("CA tidak valid. Pakai: node bot.mjs --check-ca <CA>");
      process.exitCode = 2;
    } else {
      const { message } = await analyzeCa(ca);
      console.log(message);
    }
  }
  else if (arg === "--wet-digest") {
    const digest = await buildWetDigest(Date.now());
    console.log(digest ? digest.message
      : "digest tidak terukur: API Meteora gagal");
    if (!digest) process.exitCode = 1;
  }
  else if (arg === "--dry-run" || arg === "dry-run") await tick({ dryRun: true });
  else if (arg === "") {
    const lock = acquireLock();
    if (!lock) { console.log("tick dilewati: lock dipegang proses lain"); }
    else {
      const heartbeat = setInterval(() => touchLock(lock), 30_000);
      try { await tick(); }
      finally { clearInterval(heartbeat); releaseLock(lock); }
    }
  } else {
    console.error("mode tidak dikenal: " + arg +
      " (pakai --loop, --dry-run, --check-ca <CA>, --wet-digest, self-test, atau tanpa argumen)");
    process.exitCode = 2;
  }
}
