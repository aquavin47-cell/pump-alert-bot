# 🌿 Bot Alert Trenches + 🆕 New Pool DLMM Solana → Telegram

Dua tipe alert, pair **token/SOL saja**:

1. **Trenches** — token trenches Solana (terutama Meteora DBC
   dan pool baru), dinilai dengan kriteria Mulyo (21 Des 2026).
2. **🆕 NEW POOL DLMM** — pool Meteora DLMM baru umur ≤60
   menit (ditambah 21 Des 2026), label KUAT/BIASA berskor.
   Token yang sama tidak dobel di scan yang sama: trenches
   didahulukan, new pool-nya ditekan.

Kesimpulan trenches di judul pesan:

- **🟢 Relatif Sehat** — skor ≥70, tanpa catatan hati-hati.
  Saran: bisa dipantau.
- **🟡 Perlu Hati-hati** — lolos saringan keras, skor 55–69
  atau ada catatan hati-hati. Saran: hanya untuk pantau volume.
- **Red Flag Tinggi** — tidak dikirim sebagai alert, hanya
  dicatat di log scan beserta alasannya.

"Relatif sehat" berarti risiko rug lebih rendah dibanding
kebanyakan token baru, **bukan aman 100%**. Token baru bisa rug
walau lolos saringan.

## Kriteria saringan (default, semua via `.env`)

- Likuiditas ≥$10.000 (`LIQ_MIN_USD`), kuat bila ≥$20.000
  (`LIQ_STRONG_USD`).
- Market cap $20.000–$500.000 (`MCAP_MIN_USD`/`MCAP_MAX_USD`).
- Volume aktivitas nyata: 5m ≥$2.000 (`VOL5M_MIN_USD`) dan
  1j ≥$10.000 (`VOL1H_MIN_USD`).
- Transaksi puluhan: tx 5m ≥30 (`TX5M_MIN`).
- Pair age >10 menit (`AGE_MIN_MINUTES`) dan ≤48 jam
  (`AGE_MAX_HOURS`, fokus trenches/pool baru).
- Progress DBC 20–80% (`DBC_PROGRESS_MIN_PCT`/
  `DBC_PROGRESS_MAX_PCT`) bila token/pool DBC dan datanya
  tersedia. DBC yang sudah graduated/migrasi tidak ditolak
  progress. DBC tapi progress tidak terukur = Perlu Hati-hati
  dan dinyatakan sebagai data kurang, tidak dikarang.
- Mint authority **No** dan freeze authority **No**, wajib.
  Tidak diketahui = ditolak.
- Top holders ≤50% (`TOP_HOLDERS_MAX_PCT`), kuat bila ≤40%
  (`TOP_HOLDERS_STRONG_PCT`). Metriknya persis dari API
  (Jupiter `audit.topHoldersPercentage` atau Meteora
  `top_holders_pct`); API tidak menyatakan jumlah holder-nya,
  jadi bot tidak mengklaim ini top10.
- Skor total ≥55 (`SCORE_MIN`) = likuiditas 20 + mcap 15 +
  volume 20 + tx 10 + umur/progress 10 + konsentrasi holder 15
  + organik/bots/dev 10.

## 🆕 NEW POOL DLMM (tipe kedua)

Ambang likuiditas $1.500 dan bots 60% dilonggarkan atas
keputusan Mulyo 21 Des 2026 khusus tipe ini; trenches tetap
likuiditas $10.000 dan bots 35%.

Pool Meteora DLMM baru dari discovery `new` timeframe 5m/1j,
dinilai per pool. Kriteria trenches umur >10 menit **tidak**
dipakai di tipe ini. Syarat (default, semua via `.env`):

- Umur pool ≤60 menit (`NEWPOOL_AGE_MAX_MINUTES`), pair
  token/SOL saja (stable/SOL ditolak).
- Likuiditas pool (TVL) ≥$1.500 (`NEWPOOL_LIQ_MIN_USD`),
  tx 5m ≥5 (`NEWPOOL_TX5M_MIN`), volume 5m ≥$500
  (`NEWPOOL_VOL5M_MIN_USD`), mcap ≥$20.000
  (`NEWPOOL_MCAP_MIN_USD`).
- Mint/freeze authority mati wajib bila terukur; aktif =
  ditolak, tidak diketahui = lolos label BIASA dengan catatan
  hati-hati dinyatakan di pesan.
- Top holders ≤50% (`NEWPOOL_TOP_HOLDERS_MAX_PCT`) dan bots
  ≤60% (`NEWPOOL_BOTS_MAX_PCT`) bila terukur; tidak terukur =
  catatan hati-hati + data kurang.
- Skor 0–100 ≥50 (`NEWPOOL_SCORE_MIN`) = likuiditas 20 +
  volume 20 + tx 15 + fee 15 + mcap 10 + keamanan 20.
  Label **KUAT** bila skor ≥70 (`NEWPOOL_SCORE_STRONG_MIN`)
  tanpa catatan hati-hati, selain itu **BIASA**.
