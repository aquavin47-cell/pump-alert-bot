# Bot alert DLMM Solana → Telegram

Khusus Meteora DLMM, alert ke bot Telegram @cekmarket001_bot, tujuh
jenis berlabel jelas (enam sinyal + satu peringatan dump):

- **🆕 NEW POOL DLMM** — pool DLMM baru umur ≤60 menit, likuiditas
  ≥$5rb, tx 5m ≥5. Bukan DAMM/PumpSwap/Raydium.
- **🚀 PUMP 5M DLMM** — token volume 5 menit **≥$25rb** yang punya
  pool DLMM, likuiditas ≥$10rb, tx 5m ≥15, rata-rata volume/tx
  ≤$10rb (di atas itu ditolak wash), mint/freeze authority aktif
  ditolak. **Arah wajib sehat**: harga 5m naik (`PUMP_PRICE5M_MIN_PCT`,
  default >0%), buy ratio 5m >50% (`PUMP_BUY_RATIO_MIN`, wajib
  terukur sesudah enrich Jupiter), dan volume 5m pool naik vs
  rata-rata 5m dari volume 30m pool yang sama (`PUMP_VOL_SPIKE_MIN`,
  default ≥1×, bila datanya ada). Volume besar tapi harga turun /
  sell dominan **bukan pump** — itu dump/distribusi, lihat 📉. Token pump tanpa pool DLMM ditolak dengan alasan tercatat
  di log scan. Pesan berisi volume 5m, perubahan harga 5m, tx
  buy/sell + buy ratio bila ada, market cap, likuiditas, holders,
  umur pool, **fee/activeTVL pool DLMM terbaik (%/5m) + bin_step**,
  alamat pool, link DexScreener + GMGN.

- **♻️ REVERSAL/PULLBACK DLMM** — pullback sehat: harga turun
  **30–60% dari high 24 jam** pool DLMM terbaik (proxy `max_price`
  timeframe 24j Meteora, bukan ATH leg persis), volume 5m ≥$5rb,
  likuiditas pool ≥$10rb, tx 5m ≥10, mcap ≥$50rb, fee/activeTVL
  ≥0,03%/5m (fee tetap tinggi saat harga stabil), harga 5m antara
  −5% dan +20% (tidak jatuh bebas, belum kabur naik), **buy ratio 5m
  >50%** (buyer kembali; dari Jupiter `stats5m` buy/sell volume,
  fallback hitungan buy/sell GMGN/Gecko), holders ≥300 dan perubahan
  holder 24j ≥−5% (tidak distribusi), unique LP 24j ≥−20% (tidak LP
  exodus), top holder ≤50%, dev ≤5%, bots ≤35%, organic ≥40, pool
  umur ≥60 menit, authority aktif ditolak, pair SOL-only dan
  DLMM-only tetap. Cooldown terpisah 60 menit, maks 2/scan. Pesan
  menampilkan % turun dari high, buy ratio, fee, pool. Ini tanda
  probabilitas pullback sehat, **bukan kepastian reversal** — token
  yang turun 30–60% bisa lanjut turun; yang dicari kombinasi volume
  jual melemah + buyer kembali + holder/LP stabil.

- **🎣 CURVE DLMM** — untuk strategi curve (likuiditas menumpuk di
  tengah range, panen fee osilasi): pool matang umur ≥24 jam, harga
  sideways (30m |Δ| ≤5%, 1j ≤8%, 6j ≤15%, 24j ≤20% — tren kuat dan
  token baru pump ditolak), volatilitas 30m band 0,1–2,5 dan 24j
  ≤4, harga di tengah range 24j (posisi 20–80% antara `min_price`
  dan `max_price` timeframe 24j, lebar range ≤80%),
  **fee/activeTVL ≥0,15%/30m** (timeframe 30m Meteora, setara
  rata-rata 0,025%/5m), likuiditas ≥$10rb, active TVL ≥$5rb,
  volume/TVL 30m ≥0,5%, tx 30m ≥20, wash ditolak, holders ≥500,
  mcap ≥$100rb, holder/LP 24j tidak menyusut tajam, top holder ≤50%,
  dev ≤5%, bots ≤35%, organic ≥40, buy ratio 5m 35–65% bila ada
  (tanpa bias arah kuat), authority aktif ditolak, pair SOL-only dan
  DLMM-only tetap. Kandidat dinilai per pool dari daftar trending
  30m (pool sideways matang sering tidak masuk trending 5m), satu
  alert per token (pool fee30 tertinggi), ditekan bila token sama
  sudah alert tipe lain di scan yang sama. Cooldown terpisah 120
  menit, maks 2/scan. Pesan menampilkan fee/30m, volatilitas, posisi
  harga dalam range 24j, dan saran 📐 range fleksibel (lihat bawah).
  Curve bukan jaminan fee > impermanent loss: tren kuat keluar
  range tetap merugikan.

