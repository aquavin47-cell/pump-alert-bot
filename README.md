# Bot alert pump Solana → Telegram

Alert ke bot Telegram @cekmarket001_bot, dua jenis berlabel jelas:

- **🆕 NEW POOL** — pool Solana baru umur ≤30 menit, likuiditas ≥$10rb,
  tx 5m ≥10. Sumber GeckoTerminal `new_pools` (PumpSwap, Raydium,
  Meteora, dll) + Meteora Pool Discovery (DLMM/DAMM).
- **🚀 PUMP 5M** — token volume 5 menit **≥$100rb** (ambang Mulyo),
  likuiditas ≥$20rb, tx 5m ≥30, rata-rata volume/tx ≤$10rb (di atas
  itu ditolak sebagai wash), mint/freeze authority aktif ditolak.
  Pesan berisi volume 5m, perubahan harga 5m, tx buy/sell + buy ratio,
  market cap, likuiditas, holders bila ada, umur pool, link
  DexScreener + GMGN.

Cron tick tiap 1 menit, state atomik, cooldown per token+jenis
30 menit, maks 3 alert per scan (volume terbesar dulu).

## Sumber data dan status probe

Terprobe live 18 Des 2026 dari sisi Ember (tanpa key):

- GeckoTerminal Solana `new_pools` + `trending_pools` — 200, field
  volume m5, tx buy/sell m5, price change m5, reserve, pool_created_at.
- Meteora Pool Discovery `timeframe=5m` — 200, field volume, swap_count,
  tvl, pool_created_at, holders, authority token_x.

Menunggu key Mulyo di VPS:

- GMGN OpenAPI `GET /v1/market/rank?chain=sol&interval=5m` — endpoint
  dan auth `X-APIKEY` + `timestamp` + `client_id` mengikuti pola bot
  uyar yang sudah terbukti menerima key; parser rank defensif
  (`data.rank`/`data.data.rank`/`rank`/`data` array), cooldown 429
  dihormati (request berulang memperpanjang ban GMGN). Tanpa key bot
  tetap jalan dari GeckoTerminal + Meteora, status scan `gmgn:tanpa-key`.

Catatan jujur: volume 5m ≥$100rb itu langka — dry-run pertama
54 kandidat unik, 0 lolos pump, 3 lolos new pool. Alert pump akan
sering kosong; itu ambangnya, bukan bug.

## Pasang di VPS

```
mkdir -p /home/ubuntu/pump-alert-bot
cd /home/ubuntu/pump-alert-bot
# salin bot.mjs + .env.example ke folder ini (atau git clone repo-nya), lalu:
cp .env.example .env
nano .env
```

Isi di nano: `GMGN_API_KEY`, `TELEGRAM_BOT_TOKEN` (token
@cekmarket001_bot), `TELEGRAM_CHAT_ID`. Belum tahu chat id? Isi token
dulu, kirim pesan apa pun ke bot dari Telegram, lalu:

```
node bot.mjs --get-chat-id
```

Masukkan chat id yang tampil ke `.env`, lalu uji:

```
node --check bot.mjs && echo OK bot.mjs
node bot.mjs self-test
node bot.mjs --dry-run
node bot.mjs --test
```

`--test` mengirim satu pesan tes ke Telegram. Cron tiap 1 menit:

```
(crontab -l 2>/dev/null; echo '* * * * * cd /home/ubuntu/pump-alert-bot && /usr/bin/node bot.mjs tick >> bot.log 2>&1') | crontab -
crontab -l
tail -5 bot.log
```

## Setelan (env, opsional)

`PUMP_VOL5M_MIN` (100000), `PUMP_MIN_LIQ` (20000), `PUMP_MIN_TX` (30),
`WASH_AVG_TX_MAX` (10000), `NEW_POOL_MAX_AGE_MIN` (30),
`NEW_POOL_MIN_LIQ` (10000), `NEW_POOL_MIN_TX5M` (10),
`ALERT_COOLDOWN_MIN` (30), `ALERT_MAX_PER_SCAN` (3).

Token Telegram dan key GMGN hanya di `.env` VPS — jangan commit,
jangan kirim lewat chat. Bot ini alert saja, tidak trading.