- Data 30m (volume, tx, fee, fee/activeTVL, volatilitas)
  diambil per alamat pool dari Meteora Pool Discovery
  (`filter_by=pool_address=...`, terprobe live), karena pool
  baru sering belum masuk daftar trending 30m. Enrich Jupiter
  untuk bots/authority/top holders, maks
  `NEWPOOL_ENRICH_MAX` (default 12) kandidat/scan.
- Saran range bid-ask SOL di bawah harga: lebar dari
  volatilitas 30m ×6, plafon 69 bin memakai bin_step pool.
- Cooldown terpisah `NEWPOOL_COOLDOWN_MIN` (default 60 menit)
  per pool, maks `NEWPOOL_MAX_PER_SCAN` (default 2) per scan.
  Pool baru risiko tinggi, dinyatakan di pesan.

## Red flag trenches (ditolak, hanya log)

- Likuiditas terlalu kecil dibanding volume: volume 1j
  >10x likuiditas (`VOL1H_LIQ_RATIO_MAX`; >5x = hati-hati).
- Konsentrasi holder tinggi: top holders >50%.
- Bundler pegang >20% supply (`BUNDLER_HOLD_MAX_PCT`), sniper
  >10% (`SNIPER_MAX_PCT`), insider >20% (`INSIDER_MAX_PCT`),
  bila terukur.
- Chart naik vertikal lalu dump: harga 1j ≥+100%
  (`PUMP_DUMP_1H_MIN_PCT`) dan 5m ≤−15%
  (`PUMP_DUMP_5M_MAX_PCT`), atau dump 5m ≤−25%
  (`DUMP_5M_MAX_PCT`). Naik 5m ≥+50% = hati-hati.
- Tidak ada aktivitas organik: organic score <30
  (`ORGANIC_MIN`; <50 hati-hati), volume organik 1j <5% dari
  total = hati-hati.
- Bots >35% (`BOTS_MAX_PCT`), dev pegang >10% (`DEV_MAX_PCT`)
  sebagai pendukung (>25%/>5% = hati-hati).

## Sumber data (terprobe live 21 Des 2026, tanpa key)

Discovery, digabung dan didedupe per token:

- **Meteora Pool Discovery** `category=trending` + `new`,
  `pool_type=damm_v2` dan `dlmm`, timeframe 5m/1j.
  `pool_type=dbc` kosong di API ini; token DBC yang graduated
  muncul sebagai pool damm_v2.
- **GeckoTerminal** `new_pools` + `trending_pools` Solana
  (dex `meteora-dbc` terlihat di new_pools).
- **DexScreener** token-boosts latest/top + token-profiles
  latest (daftar token saja; boost = promosi berbayar, bukan
  bukti sehat, semua tetap screening penuh).

Enrich hanya kandidat lolos tahap awal, maks `ENRICH_MAX`
(default 12) per scan urut volume/likuiditas:

- **DexScreener token-pairs**: pair SOL terbaik — likuiditas,
  volume 5m/1j, tx 5m, umur pair, mcap, harga 5m/1j.
- **Jupiter datapi assets**: launchpad (`met-dbc`/`pump.fun`),
  `bondingCurve` % (progress DBC), audit authority, top
  holders %, dev %, bots %, bundler, sniper %, insider %,
  organic score, holders.
- **GMGN rank** hanya bila `GMGN_API_KEY` ada di `.env`
  (sniper/bundler). Tanpa key dan tanpa field Jupiter, sniper
  dinyatakan **tidak terukur**, tidak dikarang.

Batas jujur: data agregat API, bukan on-chain per wallet.
Bundler/sniper dari Jupiter adalah ringkasan audit mereka.
Discovery dibatasi daftar trending/new/boost teratas; token di
luar daftar tidak dinilai. Deteksi wash/bundler permukaan tidak
menjamin token bersih.

## Pesan Telegram

Trenches: kesimpulan + skor + rincian komponen, saran, alasan
poin singkat, catatan hati-hati, data kunci (likuiditas, mcap,
volume 5m/1j, tx, pair age, harga 5m/1j, progress DBC,
authority, top holders + sumber metriknya, holders, dev, bots,
organic, bundler, sniper, insider), red flag yang dicek, CA,
pool, link DexScreener/GMGN/Meteora, sumber data, dan data
yang masih kurang.

New pool: label KUAT/BIASA + skor + rincian, alasan, catatan
hati-hati, umur pool menit, bin step, likuiditas/activeTVL,
mcap, volume 5m/30m, tx, fee/activeTVL 30m, harga,
holders/top/dev/bots/organic/authority, saran range bid-ask
fleksibel, CA, pool, link, data masih kurang, peringatan pool
baru risiko tinggi.

