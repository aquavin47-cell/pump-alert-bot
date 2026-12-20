# 💧 Bot Alert DLMM Volume Kencang Fee Basah

Satu-satunya alert: **💧 DLMM VOLUME KENCANG FEE BASAH** dengan skor
0–100 di judul pesan Telegram. Solana, Meteora DLMM saja, pair
token/SOL saja (stable/SOL dan token/stable ditolak). **Pool baru
dilarang**: umur pool minimum 2 jam. Tidak ada tipe alert lain.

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

State cooldown di `state-dlmm.json` (baru, cooldown bot lama tidak
ikut). Cooldown 60 menit per pool dan per token, maks 3 alert/scan
urut skor tertinggi, satu alert per token (pool skor tertinggi).

## Saringan

Inti — volume kencang DAN fee basah, semua wajib:

| Syarat | Default |
|---|---|
| fee/activeTVL 30m | ≥ 0,15%/30m |
| Volume 30m pool | ≥ $5.000 |
| Volume30 / activeTVL | ≥ 20% |
| Volume 5m pool | ≥ $500 |
| Tx 30m | ≥ 30 |
| Active TVL / TVL pool | ≥ $5.000 / ≥ $10.000 |
| Umur pool | ≥ 2 jam (new pool dilarang) |
| Skor total | ≥ 55/100 |

Keamanan token (data inti hilang = ditolak, fail-closed):
mint/freeze authority mati, mcap ≥ $50rb, holders ≥ 300,
organic score ≥ 50, bots ≤ 30%, top holder ≤ 50%, dev ≤ 5%.

Anti-wash + arah sehat: rata-rata ≤ $2.500/tx (30m), pangsa volume
organik 24j ≥ 5% bila terukur, harga 5m ≥ −5% dan 30m ≥ −10%
(tidak sedang dump), buy ratio 5m 40–90% (tidak sell-dominan berat,
tidak artifisial).

Skor 100 = fee basah 35 + volume kencang 25 + printing/share 15 +
keamanan 15 + momentum sehat 10 (skala log). Pesan menampilkan
rincian komponen, token/CA, pool, bin step, umur pool, mcap,
TVL/activeTVL, harga 5m/30m/1j/24j, volume 5m/30m/24j,
volume30/activeTVL, fee 30m $, fee/activeTVL, estimasi printing
fee/jam untuk modal 1 SOL, tx, buy ratio, holders/top/dev/bots/
organic/authority, saran range bid-ask fleksibel dari volatilitas
30m (plafon 69 bin), link Meteora/DexScreener/GMGN, dan kesimpulan
saringan bukan jaminan profit.

## Kalibrasi ambang

Probe live 20 Des 2026 ~22:43 WIB, 125 pool DLMM token/SOL dari
trending 30m: volume30 median $896 (p75 $3,9rb, p90 $7,9rb);
fee/activeTVL 30m median 0,011% (p75 0,062%, p90 0,247%);
volume30/activeTVL median 4,5% (p75 10%, p90 25%); activeTVL
median $27rb. Ambang default (fee ≥0,15%, vol30 ≥$5rb, rasio ≥20%,
activeTVL ≥$5rb) gabungan hanya 1/125 pool lolos inti sebelum
keamanan/umur — kuat tapi tidak mustahil. Pasar sepi = alert jarang;
itu disengaja, bukan bot macet: log scan tiap menit menampilkan
kandidat, lolos, alasan tolak teratas, dan kandidat terdekat.

## Sumber data dan batasnya

- Meteora Pool Discovery (`pool-discovery-api.datapi.meteora.ag`):
  pool DLMM trending 5m/30m/24h — volume, fee, fee/activeTVL,
  TVL/activeTVL, bin step, volatilitas, umur pool, field token.
  Daftar dibatasi trending teratas (30m: 200 pool volume ≥ $100);
  pool di luar daftar tidak dinilai.
- Jupiter datapi (`datapi.jup.ag/v1/assets/search`): audit bots/top
  holder, organic, buy/sell volume, volume organik, harga
  5m/1j/24j. Hanya kandidat lolos inti yang di-enrich.

Data agregat API, bukan on-chain per transaksi. Deteksi wash dari
rata-rata $/tx + pangsa volume organik tidak menjamin 100% bersih.
Estimasi printing kasar sebelum impermanent loss; fee sesaat bisa
berhenti kapan pun.

## Ambang (semua via .env)

Lihat `.env.example` — semua ambang di tabel atas plus
`LOOP_INTERVAL_SEC`, `ALERT_COOLDOWN_MIN`, `ALERT_MAX_PER_SCAN`,
`RANGE_MAX_BINS`, `RANGE_VOLA_MULT`, `PRINT_MODAL_SOL`,
`ENRICH_MAX`. Ubah `.env` lalu `pm2 restart pump-alert`.
