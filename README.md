# 💧 Bot Alert DLMM Volume Kencang Fee Basah

Satu-satunya alert: **💧 DLMM VOLUME KENCANG FEE BASAH** dengan skor
0–100 di judul pesan Telegram.

Aturan (keputusan Mulyo 20 Des 2026): **semua pool Meteora DLMM
pair token/SOL saja** — stable/SOL seperti USDC/SOL dan
token/stable ditolak. Selain pair SOL, **tidak ada batasan apa
pun**: umur pool bebas (new pool boleh), tidak ada filter
keamanan/mcap/holder/organic/bots/top holder/dev/authority/
buy ratio/dump. Satu-satunya syarat lolos: **volume kencang +
fee/pool basah**. Info keamanan yang tersedia ditampilkan di
pesan sebagai info saja, tidak pernah menolak — cek sendiri
sebelum entry.

## Cara pasang / jalan

Di VPS, di folder bot alert yang lama (isi repo diganti total bot
ini; `.env` lama tetap cocok karena nama variabel Telegram sama):

```
git pull
pm2 restart pump-alert
pm2 logs pump-alert --lines 20 --nostream
```

Proses PM2 menjalankan `node bot.mjs --loop` (scan tiap 60 detik).
Mode lain:

```
node bot.mjs --dry-run   # sekali scan, tampilkan alert, tidak kirim
node bot.mjs             # sekali scan, kirim bila ada yang lolos
node bot.mjs self-test   # uji logika tanpa jaringan
```

State cooldown di `state-dlmm.json`. Cooldown 60 menit per pool
dan per token, maks 3 alert/scan urut skor tertinggi, satu alert
per token (pool skor tertinggi).

## Saringan (satu-satunya syarat)

Pair token/SOL, dan semua ambang inti ini wajib:

| Syarat | Default |
|---|---|
| fee/activeTVL 30m | ≥ 0,15%/30m |
| Volume 30m pool | ≥ $5.000 |
| Volume30 / activeTVL | ≥ 20% |
| Volume 5m pool | ≥ $500 |
| Tx 30m | ≥ 30 |
| Active TVL / TVL pool | ≥ $5.000 / ≥ $10.000 |
| Skor total | ≥ 55/100 |

Tidak ada syarat lain. Pool umur 1 menit boleh lolos; token
authority aktif, bots tinggi, top holder besar, atau harga
sedang dump juga boleh lolos selama volume dan fee-nya kuat —
pesan alert menyatakannya terang-terangan.

Skor 100 = fee basah 40 + volume kencang 30 + printing/share 20 +
momentum 10 (skala log). Keamanan tidak masuk skor. Pesan
menampilkan rincian komponen, token/CA, pool + pair, bin step,
umur pool, mcap, TVL/activeTVL, harga 5m/30m/24j, volume
5m/30m/24j, volume30/activeTVL, fee 30m $, fee/activeTVL,
estimasi printing fee/jam untuk modal 1 SOL, tx, info
holders/top/dev/organic/authority (bukan filter), saran range
bid-ask fleksibel dari volatilitas 30m (plafon 69 bin), link
Meteora/DexScreener/GMGN, dan peringatan tanpa filter keamanan.

## Kalibrasi ambang

Probe live 20 Des 2026 ~22:43 WIB, 125 pool DLMM token/SOL dari
trending 30m: volume30 median $896 (p75 $3,9rb, p90 $7,9rb);
fee/activeTVL 30m median 0,011% (p75 0,062%, p90 0,247%);
volume30/activeTVL median 4,5% (p75 10%, p90 25%). Ambang default
di atas berarti pool yang benar-benar kencang dan basah dibanding
pasar. Pasar sepi = alert jarang; log scan tiap menit menampilkan
kandidat, pair SOL, lolos, alasan tolak teratas, dan kandidat
terdekat supaya kelihatan bot jalan atau pasar yang sepi.

## Sumber data dan batasnya

Meteora Pool Discovery (`pool-discovery-api.datapi.meteora.ag`):
pool DLMM trending 5m/30m/24h — volume, fee, fee/activeTVL,
TVL/activeTVL, bin step, volatilitas, umur pool, field token.
Daftar API dibatasi pool trending teratas per timeframe; pool di
luar daftar tidak dinilai. Data agregat API, bukan on-chain per
transaksi. Estimasi printing kasar sebelum impermanent loss; fee
sesaat bisa berhenti kapan pun.

## Ambang (semua via .env)

Lihat `.env.example` — ambang inti di tabel atas plus
`LOOP_INTERVAL_SEC`, `ALERT_COOLDOWN_MIN`, `ALERT_MAX_PER_SCAN`,
`RANGE_MAX_BINS`, `RANGE_VOLA_MULT`, `PRINT_MODAL_SOL`. Ubah
`.env` lalu `pm2 restart pump-alert`.
