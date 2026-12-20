# 🌿 Bot Alert Trenches Solana → Telegram

Satu-satunya alert: token trenches Solana (terutama Meteora DBC
dan pool baru), pair **token/SOL saja**, dinilai dengan kriteria
Mulyo (21 Des 2026). Kesimpulan di judul pesan:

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

## Red flag (ditolak, hanya log)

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

Kesimpulan + skor + rincian komponen, saran, alasan poin
singkat, catatan hati-hati, data kunci (likuiditas, mcap,
volume 5m/1j, tx, pair age, harga 5m/1j, progress DBC,
authority, top holders + sumber metriknya, holders, dev, bots,
organic, bundler, sniper, insider), red flag yang dicek, CA,
pool, link DexScreener/GMGN/Meteora, sumber data, dan data
yang masih kurang.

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
detik), tanpa argumen sekali jalan, `--dry-run` tanpa kirim dan
tanpa tulis state, `self-test` tanpa jaringan. Cooldown
`ALERT_COOLDOWN_MIN` (default 60 menit) per token, maks
`ALERT_MAX_PER_SCAN` (default 3) alert per scan urut skor.
State di `state-trenches.json` (state bot lama tidak dipakai).
Log scan mencatat discovery per sumber, kandidat, tahap awal,
enrich, lolos, red flag, alasan tolak, dan kandidat terdekat.
