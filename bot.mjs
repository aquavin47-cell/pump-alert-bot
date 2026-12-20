#!/usr/bin/env node
// 💧 Bot alert DLMM VOLUME KENCANG FEE BASAH — satu-satunya alert.
//
// Solana, Meteora DLMM saja, pair token/SOL saja (stable/SOL dan
// token/stable ditolak). Pool baru DILARANG: umur pool minimum
// POOL_AGE_MIN_HOURS (default 2 jam). Inti saringan: volume 30m
// kencang DAN fee/activeTVL 30m basah, ditambah keamanan token
// (authority mati, organic, bots, top holder, dev, holders, mcap),
// anti-wash, harga tidak sedang dump, buy ratio tidak sell-dominan
// berat. Skor 0-100 di judul pesan; fee basah bobot terbesar.
//
// Sumber data:
// - Meteora Pool Discovery (pool-discovery-api.datapi.meteora.ag):
//   pool DLMM trending timeframe 5m/30m/24h — volume, fee,
//   fee/activeTVL, TVL/activeTVL, bin step, volatilitas, umur pool,
//   dan field token (holders, organic, top holder, dev, authority).
// - Jupiter datapi (datapi.jup.ag/v1/assets/search): audit bots/top
//   holder, organic score, buy/sell volume 5m, volume organik,
//   perubahan harga 5m/1j/24j. Hanya kandidat lolos inti yang
//   di-enrich (hemat rate limit).
// Batas: data agregat API, bukan on-chain per transaksi; deteksi
// wash dari rata-rata $/tx + pangsa volume organik tidak menjamin
// 100% bersih. Daftar pool dibatasi trending teratas per timeframe
// (30m: 200 pool volume >= $100) — pool di luar daftar tidak dinilai,
// praktis volumenya memang tidak kencang.
//
// Telegram: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID dari .env (nama
// sama dengan bot alert lama, .env VPS langsung cocok). State baru
// state-dlmm.json (cooldown lama tidak ikut). Mode:
//   node bot.mjs --loop     scan tiap LOOP_INTERVAL_SEC (PM2)
//   node bot.mjs            sekali jalan, kirim bila ada yang lolos
//   node bot.mjs --dry-run  sekali jalan tanpa kirim, tanpa tulis state
//   node bot.mjs self-test  uji logika, tanpa jaringan

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(DIR, "state-dlmm.json");
const LOCK_PATH = path.join(DIR, "dlmm.lock");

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
// Env angka tidak valid jatuh ke default, bukan NaN (NaN membuat
// semua perbandingan filter false = lolos diam-diam).
const numEnv = (name, def, min = 0) => {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(min, v) : def;
};
const TG_TOKEN = env.TELEGRAM_BOT_TOKEN || "";
const TG_CHAT = env.TELEGRAM_CHAT_ID || "";

// Ambang default terkalibrasi probe live 20 Des 2026 ~22:43 WIB:
// 125 pool DLMM token/SOL (trending 30m): volume30 median $896,
// p75 $3,9rb, p90 $7,9rb; fee/activeTVL 30m median 0,011%,
// p75 0,062%, p90 0,247%; volume30/activeTVL median 4,5%,
// p75 10%, p90 25%; activeTVL median $27rb. Gabungan fee >=0,15%
// + vol30 >=$5rb + rasio >=20% + activeTVL >=$5rb hanya 1/125 pool
// lolos inti sebelum keamanan/umur: kuat tapi tidak mustahil.
const CFG = {
  loopIntervalMs: numEnv("LOOP_INTERVAL_SEC", 60, 10) * 1000,
  cooldownMs: numEnv("ALERT_COOLDOWN_MIN", 60) * 60_000,
  maxPerScan: Math.floor(numEnv("ALERT_MAX_PER_SCAN", 3)),
  // inti: volume kencang + fee basah
  feeActiveTvl30MinPct: numEnv("FEE_ACTIVE_TVL_30M_MIN_PCT", 0.15),
  vol30MinUsd: numEnv("VOL30_MIN_USD", 5_000),
  vol30ActiveTvlMinPct: numEnv("VOL30_ACTIVE_TVL_MIN_PCT", 20),
  vol5mMinUsd: numEnv("VOL5M_MIN_USD", 500),
  tx30Min: numEnv("TX30_MIN", 30),
  activeTvlMinUsd: numEnv("ACTIVE_TVL_MIN_USD", 5_000),
  tvlMinUsd: numEnv("TVL_MIN_USD", 10_000),
  poolAgeMinHours: numEnv("POOL_AGE_MIN_HOURS", 2),
  scoreMin: numEnv("SCORE_MIN", 55),
  // keamanan token
  mcapMinUsd: numEnv("MCAP_MIN_USD", 50_000),
  holdersMin: numEnv("HOLDERS_MIN", 300),
  organicMin: numEnv("ORGANIC_MIN", 50),
  botsMaxPct: numEnv("BOTS_MAX_PCT", 30),
  topHoldersMaxPct: numEnv("TOP_HOLDERS_MAX_PCT", 50),
  devMaxPct: numEnv("DEV_MAX_PCT", 5),
  // anti-wash + arah sehat
  washAvgTxMaxUsd: numEnv("WASH_AVG_TX_MAX_USD", 2_500),
  organicVolShareMinPct: numEnv("ORGANIC_VOL_SHARE_MIN_PCT", 5),
  price5mMinPct: numEnv("PRICE5M_MIN_PCT", -5, -100),
  price30mMinPct: numEnv("PRICE30M_MIN_PCT", -10, -100),
  buyRatioMinPct: numEnv("BUY_RATIO_MIN_PCT", 40),
  buyRatioMaxPct: numEnv("BUY_RATIO_MAX_PCT", 90),
  // saran range + printing (informatif)
  rangeMaxBins: Math.floor(numEnv("RANGE_MAX_BINS", 69, 1)),
  rangeVolaMult: numEnv("RANGE_VOLA_MULT", 6),
  printModalSol: numEnv("PRINT_MODAL_SOL", 1),
  enrichMax: Math.floor(numEnv("ENRICH_MAX", 12)),
};