- **🔄 BID-ASK FLIP DLMM** — untuk strategi bid-ask flip (bid SOL di
  bawah harga, setelah pantul flip jadi ask token di atas harga,
  panen fee dua kaki osilasi): pool umur ≥12 jam, **lebar range 24j
  15–40%** (proxy `min_price`/`max_price` timeframe 24j — amplitudo
  cukup untuk dipanen, bukan tren liar; ini **bukan bukti pantulan
  support-resistance 2–3× persis**), harga di 15–85% range,
  **fee/activeTVL ≥0,15%/30m** (tiap flip bayar biaya transaksi, fee
  rendah habis di situ), **volatilitas 30m band 2–6** (lebih
  beramplitudo dari curve, tidak liar), harga tidak tren satu arah
  (30m |Δ| ≤15%, 1j ≤20%, 6j ≤25%, 24j ≤30% dan tidak melebihi
  lebar range), volume dua arah (buy ratio 5m 35–65% bila ada),
  volume/TVL 30m ≥1%, tx 30m ≥30, wash ditolak, likuiditas ≥$10rb,
  active TVL ≥$5rb, holders ≥500, mcap ≥$100rb, holder 24j ≥−5% dan
  unique LP 24j ≥−20% (lantai range tidak rapuh), top holder ≤50%,
  dev ≤5%, bots ≤35%, organic ≥40, authority aktif ditolak,
  pair SOL-only dan DLMM-only tetap. Bila riwayat harga di state
  cukup (≥6 titik, rentang ≥60 menit — riwayat yang sama dengan
  deteksi slow rug), arah gerak harga harus berganti ≥2×
  (`FLIP_MIN_BOUNCES`, gerak <0,5% dianggap noise) sebagai bukti
  osilasi terukur; riwayat belum cukup (bot baru jalan) kandidat
  lolos dari proxy range saja dan pesan menyatakannya. Kandidat
  dinilai per pool dari daftar trending 30m yang sama dengan curve,
  satu alert per token (pool fee30 tertinggi), ditekan bila token
  sama sudah alert tipe lain di scan yang sama. Cooldown terpisah
  120 menit, maks 2/scan. Pesan menampilkan lebar range, posisi
  harga dalam range, fee/30m, volatilitas, dan saran 📐 range
  fleksibel bid di bawah / ask selebar sama di atas. Bukan
  jaminan fee > biaya flip + IL: tren satu arah atau lantai range
  jebol tetap membuat posisi nyangkut token, dan varian flip yang
  pernah diuji untuk Meridian belum terbukti edge-nya setelah biaya.

- **🟢 MIGRASI KUAT DEGEN — SKOR n/100** — alert **degen spot,
  bukan DLMM** (koreksi Mulyo 20 Des 2026): tidak wajib pool DLMM
  token/SOL, tidak ada gate basah/printing/range LP. Token pump.fun
  yang **sudah graduated/migrated** (Jupiter `launchpad`/
  `graduatedPool`/`bondingCurve` + pool DexScreener), **narasi
  kuat** (skor narasi ≥ `MIGRASI_NARRATIVE_MIN`, default 70; kata
  kunci meta + bukti angka, bukan sentimen X sungguhan), gate fees
  A + TVL B, anti-slow-rug, authority mati, harga tidak dump.
  Token dump ditekan; token lolos tidak alert tipe entry lain scan
  yang sama. Cooldown 120 menit, maks 2/scan.
  Ambang default (penilaian Ember, semua bisa diubah env/config):
