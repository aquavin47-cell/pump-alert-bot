#!/usr/bin/env node
// Bot alert Telegram Solana KHUSUS DLMM: NEW POOL DLMM + PUMP 5M +
// ♻️ REVERSAL/PULLBACK (turun 30-60% dari high 24j, buyer kembali,
// fee tetap tinggi) + 🎣 CURVE (pool matang sideways/range-bound,
// fee tinggi, volatilitas rendah-sedang, panen fee osilasi) +
// 🔄 BID-ASK FLIP (range 15-40% berosilasi, fee tinggi, volatilitas
// sedang-tinggi tanpa tren satu arah, panen dua kaki). Semua pesan
// menampilkan skor 💸 printing informatif (estimasi fee/jam untuk
// modal acuan PRINT_MODAL_SOL); skor ini TIDAK mengubah kriteria
// lolos alert mana pun.
// Semua tipe melewati filter anti-slow-rug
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
    for (const line of fs.readFileSync(path.join(DIR, ".env"), "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch { /* .env opsional */ }
  return { ...out, ...process.env };
}
const env = loadEnv();
const GMGN_API_KEY = env.GMGN_API_KEY || "";
const TG_TOKEN = env.TELEGRAM_BOT_TOKEN || "";
const TG_CHAT = env.TELEGRAM_CHAT_ID || "";

const CFG = {
  pumpVol5mMin: Number(env.PUMP_VOL5M_MIN || 25_000), // dilonggarkan Mulyo dari $100rb
  pumpMinLiq: Number(env.PUMP_MIN_LIQ || 10_000),
  pumpMinTx: Number(env.PUMP_MIN_TX || 15),
  washAvgTxMax: Number(env.WASH_AVG_TX_MAX || 10_000), // vol/tx di atas ini = wash
  newPoolMaxAgeMin: Number(env.NEW_POOL_MAX_AGE_MIN || 60),
  newPoolMinLiq: Number(env.NEW_POOL_MIN_LIQ || 5_000),
  newPoolMinTx5m: Number(env.NEW_POOL_MIN_TX5M || 5),
  cooldownMs: Number(env.ALERT_COOLDOWN_MIN || 15) * 60_000,
  maxPerScan: Number(env.ALERT_MAX_PER_SCAN || 3),
  loopIntervalMs: Math.max(10, Number(env.LOOP_INTERVAL_SEC || 60)) * 1000,
  pairSolOnly: (env.PAIR_SOL_ONLY ?? "1") !== "0", // hanya token/SOL, pair stable ditolak
  // ♻️ reversal/pullback
  revDropMinPct: Number(env.REVERSAL_DROP_MIN_PCT || 30),
  revDropMaxPct: Number(env.REVERSAL_DROP_MAX_PCT || 60),
  revVol5mMin: Number(env.REVERSAL_VOL5M_MIN || 5_000),
  revMinLiq: Number(env.REVERSAL_MIN_LIQ || 10_000),
  revMinTx: Number(env.REVERSAL_MIN_TX || 10),
  revMinMcap: Number(env.REVERSAL_MIN_MCAP || 50_000),
  revFeeMinPct: Number(env.REVERSAL_FEE_MIN_PCT || 0.03), // fee/activeTVL %/5m
  revBuyRatioMin: Number(env.REVERSAL_BUY_RATIO_MIN || 50), // harus di atas ini
  revPrice5mMinPct: Number(env.REVERSAL_PRICE5M_MIN_PCT || -5),
  revPrice5mMaxPct: Number(env.REVERSAL_PRICE5M_MAX_PCT || 20),
  revMinPoolAgeMin: Number(env.REVERSAL_MIN_POOL_AGE_MIN || 60),
  revMinHolders: Number(env.REVERSAL_MIN_HOLDERS || 300),
  revTop10Max: Number(env.REVERSAL_TOP10_MAX || 50),
  revDevMax: Number(env.REVERSAL_DEV_MAX || 5),
  revBotsMax: Number(env.REVERSAL_BOTS_MAX || 35),
  revOrganicMin: Number(env.REVERSAL_ORGANIC_MIN || 40),
  revHoldersChangeMinPct: Number(env.REVERSAL_HOLDERS_CHANGE_MIN_PCT || -5),
  revUniqueLpsChangeMinPct: Number(env.REVERSAL_UNIQUE_LPS_CHANGE_MIN_PCT || -20),
  revCooldownMs: Number(env.REVERSAL_COOLDOWN_MIN || 60) * 60_000,
  revMaxPerScan: Number(env.REVERSAL_MAX_PER_SCAN || 2),
  // 🎣 curve (sideways matang, panen fee osilasi)
  curveMinPoolAgeHours: Number(env.CURVE_MIN_POOL_AGE_HOURS || 24),
  curveMinLiq: Number(env.CURVE_MIN_LIQ || 10_000),
  curveMinActiveTvl: Number(env.CURVE_MIN_ACTIVE_TVL || 5_000),
  curveFee30MinPct: Number(env.CURVE_FEE30_MIN_PCT || 0.15), // fee/activeTVL %/30m
  curvePrice30mMaxAbsPct: Number(env.CURVE_PRICE30M_MAX_ABS_PCT || 5),
  curvePrice1hMaxAbsPct: Number(env.CURVE_PRICE1H_MAX_ABS_PCT || 8),
  curvePrice6hMaxAbsPct: Number(env.CURVE_PRICE6H_MAX_ABS_PCT || 15),
  curvePrice24hMaxAbsPct: Number(env.CURVE_PRICE24H_MAX_ABS_PCT || 20),
  curveVola30Min: Number(env.CURVE_VOLA30_MIN || 0.1),
  curveVola30Max: Number(env.CURVE_VOLA30_MAX || 2.5),
  curveVola24Max: Number(env.CURVE_VOLA24_MAX || 4),
  curveRangePosMin: Number(env.CURVE_RANGE_POS_MIN || 20),
  curveRangePosMax: Number(env.CURVE_RANGE_POS_MAX || 80),
  curveRangeWidth24MaxPct: Number(env.CURVE_RANGE_WIDTH24_MAX_PCT || 80),
  curveVolTvl30MinPct: Number(env.CURVE_VOL_TVL30_MIN_PCT || 0.5),
  curveMinTx30m: Number(env.CURVE_MIN_TX30M || 20),
  curveMinHolders: Number(env.CURVE_MIN_HOLDERS || 500),
  curveMinMcap: Number(env.CURVE_MIN_MCAP || 100_000),
  curveTop10Max: Number(env.CURVE_TOP10_MAX || 50),
  curveDevMax: Number(env.CURVE_DEV_MAX || 5),
  curveBotsMax: Number(env.CURVE_BOTS_MAX || 35),
  curveOrganicMin: Number(env.CURVE_ORGANIC_MIN || 40),
  curveBuyRatioMin: Number(env.CURVE_BUY_RATIO_MIN || 35),
  curveBuyRatioMax: Number(env.CURVE_BUY_RATIO_MAX || 65),
  curveCooldownMs: Number(env.CURVE_COOLDOWN_MIN || 120) * 60_000,
  curveMaxPerScan: Number(env.CURVE_MAX_PER_SCAN || 2),
  // 🔄 bid-ask flip (range berosilasi, panen kaki turun + kaki naik)
  flipMinPoolAgeHours: Number(env.FLIP_MIN_POOL_AGE_HOURS || 12),
  flipMinLiq: Number(env.FLIP_MIN_LIQ || 10_000),
  flipMinActiveTvl: Number(env.FLIP_MIN_ACTIVE_TVL || 5_000),
  flipFee30MinPct: Number(env.FLIP_FEE30_MIN_PCT || 0.15), // fee/activeTVL %/30m
  flipRangeWidthMinPct: Number(env.FLIP_RANGE_WIDTH_MIN_PCT || 15),
  flipRangeWidthMaxPct: Number(env.FLIP_RANGE_WIDTH_MAX_PCT || 40),
  flipRangePosMin: Number(env.FLIP_RANGE_POS_MIN || 15),
  flipRangePosMax: Number(env.FLIP_RANGE_POS_MAX || 85),
  flipVola30Min: Number(env.FLIP_VOLA30_MIN || 2),
  flipVola30Max: Number(env.FLIP_VOLA30_MAX || 6),
  flipPrice30mMaxAbsPct: Number(env.FLIP_PRICE30M_MAX_ABS_PCT || 15),
  flipPrice1hMaxAbsPct: Number(env.FLIP_PRICE1H_MAX_ABS_PCT || 20),
  flipPrice6hMaxAbsPct: Number(env.FLIP_PRICE6H_MAX_ABS_PCT || 25),
  flipPrice24hMaxAbsPct: Number(env.FLIP_PRICE24H_MAX_ABS_PCT || 30),
  flipVolTvl30MinPct: Number(env.FLIP_VOL_TVL30_MIN_PCT || 1),
  flipMinTx30m: Number(env.FLIP_MIN_TX30M || 30),
  flipMinHolders: Number(env.FLIP_MIN_HOLDERS || 500),
  flipMinMcap: Number(env.FLIP_MIN_MCAP || 100_000),
  flipTop10Max: Number(env.FLIP_TOP10_MAX || 50),
  flipDevMax: Number(env.FLIP_DEV_MAX || 5),
  flipBotsMax: Number(env.FLIP_BOTS_MAX || 35),
  flipOrganicMin: Number(env.FLIP_ORGANIC_MIN || 40),
  flipBuyRatioMin: Number(env.FLIP_BUY_RATIO_MIN || 35),
  flipBuyRatioMax: Number(env.FLIP_BUY_RATIO_MAX || 65),
  flipHoldersChangeMinPct: Number(env.FLIP_HOLDERS_CHANGE_MIN_PCT || -5),
  flipUniqueLpsChangeMinPct: Number(env.FLIP_UNIQUE_LPS_CHANGE_MIN_PCT || -20),
  flipMinBounces: Number(env.FLIP_MIN_BOUNCES || 2),
  flipCooldownMs: Number(env.FLIP_COOLDOWN_MIN || 120) * 60_000,
  flipMaxPerScan: Number(env.FLIP_MAX_PER_SCAN || 2),
  // anti-slow-rug (semua tipe alert)
  slowrugEnabled: (env.SLOWRUG_ENABLED ?? "1") !== "0",
  slowrugMinSignals: Number(env.SLOWRUG_MIN_SIGNALS || 2),
  slowrugOrganicMin: Number(env.SLOWRUG_ORGANIC_MIN || 40),
  slowrugBotsMax: Number(env.SLOWRUG_BOTS_MAX || 35),
  slowrugTop10Max: Number(env.SLOWRUG_TOP10_MAX || 55),
  slowrugDevMax: Number(env.SLOWRUG_DEV_MAX || 5),
  slowrugBuyRatioWeak: Number(env.SLOWRUG_BUY_RATIO_WEAK || 40),
  slowrugHistoryLiqDropPct: Number(env.SLOWRUG_HISTORY_LIQ_DROP_PCT || 20),
  slowrugHistoryPriceDropPct: Number(env.SLOWRUG_HISTORY_PRICE_DROP_PCT || 10),
  slowrugHistoryMinSpanMin: Number(env.SLOWRUG_HISTORY_MIN_SPAN_MIN || 30),
  slowrugSampleMin: Number(env.SLOWRUG_SAMPLE_MIN || 5),
  slowrugHistoryHours: Number(env.SLOWRUG_HISTORY_HOURS || 6),
  slowrugHistoryMaxPools: Number(env.SLOWRUG_HISTORY_MAX_POOLS || 300),
  // 💸 skor printing (informatif di semua pesan, bukan filter lolos)
  printModalSol: Number(env.PRINT_MODAL_SOL || 1),
  printSolPriceUsd: Number(env.PRINT_SOL_PRICE_USD || 0), // fallback bila data pool tanpa harga SOL
  printKuatPctHour: Number(env.PRINT_KUAT_PCT_HOUR || 0.3), // %/jam modal
  printSedangPctHour: Number(env.PRINT_SEDANG_PCT_HOUR || 0.1),
  printActiveRiskMax: Number(env.PRINT_ACTIVE_RISK_MAX || 3_000),
  printActiveSweetMin: Number(env.PRINT_ACTIVE_SWEET_MIN || 5_000),
  printActiveSweetMax: Number(env.PRINT_ACTIVE_SWEET_MAX || 20_000),
  printActiveRemahMin: Number(env.PRINT_ACTIVE_REMAH_MIN || 100_000),
  // 📐 saran range fleksibel (informatif, sama dengan bot paper;
  // pengali/batas per tipe di FLEX_RANGE_DEFAULTS, plafon bin di sini)
  rangeMaxBins: Number(env.RANGE_MAX_BINS || 69),
  rangeVolaMultScale: Number(env.RANGE_VOLA_MULT_SCALE || 1),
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

const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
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

async function fetchJson(url, opts = {}, timeoutMs = 20000) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error("HTTP " + res.status + " " + url.split("?")[0]);
  return res.json();
}

// ------------------------------------------------------------------ state
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (s && typeof s === "object") return { alerted: {}, gmgnCooldownUntil: null, ticks: 0, ...s };
  } catch { /* state baru */ }
  return { alerted: {}, gmgnCooldownUntil: null, ticks: 0 };
}
function saveState(state) {
  const tmp = STATE_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_PATH);
}
function acquireLock() {
  try {
    const fd = fs.openSync(LOCK_PATH, "wx");
    fs.writeFileSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch {
    try { // lock basi > 3 menit dibersihkan
      if (Date.now() - fs.statSync(LOCK_PATH).mtimeMs > 180_000) {
        fs.unlinkSync(LOCK_PATH);
        return acquireLock();
      }
    } catch { /* abaikan */ }
    return false;
  }
}
const releaseLock = () => { try { fs.unlinkSync(LOCK_PATH); } catch { /* abaikan */ } };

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
  const candidates = rank.map((t) => {
    const buys = num(t.buys ?? t.buy_count), sells = num(t.sells ?? t.sell_count);
    const created = num(t.creation_timestamp ?? t.open_timestamp ?? t.created_timestamp);
    return {
      source: "GMGN", token: t.address || t.token_address || null,
      symbol: t.symbol || "?", pool: null, dex: t.exchange || t.launchpad_platform || "GMGN",
      vol5m: num(t.volume), priceChg5m: num(t.price_change_percent5m ?? t.change5m ?? t.price_change_5m),
      buys, sells, tx: buys !== null && sells !== null ? buys + sells : num(t.swaps ?? t.swap_count),
      mcap: num(t.market_cap ?? t.marketcap), liq: num(t.liquidity),
      holders: num(t.holder_count ?? t.holders),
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
  return (Array.isArray(data?.data) ? data.data : []).map(geckoPool).filter((c) => c.token);
}

// ---------------------------------------------------------------- Meteora
// Khusus DLMM: pool_type=dlmm selalu di filter server, dan pool_type
// dicek lagi di klien. fee_active_tvl_ratio dalam persen per 5m,
// bin_step di dlmm_params.bin_step (terprobe live 18 Des 2026).
function meteoraPool(p) {
  return {
    source: "Meteora", token: p.token_x?.address || null,
    symbol: p.token_x?.symbol || (p.name || "?").split("-")[0],
    pool: p.pool_address || null, dex: "meteora-dlmm", poolType: p.pool_type || null,
    vol5m: num(p.volume), priceChg5m: num(p.pool_price_change_pct),
    buys: null, sells: null, tx: num(p.swap_count),
    uniqueTraders: num(p.unique_traders),
    mcap: num(p.token_x?.market_cap), liq: num(p.tvl), activeTvl: num(p.active_tvl),
    feeActiveTvlPct: num(p.fee_active_tvl_ratio),
    binStep: num(p.dlmm_params?.bin_step),
    holders: num(p.base_token_holders),
    poolPrice: num(p.pool_price), maxPrice: num(p.max_price), minPrice: num(p.min_price),
    volatility: num(p.volatility), volumeTvlRatioPct: num(p.volume_tvl_ratio),
    holdersChangePct: num(p.base_token_holders_change_pct),
    tvlChangePct: num(p.tvl_change_pct),
    uniqueLpsChangePct: num(p.unique_lps_change_pct),
    topHoldersPct: num(p.token_x?.top_holders_pct),
    devBalancePct: num(p.token_x?.dev_balance_pct),
    organicScore: num(p.token_x?.organic_score),
    createdAtMs: num(p.pool_created_at),
    mintAuthority: p.token_x?.has_mint_authority === true,
    freezeAuthority: p.token_x?.has_freeze_authority === true,
    pairX: { mint: p.token_x?.address || null, symbol: p.token_x?.symbol || null, tags: p.token_x?.tags || [] },
    pairY: { mint: p.token_y?.address || null, symbol: p.token_y?.symbol || null, tags: p.token_y?.tags || [] },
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
    .map(meteoraPool)
    .filter((c) => c.token && c.poolType === "dlmm");
}

// ------------------------------------------------------------------ filter
export function pumpReject(c) {
  if (!c.dlmm) return "tidak punya pool DLMM";
  const pr = pairReject(c.dlmm);
  if (pr) return pr;
  if (c.vol5m === null || c.vol5m < CFG.pumpVol5mMin)
    return "volume 5m " + fmtUsd(c.vol5m) + " < " + fmtUsd(CFG.pumpVol5mMin);
  if (c.liq !== null && c.liq < CFG.pumpMinLiq)
    return "likuiditas " + fmtUsd(c.liq) + " < " + fmtUsd(CFG.pumpMinLiq);
  if (c.tx !== null && c.tx < CFG.pumpMinTx)
    return "tx 5m " + c.tx + " < " + CFG.pumpMinTx + " (wash?)";
  if (c.tx !== null && c.tx > 0 && c.vol5m / c.tx > CFG.washAvgTxMax)
    return "rata-rata " + fmtUsd(c.vol5m / c.tx) + "/tx (wash)";
  if (c.mintAuthority || c.freezeAuthority) return "mint/freeze authority aktif";
  return null;
}
export function newPoolReject(c, nowMs) {
  if (c.poolType !== "dlmm") return "bukan pool DLMM";
  const pr = pairReject(c);
  if (pr) return pr;
  if (c.createdAtMs === null) return "umur pool tidak diketahui";
  const ageMin = (nowMs - c.createdAtMs) / 60000;
  if (ageMin < 0 || ageMin > CFG.newPoolMaxAgeMin)
    return "umur pool " + ageMin.toFixed(0) + " mnt > " + CFG.newPoolMaxAgeMin + " mnt";
  if (c.liq === null || c.liq < CFG.newPoolMinLiq)
    return "likuiditas " + fmtUsd(c.liq) + " < " + fmtUsd(CFG.newPoolMinLiq);
  if (c.tx !== null && c.tx < CFG.newPoolMinTx5m)
    return "tx 5m " + c.tx + " < " + CFG.newPoolMinTx5m;
  if (c.mintAuthority || c.freezeAuthority) return "mint/freeze authority aktif";
  return null;
}

// ---------------------------------------------------------------- Jupiter
// Audit + stats untuk kandidat yang lolos filter dasar saja (hemat
// rate limit): buy ratio 5m dari buyVolume/sellVolume, bots %,
// organic score, dan bleed likuiditas/harga/holder 1j/6j/24j untuk
// deteksi slow rug. Best-effort: gagal = null, filter memakai data
// Meteora/GMGN/Gecko yang ada.
async function fetchJupiter(mint) {
  const data = await fetchJson(
    "https://datapi.jup.ag/v1/assets/search?query=" + encodeURIComponent(mint), {}, 12000);
  const t = (Array.isArray(data) ? data : [data]).find((x) => x?.id === mint) ||
    (Array.isArray(data) ? data[0] : data);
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
    stats1h: st(t.stats1h), stats6h: st(t.stats6h), stats24h: st(t.stats24h),
  };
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
  if (d.createdAtMs !== null && (nowMs - d.createdAtMs) / 60000 < CFG.revMinPoolAgeMin)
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
    if (!p.pool || p.liq === null || p.liq < 3000 || p.poolPrice === null) continue;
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
};
export function flexRange(type, c, override = {}) {
  const d = { ...(FLEX_RANGE_DEFAULTS[type] || FLEX_RANGE_DEFAULTS.pump), ...override };
  const maxBins = override.maxBins || 69;
  const vola30 = c?.dlmm?.tf30?.volatility ?? c?.tf30?.volatility ?? null;
  const volaPool = c?.dlmm?.volatility ?? c?.volatility ?? null;
  const vola24 = c?.dlmm?.tf24?.volatility ?? c?.tf24?.volatility ?? null;
  const volatility = vola30 ?? volaPool ?? vola24;
  const volaSource = vola30 !== null && vola30 !== undefined ? "30m"
    : volaPool !== null && volaPool !== undefined ? "pool"
    : vola24 !== null && vola24 !== undefined ? "24j" : null;
  const binStep = c?.dlmm?.binStep ?? c?.binStep ?? null;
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
function links(c) {
  const dex = c.pool
    ? "https://dexscreener.com/solana/" + c.pool
    : "https://dexscreener.com/solana/" + c.token;
  return "DexScreener: " + dex + "\nGMGN: https://gmgn.ai/sol/token/" + c.token;
}
function commonLines(c, nowMs, type) {
  const buyRatio = c.buys !== null && c.sells !== null && c.buys + c.sells > 0
    ? Math.round((c.buys / (c.buys + c.sells)) * 100) + "%" : null;
  return [
    "Volume 5m " + fmtUsd(c.vol5m) + " · harga 5m " + fmtPct(c.priceChg5m),
    "Tx 5m " + (c.tx ?? "?") +
      (c.buys !== null ? " (buy " + c.buys + " / sell " + c.sells + ", buy ratio " + buyRatio + ")" : ""),
    "MCap " + fmtUsd(c.mcap) + " · Likuiditas " + fmtUsd(c.liq) +
      (c.holders !== null ? " · Holders " + c.holders : ""),
    "Umur pool " + fmtAge(c.createdAtMs ? nowMs - c.createdAtMs : null) +
      " · " + c.dex + " · sumber " + c.source,
    ...(c.dlmm ? ["Pool DLMM terbaik fee/activeTVL " +
      (c.dlmm.feeActiveTvlPct !== null ? c.dlmm.feeActiveTvlPct.toFixed(4) + "%/5m" : "?") +
      " · bin_step " + (c.dlmm.binStep ?? "?") +
      " · TVL " + fmtUsd(c.dlmm.liq) + " (aktif " + fmtUsd(c.dlmm.activeTvl) + ")",
      "Pool: " + c.dlmm.pool] : []),
    flexRangeLine(type, c, { maxBins: CFG.rangeMaxBins,
      volaMult: (FLEX_RANGE_DEFAULTS[type]?.volaMult || 6) * CFG.rangeVolaMultScale }),
    printingLine(c, type),
    "Token: " + c.token,
    links(c),
  ].join("\n");
}
const pumpMessage = (c, nowMs) =>
  "🚀 PUMP 5M DLMM — " + c.symbol + "\n" + commonLines(c, nowMs, "pump");
const newPoolMessage = (c, nowMs) =>
  "🆕 NEW POOL DLMM — " + c.symbol + "\n" + commonLines(c, nowMs, "new");
const reversalMessage = (c, nowMs) =>
  "♻️ REVERSAL/PULLBACK DLMM — " + c.symbol + "\n" +
  "Turun " + (c.dropFromHighPct?.toFixed(1) ?? "?") + "% dari high 24j (proxy max_price pool)" +
  " · buy ratio 5m " + (c.buyRatio5m?.toFixed(1) ?? "?") + "%" +
  " · fee/activeTVL " + (c.dlmm?.feeActiveTvlPct?.toFixed(4) ?? "?") + "%/5m\n" +
  commonLines(c, nowMs, "reversal") +
  "\nTanda probabilitas pullback sehat, bukan kepastian reversal.";
const curveMessage = (c, nowMs) => {
  const t30 = c.dlmm?.tf30, t24 = c.dlmm?.tf24;
  return "🎣 CURVE DLMM — " + c.symbol + "\n" +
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
  return "🔄 BID-ASK FLIP DLMM — " + c.symbol + "\n" +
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

// ---------------------------------------------------------------- telegram
async function sendTelegram(text) {
  if (!TG_TOKEN || !TG_CHAT) throw new Error("TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID belum diisi di .env");
  const res = await fetch("https://api.telegram.org/bot" + TG_TOKEN + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: TG_CHAT, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new Error("Telegram HTTP " + res.status + " " + (data?.description || ""));
}

// -------------------------------------------------------------------- tick
async function runTick(dryRun) {
  const nowMs = Date.now();
  if (!acquireLock()) { console.log(JSON.stringify({ ts: new Date(nowMs).toISOString(), locked: true })); return; }
  try {
    const state = loadState();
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
    // Riwayat pool untuk deteksi kuras bertahap (slow rug).
    updateHistory(state, all.filter((c) => c.poolType === "dlmm"), nowMs);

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

    const alerts = [], rejected = { pump: {}, newPool: {}, reversal: {}, curve: {}, flip: {} };
    const bump = (bag, reason) => { const k = reason.replace(/[0-9][0-9.,]*/g, "N"); bag[k] = (bag[k] || 0) + 1; };
    // Tahap 1: filter dasar per tipe. Reversal tahap 1 tanpa buy ratio
    // (butuh Jupiter), dinilai penuh setelah enrich.
    const pumpPass = [], newPass = [], revPre = [];
    for (const c of uniq) {
      const pr = pumpReject(c);
      if (!pr) pumpPass.push(c); else bump(rejected.pump, pr);
    }
    const seenNewPool = new Set();
    for (const c of newPoolCandidates) {
      if (seenNewPool.has(c.pool)) continue;
      seenNewPool.add(c.pool);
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
    // Enrich Jupiter hanya kandidat yang lolos tahap 1 (maks 30 token):
    // buy ratio, bots, organic, bleed untuk slow rug semua tipe.
    const enrichTokens = [...new Map(
      [...pumpPass, ...newPass, ...revPre.slice(0, 20), ...curvePreDedup.slice(0, 20),
        ...flipPreDedup.slice(0, 20)]
        .map((c) => [c.token, c])).values()]
      .slice(0, 40);
    let jupOk = 0;
    for (const c of enrichTokens) {
      try {
        const j = await fetchJupiter(c.token);
        if (j) {
          jupOk++;
          c.jup = j; c.botsPct = j.botsPct; c.organicScore = j.organicScore;
          c.topHoldersPct = j.topHoldersPct; c.authorityActive = j.authorityActive;
          c.buyRatio5m = j.buyRatio5m;
        }
      } catch { /* best-effort */ }
      if (c.buyRatio5m === null || c.buyRatio5m === undefined)
        c.buyRatio5m = c.buys !== null && c.sells !== null && c.buys + c.sells > 0
          ? (c.buys / (c.buys + c.sells)) * 100 : null;
      await sleep(150);
    }
    sources.jupiterEnrich = jupOk + "/" + enrichTokens.length;
    // New-pool dinilai per pool; salin data enrich token ke pool-nya.
    const enrichedByToken = new Map(enrichTokens.map((c) => [c.token, c]));
    for (const c of [...newPass, ...curvePreDedup, ...flipPreDedup]) {
      const e = enrichedByToken.get(c.token);
      if (e && e !== c) for (const k of ["jup", "botsPct", "organicScore", "topHoldersPct", "authorityActive", "buyRatio5m"])
        if (c[k] === undefined) c[k] = e[k];
    }
    // Tahap 2: slow rug untuk SEMUA tipe + reversal penuh.
    let slowrugDitolak = 0;
    const slowrugOf = (c) => {
      const pool = c.dlmm?.pool || c.pool;
      const r = slowrugReject(c, pool ? state.history?.[pool] : null, nowMs);
      if (r) slowrugDitolak++;
      return r;
    };
    for (const c of pumpPass) {
      const sr = slowrugOf(c);
      if (sr) bump(rejected.pump, sr);
      else alerts.push({ type: "pump", c, text: pumpMessage(c, nowMs) });
    }
    for (const c of newPass) {
      const sr = slowrugOf(c);
      if (sr) bump(rejected.newPool, sr);
      else alerts.push({ type: "new", c, text: newPoolMessage(c, nowMs) });
    }
    const pumpTokens = new Set(alerts.filter((a) => a.type === "pump").map((a) => a.c.token));
    let reversalTerdekat = null;
    for (const c of revPre) {
      const rr = reversalReject(c, nowMs) || slowrugOf(c);
      if (rr) {
        bump(rejected.reversal, rr);
        if (!reversalTerdekat)
          reversalTerdekat = { symbol: c.symbol, turunDariHighPct: +c.dropFromHighPct.toFixed(1),
            vol5m: Math.round(c.vol5m ?? 0), alasan: rr };
      } else if (!pumpTokens.has(c.token))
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
      const cr = curveReject(c, nowMs) || slowrugOf(c);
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
      const fr = flipReject(c, nowMs, state.history?.[c.dlmm.pool]) || slowrugOf(c);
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
    const sortKey = (a) => a.c.vol5m ?? (a.type === "curve" || a.type === "flip" ? 20_000 : 0);
    alerts.sort((a, b) => sortKey(b) - sortKey(a));

    let sent = 0, skippedCooldown = 0, sentReversal = 0, sentCurve = 0, sentFlip = 0;
    for (const a of alerts) {
      if (sent >= CFG.maxPerScan) break;
      if (a.type === "reversal" && sentReversal >= CFG.revMaxPerScan) continue;
      if (a.type === "curve" && sentCurve >= CFG.curveMaxPerScan) continue;
      if (a.type === "flip" && sentFlip >= CFG.flipMaxPerScan) continue;
      const key = a.type + ":" + (a.type === "new" ? a.c.pool : a.c.token);
      const cooldown = a.type === "reversal" ? CFG.revCooldownMs
        : a.type === "curve" ? CFG.curveCooldownMs
        : a.type === "flip" ? CFG.flipCooldownMs : CFG.cooldownMs;
      if (state.alerted[key] && nowMs - state.alerted[key] < cooldown) { skippedCooldown++; continue; }
      if (dryRun) console.log("--- DRY-RUN ALERT ---\n" + a.text);
      else await sendTelegram(a.text);
      state.alerted[key] = nowMs;
      sent++;
      if (a.type === "reversal") sentReversal++;
      if (a.type === "curve") sentCurve++;
      if (a.type === "flip") sentFlip++;
    }
    // Bersihkan cooldown lama.
    for (const k of Object.keys(state.alerted))
      if (nowMs - state.alerted[k] >
          Math.max(CFG.cooldownMs, CFG.revCooldownMs, CFG.curveCooldownMs, CFG.flipCooldownMs) * 4)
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
      slowrugDitolak, reversalTerdekat, curveTerdekat, flipTerdekat,
      poolRiwayat: Object.keys(state.history || {}).length,
      terkirim: sent, skipCooldown: skippedCooldown, rejected,
    }));
  } finally { releaseLock(); }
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
    const waitMs = CFG.loopIntervalMs - (Date.now() - started);
    if (waitMs > 0)
      await new Promise((resolve) => {
        const timer = setTimeout(() => { wake = null; resolve(); }, waitMs);
        wake = () => { clearTimeout(timer); wake = null; resolve(); };
      });
  }
  console.log(JSON.stringify({ ts: new Date().toISOString(), loop: "selesai" }));
}

// --------------------------------------------------------------------- CLI
const cmd = process.argv[2] || "tick";
if (cmd === "--loop" || cmd === "loop") await runLoop();
else if (cmd === "tick") await runTick(false);
else if (cmd === "--dry-run" || cmd === "dry-run") await runTick(true);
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
    pairX: tokSide, pairY: solSide,
    dlmm: { feeActiveTvlPct: 0.01, binStep: 20, pairX: tokSide, pairY: solSide },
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
  eq("new lolos", newPoolReject(base, Date.now()), null);
  eq("new tua", newPoolReject({ ...base, createdAtMs: Date.now() - 61 * 60000 }, Date.now()) !== null, true);
  eq("new liq kurang", newPoolReject({ ...base, liq: 4_999 }, Date.now()) !== null, true);
  // ♻️ reversal: turun 40% dari high 24j, buyer kembali, fee tinggi.
  const nowT = Date.now();
  const revBase = { ...base, vol5m: 20_000, tx: 80, priceChg5m: 2, mcap: 500_000,
    holders: 2000, buyRatio5m: 62, botsPct: 10, organicScore: 70, topHoldersPct: 25,
    dlmm: { ...base.dlmm, liq: 40_000, feeActiveTvlPct: 0.08, devBalancePct: 0.5,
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
  console.log("self-test: " + pass + " lolos, " + fail + " gagal");
  if (fail) process.exit(1);
} else {
  console.log("Pakai: node bot.mjs --loop | tick | --dry-run | --test | --get-chat-id | self-test");
}
