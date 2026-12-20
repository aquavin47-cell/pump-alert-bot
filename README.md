# Bot alert DLMM Solana → Telegram

Khusus Meteora DLMM, alert ke bot Telegram @cekmarket001_bot, dua
jenis berlabel jelas:

- **🆕 NEW POOL DLMM** — pool DLMM baru umur ≤60 menit, likuiditas
  ≥$5rb, tx 5m ≥5. Bukan DAMM/PumpSwap/Raydium.
- **🚀 PUMP 5M DLMM** — token volume 5 menit **≥$25rb** yang punya
  pool DLMM, likuiditas ≥$10rb, tx 5m ≥15, rata-rata volume/tx
  ≤$10rb (di atas itu ditolak wash), mint/freeze authority aktif
  ditolak. Token pump tanpa pool DLMM ditolak dengan alasan tercatat
  di log scan. Pesan berisi volume 5m, perubahan harga 5m, tx
  buy/sell + buy ratio bila ada, market cap, likuiditas, holders,
  umur pool, **fee/activeTVL pool DLMM terbaik (%/5m) + bin_step**,
  alamat pool, link DexScreener + GMGN.

Ambang di atas sudah dilonggarkan atas perintah Mulyo (dari volume
$100rb, likuiditas new pool $10rb, umur 30 menit, cooldown 30 menit).
Filter keamanan inti tidak dilonggarkan: authority aktif dan wash
mencolok tetap ditolak. Jalan di PM2 mode `--loop` (tick live tiap
60 detik), state atomik, cooldown per token/pool+jenis 15 menit,
maks 3 alert per scan.

## Sumber data dan status probe

Utama: Meteora Pool Discovery `timeframe=5m` filter
`pool_type=dlmm` — `category=new` rentang `pool_created_at` 60 menit
terakhir untuk new pool, `category=trending volume>=100` untuk peta
pool DLMM per token (pool terbaik = fee/activeTVL 5m tertinggi).
Terprobe live 18 Des 2026: `fee_active_tvl_ratio` persen per 5m,
`bin_step` di `dlmm_params.bin_step`.

Pelengkap data token saja (bukan sumber pool non-DLMM):
GeckoTerminal `trending_pools` dan GMGN OpenAPI
`GET /v1/market/rank?chain=sol&interval=5m` bila `GMGN_API_KEY` ada
(parser rank defensif, cooldown 429 dihormati). Tanpa key bot tetap
jalan dari Meteora + GeckoTerminal, status scan `gmgn:tanpa-key`.

Catatan jujur dry-run 18 Des 2026: sebelum longgar 0 pump / 0 new
pool dari 62 kandidat unik; sesudah longgar tetap 0/0 saat itu juga —
kandidat pump DLMM terbesar (MU-USDC volume 5m ±$187rb, SKHY-USDC
±$137rb) tertolak mint/freeze authority aktif (token saham/RWA
issuer-nya memang memegang authority), dan 4 pool DLMM baru semuanya
likuiditas di bawah $5rb. Alert akan muncul saat pasar memberi
kandidat yang lolos filter inti.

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

`--test` mengirim satu pesan tes ke Telegram. Jalan live di PM2
(mode `--loop`, tick tiap 60 detik, error satu tick tidak mematikan
loop, SIGTERM/SIGINT ditangani bersih):

```
pm2 start bot.mjs --name pump-alert -- --loop
pm2 save
pm2 status
pm2 logs pump-alert --lines 20 --nostream
```

Kalau sebelumnya sempat dipasang cron, hapus cron lamanya supaya
tidak dobel tick:

```
crontab -l | grep -v pump-alert-bot | crontab -
crontab -l
```

Mode tick sekali jalan tetap ada (`node bot.mjs tick`) untuk cron
atau cek manual, dan `--dry-run` untuk tes tanpa kirim Telegram.

## Setelan (env di .env, tanpa edit kode)

`PUMP_VOL5M_MIN` (25000), `PUMP_MIN_LIQ` (10000), `PUMP_MIN_TX` (15),
`WASH_AVG_TX_MAX` (10000), `NEW_POOL_MAX_AGE_MIN` (60),
`NEW_POOL_MIN_LIQ` (5000), `NEW_POOL_MIN_TX5M` (5),
`ALERT_COOLDOWN_MIN` (15), `ALERT_MAX_PER_SCAN` (3),
`LOOP_INTERVAL_SEC` (60, interval tick mode `--loop`).

Token Telegram dan key GMGN hanya di `.env` VPS — jangan commit,
jangan kirim lewat chat. Bot ini alert saja, tidak trading.

## Pair SOL saja (PAIR_SOL_ONLY)

Default `PAIR_SOL_ONLY=1`: hanya pool DLMM berpasangan token/SOL yang
jadi alert, untuk NEW POOL dan PUMP. Pool stable/SOL (mis. USDC/SOL,
SOL/USDT), stable/stable, token/USDC, dan pool tanpa SOL ditolak
dengan alasan tercatat di log scan. Stable dikenali dari mint dikenal
(USDC, USDT, PYUSD), tag `stable` dari Meteora/Jupiter, atau simbol
stable (USDC, USDT, PYUSD, USD1, USDG, FDUSD, DAI, USDS, USDE, USDY,
UXD, CASH). Matikan dengan `PAIR_SOL_ONLY=0` di `.env`, lalu restart
PM2.
