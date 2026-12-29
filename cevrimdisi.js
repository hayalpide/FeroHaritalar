/* FeroHaritalar - internetsiz kullanım
   Seçilen yarıçaptaki sokakları (rota ve adres arama) ve harita görüntüsünü telefona indirir.
   Yarım kalırsa kaldığı yerden devam eder. */
'use strict';
const PAKET_KASA = 'fero-paket-1', OFM = 'https://tiles.openfreemap.org/';
// OpenFreeMap'in çevrimdışı indirme kuralı: tek seferde en çok 50 MB ve 3000 parça, aynı anda 4 istek
const SINIR_BAYT = 50e6, SINIR_PARCA = 3000, ESZAMAN = 4;
let paket = oku('paket', null), paketKm = paket ? paket.km : 30, calisan = 0, surenNo = -1, ozetSokak = null, ozetHarita = null, sokakSonu = null;
const paketYaz = () => yaz('paket', paket);
const mb = b => (b / 1e6).toFixed(0) + ' MB';

/* dairenin değdiği harita parçaları, 0-14 yakınlık */
function parcalar(lat, lon, km) {
  const l = [], dl = km / 111.2, dn = dl / Math.cos(lat * RAD);
  for (let z = 0; z <= 14; z++) {
    const n = 2 ** z, X = o => Math.floor((o + 180) / 360 * n), Y = a => Math.floor((1 - Math.asinh(Math.tan(a * RAD)) / Math.PI) / 2 * n);
    const lo = x => x / n * 360 - 180, la = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) / RAD;
    for (let x = X(lon - dn); x <= X(lon + dn); x++) for (let y = Y(lat + dl); y <= Y(lat - dl); y++) {
      const a = Math.max(la(y + 1), Math.min(la(y), lat)), o = Math.max(lo(x), Math.min(lo(x + 1), lon)), m = mesafe(lat, lon, a, o);
      if (m <= km * 1000) l.push({ z, x, y, m });
    }
  }
  return l.sort((a, b) => a.z < 11 || b.z < 11 ? a.z - b.z : a.m - b.m);
}
const parcaAdi = p => `${OFM}planet/${p.z}/${p.x}/${p.y}.pbf`;     // sw.js aynı adla arar