mcap $50rb–$5jt, vol 5m ≥$5rb, vol 1j ≥$25rb, tx 5m ≥20,
likuiditas DEX pool terbaik ≥$20rb **dan 3–60% dari mcap** (band
sehat: di bawah 3% slippage/rug risk, di atas 60% data/mcap
janggal), likuiditas tidak menyusut (1j ≥−10%, 24j ≥−25%),
buy ratio 5m >50% dan ≤80%, harga 5m ≥−5%, harga 1j ≥−20%,
holders ≥500 dan perubahan 24j ≥−2%, top holder ≤35%, dev ≤3%,
bots ≤25%, organic score ≥55, sniper ≤30 (atau ≤10% supply) bila
terukur. **Anti-wash ketat**: volume organik Jupiter ≥20% dari
total volume 24j, bots ≤25%, rata-rata ≤$2.500/tx, unique trader
5m ≥15 bila tersedia, buy/sell tidak artifisial (buy ratio ≤80%,
rata-rata ukuran buy vs sell tidak timpang >3x), organic ≥55.
Token wash ditolak walau narasi/migrasi kuat; bukti anti-wash
(volume organik %, bots %, rata-rata $/tx) ditampilkan di pesan.
Jujur: deteksi wash dari API agregat (Jupiter/DexScreener/Gecko/
GMGN) adalah deteksi permukaan — **tidak bisa menjamin 100%
bersih** dari wash trading. Sniper: API publik yang dipakai
(Jupiter/DexScreener) tidak memberi jumlah sniper; field GMGN rank
dipakai bila ada. Bila tidak terukur, pesan menyatakannya dan
proxy-nya konsentrasi top holder + bots — tidak dikarang.
Discovery: scan yang sudah ada (GMGN rank bila key ada,
GeckoTerminal trending, Meteora DLMM — token hasil scan DLMM tetap
boleh dinilai, pool DLMM bukan syarat) **+ DexScreener
token-boosts latest/top tanpa key** (maks `MIGRASI_DISCOVERY_MAX`
token baru/scan; boost = promosi berbayar, bukan bukti sehat,
semua tetap screening penuh). Enrich Jupiter asset + DexScreener
pairs maks `MIGRASI_ENRICH_MAX` (default 12) kandidat/scan, cache
`MIGRASI_CACHE_MIN` menit. Log mencatat sumber discovery dan
berapa token sudah migrasi yang tersaring (`migrasiTersaring`).
  **Skor total 0–100 di judul pesan**, ambang `MIGRASI_SCORE_MIN`
  (default 70) = narasi 20 + migrasi 10 + gate fees/TVL 15 +
  momentum/volume 15 + likuiditas 15 + holder/dev/top/bot/sniper
  15 + anti-wash/organic 10. Detail lengkap: CA, narasi + kata
  kunci + alasan, migrasi + tujuan + sumber discovery, mcap +
  band, harga 5m/1j/24j, volume 5m/1j/24j, buy ratio + tx
  buy/sell + unique trader, likuiditas DEX terbaik + % mcap +
  band sehat + perubahan 1j/24j + pool terbaik, holders +
  perubahan, top/dev/bots/sniper/organic/authority, bukti
  anti-wash, gate fees A vs minimum, TVL B vs batas, slowrug,
  saran degen spot (entry bertahap, ukuran kecil maks
  `MIGRASI_POSITION_SOL` default 0,1 SOL, TP saran
  `MIGRASI_TP_PCT` +40% bertahap, SL `MIGRASI_SL_PCT` −20%),
  skor + rincian, kesimpulan. Ini **saringan sehat, bukan
  jaminan** — token degen bisa nol/rug walau lolos.

- **📉 DUMP DLMM — PERINGATAN** — token ber-pool DLMM pair token/SOL
  dengan volume 5m ≥$25rb (`DUMP_VOL5M_MIN`), likuiditas pool ≥$10rb,
  tx 5m ≥15, harga jatuh tajam (5m ≤−8% `DUMP_PRICE5M_MAX_PCT`, atau
  1j ≤−15% `DUMP_PRICE1H_MAX_PCT` dengan 5m masih negatif), dan
  **buy ratio 5m ≤40%** (`DUMP_BUY_RATIO_MAX`, sell dominan wajib
  terukur). Perubahan likuiditas 1j ditampilkan bila terukur
  (menyusut ditandai). Ini **peringatan, bukan sinyal beli**: pesan
  menyatakan jangan entry / pertimbangkan keluar, tanpa saran range
  atau skor printing. Token dump juga ditekan dari alert tipe lain
  di scan yang sama. Cooldown terpisah 60 menit (`DUMP_COOLDOWN_MIN`),
  maks 2/scan (`DUMP_MAX_PER_SCAN`), prioritas kirim di atas sinyal
  lain. Dump tidak melewati gate basah/slowrug (justru token
  bermasalah yang harus diperingatkan).