const SOL_MINT = "So11111111111111111111111111111111111111112";
const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
]);
const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USD1", "USDG",
  "FDUSD", "DAI", "USDS", "USDE", "USDY", "UXD", "CASH", "USDC.E", "USDT.E"]);
const isStableSide = (side) => Boolean(side) && (
  STABLE_MINTS.has(side.mint) ||
  (side.tags || []).includes("stable") ||
  STABLE_SYMBOLS.has(String(side.symbol || "").toUpperCase()));
// Hanya token/SOL: satu sisi wrapped SOL, sisi lain bukan stablecoin.
export function pairReject(pool) {
  const x = pool?.pairX, y = pool?.pairY;
  if (!x || !y) return "pair pool tidak diketahui";
  const label = (x.symbol || "?") + "/" + (y.symbol || "?");
  const xSol = x.mint === SOL_MINT, ySol = y.mint === SOL_MINT;
  if (xSol === ySol) return "pair bukan token/SOL (" + label + ")";
  const other = xSol ? y : x;
  if (isStableSide(other)) return "pair stable ditolak (" + label + ")";
  return null;
}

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
const fmtPct = (v) => v === null || v === undefined ? "?" :
  (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
const fmtAge = (ms) => {
  if (ms === null || ms === undefined) return "?";
  const m = Math.floor(ms / 60000);
  if (m < 60) return m + " mnt";
  const h = Math.floor(m / 60);
  return h < 48 ? h + " jam" : Math.floor(h / 24) + " hari";
};
// URL Telegram memuat token bot di path: jangan cetak URL mentah.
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
  const fresh = { version: 1, alerted: {}, ticks: 0 };
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (!s || typeof s !== "object" || Array.isArray(s)) return fresh;
    const alerted = {};
    if (s.alerted && typeof s.alerted === "object" && !Array.isArray(s.alerted))
      for (const [k, v] of Object.entries(s.alerted))
        if (Number.isFinite(v)) alerted[k] = v;
    return { version: 1, alerted,
      ticks: Number.isFinite(s.ticks) ? s.ticks : 0 };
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
export const inCooldown = (state, c, nowMs) =>
  nowMs - (state.alerted[c.pool] || 0) < CFG.cooldownMs ||
  nowMs - (state.alerted[c.token] || 0) < CFG.cooldownMs;

// ---------------------------------------------------------------- Meteora
// Orientasi pool tidak selalu token/SOL: sebagian token_x=SOL.
// Normalisasi: base = sisi non-SOL, perubahan harga dibalik.
export function meteoraPool(p) {
  const swapped = p.token_x?.address === SOL_MINT &&
    Boolean(p.token_y?.address) && p.token_y.address !== SOL_MINT;
  const base = swapped ? p.token_y : p.token_x;
  const chg = num(p.pool_price_change_pct);
  const tags = (t) => Array.isArray(t?.tags) ? t.tags : [];
  return {
    token: base?.address || null,
    symbol: base?.symbol || (p.name || "?").split("-")[0],
    pool: p.pool_address || null, poolType: p.pool_type || null,
    blacklisted: p.is_blacklisted === true,
    volume: num(p.volume), feeUsd: num(p.fee),
    feeActiveTvlPct: num(p.fee_active_tvl_ratio),
    priceChgPct: swapped && chg !== null && chg > -100
      ? (1 / (1 + chg / 100) - 1) * 100 : chg,
    tx: num(p.swap_count), uniqueTraders: num(p.unique_traders),
    mcap: num(base?.market_cap), tvl: num(p.tvl), activeTvl: num(p.active_tvl),
    binStep: num(p.dlmm_params?.bin_step),
    holders: num(base?.holders) ?? (swapped ? null : num(p.base_token_holders)),
    volatility: num(p.volatility),
    topHoldersPct: num(base?.top_holders_pct),
    devBalancePct: num(base?.dev_balance_pct),
    organicScore: num(base?.organic_score),
    createdAtMs: num(p.pool_created_at),
    mintAuthority: typeof base?.has_mint_authority === "boolean"
      ? base.has_mint_authority : null,
    freezeAuthority: typeof base?.has_freeze_authority === "boolean"
      ? base.has_freeze_authority : null,
    pairX: { mint: p.token_x?.address || null, symbol: p.token_x?.symbol || null, tags: tags(p.token_x) },
    pairY: { mint: p.token_y?.address || null, symbol: p.token_y?.symbol || null, tags: tags(p.token_y) },
    solPriceUsd: p.token_x?.address === SOL_MINT ? num(p.token_x?.price)
      : p.token_y?.address === SOL_MINT ? num(p.token_y?.price) : null,
  };
}
async function fetchMeteoraDlmm(timeframe, pageSize, fetcher = fetchJson) {
  const filters = "pool_type=dlmm&&volume>=" + (timeframe === "24h" ? 1000 : 100);
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=" +
    pageSize + "&timeframe=" + timeframe + "&category=trending&filter_by=" +
    encodeURIComponent(filters);
  const data = await fetcher(url);
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((p) => p && typeof p === "object")
    .map(meteoraPool)
    .filter((c) => c.token && c.pool && c.poolType === "dlmm" && !c.blacklisted);
}

// ---------------------------------------------------------------- Jupiter
export function parseJupiter(t) {
  if (!t) return null;
  const bv = num(t.stats5m?.buyVolume), sv = num(t.stats5m?.sellVolume);
  const st = (s) => s ? {
    priceChange: num(s.priceChange),
    buyVolume: num(s.buyVolume), sellVolume: num(s.sellVolume),
    buyOrganicVolume: num(s.buyOrganicVolume),
    sellOrganicVolume: num(s.sellOrganicVolume),
    numBuys: num(s.numBuys), numSells: num(s.numSells),
    numTraders: num(s.numTraders),
  } : null;
  const s24 = st(t.stats24h);
  const orgVol = s24 && s24.buyOrganicVolume !== null && s24.sellOrganicVolume !== null
    ? s24.buyOrganicVolume + s24.sellOrganicVolume : null;
  const totVol = s24 && s24.buyVolume !== null && s24.sellVolume !== null
    ? s24.buyVolume + s24.sellVolume : null;
  return {
    buyRatio5m: bv !== null && sv !== null && bv + sv > 0 ? (bv / (bv + sv)) * 100 : null,
    botsPct: num(t.audit?.botHoldersPercentage),
    organicScore: num(t.organicScore),
    topHoldersPct: num(t.audit?.topHoldersPercentage),
    holders: num(t.holderCount),
    mcap: num(t.mcap ?? t.fdv),
    authorityActive: t.audit?.mintAuthorityDisabled === false ||
      t.audit?.freezeAuthorityDisabled === false,
    organicVolSharePct: orgVol !== null && totVol > 0 ? (orgVol / totVol) * 100 : null,
    stats5m: st(t.stats5m), stats1h: st(t.stats1h), stats24h: s24,
  };
}
async function fetchJupiter(mint, fetcher = fetchJson) {
  const data = await fetcher(
    "https://datapi.jup.ag/v1/assets/search?query=" + encodeURIComponent(mint),
    {}, 12000);
  // Hanya hasil yang id-nya persis mint ini.
  const t = (Array.isArray(data) ? data : [data]).find((x) => x?.id === mint) || null;
  return parseJupiter(t);
}

// ------------------------------------------------------------------ skor
// Komponen: fee basah 35 (terbesar), volume kencang 25,
// printing/share 15, keamanan 15, momentum sehat 10. Skala log
// supaya pool raksasa tidak menelan semua poin.
const logPts = (v, lo, hi, max) => {
  if (v === null || v === undefined || !(v > 0)) return 0;
  const t = (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  return Math.max(0, Math.min(1, t)) * max;
};
export function printingOf(c) {
  // Estimasi fee/jam modal acuan: pangsa active TVL x fee 30m x2.
  // Perkiraan kasar sebelum IL; fee sesaat bisa berhenti kapan pun.
  if (c.fee30Usd === null || c.activeTvl === null || c.activeTvl <= 0 ||
      c.solPriceUsd === null || c.solPriceUsd <= 0) return null;
  const modalUsd = CFG.printModalSol * c.solPriceUsd;
  const share = modalUsd / (c.activeTvl + modalUsd);
  const feeHourUsd = c.fee30Usd * 2 * share;
  return { feeHourUsd, pctHour: modalUsd > 0 ? (feeHourUsd / modalUsd) * 100 : null,
    sharePct: share * 100, modalUsd };
}
export function scoreOf(c) {
  const fee = logPts(c.feeActiveTvl30Pct, 0.05, 1.0, 35);
  const vol = logPts(c.vol30, 1_000, 100_000, 15) +
    logPts(c.vol30ActiveTvlPct, 5, 100, 10);
  const pr = printingOf(c);
  const printing = pr ? logPts(pr.pctHour, 0.03, 1.0, 15) : 0;
  let security = 0;
  if (c.organicScore !== null && c.organicScore !== undefined)
    security += Math.max(0, Math.min(1, (c.organicScore - 40) / 50)) * 5;
  if (c.botsPct !== null && c.botsPct !== undefined)
    security += Math.max(0, Math.min(1, (35 - c.botsPct) / 35)) * 4;
  if (c.topHoldersPct !== null && c.topHoldersPct !== undefined)
    security += Math.max(0, Math.min(1, (55 - c.topHoldersPct) / 45)) * 3;
  if (c.holders !== null && c.holders !== undefined)
    security += logPts(c.holders, 300, 20_000, 3);
  let momentum = 0;
  if (c.buyRatio5m !== null && c.buyRatio5m !== undefined)
    momentum += Math.max(0, Math.min(1, 1 - Math.abs(c.buyRatio5m - 55) / 45)) * 5;
  const p30 = c.priceChg30m;
  if (p30 !== null && p30 !== undefined)
    momentum += (p30 >= -3 && p30 <= 15 ? 5 : p30 >= -10 && p30 <= 30 ? 3 : 1);
  const parts = {
    fee: Math.round(fee), volume: Math.round(vol),
    printing: Math.round(printing), keamanan: Math.round(security),
    momentum: Math.round(momentum),
  };
  const total = Math.max(0, Math.min(100,
    parts.fee + parts.volume + parts.printing + parts.keamanan + parts.momentum));
  return { total, parts };
}

// --------------------------------------------------------------- saringan
// Tolak = {cat, msg}; lolos = null. Data inti hilang = fail-closed.
const reject = (cat, msg) => ({ cat, msg });
export function coreReject(c, nowMs) {
  if (c.poolType !== "dlmm") return reject("bukan-dlmm", "bukan pool DLMM");
  if (c.token === SOL_MINT) return reject("pair", "token adalah SOL");
  const pr = pairReject(c);
  if (pr) return reject("pair", pr);
  if (c.createdAtMs === null || c.createdAtMs === undefined)
    return reject("umur-pool", "umur pool tidak diketahui");
  const ageHours = (nowMs - c.createdAtMs) / 3600000;
  if (ageHours < CFG.poolAgeMinHours)
    return reject("umur-pool", "pool baru umur " + ageHours.toFixed(1) +
      " jam < " + CFG.poolAgeMinHours + " jam (new pool dilarang)");
  if (c.feeActiveTvl30Pct === null || c.feeActiveTvl30Pct === undefined ||
      c.feeActiveTvl30Pct < CFG.feeActiveTvl30MinPct)
    return reject("fee-kering", "fee/activeTVL " +
      (c.feeActiveTvl30Pct?.toFixed(4) ?? "?") + "%/30m < " +
      CFG.feeActiveTvl30MinPct + "% (fee kering)");
  if (c.vol30 === null || c.vol30 === undefined || c.vol30 < CFG.vol30MinUsd)
    return reject("volume-lemah", "volume 30m " + fmtUsd(c.vol30) +
      " < " + fmtUsd(CFG.vol30MinUsd));
  if (c.vol30ActiveTvlPct === null || c.vol30ActiveTvlPct === undefined ||
      c.vol30ActiveTvlPct < CFG.vol30ActiveTvlMinPct)
    return reject("volume-lemah", "volume30/activeTVL " +
      (c.vol30ActiveTvlPct?.toFixed(1) ?? "?") + "% < " +
      CFG.vol30ActiveTvlMinPct + "%");
  if (c.vol5m === null || c.vol5m === undefined || c.vol5m < CFG.vol5mMinUsd)
    return reject("volume-lemah", "volume 5m " + fmtUsd(c.vol5m) +
      " < " + fmtUsd(CFG.vol5mMinUsd) + " (tidak kencang sekarang)");
  if (c.tx30 === null || c.tx30 === undefined || c.tx30 < CFG.tx30Min)
    return reject("tx-sedikit", "tx 30m " + (c.tx30 ?? "?") + " < " + CFG.tx30Min);
  if (c.activeTvl === null || c.activeTvl === undefined ||
      c.activeTvl < CFG.activeTvlMinUsd)
    return reject("tvl-kecil", "active TVL " + fmtUsd(c.activeTvl) +
      " < " + fmtUsd(CFG.activeTvlMinUsd));
  if (c.tvl === null || c.tvl === undefined || c.tvl < CFG.tvlMinUsd)
    return reject("tvl-kecil", "TVL " + fmtUsd(c.tvl) +
      " < " + fmtUsd(CFG.tvlMinUsd));
  if (c.tx30 > 0 && c.vol30 / c.tx30 > CFG.washAvgTxMaxUsd)
    return reject("wash", "rata-rata " + fmtUsd(c.vol30 / c.tx30) + "/tx (wash?)");
  if (c.priceChg30m !== null && c.priceChg30m !== undefined &&
      c.priceChg30m < CFG.price30mMinPct)
    return reject("dump", "harga 30m " + fmtPct(c.priceChg30m) + " (sedang dump)");
  return null;
}
export function securityReject(c) {
  if (c.mintAuthority === null || c.mintAuthority === undefined ||
      c.freezeAuthority === null || c.freezeAuthority === undefined)
    return reject("authority", "status mint/freeze authority tidak diketahui");
  if (c.mintAuthority || c.freezeAuthority || c.authorityActive)
    return reject("authority", "mint/freeze authority aktif");
  if (!c.jup) return reject("audit-hilang", "data audit Jupiter tidak tersedia");
  if (c.mcap === null || c.mcap === undefined || c.mcap < CFG.mcapMinUsd)
    return reject("mcap-kecil", "mcap " + fmtUsd(c.mcap) +
      " < " + fmtUsd(CFG.mcapMinUsd));
  if (c.holders === null || c.holders === undefined || c.holders < CFG.holdersMin)
    return reject("holders-sedikit", "holders " + (c.holders ?? "?") +
      " < " + CFG.holdersMin);
  if (c.organicScore === null || c.organicScore === undefined ||
      c.organicScore < CFG.organicMin)
    return reject("organic-rendah", "organic score " +
      (c.organicScore?.toFixed(0) ?? "?") + " < " + CFG.organicMin);
  if (c.botsPct === null || c.botsPct === undefined || c.botsPct > CFG.botsMaxPct)
    return reject("bots-tinggi", "bots " + (c.botsPct?.toFixed(1) ?? "?") +
      "% > " + CFG.botsMaxPct + "%");
  if (c.topHoldersPct === null || c.topHoldersPct === undefined ||
      c.topHoldersPct > CFG.topHoldersMaxPct)
    return reject("top-holder", "top holder " +
      (c.topHoldersPct?.toFixed(1) ?? "?") + "% > " + CFG.topHoldersMaxPct + "%");
  if (c.devBalancePct === null || c.devBalancePct === undefined ||
      c.devBalancePct > CFG.devMaxPct)
    return reject("dev", "dev balance " + (c.devBalancePct?.toFixed(2) ?? "?") +
      "% > " + CFG.devMaxPct + "%");
  if (c.organicVolSharePct !== null && c.organicVolSharePct !== undefined &&
      c.organicVolSharePct < CFG.organicVolShareMinPct)
    return reject("wash", "volume organik hanya " +
      c.organicVolSharePct.toFixed(1) + "% total 24j (wash?)");
  if (c.priceChg5m === null || c.priceChg5m === undefined)
    return reject("harga-hilang", "harga 5m tidak tersedia");
  if (c.priceChg5m < CFG.price5mMinPct)
    return reject("dump", "harga 5m " + fmtPct(c.priceChg5m) + " (sedang dump)");
  if (c.buyRatio5m === null || c.buyRatio5m === undefined)
    return reject("buy-ratio-hilang", "buy ratio 5m tidak tersedia");
  if (c.buyRatio5m < CFG.buyRatioMinPct)
    return reject("sell-dominan", "buy ratio 5m " + c.buyRatio5m.toFixed(1) +
      "% < " + CFG.buyRatioMinPct + "% (sell dominan berat)");
  if (c.buyRatio5m > CFG.buyRatioMaxPct)
    return reject("wash", "buy ratio 5m " + c.buyRatio5m.toFixed(1) +
      "% > " + CFG.buyRatioMaxPct + "% (artifisial/wash?)");
  return null;
}

// Gabung 30m (kandidat) + 5m + 24h per pool, lalu enrich Jupiter
// hanya yang lolos inti.
export function buildCandidate(p30, p5, p24) {
  const c = { ...p30 };
  c.vol30 = p30.volume;
  c.fee30Usd = p30.feeUsd;
  c.feeActiveTvl30Pct = p30.feeActiveTvlPct;
  c.priceChg30m = p30.priceChgPct;
  c.tx30 = p30.tx;
  c.vol30ActiveTvlPct = p30.volume !== null && p30.activeTvl > 0
    ? (p30.volume / p30.activeTvl) * 100 : null;
  c.vol5m = p5 ? p5.volume : null;
  c.priceChg5mPool = p5 ? p5.priceChgPct : null;
  c.vol24h = p24 ? p24.volume : null;
  return c;
}
export function applyJupiter(c, jup) {
  c.jup = jup;
  if (!jup) return c;
  c.buyRatio5m = jup.buyRatio5m;
  c.botsPct = jup.botsPct;
  c.organicVolSharePct = jup.organicVolSharePct;
  c.authorityActive = jup.authorityActive;
  if (jup.organicScore !== null) c.organicScore = jup.organicScore;
  if (jup.topHoldersPct !== null) c.topHoldersPct = jup.topHoldersPct;
  if (jup.holders !== null) c.holders = jup.holders;
  if (jup.mcap !== null && (c.mcap === null || c.mcap === undefined)) c.mcap = jup.mcap;
  c.priceChg5m = jup.stats5m?.priceChange ?? c.priceChg5mPool ?? null;
  c.priceChg1h = jup.stats1h?.priceChange ?? null;
  c.priceChg24h = jup.stats24h?.priceChange ?? null;
  return c;
}

// ------------------------------------------------------------------ pesan
const safeSymbol = (c) =>
  String(c?.symbol || "?").replace(/[ -]/g, " ").trim().slice(0, 32) || "?";
export function rangeSuggestion(c) {
  // Bid-ask SOL di bawah harga: lebar dari volatilitas 30m x pengali,
  // plafon RANGE_MAX_BINS bin dari bin step pool.
  let widthPct = c.volatility !== null && c.volatility !== undefined && c.volatility > 0
    ? c.volatility * CFG.rangeVolaMult : 20;
  let bins = null, capped = false;
  if (c.binStep !== null && c.binStep !== undefined && c.binStep > 0) {
    const maxWidth = (Math.pow(1 + c.binStep / 10000, CFG.rangeMaxBins) - 1) * 100;
    if (widthPct > maxWidth) { widthPct = maxWidth; capped = true; }
    bins = Math.round(Math.log(1 + widthPct / 100) / Math.log(1 + c.binStep / 10000));
  }
  return { loPct: -Math.round(widthPct * 10) / 10, hiPct: 0,
    widthPct: Math.round(widthPct * 10) / 10, bins, capped };
}
export function alertMessage(c, nowMs) {
  const s = c.score, p = s.parts;
  const pr = printingOf(c);
  const r = rangeSuggestion(c);
  const lines = [
    "💧 DLMM VOLUME KENCANG FEE BASAH — SKOR " + s.total + "/100 — " + safeSymbol(c),
    "Skor: fee basah " + p.fee + "/35 · volume " + p.volume + "/25 · printing " +
      p.printing + "/15 · keamanan " + p.keamanan + "/15 · momentum " + p.momentum + "/10",
    "Token: " + c.token,
    "Pool DLMM: " + c.pool + " · bin_step " + (c.binStep ?? "?") +
      " · umur pool " + fmtAge(nowMs - c.createdAtMs),
    "MCap " + fmtUsd(c.mcap) + " · TVL " + fmtUsd(c.tvl) +
      " (aktif " + fmtUsd(c.activeTvl) + ")",
    "Harga 5m " + fmtPct(c.priceChg5m) + " / 30m " + fmtPct(c.priceChg30m) +
      " / 1j " + fmtPct(c.priceChg1h) + " / 24j " + fmtPct(c.priceChg24h),
    "Volume 5m " + fmtUsd(c.vol5m) + " / 30m " + fmtUsd(c.vol30) +
      " / 24j " + fmtUsd(c.vol24h) + " · volume30/activeTVL " +
      (c.vol30ActiveTvlPct?.toFixed(1) ?? "?") + "%",
    "Fee 30m " + fmtUsd(c.fee30Usd) + " · fee/activeTVL " +
      (c.feeActiveTvl30Pct?.toFixed(4) ?? "?") + "%/30m",
    pr ? "💸 Printing est. fee ~" + fmtUsd(pr.feeHourUsd) + "/jam (" +
      pr.pctHour.toFixed(2) + "%/jam) untuk modal " + CFG.printModalSol +
      " SOL (pangsa aktif " + pr.sharePct.toFixed(2) + "%, sebelum IL)"
      : "💸 Printing tidak terestimasi (data fee/harga SOL hilang)",
    "Tx 30m " + (c.tx30 ?? "?") + " · rata-rata " +
      (c.tx30 > 0 ? fmtUsd(c.vol30 / c.tx30) : "?") + "/tx · buy ratio 5m " +
      (c.buyRatio5m?.toFixed(1) ?? "?") + "%",
    "Holders " + (c.holders ?? "?") + " · top holder " +
      (c.topHoldersPct?.toFixed(1) ?? "?") + "% · dev " +
      (c.devBalancePct?.toFixed(2) ?? "?") + "% · bots " +
      (c.botsPct?.toFixed(1) ?? "?") + "% · organic " +
      (c.organicScore?.toFixed(0) ?? "?") +
      (c.organicVolSharePct !== null && c.organicVolSharePct !== undefined
        ? " · volume organik " + c.organicVolSharePct.toFixed(1) + "%" : "") +
      " · authority mati",
    "📐 Saran range bid-ask " + r.loPct + "%..0% di bawah harga (lebar " +
      r.widthPct + "% dari volatilitas 30m " +
      (c.volatility?.toFixed(2) ?? "?") + " x" + CFG.rangeVolaMult +
      (r.bins !== null ? " · ~" + r.bins + " bin" +
        (r.capped ? ", kena plafon " + CFG.rangeMaxBins + " bin" : "") : "") + ")",
    "Meteora: https://app.meteora.ag/dlmm/" + encodeURIComponent(c.pool),
    "DexScreener: https://dexscreener.com/solana/" + encodeURIComponent(c.pool),
    "GMGN: https://gmgn.ai/sol/token/" + encodeURIComponent(c.token),
    "Kesimpulan: lolos saringan volume kencang + fee basah — saringan, bukan jaminan profit. Fee sesaat bisa berhenti, cek ulang sebelum entry.",
  ];
  return lines.join("\n").slice(0, 4000);
}

// --------------------------------------------------------------- Telegram
async function sendTelegram(text, fetcher = fetch) {
  if (!TG_TOKEN || !TG_CHAT) throw new Error("TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID belum diisi");
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetcher("https://api.telegram.org/bot" + TG_TOKEN + "/sendMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: TG_CHAT, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error("Telegram HTTP " + res.status);
      return true;
    } catch (e) { lastErr = e; await sleep(1000); }
  }
  throw lastErr;
}

// ------------------------------------------------------------------- scan
export async function scan(nowMs, fetcher = fetchJson) {
  const [pools30, pools5, pools24] = await Promise.all([
    fetchMeteoraDlmm("30m", 200, fetcher),
    fetchMeteoraDlmm("5m", 100, fetcher),
    fetchMeteoraDlmm("24h", 500, fetcher),
  ]);
  const byPool5 = new Map(pools5.map((p) => [p.pool, p]));
  const byPool24 = new Map(pools24.map((p) => [p.pool, p]));
  const candidates = pools30.map((p30) =>
    buildCandidate(p30, byPool5.get(p30.pool), byPool24.get(p30.pool)));
  const tokenSol = candidates.filter((c) => !pairReject(c) && c.token !== SOL_MINT);
  const rejected = [];
  const corePass = [];
  for (const c of candidates) {
    const r = coreReject(c, nowMs);
    c.score = scoreOf(c);
    if (r) rejected.push({ c, ...r });
    else corePass.push(c);
  }
  corePass.sort((a, b) => b.score.total - a.score.total);
  const passed = [];
  let enriched = 0;
  for (const c of corePass.slice(0, CFG.enrichMax)) {
    let jup = null;
    try { jup = await fetchJupiter(c.token, fetcher); enriched++; }
    catch { /* audit hilang = fail-closed di securityReject */ }
    applyJupiter(c, jup);
    c.score = scoreOf(c);
    const r = securityReject(c) ||
      (c.score.total < CFG.scoreMin
        ? reject("skor-rendah", "skor " + c.score.total + " < " + CFG.scoreMin)
        : null);
    if (r) rejected.push({ c, ...r });
    else passed.push(c);
  }
  for (const c of corePass.slice(CFG.enrichMax))
    rejected.push({ c, cat: "batas-enrich",
      msg: "di luar " + CFG.enrichMax + " kandidat inti teratas scan ini" });
  // Satu alert per token: pool skor tertinggi saja.
  const byToken = new Map();
  for (const c of passed.sort((a, b) => b.score.total - a.score.total))
    if (!byToken.has(c.token)) byToken.set(c.token, c);
  const finalPassed = [...byToken.values()];
  const reasonCounts = {};
  for (const r of rejected) reasonCounts[r.cat] = (reasonCounts[r.cat] || 0) + 1;
  const topReasons = Object.entries(reasonCounts)
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([k, v]) => k + "=" + v).join(" ");
  const nearest = rejected
    .filter((r) => r.cat !== "pair")
    .sort((a, b) => b.c.score.total - a.c.score.total)[0] || null;
  return { candidates: candidates.length, tokenSol: tokenSol.length,
    corePass: corePass.length, enriched, passed: finalPassed,
    rejected, topReasons, nearest };
}