Semua pesan (trenches, new pool, cek CA) memuat section
**Cluster (proxy data gratis)**: kesimpulan Rendah/Sedang/Tinggi
dari bundler Jupiter (jumlah bundle, % pegang sekarang, % ATH),
insider, sniper, konsentrasi top holder, bots (Jupiter), dan
volume organik 1j (wash), data tidak terukur dinyatakan apa
adanya. Ini proxy, **bukan peta cluster BubbleMaps**, dan tidak
mengubah skor/gate alert. Cek CA juga mengambil RugCheck
report penuh untuk top-10 % dan wallet insider di top holders;
alert scan tetap RugCheck summary saja agar ringan.

## 🔍 Cek CA lewat Telegram

Kirim CA token Solana ke bot (chat pemilik, id sama dengan
`TELEGRAM_CHAT_ID`), bot membalas analisis token itu: kriteria
trenches yang sama + RugCheck + pool DLMM/DLMM Pro pair SOL
token itu (maks 3 teratas volume). Boleh CA polos, di dalam
teks, atau link DexScreener/GMGN/BubbleMaps. Hasil **selalu
dibalas**, termasuk 🔴 Red Flag Tinggi, dengan alasan tolak
disebut jelas. Pesan tanpa CA atau `/start`/`/help` dibalas
cara pakai. Chat lain diabaikan diam-diam.

Polling `getUpdates` jalan bersamaan loop scan dalam satu
proses PM2 yang sama, offset disimpan di `state-trenches.json`
agar pesan lama tidak diproses ulang. CA sama berulang <10
detik diabaikan. Uji tanpa Telegram:
`node bot.mjs --check-ca <CA>` mencetak analisisnya saja.

## 💧 Digest pool basah tiap 30 menit

Tiap `WET_DIGEST_INTERVAL_MIN` (default 30) menit bot mengirim
satu pesan daftar `WET_DIGEST_TOP_N` (default 5) pool
DLMM/DLMM Pro pair token/SOL terbasah dengan skor. Universe:
TVL ≥$10.000 (`WET_TVL_MIN_USD`), activeTVL ≥$5.000
(`WET_ACTIVE_TVL_MIN_USD`), volume 30m ≥$5.000
(`WET_VOL30_MIN_USD`), dari Meteora Pool Discovery timeframe
30m trending. Skor 0–100 = fee/activeTVL 30m 40 +
volume30/activeTVL 20 + tx30 15 + activeTVL sweet spot 10 +
stabilitas harga 30m 15. Label **PRINTING** bila
fee/activeTVL ≥0,15%/30m (`WET_PRINTING_FEE_PCT`),
**SIDEWAYS** bila |harga 30m| ≤5% dan volatilitas 30m ≤3,
**SIDEWAYS BASAH** bila dua-duanya.

Digest tetap dikirim walau belum ada yang printing, dengan
catatan jujur di pesan, supaya daftar teratasnya tetap
terlihat. Jadwal disimpan di state (`wetDigestLastSentAt`):
kirim pertama 30 menit setelah bot start pertama kali,
sesudah restart kirim pada tick pertama bila sudah lewat
interval dari kiriman terakhir (sekali, tidak mengejar
ketinggalan dan tidak spam). Info saja, bukan saran masuk.
Uji tanpa kirim: `node bot.mjs --wet-digest`.

## Pasang di VPS

Folder repo yang sama dengan bot alert lama, `.env` lama
langsung cocok (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`):

```
cd /home/ubuntu/pump-alert-bot
git pull
pm2 restart pump-alert
pm2 logs pump-alert --lines 20 --nostream
```

Belum pernah pasang? Salin `.env.example` jadi `.env`, isi
token bot Telegram dan chat id, lalu:

```
node --check bot.mjs
node bot.mjs self-test
node bot.mjs --dry-run
pm2 start bot.mjs --name pump-alert -- --loop
pm2 save
```

Mode: `--loop` scan tiap `LOOP_INTERVAL_SEC` (default 60
detik) + polling cek CA + digest pool basah tiap 30 menit,
tanpa argumen sekali jalan,
`--dry-run` tanpa kirim dan tanpa tulis state,
`--check-ca <CA>` analisis satu CA tanpa kirim,
`--wet-digest` digest pool basah sekarang tanpa kirim, `self-test`
tanpa jaringan. Cooldown
`ALERT_COOLDOWN_MIN` (default 60 menit) per token, maks
`ALERT_MAX_PER_SCAN` (default 3) alert per scan urut skor.
State di `state-trenches.json` (state bot lama tidak dipakai;
cooldown trenches per token dan new pool per pool terpisah).
Log scan mencatat discovery per sumber, kandidat, tahap awal,
enrich, lolos, red flag, alasan tolak, dan kandidat terdekat
untuk kedua tipe.