Semua tipe sinyal alert juga melewati **gate volume basah** (volume 30m pool
≥10% active TVL pool, `WET_VOL_TVL_30M_MIN_PCT`; lihat bawah) dan
**filter anti-slow-rug** (lihat bawah),
dan semua pesan sinyal menampilkan **skor 💸 printing** (lihat bawah) serta
**📐 saran range fleksibel** yang sama dengan bot paper: lebar range
dari volatilitas 30m pool × pengali per tipe (new/pump ×6, reversal
×5, curve ×14, flip ×6), dibatasi min/max persen per tipe dan plafon
`RANGE_MAX_BINS` (default 69 bin) memakai `bin_step` pool; arah per
strategi (bid di bawah, curve simetris, flip dua tahap). Saran ini
informatif dan **tidak mengubah kriteria lolos alert**. Skala pengali
bisa diubah via `RANGE_VOLA_MULT_SCALE`.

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

## Skor printing 💸 (PRINT_*, informatif)

Yang printing bukan likuiditas total, tapi fee/activeTVL tinggi +
active TVL cukup kecil supaya porsi modal berarti + volume deras
(sudah tercermin di fee/activeTVL). Setiap pesan alert (🆕 🚀 ♻️ 🎣
🔄) menampilkan satu baris skor printing untuk modal acuan
`PRINT_MODAL_SOL` (default 1 SOL):

- Fee rate per jam dari fee/activeTVL timeframe tipe alert: curve
  dan flip memakai %/30m ×2, new pool/pump/reversal memakai %/5m
  ×12.
- Harga SOL dari data pool Meteora (sisi SOL `token_x/token_y.price`,
  terprobe live 20 Des 2026), fallback env `PRINT_SOL_PRICE_USD`
  bila data pool tidak punya harga SOL; sumber harga dinyatakan di
  pesan.
- Porsi aktif = modalUSD / (activeTVL + modalUSD); estimasi fee/jam
  = modalUSD × fee rate/jam × activeTVL/(activeTVL+modalUSD),
  ditampilkan dalam USD/jam dan %/jam modal.
- Label dari %/jam modal: **💸 KUAT** ≥0,3%/jam
  (`PRINT_KUAT_PCT_HOUR`), **SEDANG** ≥0,1%/jam
  (`PRINT_SEDANG_PCT_HOUR`), di bawah itu **TIPIS**.
- Catatan active TVL: di bawah $3rb (`PRINT_ACTIVE_RISK_MAX`)
  risiko rug/slippage, $5–20rb (`PRINT_ACTIVE_SWEET_MIN/MAX`) manis
  untuk modal 1 SOL, di atas $100rb (`PRINT_ACTIVE_REMAH_MIN`)
  porsi modal remah.

Skor ini **informatif saja dan tidak mengubah kriteria lolos alert
mana pun**. Estimasi kasar sebelum impermanent loss, dengan asumsi
modal aktif penuh di bin yang dilewati harga (bid di bawah harga
atau range lebar menerima fee lebih kecil dari estimasi ini), dan
fee bisa berhenti kapan saja saat volume mati atau harga keluar
range. Fee rate sesaat (5m/30m) juga bisa melonjak sesaat lalu
hilang — label KUAT bukan jaminan hasil.

## Gate volume basah 💧 (WET_VOL_TVL_30M_MIN_PCT)

Berlaku untuk **semua** tipe alert (new, pump, ♻️ reversal, 🎣 curve,
🔄 flip): volume 30 menit pool DLMM harus minimal **10% dari active
TVL pool** (`WET_VOL_TVL_30M_MIN_PCT`, default 10; `0` = gate mati).
Pool yang volumenya kering relatif terhadap likuiditas aktifnya tidak
menghasilkan fee berarti untuk modal yang masuk. Volume 30m diambil
dari fetch Meteora `timeframe=30m` yang sudah ada (tipe 5m memakai
data 30m pool DLMM terbaiknya bila pool itu ketemu di daftar 30m;
new pool memakai pool-nya sendiri). Rasio volume 30m/active TVL
ditampilkan di semua pesan alert (baris 💧).