async function tick({ dryRun = false } = {}) {
  const nowMs = Date.now();
  const state = loadState();
  const r = await scan(nowMs);
  const near = r.nearest
    ? " · terdekat " + safeSymbol(r.nearest.c) + " skor " +
      r.nearest.c.score.total + " vol30 " + fmtUsd(r.nearest.c.vol30) +
      " fee " + (r.nearest.c.feeActiveTvl30Pct?.toFixed(4) ?? "?") +
      "%/30m rasio " + (r.nearest.c.vol30ActiveTvlPct?.toFixed(1) ?? "?") +
      "% ditolak: " + r.nearest.msg
    : "";
  console.log(new Date(nowMs).toISOString() + " scan kandidat=" + r.candidates +
    " tokenSOL=" + r.tokenSol + " lolosInti=" + r.corePass +
    " enrich=" + r.enriched + " lolos=" + r.passed.length +
    " tolak: " + r.topReasons + near);
  const toSend = r.passed
    .filter((c) => dryRun || !inCooldown(state, c, nowMs))
    .slice(0, CFG.maxPerScan);
  if (dryRun) {
    for (const c of toSend)
      console.log("--- DRY-RUN alert (tidak dikirim) ---\n" + alertMessage(c, nowMs));
    return r;
  }
  let sent = 0;
  for (const c of toSend) {
    try {
      await sendTelegram(alertMessage(c, nowMs));
      state.alerted[c.pool] = nowMs;
      state.alerted[c.token] = nowMs;
      sent++;
      console.log("alert terkirim " + safeSymbol(c) + " skor " + c.score.total);
    } catch (e) {
      console.error("gagal kirim alert " + safeSymbol(c) + ": " +
        String(e?.message || e).slice(0, 200));
    }
  }
  // Bersihkan cooldown lama.
  for (const [k, v] of Object.entries(state.alerted))
    if (nowMs - v > CFG.cooldownMs * 4) delete state.alerted[k];
  state.ticks++;
  saveState(state);
  return { ...r, sent };
}