async function indirVeSakla(c, u, ad = u) {
  const k = new AbortController(), s = setTimeout(() => k.abort(), 25000);
  try {
    const y = await fetch(u, { signal: k.signal, cache: 'reload' });
    if (!y.ok && y.status !== 404) throw new Error('sunucu ' + y.status);
    const b = y.ok ? await y.arrayBuffer() : new ArrayBuffer(0);
    try { await c.put(ad, new Response(b, { headers: { 'content-type': y.headers.get('content-type') || 'application/octet-stream', 'x-fero-z': String(Date.now()) } })); } catch { throw new Error('yer'); }
    return { b, boy: +y.headers.get('content-length') || b.byteLength };
  } finally { clearTimeout(s); }
}
/* görünüm dosyaları: stil, simgeler, Türkçe harfler */
async function temelleriIndir(c) {
  const oku2 = async u => JSON.parse(new TextDecoder().decode((await indirVeSakla(c, u)).b)), isle = new Set();
  for (const t of ['liberty', 'dark']) {
    const s = await oku2(OFM + 'styles/' + t);
    for (const x of [].concat(s.sprite || []).map(v => v.url || v)) for (const e of ['.json', '.png', '@2x.json', '@2x.png']) isle.add(x + e);
    const yazi = new Set(), bak = v => { if (Array.isArray(v)) { if (v.length && v.every(q => typeof q === 'string') && !/^(get|literal|zoom|case|match|step)$/.test(v[0])) yazi.add(v.join(',')); else v.forEach(bak); } };
    for (const l of s.layers) if (l.layout && l.layout['text-font']) bak(l.layout['text-font']);
    for (const f of yazi) for (const a of ['0-255', '256-511', '8192-8447']) isle.add(s.glyphs.replace('{fontstack}', f).replace('{range}', a));
  }
  for (const u of isle) await indirVeSakla(c, u);
  return (await oku2(OFM + 'planet')).tiles[0];
}
async function haritaIndir(no) {
  if (!('caches' in window)) return 'kasa';
  const { lat, lon, km, t0 } = paket, c = await caches.open(PAKET_KASA), hepsi = parcalar(lat, lon, km);
  const var_ = new Set((await c.keys()).map(r => r.url)); let kalan = [];
  for (const p of hepsi) {
    const ad = parcaAdi(p); if (!var_.has(ad)) { kalan.push(p); continue; }
    if (t0) { const r = await c.match(ad); if (!r || +r.headers.get('x-fero-z') < t0) kalan.push(p); }
  }
  ozetHarita = { biten: hepsi.length - kalan.length, toplam: hepsi.length, bayt: 0 }; paketCiz();
  if (!kalan.length) return '';
  const sablon = await temelleriIndir(c); let sayi = 0, ust = 0, neden = '';
  const isci1 = async () => {
    while (kalan.length && !neden && no === calisan) {
      if (ozetHarita.bayt >= SINIR_BAYT || sayi >= SINIR_PARCA) { neden = 'sinir'; return; }
      const p = kalan.shift(); sayi++;
      try {
        const r = await indirVeSakla(c, sablon.replace('{z}', p.z).replace('{x}', p.x).replace('{y}', p.y), parcaAdi(p));
        ozetHarita.bayt += r.boy; ozetHarita.biten++; ust = 0;
      } catch (e) {
        if (e.message === 'yer') neden = 'yer'; else if (!navigator.onLine) neden = 'internet'; else if (++ust > 12) neden = 'sunucu';
        else { p.d = (p.d || 0) + 1; if (p.d < 4) kalan.push(p); await new Promise(r => setTimeout(r, 1500)); }
      }
      if (sayi % 5 === 0) paketCiz();
    }
  };
  await Promise.all(Array.from({ length: ESZAMAN }, isci1));
  return neden || (ozetHarita.biten < ozetHarita.toplam ? 'sunucu' : '');
}
/* rota motorundan gelen ilerleme haberleri */
function paketOlay(m) {
  ozetSokak = { biten: m.biten, toplam: m.toplam }; paketCiz();
  if (m.bitti && sokakSonu) { sokakSonu(m.neden || (m.biten < m.toplam ? 'sunucu' : '')); sokakSonu = null; }
}

const NEDEN = {
  yer: 'Telefonda yer kalmadı. Yer açıp devam et ya da daha küçük bir alan seç.', internet: 'İnternet kesildi. Gelince kaldığı yerden sürer.',
  sunucu: 'Sunucu şu an yoğun. Biraz sonra devam et, inenler durur.', sinir: 'Harita sunucusu tek seferde en çok 50 MB veriyor. Kalanı için “Devam et”e bas.',
  kasa: 'Bu tarayıcı harita görüntüsünü saklayamıyor. Siteyi ana ekrana ekleyip oradan aç.'
};
async function paketBaslat() {
  const no = surenNo = ++calisan; paket.suruyor = true; paket.not = ''; paketYaz(); ekraniAcikTut();
  const sokak = new Promise(ok => { sokakSonu = ok; motor('paket', { lat: paket.lat, lon: paket.lon, km: paket.km, eskiyse: paket.t0 }).catch(() => ok('sunucu')); });
  paketCiz();
  const [a, b] = await Promise.all([sokak, haritaIndir(no).catch(e => e.message === 'yer' ? 'yer' : navigator.onLine ? 'sunucu' : 'internet')]);
  if (no !== calisan) return;
  calisan++; paket.sokak = !a; paket.harita = !b; paket.tamam = !a && !b; paket.not = a && a !== 'sunucu' ? a : b || a;
  paket.suruyor = paket.not === 'internet'; if (paket.tamam) paket.z = Date.now(); paketYaz(); paketCiz();
  if (!gidiyor && ekranKilidi) { ekranKilidi.release().catch(() => {}); ekranKilidi = null; }
  if (paket.tamam) { durumYaz(''); bildir(`${paket.km} km hazır. Artık internetsiz de çalışır.`); }
  else { durumYaz(''); bildir(NEDEN[paket.not], paket.not === 'yer' || paket.not === 'kasa' ? '' : 'Devam et', paketBaslat); }
  if (duraklar.length && (!plan || plan.kaynak !== 'motor')) planla();
}
function paketDur() { calisan++; sokakSonu = null; motor('paketDur'); paket.suruyor = false; paketYaz(); durumYaz(''); paketCiz(); if (!gidiyor && ekranKilidi) { ekranKilidi.release().catch(() => {}); ekranKilidi = null; } }
const paketCalisiyor = () => !!paket && surenNo === calisan;