**Data 30m tidak tersedia = ditolak** (fail-closed), konsisten dengan
curve/flip yang sudah menolak kandidat tanpa data 30m. Pool yang
tidak masuk daftar trending 30m Meteora (volume 30m di bawah $100
atau di luar 200 pool teratas) praktis memang kering. Khusus
kandidat 🆕 new pool yang lolos filter lain tapi belum punya data
30m, bot mengambil data 30m **per alamat pool** (Meteora
`filter_by=pool_address in [...]` + `timeframe=30m`, terprobe live
20 Des 2026 — volume 30m asli, bukan proxy/ekstrapolasi), batch
satu request maksimal `NEW_TF30_FETCH_MAX` alamat per tick (default
8, likuiditas terbesar dulu), hasil di-cache di memori
`NEW_TF30_CACHE_MIN` menit (default 5). Error/429 fetch itu =
kandidat batch tersebut tetap ditolak gate basah (fail-closed),
tipe lain tidak terpengaruh; statusnya tercatat di log scan sebagai
`sources.newPoolTf30`. Gate basahnya sendiri tidak dilonggarkan:
pool new tetap harus volume 30m ≥10% active TVL. Penolakan
tercatat di log scan dengan alasan
`volume 30m/active TVL ... (pool kering, gate basah)` atau
`data volume 30m/active TVL tidak tersedia (gate basah)`.

## Gate fees/TVL 🧾 (filter Mulyo 20 Des 2026)

Berlaku untuk **semua sinyal entry** (new, pump, ♻️ reversal, 🎣 curve,
🔄 flip; 📉 dump peringatan tidak digate). Selama dua filter utama ini
lolos dan ada volume, tabrak:

- **A. Total fees ≥ 1 SOL per $10rb mcap** — mcap $100rb berarti total
  fees minimal 10 SOL, mcap $1jt minimal 100 SOL.
- **B. Total TVL pool Meteora < 10% mcap** — mcap $100rb berarti total
  TVL gabungan semua pool Meteora token itu di bawah $10rb, mcap $1jt
  di bawah $100rb. Gabungan semua pool, bukan satu pool saja.
- **C. Rata-rata harga beli top10 holder: tidak diterapkan.** Datanya
  tidak tersedia di API publik yang dipakai (Jupiter audit hanya
  persen top holder, tanpa harga beli rata-rata).

Sumber data (terprobe live 20 Des 2026): `dlmm.datapi.meteora.ag` dan
`damm-v2.datapi.meteora.ag` endpoint `/pools?query=<mint>` mengembalikan
semua pool DLMM + DAMM v2 token itu dengan `tvl` dan
`cumulative_metrics.fees` (fee kumulatif seumur pool, USD); keduanya
dijumlahkan (pool blacklist dan pool token lain yang ikut cocok query
tidak dihitung), fee USD dikonversi ke SOL memakai harga SOL data
pool. **Proxy yang harus disadari: A memakai fee kumulatif pool
Meteora saja, bukan total fees token di semua venue** (fee pump.fun/
Raydium tidak termasuk; field `fees` Jupiter satuannya tidak jelas dan
API pump.fun mati), jadi A lebih ketat dari total fees asli. Token
dengan lebih dari 400 pool Meteora (4 halaman × 100) ditolak karena
total TVL-nya belum pasti. Data/mcap/harga SOL tidak tersedia atau
fetch gagal = **ditolak** (fail-closed). Hanya kandidat yang lolos
filter tahap 1 yang diambil datanya (cache memori 10 menit), statusnya
di log sebagai `sources.feesGate` dan penolakan terhitung
`feesGateDitolak`. Pesan alert menampilkan baris 🧾: total fees SOL vs
minimum, total TVL Meteora vs batas 10% mcap, jumlah pool.

## Filter anti-slow-rug (SLOWRUG_*)