async function loop() {
  let stop = false;
  process.on("SIGTERM", () => { stop = true; });
  process.on("SIGINT", () => { stop = true; });
  console.log("loop mulai, scan tiap " + CFG.loopIntervalMs / 1000 + " detik");
  while (!stop) {
    const lock = acquireLock();
    if (!lock) console.log("tick dilewati: lock dipegang proses lain");
    else {
      const heartbeat = setInterval(() => touchLock(lock), 30_000);
      try { await tick(); }
      catch (e) { console.error("tick gagal: " + String(e?.message || e).slice(0, 300)); }
      finally { clearInterval(heartbeat); releaseLock(lock); }
    }
    for (let waited = 0; waited < CFG.loopIntervalMs && !stop; waited += 500)
      await sleep(Math.min(500, CFG.loopIntervalMs - waited));
  }
  console.log("loop berhenti bersih");
}

// -------------------------------------------------------------- self-test
function selfTest() {
  let pass = 0, fail = 0;
  const eq = (name, got, want) => {
    if (got === want) pass++;
    else { fail++; console.log("GAGAL " + name + ": dapat " + JSON.stringify(got) +
      ", mau " + JSON.stringify(want)); }
  };
  const now = 1_800_000_000_000;
  const solSide = { mint: SOL_MINT, symbol: "SOL", tags: [] };
  const tokSide = { mint: "TokenMint1111111111111111111111111111111111", symbol: "TOK", tags: [] };
  const usdcSide = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", tags: ["stable"] };
  const good = () => ({
    token: tokSide.mint, symbol: "TOK", pool: "Pool111111111111111111111111111111111111111",
    poolType: "dlmm", pairX: tokSide, pairY: solSide,
    createdAtMs: now - 5 * 3600000, // umur 5 jam
    vol30: 20000, vol5m: 3000, vol24h: 300000, fee30Usd: 60,
    feeActiveTvl30Pct: 0.3, vol30ActiveTvlPct: 100, tx30: 200,
    activeTvl: 20000, tvl: 30000, mcap: 500000, holders: 5000,
    organicScore: 80, botsPct: 10, topHoldersPct: 20, devBalancePct: 1,
    mintAuthority: false, freezeAuthority: false, authorityActive: false,
    organicVolSharePct: 30, priceChg5m: 1, priceChg30m: 3,
    priceChg1h: 5, priceChg24h: 10, buyRatio5m: 55,
    binStep: 100, volatility: 3, solPriceUsd: 100, jup: {},
  });
  const full = (c) => coreReject(c, now) || securityReject(c);
  eq("kandidat sehat lolos", full(good()), null);
  eq("pair USDC/SOL ditolak", pairReject({ pairX: usdcSide, pairY: solSide }) !== null, true);
  eq("pair token/USDC ditolak", pairReject({ pairX: tokSide, pairY: usdcSide }) !== null, true);
  eq("pair token/SOL diterima", pairReject(good()), null);
  // Pool baru dilarang walau volume/fee sangat tinggi.
  const baru = good();
  baru.createdAtMs = now - 30 * 60000; baru.vol30 = 500000; baru.feeActiveTvl30Pct = 5;
  eq("pool umur 30mnt ditolak walau basah", coreReject(baru, now)?.cat, "umur-pool");
  const hampir = good(); hampir.createdAtMs = now - 119 * 60000;
  eq("pool umur 119mnt ditolak", coreReject(hampir, now)?.cat, "umur-pool");
  const cukup = good(); cukup.createdAtMs = now - 121 * 60000;
  eq("pool umur 121mnt lolos inti", coreReject(cukup, now), null);
  const feeKering = good(); feeKering.feeActiveTvl30Pct = 0.1;
  eq("fee kering ditolak", coreReject(feeKering, now)?.cat, "fee-kering");
  const volLemah = good(); volLemah.vol30 = 4000;
  eq("volume30 lemah ditolak", coreReject(volLemah, now)?.cat, "volume-lemah");
  const rasioLemah = good(); rasioLemah.vol30ActiveTvlPct = 10;
  eq("rasio vol/active lemah ditolak", coreReject(rasioLemah, now)?.cat, "volume-lemah");
  const wash = good(); wash.tx30 = 4; wash.vol30 = 20000;
  eq("wash avg tx ditolak", coreReject(wash, now)?.cat === "tx-sedikit" ||
    coreReject(wash, now)?.cat === "wash", true);
  const wash2 = good(); wash2.tx30 = 40; wash2.vol30 = 200000;
  eq("wash avg $5000/tx ditolak", coreReject(wash2, now)?.cat, "wash");
  const auth = good(); auth.mintAuthority = true;
  eq("mint authority ditolak", securityReject(auth)?.cat, "authority");
  const authHilang = good(); authHilang.freezeAuthority = null;
  eq("authority hilang fail-closed", securityReject(authHilang)?.cat, "authority");
  const bots = good(); bots.botsPct = 45;
  eq("bots tinggi ditolak", securityReject(bots)?.cat, "bots-tinggi");
  const top = good(); top.topHoldersPct = 70;
  eq("top holder ditolak", securityReject(top)?.cat, "top-holder");
  const dev = good(); dev.devBalancePct = 9;
  eq("dev ditolak", securityReject(dev)?.cat, "dev");
  const org = good(); org.organicScore = 30;
  eq("organic rendah ditolak", securityReject(org)?.cat, "organic-rendah");
  const washOrg = good(); washOrg.organicVolSharePct = 1;
  eq("volume organik kecil ditolak", securityReject(washOrg)?.cat, "wash");
  const dump = good(); dump.priceChg5m = -12;
  eq("dump 5m ditolak", securityReject(dump)?.cat, "dump");
  const sell = good(); sell.buyRatio5m = 25;
  eq("sell dominan ditolak", securityReject(sell)?.cat, "sell-dominan");
  const noJup = good(); noJup.jup = null;
  eq("audit hilang fail-closed", securityReject(noJup)?.cat, "audit-hilang");
  const s = scoreOf(good());
  eq("skor sehat >= ambang", s.total >= CFG.scoreMin, true);
  eq("komponen skor maks 100", s.parts.fee <= 35 && s.parts.volume <= 25 &&
    s.parts.printing <= 15 && s.parts.keamanan <= 15 && s.parts.momentum <= 10, true);
  eq("fee bobot terbesar", s.parts.fee >= s.parts.volume, true);
  const cMsg = good(); cMsg.score = s;
  const msg = alertMessage(cMsg, now);
  eq("pesan judul skor", msg.startsWith("💧 DLMM VOLUME KENCANG FEE BASAH — SKOR " + s.total + "/100"), true);
  eq("pesan ada detail fee", msg.includes("fee/activeTVL 0.3000%/30m"), true);
  eq("pesan ada range", msg.includes("bid-ask"), true);
  eq("pesan bukan jaminan", msg.includes("bukan jaminan profit"), true);
  const r = rangeSuggestion(good());
  eq("range plafon bin", r.bins <= CFG.rangeMaxBins, true);
  const st = { alerted: { [good().pool]: now - 1000 } };
  eq("cooldown pool aktif", inCooldown(st, good(), now), true);
  eq("cooldown lewat", inCooldown(st, good(), now + CFG.cooldownMs + 1), false);
  eq("redact token telegram",
    redactUrl("https://api.telegram.org/bot123:RAHASIA/sendMessage"),
    "https://api.telegram.org/bot***/sendMessage");
  const parsed = parseJupiter({
    audit: { botHoldersPercentage: 12, topHoldersPercentage: 20 },
    organicScore: 70, holderCount: 1000, mcap: 100000,
    stats5m: { priceChange: 1, buyVolume: 600, sellVolume: 400 },
    stats24h: { priceChange: 2, buyVolume: 6000, sellVolume: 4000,
      buyOrganicVolume: 2000, sellOrganicVolume: 1000 },
  });
  eq("jupiter buy ratio", parsed.buyRatio5m, 60);
  eq("jupiter pangsa organik", parsed.organicVolSharePct, 30);
  console.log("self-test: " + pass + " lolos, " + fail + " gagal");
  if (fail) process.exitCode = 1;
}

// ------------------------------------------------------------------- main
const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = process.argv[2] || "";
  if (arg === "self-test") selfTest();
  else if (arg === "--loop") await loop();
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
      " (pakai --loop, --dry-run, self-test, atau tanpa argumen)");
    process.exitCode = 2;
  }
}
