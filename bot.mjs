#!/usr/bin/env node
// 🌿 Bot alert TRENCHES Solana -> Telegram.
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
// - GMGN rank hanya bila GMGN_API_KEY ada (sniper/bundler);
//   tanpa key dan tanpa field Jupiter, sniper dinyatakan tidak
//   terukur, tidak dikarang.
//
// Telegram: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID dari .env (nama
// sama dengan bot alert lama). State state-trenches.json. Mode:
//   node bot.mjs --loop     scan tiap LOOP_INTERVAL_SEC (PM2)
//   node bot.mjs            sekali jalan, kirim bila ada yang lolos
//   node bot.mjs --dry-run  sekali jalan tanpa kirim, tanpa tulis state
//   node bot.mjs self-test  uji logika, tanpa jaringan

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
    bundlerHoldPct: null, bundlerCount: null,
    sniperPct: null, sniperCount: null, insiderPct: null,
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
  c.dex = "meteora-" + String(p.pool_type || "?").replace("_", "-");
  c.sources = ["Meteora"];
  c.pairSol = quote?.address === SOL_MINT;
  c.liq = num(p.tvl);
  c.mcap = num(base?.market_cap) || num(base?.fdv);
  const vol = num(p.volume), tx = num(p.swap_count);
  if (timeframe === "5m") { c.vol5m = vol; c.tx5m = tx; }
  if (timeframe === "1h") { c.vol1h = vol; }
  const chg = num(p.pool_price_change_pct);
  const adjChg = swapped && chg !== null && chg > -100
    ? (1 / (1 + chg / 100) - 1) * 100 : chg;
  if (timeframe === "5m") c.price5m = adjChg;
  if (timeframe === "1h") c.price1h = adjChg;
  c.createdAtMs = num(p.pool_created_at);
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
async function enrich(c, fetcher) {
  const jobs = [
    fetcher("https://api.dexscreener.com/token-pairs/v1/solana/" +
      encodeURIComponent(c.token), {}, 15000)
      .then((pairs) => applyDexPair(c, dexBestSolPair(pairs, c.token)))
      .catch(() => { c.dexEnrichFailed = true; }),
    fetcher("https://datapi.jup.ag/v1/assets/search?query=" +
      encodeURIComponent(c.token), {}, 12000)
      .then((data) => applyJupiter(c,
        (Array.isArray(data) ? data : [data]).find((x) => x?.id === c.token) || null))
      .catch(() => { c.jupEnrichFailed = true; }),
  ];
  await Promise.all(jobs);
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
    rejects.push("bots " + c.botsPct.toFixed(1) + "% > " + CFG.botsMaxPct + "%");
  else if (c.botsPct !== null && c.botsPct > CFG.botsCautionPct)
    cautions.push("bots " + c.botsPct.toFixed(1) + "%");
  else if (c.botsPct === null) missing.push("bots %");
  if (c.devPct !== null && c.devPct > CFG.devMaxPct)
    rejects.push("dev pegang " + c.devPct.toFixed(2) + "% > " + CFG.devMaxPct + "%");
  else if (c.devPct !== null && c.devPct > CFG.devCautionPct)
    cautions.push("dev pegang " + c.devPct.toFixed(2) + "%");
  else if (c.devPct === null) missing.push("dev %");
  if (c.holders === null) missing.push("holders");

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

// ------------------------------------------------------------------ pesan
const safeText = (v, max = 40) =>
  String(v ?? "?").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) || "?";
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
  const lines = [
    icon + " TRENCHES " + ev.verdict.toUpperCase() + " — SKOR " +
      ev.score.total + "/100 — " + safeText(c.symbol, 32),
    "Skor: likuiditas " + p.likuiditas + "/20 · mcap " + p.mcap +
      "/15 · volume " + p.volume + "/20 · tx " + p.tx +
      "/10 · umur/progress " + p.umurProgress + "/10 · holder " +
      p.holder + "/15 · organik " + p.organik + "/10",
    "Saran: " + ev.suggestion +
      " (relatif sehat = risiko rug lebih rendah, BUKAN aman 100%)",
    "Alasan: " + (ev.reasons.join("; ") || "-"),
  ];
  if (ev.cautions.length)
    lines.push("Perlu hati-hati: " + ev.cautions.join("; "));
  lines.push(
    "Data kunci: likuiditas " + fmtUsd(c.liq) + " · mcap " + fmtUsd(c.mcap) +
      " · volume 5m " + fmtUsd(c.vol5m) + " / 1j " + fmtUsd(c.vol1h) +
      " · tx 5m " + (c.tx5m ?? "?") +
      (c.buys5m !== null && c.sells5m !== null
        ? " (buy " + c.buys5m + " / sell " + c.sells5m + ")" : ""),
    "Pair age " + fmtAgeMin(ev.ageMin) + " · harga 5m " + fmtPct(c.price5m) +
      " / 1j " + fmtPct(c.price1h) + " · dex " + safeText(c.dex, 24),
    dbcLine,
    "Authority: " + authority,
    "Top holders " + (c.topHoldersPct?.toFixed(1) ?? "?") + "% (" +
      safeText(c.topHoldersSource || "sumber tidak diketahui", 48) +
      "; API tidak menyatakan jumlah holder-nya, bukan klaim top10)" +
      " · holders " + (c.holders ?? "?") +
      " · dev " + (c.devPct?.toFixed(2) ?? "?") + "%" +
      " · bots " + (c.botsPct?.toFixed(1) ?? "?") + "%" +
      " · organic " + (c.organicScore?.toFixed(0) ?? "?"),
    "Bundler: " + (c.bundlerHoldPct !== null
        ? "pegang " + c.bundlerHoldPct.toFixed(1) + "% supply (ATH)" +
          (c.bundlerCount !== null ? ", " + c.bundlerCount + " bundle" : "")
        : "tidak terukur") +
      " · sniper: " + (c.sniperPct !== null
        ? c.sniperPct.toFixed(1) + "%"
        : c.sniperCount !== null ? c.sniperCount + " wallet"
        : "tidak terukur dari API yang dipakai") +
      " · insider: " + (c.insiderPct?.toFixed(1) ?? "tidak terukur") +
      (c.insiderPct !== null ? "%" : ""),
    "Red flag dicek: likuiditas vs volume, konsentrasi holder, " +
      "bundler/sniper, vertikal-lalu-dump, aktivitas organik, bots/dev.",
    "CA: " + c.token,
  );
  if (c.pool) lines.push("Pool: " + c.pool);
  lines.push(
    "DexScreener: https://dexscreener.com/solana/" +
      encodeURIComponent(c.pool || c.token),
    "GMGN: https://gmgn.ai/sol/token/" + encodeURIComponent(c.token),
  );
  if (String(c.dex || "").startsWith("meteora"))
    lines.push("Meteora: https://app.meteora.ag/" +
      (String(c.dex).includes("dlmm") ? "dlmm/" : "pools/") +
      encodeURIComponent(c.pool || ""));
  lines.push(
    "Sumber: " + c.sources.join("+") + " + enrich DexScreener/Jupiter",
    "Data masih kurang: " + (ev.missing.length ? ev.missing.join("; ") : "tidak ada"),
    "⚠️ Saringan trenches, bukan saran beli. Token baru bisa rug walau lolos.",
  );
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
  const jobs = [
    ["meteora-damm_v2-trending-1h", () => fetchMeteora("damm_v2", "trending", "1h", fetcher)],
    ["meteora-damm_v2-trending-5m", () => fetchMeteora("damm_v2", "trending", "5m", fetcher)],
    ["meteora-dlmm-trending-1h", () => fetchMeteora("dlmm", "trending", "1h", fetcher)],
    ["meteora-dlmm-trending-5m", () => fetchMeteora("dlmm", "trending", "5m", fetcher)],
    ["meteora-damm_v2-new-1h", () => fetchMeteora("damm_v2", "new", "1h", fetcher)],
    ["meteora-dlmm-new-1h", () => fetchMeteora("dlmm", "new", "1h", fetcher)],
    ["gecko-new", () => fetchGecko("new_pools", fetcher)],
    ["gecko-trending", () => fetchGecko("trending_pools", fetcher)],
    ["dex-tokens", () => fetchDexTokens(fetcher)],
  ];
  const settled = await Promise.allSettled(jobs.map(([, fn]) => fn()));
  const discovery = {};
  const byToken = new Map();
  settled.forEach((r, i) => {
    const name = jobs[i][0];
    if (r.status !== "fulfilled") {
      discovery[name] = "gagal:" + String(r.reason?.message || r.reason).slice(0, 60);
      return;
    }
    discovery[name] = r.value.length;
    for (const c of r.value) {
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
  return { discovery, candidates: all.length, stage1: stage1.length,
    stage1Rejected, enriched: toEnrich.length, passed, rejected,
    reasonCounts, nearest };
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
  console.log(new Date(nowMs).toISOString() + " scan discovery[" + disc +
    "] kandidat=" + r.candidates + " tahap1=" + r.stage1 +
    " enrich=" + r.enriched + " lolos=" + r.passed.length +
    " redflag=" + r.rejected.length + " alasan: " + reasons + near);
  const toSend = r.passed
    .filter((c) => dryRun || !inCooldown(state, c, nowMs))
    .slice(0, CFG.maxPerScan);
  if (dryRun) {
    for (const c of toSend)
      console.log("--- DRY-RUN alert (tidak dikirim) ---\n" +
        alertMessage(c, c.ev, nowMs));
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
      bundlerHoldPct: 5, bundlerCount: 3, sniperPct: 2, insiderPct: 3,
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
      bundlerStats: { totalBundles: 3, holdingPctATH: 5 } },
    stats5m: { buyVolume: 5000, sellVolume: 3000, numBuys: 70, numSells: 50 },
    stats1h: { buyVolume: 35000, sellVolume: 25000,
      buyOrganicVolume: 20000, sellOrganicVolume: 10000, priceChange: 25 },
  });
  eq("jupiter authority mati", enriched.mintAuthority, false);
  eq("jupiter bundler", enriched.bundlerHoldPct, 5);
  eq("jupiter organic vol share",
    Math.round(enriched.organicVolShare1hPct), 50);

  eq("stage1 pair stable ditolak",
    stage1Reject(Object.assign(good(), { pairSol: false }), now) !== null, true);
  eq("stage1 kandidat bagus lolos", stage1Reject(good(), now), null);
  const msg = alertMessage(good(), evGood, now);
  eq("pesan judul kesimpulan+skor",
    msg.startsWith("🟢 TRENCHES RELATIF SEHAT — SKOR " + evGood.score.total + "/100"), true);
  eq("pesan bukan aman 100%", msg.includes("BUKAN aman 100%"), true);
  eq("pesan progress DBC", msg.includes("Progress DBC: 55.0%"), true);
  eq("pesan top holders bukan klaim top10",
    msg.includes("bukan klaim top10"), true);
  eq("pesan data kurang", msg.includes("Data masih kurang:"), true);
  eq("pesan saran", msg.includes("Saran: Bisa dipantau"), true);
  const st = { alerted: { [good().token]: now - 1000 } };
  eq("cooldown aktif", inCooldown(st, good(), now), true);
  eq("cooldown lewat", inCooldown(st, good(), now + CFG.cooldownMs + 1), false);
  eq("redact token telegram",
    redactUrl("https://api.telegram.org/bot123:RAHASIA/sendMessage"),
    "https://api.telegram.org/bot***/sendMessage");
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