Slow rug = likuiditas dikuras pelan-pelan, bukan sekali cabut: harga
bleed tanpa pantulan, dev/top distribusi sedikit-sedikit, holder
turun perlahan, volume terlihat hidup (wash) tapi harga tidak pulih,
LP removal kecil berulang, buy ratio lemah berkepanjangan. Filter ini
berlaku untuk **semua** tipe alert (new pool, pump, ♻️ reversal, 🎣 curve, 🔄 flip),
penolakan tercatat dengan awalan `slowrug:` di log scan.

Cara deteksi dari data yang tersedia:

- **Hard reject**: organic score <40, bots >35%, top holder >55%,
  dev balance >5% (Jupiter audit + token_x Meteora, bila datanya ada).
- **Sinyal pola** (perlu ≥2, `SLOWRUG_MIN_SIGNALS`): bleed
  likuiditas+harga bersamaan (Jupiter stats: 1j liq ≤−15% & harga
  ≤−10%, atau 6j ≤−25%/≤−20%, atau 24j ≤−40%/≤−30%; fallback TVL
  pool 24j Meteora), holder turun (24j ≤−10% atau 6j ≤−7%), unique
  LP 24j ≤−25% (proxy LP removal berulang), buy ratio 5m <40%,
  wash bleed (volume 5m ≥0,5× likuiditas tapi harga 5m turun dan buy
  ratio <45%), dan **riwayat pool di state**: bot loop tiap menit
  mencatat likuiditas+harga+holders per pool tiap 5 menit
  (`SLOWRUG_SAMPLE_MIN`, simpan 6 jam, maks 300 pool, 72 titik/pool
  supaya state tidak membengkak) — likuiditas turun ≥20% bertahap
  (≥60% langkah turun) + harga turun ≥10% dalam rentang ≥30 menit =
  sinyal kuras; kuras parah (liq ≤−40% & harga ≤−30%) dihitung dua
  sinyal. Sinyal timeframe lebih panjang dari umur pool dilewati.

Batasnya jujur: tanpa data riwayat on-chain penuh (transfer dev,
remove-liquidity per wallet), ini deteksi pola permukaan dari API
agregat + riwayat tick bot sendiri — bisa false positive (token sehat
yang sedang koreksi dalam) dan false negative (kuras lebih pelan dari
ambang). Matikan dengan `SLOWRUG_ENABLED=0`.

Setelan reversal: `REVERSAL_DROP_MIN_PCT` (30), `REVERSAL_DROP_MAX_PCT`
(60), `REVERSAL_VOL5M_MIN` (5000), `REVERSAL_MIN_LIQ` (10000),
`REVERSAL_MIN_TX` (10), `REVERSAL_MIN_MCAP` (50000),
`REVERSAL_FEE_MIN_PCT` (0.03), `REVERSAL_BUY_RATIO_MIN` (50),
`REVERSAL_PRICE5M_MIN_PCT` (-5), `REVERSAL_PRICE5M_MAX_PCT` (20),
`REVERSAL_MIN_POOL_AGE_MIN` (60), `REVERSAL_MIN_HOLDERS` (300),
`REVERSAL_TOP10_MAX` (50), `REVERSAL_DEV_MAX` (5),
`REVERSAL_BOTS_MAX` (35), `REVERSAL_ORGANIC_MIN` (40),
`REVERSAL_HOLDERS_CHANGE_MIN_PCT` (-5),
`REVERSAL_UNIQUE_LPS_CHANGE_MIN_PCT` (-20), `REVERSAL_COOLDOWN_MIN`
(60), `REVERSAL_MAX_PER_SCAN` (2).