$('#paketAna').onclick = async () => {
  if (paketCalisiyor()) return paketDur();
  if (paket && paket.km === paketKm && !paket.tamam) return paketBaslat();   // kaldığı yerden
  const m = ayar.dukkan || konum || (paket && { lat: paket.lat, lon: paket.lon });
  if (!m) { $('#paketNot').textContent = 'Konum henüz bulunamadı.'; return; }
  const guncelle = paket && paket.tamam && paket.km === paketKm;
  paket = { lat: m.lat, lon: m.lon, km: paketKm, t0: guncelle ? Date.now() : 0, tamam: false };
  ozetSokak = ozetHarita = null; paketBaslat();
};
$('#paketKm').onclick = e => { const b = e.target.closest('button'); if (!b || paketCalisiyor()) return; paketKm = +b.dataset.km; paketCiz(); };
$('#paketSil').onclick = async () => {
  if (paketCalisiyor()) paketDur();
  await motor('sil').catch(() => {}); kapiBildir(Object.values(kayitli)); if ('caches' in window) await caches.delete(PAKET_KASA);
  paket = null; yaz('paket', null); ozetSokak = ozetHarita = null; paketCiz(); bildir('İndirilen haritalar silindi.');
};
function paketCiz() {
  const c = paketCalisiyor(), ayni = paket && paket.km === paketKm, o = (ozetSokak ? ozetSokak.biten / ozetSokak.toplam : 0) * .5 + (ozetHarita ? ozetHarita.biten / Math.max(1, ozetHarita.toplam) : 0) * .5;
  for (const b of $('#paketKm').children) b.setAttribute('aria-pressed', +b.dataset.km === paketKm);
  $('#paketAna').textContent = c ? 'Duraklat' : ayni && paket.tamam ? 'Haritayı güncelle' : ayni ? 'Kaldığı yerden devam et' : `${paketKm} km’yi telefona indir`;
  $('#paketCubuk').hidden = !(ayni && !paket.tamam && (ozetSokak || ozetHarita)); $('#paketCubuk').value = o;
  const s = [];
  if (ayni && !paket.tamam && (ozetSokak || ozetHarita)) {
    if (ozetSokak) s.push(`Sokaklar ${ozetSokak.biten}/${ozetSokak.toplam}`);
    if (ozetHarita) s.push(`Harita görüntüsü ${ozetHarita.biten}/${ozetHarita.toplam}${ozetHarita.bayt ? `, ${mb(ozetHarita.bayt)}` : ''}`);
  }
  $('#paketSayi').textContent = s.join('. ');
  $('#paketNot').textContent = c ? 'Wi-Fi’da kal, uygulama açık dursun. Ekranı ben açık tutuyorum.'
    : ayni && paket.tamam ? `${paket.km} km hazır (${new Date(paket.z).toLocaleDateString('tr-TR')}). Harita, adres arama ve rota internetsiz çalışır.`
    : ayni && paket.not ? NEDEN[paket.not] : `Merkez ${ayar.dukkan ? 'dükkan' : 'şu an bulunduğun yer'}. Harita, adres arama ve rota internetsiz çalışır. Wi-Fi’da yap.`;
  $('#paketSil').hidden = !paket || c;
  if (c) durumYaz(`İnternetsiz harita iniyor, %${Math.floor(o * 100)}`);
}
/* uygulamaya geri dönünce ya da internet gelince sürdür */
function paketSurdur() { if (paket && paket.suruyor && !paketCalisiyor() && navigator.onLine && document.visibilityState === 'visible') paketBaslat(); }
addEventListener('online', paketSurdur);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (paketCalisiyor()) ekraniAcikTut(); else paketSurdur(); } });
paketCiz(); paketSurdur();
