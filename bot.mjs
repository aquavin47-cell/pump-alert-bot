#!/usr/bin/env node
// Bot alert Telegram Solana KHUSUS DLMM: NEW POOL DLMM (umur <=30
// menit) + PUMP 5M (volume 5 menit >= $25rb, dilonggarkan Mulyo, hanya
// token yang punya pool DLMM). Mode --loop untuk PM2 (tick live tiap
// 60 detik) atau tick sekali jalan untuk cron, state atomik,
// cooldown per token+jenis 15 menit, maks 3 alert/scan.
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
    createdAtMs: num(p.pool_created_at),
    mintAuthority: p.token_x?.has_mint_authority === true,
    freezeAuthority: p.token_x?.has_freeze_authority === true,
    pairX: { mint: p.token_x?.address || null, symbol: p.token_x?.symbol || null, tags: p.token_x?.tags || [] },
    pairY: { mint: p.token_y?.address || null, symbol: p.token_y?.symbol || null, tags: p.token_y?.tags || [] },
  };
}
async function fetchMeteoraDlmm(kind, nowMs) {
  const filters = kind === "new"
    ? "pool_type=dlmm&&pool_created_at>=" + (nowMs - CFG.newPoolMaxAgeMin * 60000) +
      "&&pool_created_at<=" + nowMs
    : "pool_type=dlmm&&volume>=100";
  const url = "https://pool-discovery-api.datapi.meteora.ag/pools?page_size=100" +
    "&timeframe=5m&category=" + kind + "&filter_by=" + encodeURIComponent(filters);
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

// ----------------------------------------------------------------- pesan
function links(c) {
  const dex = c.pool
    ? "https://dexscreener.com/solana/" + c.pool
    : "https://dexscreener.com/solana/" + c.token;
  return "DexScreener: " + dex + "\nGMGN: https://gmgn.ai/sol/token/" + c.token;
}
function commonLines(c, nowMs) {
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
    "Token: " + c.token,
    links(c),
  ].join("\n");
}
const pumpMessage = (c, nowMs) =>
  "🚀 PUMP 5M DLMM — " + c.symbol + "\n" + commonLines(c, nowMs);
const newPoolMessage = (c, nowMs) =>
  "🆕 NEW POOL DLMM — " + c.symbol + "\n" + commonLines(c, nowMs);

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

    const alerts = [], rejected = { pump: {}, newPool: {} };
    const bump = (bag, reason) => { const k = reason.replace(/[0-9][0-9.,]*/g, "N"); bag[k] = (bag[k] || 0) + 1; };
    for (const c of uniq) {
      const pr = pumpReject(c);
      if (!pr) alerts.push({ type: "pump", c, text: pumpMessage(c, nowMs) });
      else bump(rejected.pump, pr);
    }
    const seenNewPool = new Set();
    for (const c of newPoolCandidates) {
      if (seenNewPool.has(c.pool)) continue;
      seenNewPool.add(c.pool);
      const nr = newPoolReject(c, nowMs);
      if (!nr) alerts.push({ type: "new", c, text: newPoolMessage(c, nowMs) });
      else bump(rejected.newPool, nr);
    }
    // Token pump tanpa pool DLMM tercatat sebagai reject, bukan diam.
    for (const c of uniq)
      if (!c.dlmm && c.vol5m !== null && c.vol5m >= CFG.pumpVol5mMin)
        bump(rejected.pump, "tidak punya pool DLMM");
    alerts.sort((a, b) => (b.c.vol5m ?? 0) - (a.c.vol5m ?? 0));

    let sent = 0, skippedCooldown = 0;
    for (const a of alerts) {
      if (sent >= CFG.maxPerScan) break;
      const key = a.type + ":" + (a.type === "new" ? a.c.pool : a.c.token);
      if (state.alerted[key] && nowMs - state.alerted[key] < CFG.cooldownMs) { skippedCooldown++; continue; }
      if (dryRun) console.log("--- DRY-RUN ALERT ---\n" + a.text);
      else await sendTelegram(a.text);
      state.alerted[key] = nowMs;
      sent++;
    }
    // Bersihkan cooldown lama.
    for (const k of Object.keys(state.alerted))
      if (nowMs - state.alerted[k] > CFG.cooldownMs * 4) delete state.alerted[k];
    saveState(state);

    console.log(JSON.stringify({
      ts: new Date(nowMs).toISOString(), tick: state.ticks, dryRun,
      sources, kandidatUnik: uniq.length,
      lolosPump: alerts.filter((a) => a.type === "pump").length,
      lolosNewPool: alerts.filter((a) => a.type === "new").length,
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
  console.log("self-test: " + pass + " lolos, " + fail + " gagal");
  if (fail) process.exit(1);
} else {
  console.log("Pakai: node bot.mjs --loop | tick | --dry-run | --test | --get-chat-id | self-test");
}