Setelan curve: `CURVE_MIN_POOL_AGE_HOURS` (24), `CURVE_MIN_LIQ`
(10000), `CURVE_MIN_ACTIVE_TVL` (5000), `CURVE_FEE30_MIN_PCT` (0.15,
fee/activeTVL %/30m), `CURVE_PRICE30M_MAX_ABS_PCT` (5),
`CURVE_PRICE1H_MAX_ABS_PCT` (8), `CURVE_PRICE6H_MAX_ABS_PCT` (15),
`CURVE_PRICE24H_MAX_ABS_PCT` (20), `CURVE_VOLA30_MIN` (0.1),
`CURVE_VOLA30_MAX` (2.5), `CURVE_VOLA24_MAX` (4),
`CURVE_RANGE_POS_MIN` (20), `CURVE_RANGE_POS_MAX` (80),
`CURVE_RANGE_WIDTH24_MAX_PCT` (80), `CURVE_VOL_TVL30_MIN_PCT` (0.5),
`CURVE_MIN_TX30M` (20), `CURVE_MIN_HOLDERS` (500),
`CURVE_MIN_MCAP` (100000), `CURVE_TOP10_MAX` (50), `CURVE_DEV_MAX`
(5), `CURVE_BOTS_MAX` (35), `CURVE_ORGANIC_MIN` (40),
`CURVE_BUY_RATIO_MIN` (35), `CURVE_BUY_RATIO_MAX` (65),
`CURVE_COOLDOWN_MIN` (120), `CURVE_MAX_PER_SCAN` (2). Data curve dari
Meteora Pool Discovery timeframe 30m (fee/volatilitas/harga 30m,
page_size 200) + 24j (`min_price`/`max_price`/volatilitas 24j,
page_size 500 — total pool DLMM volume 24j ≥$1rb hanya ±515 saat
terprobe 20 Des 2026, jadi data range hampir tidak bolong) + Jupiter
stats 1j/6j saat enrich.

Setelan flip: `FLIP_MIN_POOL_AGE_HOURS` (12), `FLIP_MIN_LIQ`
(10000), `FLIP_MIN_ACTIVE_TVL` (5000), `FLIP_FEE30_MIN_PCT` (0.15,
fee/activeTVL %/30m), `FLIP_RANGE_WIDTH_MIN_PCT` (15),
`FLIP_RANGE_WIDTH_MAX_PCT` (40), `FLIP_RANGE_POS_MIN` (15),
`FLIP_RANGE_POS_MAX` (85), `FLIP_VOLA30_MIN` (2), `FLIP_VOLA30_MAX`
(6), `FLIP_PRICE30M_MAX_ABS_PCT` (15), `FLIP_PRICE1H_MAX_ABS_PCT`
(20), `FLIP_PRICE6H_MAX_ABS_PCT` (25), `FLIP_PRICE24H_MAX_ABS_PCT`
(30), `FLIP_VOL_TVL30_MIN_PCT` (1), `FLIP_MIN_TX30M` (30),
`FLIP_MIN_HOLDERS` (500), `FLIP_MIN_MCAP` (100000), `FLIP_TOP10_MAX`
(50), `FLIP_DEV_MAX` (5), `FLIP_BOTS_MAX` (35), `FLIP_ORGANIC_MIN`
(40), `FLIP_BUY_RATIO_MIN` (35), `FLIP_BUY_RATIO_MAX` (65),
`FLIP_HOLDERS_CHANGE_MIN_PCT` (-5), `FLIP_UNIQUE_LPS_CHANGE_MIN_PCT`
(-20), `FLIP_MIN_BOUNCES` (2), `FLIP_COOLDOWN_MIN` (120),
`FLIP_MAX_PER_SCAN` (2). Data flip dari daftar pool 30m + range 24j
yang sama dengan curve + Jupiter stats 1j/6j saat enrich + riwayat
harga state bila cukup.

Setelan printing: `PRINT_MODAL_SOL` (1), `PRINT_SOL_PRICE_USD`
(kosong = harga SOL dari data Meteora), `PRINT_KUAT_PCT_HOUR` (0.3),
`PRINT_SEDANG_PCT_HOUR` (0.1), `PRINT_ACTIVE_RISK_MAX` (3000),
`PRINT_ACTIVE_SWEET_MIN` (5000), `PRINT_ACTIVE_SWEET_MAX` (20000),
`PRINT_ACTIVE_REMAH_MIN` (100000).

Setelan gate basah: `WET_VOL_TVL_30M_MIN_PCT` (10, 0 = mati),
`NEW_TF30_FETCH_MAX` (8 alamat/tick), `NEW_TF30_CACHE_MIN` (5).

Setelan slow rug: `SLOWRUG_ENABLED` (1), `SLOWRUG_MIN_SIGNALS` (2),
`SLOWRUG_ORGANIC_MIN` (40), `SLOWRUG_BOTS_MAX` (35),
`SLOWRUG_TOP10_MAX` (55), `SLOWRUG_DEV_MAX` (5),
`SLOWRUG_BUY_RATIO_WEAK` (40), `SLOWRUG_HISTORY_LIQ_DROP_PCT` (20),
`SLOWRUG_HISTORY_PRICE_DROP_PCT` (10),
`SLOWRUG_HISTORY_MIN_SPAN_MIN` (30), `SLOWRUG_SAMPLE_MIN` (5),
`SLOWRUG_HISTORY_HOURS` (6), `SLOWRUG_HISTORY_MAX_POOLS` (300).

## Analisis tempel CA 🔎 (CA_*)

Di chat Telegram bot yang sama, tempel contract address (CA) token
Solana (alamat base58 32–44 karakter, boleh di dalam link
DexScreener/GMGN), bot membalas analisisnya ke chat yang sama.
Hanya jalan di mode `--loop` (PM2): sela antar-tick alert dipakai
polling `getUpdates` tiap `CA_POLL_SEC` detik (default 5), offset
update persisten di `state.json` (`tgUpdateOffset`), hanya chat
`TELEGRAM_CHAT_ID` yang dilayani — chat lain dan pesan tanpa CA
diabaikan. Error polling/analisis dicatat dan tidak mematikan loop
alert. Maks `CA_MAX_PER_POLL` analisis per polling (default 3).
Matikan dengan `CA_ANALYSIS_ENABLED=0`. Cek manual tanpa Telegram:
`node bot.mjs analyze-ca <CA>`.

Isi balasan:

- **Narasi + kuat/tidak**: kategori meta dari kata kunci di
  nama/simbol/deskripsi/socials (Jupiter + DexScreener), skor
  0–100 label KUAT (≥70) / SEDANG (≥40) / LEMAH, dengan alasan.
  Kategori kata kunci: **AI/agent** (ai, agent, agentic, gpt, llm,
  neural, robot, intelligence, swarm, virtuals, sentient,
  autonomous), **anjing** (dog, doge, shiba, inu, puppy, wif, bonk,
  floki, corgi, husky), **kucing** (cat, kitty, meow, popcat,
  michi, neko, kitten), **politik** (trump, biden, maga, election,
  president, america, usa, elon, musk, kamala, vance, liberty),
  **RWA/saham** (rwa, stock, equity, treasury, gold, silver, oil,
  spacex, tesla, nvidia, nasdaq, securities, tokenized, xstock,
  backed), **DeFi/infra** (swap, dex, yield, lending, vault,
  liquidity, perp, bridge, staking, oracle, rollup, zk),
  **gaming** (game, gaming, play, quest, rpg, metaverse, nft, arena,
  racing), **web/3D/tech** (three, 3d, web, internet, browser,
  render, graphics, engine, cloud, data, network, protocol),
  **meme hewan/umum** (pepe, frog, monkey, ape, bear, bull, penguin,
  duck, chill, moon, rocket, diamond). Bukti angka yang ikut
  dinilai: website/socials ada, token terverifikasi, holders,
  volume 24j terhadap mcap, organic score, perubahan holder 24j;
  penalti untuk volume organik kecil (banyak bot/wash), harga 24j
  jatuh tajam (distribusi), dan buy ratio 5m sell dominan. Tanpa
  kata kunci terbaca skor dibatasi maksimal SEDANG.
  **Jujur: ini penilaian kata kunci + angka, BUKAN membaca sentimen
  X sungguhan** dan bukan jaminan narasi akan jalan.
- **Status migrasi**: dari field Jupiter (`launchpad`,
  `graduatedPool`, `bondingCurve`) + pool DexScreener — sudah
  graduated/migrasi ke PumpSwap (atau dex pool graduated-nya),
  masih bonding curve pump.fun (dengan %), sudah pool DEX tanpa
  konfirmasi pump.fun, atau tidak ditemukan pool. Sumbernya
  dinyatakan di pesan.
- **Filter kita**: gate 🧾 fees A (total fees kumulatif pool
  Meteora ≥1 SOL per $10rb mcap) dan TVL B (total TVL gabungan
  pool Meteora <10% mcap), anti-slow-rug, ada/tidak pool DLMM
  token/SOL, gate basah volume 30m/active TVL, dan skor 💸
  printing bila pool DLMM-nya ada. Kesimpulan LOLOS/TIDAK LOLOS
  adalah saringan, bukan saran beli.
