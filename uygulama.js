/* FeroHaritalar - ekran, konum, ses ve yolculuk */
'use strict';
const $ = s => document.querySelector(s);
const RAD = Math.PI / 180;
const mesafe = (aLat, aLon, bLat, bLon) => { const x = (bLon - aLon) * RAD * Math.cos((aLat + bLat) / 2 * RAD), y = (bLat - aLat) * RAD; return Math.sqrt(x * x + y * y) * 6371008; };
const yon = (aLat, aLon, bLat, bLon) => (Math.atan2((bLon - aLon) * Math.cos((aLat + bLat) / 2 * RAD), bLat - aLat) / RAD + 360) % 360;
const sade = s => String(s || '').replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase().replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9/]+/g, ' ').trim();

/* ---------- telefonda saklananlar ---------- */
const oku = (k, y) => { try { return JSON.parse(localStorage.getItem('fero.' + k)) ?? y; } catch { return y; } };
const yaz = (k, v) => { try { localStorage.setItem('fero.' + k, JSON.stringify(v)); } catch {} };
const ayar = Object.assign({ mod: 'kisa', otoyolsuz: true, sira: 'yakin', ses: true, tema: 'oto', tomtom: '', dukkan: null }, oku('ayar', {}));
const kayitli = oku('kayitli', {});            // elle düzeltilen adresler
let duraklar = oku('duraklar', []);

/* ---------- durum ---------- */
let konum = null, plan = null, gidiyor = false, varildi = false, ilkId = null, acikDurak = null;
let takip = true, planNo = 0, sonPlanYeri = null, sapma = 0, yenidenDene = 0;
const hedef = () => plan && plan.sira.length ? duraklar.find(d => d.id === plan.sira[0]) : null;
const kaydet = () => yaz('duraklar', duraklar);

/* ---------- rota motoru ile konuşma ---------- */
const isci = new Worker('rota-motoru.js');
const bekleyen = new Map(); let isNo = 0;
const motor = (is, veri) => new Promise((ok, no) => { const id = ++isNo; bekleyen.set(id, [ok, no]); isci.postMessage({ id, is, veri }); });
isci.onmessage = ({ data: m }) => {
  if (m.id) { const b = bekleyen.get(m.id); bekleyen.delete(m.id); return m.hata ? b[1](new Error(m.hata)) : b[0](m.sonuc); }
  if (m.olay === 'indirme') durumYaz(`Ara sokaklar indiriliyor ${m.biten}/${m.toplam}`);
  if (m.olay === 'indirmeBitti') {
    durumYaz(m.hata ? 'Bazı sokaklar indirilemedi, tekrar denenecek' : '', 5000);
    clearTimeout(yenidenDene);
    if (duraklar.length && (!plan || plan.kaynak !== 'motor')) { if (m.biten) planla(); else yenidenDene = setTimeout(planla, 30000); }
  }
};
isci.addEventListener('message', ({ data: m }) => { if (m.olay === 'paket') paketOlay(m); });
isci.onerror = () => bildir('Rota motoru açılamadı. rota-motoru.js dosyasının GitHub’a yüklendiğinden emin ol.');

/* ---------- küçük ekran işleri ---------- */
let durumZ = 0, bildirimZ = 0;
function durumYaz(m, sure) { clearTimeout(durumZ); $('#durum').textContent = m; $('#durum').hidden = !m; if (m && sure) durumZ = setTimeout(() => $('#durum').hidden = true, sure); }
function bildir(m, dugme, is) {
  clearTimeout(bildirimZ); const [y, d] = $('#bildirim').children; y.textContent = m; d.hidden = !dugme; d.textContent = dugme || '';
  d.onclick = () => { $('#bildirim').hidden = true; is && is(); };
  $('#bildirim').hidden = false; bildirimZ = setTimeout(() => $('#bildirim').hidden = true, dugme ? 8000 : 4500);
}
const mYaz = m => m < 950 ? Math.max(0, m < 100 ? Math.round(m / 5) * 5 : Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km';
const mSoyle = m => m < 950 ? Math.max(10, m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50) + ' metre' : (m / 1000).toFixed(1).replace('.', ',') + ' kilometre';
const dkYaz = s => Math.max(1, Math.round(s / 60)) + ' dk';
function el(t, o = {}, ...c) { const e = document.createElement(t); for (const k in o) k in e ? e[k] = o[k] : e.setAttribute(k, o[k]); e.append(...c.filter(x => x != null)); return e; }

/* ---------- konuşma ---------- */
let sonSoz = '';
function soyle(m, zorla, donus) {
  if (!('speechSynthesis' in window) || (!ayar.ses && !zorla)) return;
  sonSoz = m; if (!donus || speechSynthesis.pending) speechSynthesis.cancel(); // dönüş tarifi, süren cümlenin arkasından gelir
  const u = new SpeechSynthesisUtterance(m); u.lang = 'tr-TR'; u.rate = 1.05;
  const s = speechSynthesis.getVoices().find(v => v.lang.replace('_', '-').startsWith('tr')); if (s) u.voice = s;
  window._soz = u; speechSynthesis.speak(u);
}

/* ---------- harita ---------- */
const koyuMu = () => ayar.tema === 'koyu' || (ayar.tema === 'oto' && matchMedia('(prefers-color-scheme: dark)').matches);
let harita = null, haritaHazir = false, benIsaret = null, uygulananTema = null; const igneler = new Map();
function temaUygula() {
  const k = koyuMu(); document.documentElement.dataset.tema = k ? 'koyu' : 'acik';
  if (harita && uygulananTema !== k) { haritaHazir = false; harita.setStyle('https://tiles.openfreemap.org/styles/' + (k ? 'dark' : 'liberty'), { diff: false }); }
  uygulananTema = k;
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', temaUygula);

function haritaKur() {
  document.documentElement.dataset.tema = koyuMu() ? 'koyu' : 'acik'; uygulananTema = koyuMu();
  if (!window.maplibregl) { bildir('Harita yüklenemedi. İnterneti kontrol edip sayfayı yenile.'); return; }
  const son = oku('sonYer', null) || ayar.dukkan;
  harita = new maplibregl.Map({
    container: 'harita', style: 'https://tiles.openfreemap.org/styles/' + (uygulananTema ? 'dark' : 'liberty'),
    center: son ? [son.lon, son.lat] : [28.85, 41.0], zoom: son ? 15.5 : 12, attributionControl: false, dragRotate: true, maxPitch: 60
  });
  harita.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  harita.on('style.load', () => { katmanlar(); haritaHazir = true; ciz(); });
  harita.on('dragstart', () => takipAyarla(false));
  // haritaya uzun basınca durak ekle
  let z = 0; const birak = () => clearTimeout(z);
  harita.on('touchstart', e => { birak(); if (e.points && e.points.length > 1) return; z = setTimeout(() => haritadanEkle(e.lngLat), 650); });
  for (const o of ['touchmove', 'touchend', 'touchcancel', 'move']) harita.on(o, birak);
  harita.on('contextmenu', e => { if (!matchMedia('(pointer: coarse)').matches) haritadanEkle(e.lngLat); });
}
function katmanlar() {
  const bos = { type: 'FeatureCollection', features: [] }, k = koyuMu(), yazi = (harita.getStyle().layers.find(l => l.type === 'symbol') || {}).id;
  for (const s of ['sonraki', 'rota', 'cizgi']) if (!harita.getSource(s)) harita.addSource(s, { type: 'geojson', data: bos });
  const kalin = (a, b) => ['interpolate', ['linear'], ['zoom'], 12, a, 18, b], yuvarlak = { 'line-cap': 'round', 'line-join': 'round' };
  harita.addLayer({ id: 'sonraki', type: 'line', source: 'sonraki', layout: yuvarlak, paint: { 'line-color': k ? '#6f7f9c' : '#7b8fb5', 'line-width': kalin(3, 8), 'line-opacity': .75 } }, yazi);
  harita.addLayer({ id: 'rota-kenar', type: 'line', source: 'rota', layout: yuvarlak, paint: { 'line-color': k ? '#0a1f4a' : '#ffffff', 'line-width': kalin(8, 20) } }, yazi);
  harita.addLayer({ id: 'rota', type: 'line', source: 'rota', layout: yuvarlak, paint: { 'line-color': k ? '#5c96ff' : '#1a56d6', 'line-width': kalin(5, 13) } }, yazi);
  harita.addLayer({ id: 'cizgi', type: 'line', source: 'cizgi', layout: { 'line-cap': 'butt' }, paint: { 'line-color': k ? '#ff5a68' : '#c81e2c', 'line-width': 3, 'line-dasharray': [2.2, 1.6] } });
}
const cizgi = l => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l } });
function kaynak(ad, l) { const s = haritaHazir && harita.getSource(ad); if (s) s.setData({ type: 'FeatureCollection', features: l }); }

function ciz() {
  if (!harita) return;
  const h = hedef(), a = plan && plan.ayak[0];
  if (haritaHazir) {
    const t = gidiyor && a && a.iz ? [a.iz.p, ...a.nokta.slice(a.iz.i + 1)] : a ? a.nokta : [];
    kaynak('rota', t.length > 1 ? [cizgi(t)] : []);
    kaynak('sonraki', plan ? plan.ayak.slice(1).filter(x => x.nokta.length > 1).map(x => cizgi(x.nokta)) : []);
    const b = konum || (plan && plan.bas);
    kaynak('cizgi', h && b ? [cizgi([[b.lon, b.lat], [h.lon, h.lat]])] : []);
  }
  for (const [id, m] of igneler) if (!duraklar.some(d => d.id === id)) { m.remove(); igneler.delete(id); }
  duraklar.forEach(d => {
    let m = igneler.get(d.id);
    if (!m) {
      const e = el('div', { className: 'igne' }, el('div'));
      m = new maplibregl.Marker({ element: e, draggable: true, anchor: 'bottom' }).setLngLat([d.lon, d.lat]).addTo(harita); igneler.set(d.id, m);
      m.on('dragend', () => { const y = m.getLngLat(), x = duraklar.find(q => q.id === d.id); if (x) yeriDuzelt(x, y.lat, y.lng); });
    }
    m.setLngLat([d.lon, d.lat]); const i = siraNo(d);
    m.getElement().className = m.getElement().className.replace(/ ?simdi/, '') + (i === 1 ? ' simdi' : ''); m.getElement().firstChild.textContent = i || '';
  });
}
const siraNo = d => plan ? plan.sira.indexOf(d.id) + 1 : 0;
function benCiz() {
  if (!harita || !konum) return;
  if (!benIsaret) {
    const e = el('div', { className: 'ben' });
    e.innerHTML = '<svg viewBox="0 0 46 46"><circle cx="23" cy="23" r="21" fill="#fff"/><path d="M23 7l11.5 28L23 29.5 11.5 35z" fill="#1a56d6"/></svg>';
    benIsaret = new maplibregl.Marker({ element: e, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([konum.lon, konum.lat]).addTo(harita);
  }
  const iz = gidiyor && plan && plan.ayak[0] && plan.ayak[0].iz, y = iz && iz.m < 22 ? iz.p : [konum.lon, konum.lat];
  benIsaret.setLngLat(y).setRotation(konum.yon || 0);
  if (!takip) return;
  if (gidiyor) harita.easeTo({ center: y, bearing: konum.yon || 0, zoom: konum.hiz > 11 ? 16.4 : 17.2, pitch: 48, padding: { top: 190, bottom: Math.max(0, panelBoy() - 40), left: 0, right: 0 }, duration: 900, easing: t => t });
  else harita.easeTo({ center: y, padding: { top: 60, bottom: panelBoy(), left: 0, right: 0 }, duration: 500 });
}
const panelBoy = () => $('#panel').offsetHeight || 0;
function takipAyarla(v) { takip = v; $('#ortala').setAttribute('aria-pressed', v); $('#hepsi').hidden = !duraklar.length; }
function hepsiniGoster() {
  if (!harita || !duraklar.length) return; takipAyarla(false);
  const b = new maplibregl.LngLatBounds(); duraklar.forEach(d => b.extend([d.lon, d.lat])); if (konum) b.extend([konum.lon, konum.lat]);
  if (plan) plan.ayak.forEach(a => a.nokta.forEach(p => b.extend(p)));
  harita.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); harita.fitBounds(b, { padding: { top: (gidiyor ? $('#tabela').offsetHeight : 60) + 60, bottom: panelBoy() + 50, left: 40, right: 74 }, maxZoom: 16.5, bearing: 0, pitch: 0, duration: 700 });
}

/* ---------- konum (GPS) ---------- */
let gpsNo = null, onceki = null, ilkKonum = true;
function gpsBaslat() {
  if (!navigator.geolocation) return durumYaz('Bu tarayıcı konumu desteklemiyor');
  if (gpsNo != null) navigator.geolocation.clearWatch(gpsNo);
  gpsNo = navigator.geolocation.watchPosition(konumGeldi, e => {
    durumYaz(e.code === 1 ? 'Konum izni kapalı. Telefonun Ayarlar bölümünden bu siteye konum izni ver.' : 'GPS aranıyor…');
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
}
function konumGeldi({ coords: c }) {
  const y = { lat: c.latitude, lon: c.longitude, dogruluk: c.accuracy || 0, hiz: c.speed > 0 ? c.speed : 0, yon: konum ? konum.yon : 0 };
  if (c.heading != null && !Number.isNaN(c.heading) && c.speed > 1.4) y.yon = c.heading;
  else if (onceki && mesafe(onceki.lat, onceki.lon, y.lat, y.lon) > Math.max(9, Math.min(25, y.dogruluk * .7))) { y.yon = yon(onceki.lat, onceki.lon, y.lat, y.lon); onceki = y; }
  if (!onceki || c.speed > 1.4) onceki = y;
  konum = y;
  if (/GPS|Konum/.test($('#durum').textContent)) durumYaz('');
  if (y.dogruluk > 60) durumYaz(`GPS zayıf, ${Math.round(y.dogruluk)} m şaşabilir`, 4000);
  if (ilkKonum) {
    ilkKonum = false; if (harita) harita.jumpTo({ center: [y.lon, y.lat], zoom: 16 });
    motor('cevre', { lat: y.lat, lon: y.lon, yaricap: 2.5 }).catch(() => {});
    if (duraklar.length) planla();
  }
  if (!gidiyor && duraklar.length && sonPlanYeri && mesafe(sonPlanYeri.lat, sonPlanYeri.lon, y.lat, y.lon) > 150) planla({ sessiz: true });
  if (gidiyor) ilerle();
  benCiz();
  if (haritaHazir && hedef()) ciz();
  const s = oku('sonYer', null); if (!s || mesafe(s.lat, s.lon, y.lat, y.lon) > 100) yaz('sonYer', { lat: y.lat, lon: y.lon });
}

/* ---------- rota planı ---------- */
async function planla({ yeniYol, sessiz } = {}) {
  const no = ++planNo;
  if (!duraklar.length) { plan = null; gidiyor && yolculukBitir(); ciz(); panelCiz(); return; }
  const bas = konum || ayar.dukkan;
  if (!bas) { panelCiz(); ciz(); durumYaz('Konumun bekleniyor. Rota konum gelince çizilecek.'); return; }
  sonPlanYeri = { lat: bas.lat, lon: bas.lon };
  const l = duraklar.slice(), nokta = { lat: bas.lat, lon: bas.lon }; if (konum && konum.hiz > 2) nokta.yon = konum.yon;
  const sabit = yeniYol && plan ? plan.sira[0] : ilkId;     // yoldan çıkınca hedef paket değişmesin
  const o = { mod: ayar.mod, otoyolsuz: ayar.otoyolsuz, sira: ayar.sira, ilk: l.findIndex(d => d.id === sabit) }; if (o.ilk < 0) o.ilk = null;
  let s = null, kaynakAdi = 'motor';
  try { s = await motor('planla', { bas: nokta, duraklar: l.map(({ lat, lon, sokak, son }) => ({ lat, lon, sokak, son })), o }); } catch (e) { console.error(e); }
  if (no !== planNo) return;
  if (!s || !s.ayak) { kaynakAdi = 'yedek'; s = await yedekRota(nokta, l, o).catch(() => null); if (no !== planNo) return; }
  if (!s) {                                                  // hiç yol yoksa: kuş uçuşu çizgi
    kaynakAdi = 'cizgi'; const sira = kusSirala(nokta, l, o.ilk); let y = nokta;
    s = { sira, ayak: sira.map(i => { const d = l[i], u = mesafe(y.lat, y.lon, d.lat, d.lon), a = { nokta: [[y.lon, y.lat], [d.lon, d.lat]], adim: [{ i: 0, tip: 'basla', ad: '' }, { i: 1, tip: 'varis', ad: '' }], uzunluk: u, sure: u / 5 }; y = d; return a; }) };
    durumYaz(navigator.onLine ? 'Sokaklar henüz yok. Şimdilik adrese düz çizgi gösteriliyor.' : 'İnternet yok ve bu bölge telefona indirilmemiş. Düz çizgi gösteriliyor.');
  }
  plan = { bas, kaynak: kaynakAdi, sira: s.sira.map(i => l[i].id), ayak: s.ayak };
  for (const a of plan.ayak) { a.kum = [0]; for (let i = 1; i < a.nokta.length; i++) a.kum.push(a.kum[i - 1] + mesafe(a.nokta[i - 1][1], a.nokta[i - 1][0], a.nokta[i][1], a.nokta[i][0])); }
  sapma = 0; varildi = false; if (gidiyor) ilerle(true);
  ciz(); panelCiz(); if (!gidiyor && !sessiz) hepsiniGoster();
  return plan;
}
function kusSirala(bas, l, ilk) {
  const k = l.map((_, i) => i).filter(i => !l[i].son), s = []; let y = bas;
  if (ilk != null && k.includes(ilk)) { k.splice(k.indexOf(ilk), 1); s.push(ilk); y = l[ilk]; }
  while (k.length) { let e = 0; const f = i => mesafe(y.lat, y.lon, l[i].lat, l[i].lon); k.forEach((x, i) => { if (f(x) < f(k[e])) e = i; }); const i = k.splice(e, 1)[0]; s.push(i); y = l[i]; }
  return s.concat(l.map((_, i) => i).filter(i => l[i].son));
}
/* sokaklar inene kadar (ya da adres çok uzaksa) ücretsiz Valhalla sunucusu */
async function yedekRota(bas, l, o) {
  const sira = kusSirala(bas, l, o.ilk);
  const q = { locations: [bas, ...sira.map(i => l[i])].map(p => ({ lat: p.lat, lon: p.lon, type: 'break' })), costing: 'motor_scooter', costing_options: { motor_scooter: { shortest: o.mod !== 'hizli', use_highways: o.otoyolsuz ? 0 : .5 } }, language: 'tr-TR' };
  const k = new AbortController(), z = setTimeout(() => k.abort(), 12000);
  const c = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(q)), { signal: k.signal }).finally(() => clearTimeout(z));
  if (!c.ok) throw new Error('yedek ' + c.status);
  const T = { 4: 'varis', 5: 'varis', 6: 'varis', 9: 'hafif-sag', 10: 'sag', 11: 'keskin-sag', 12: 'u', 13: 'u', 14: 'keskin-sol', 15: 'sol', 16: 'hafif-sol', 18: 'hafif-sag', 19: 'hafif-sol', 20: 'hafif-sag', 21: 'hafif-sol', 23: 'hafif-sag', 24: 'hafif-sol', 26: 'gobek' };
  const j = await c.json();
  return { sira, ayak: j.trip.legs.map(a => ({
    nokta: cozPoli(a.shape), uzunluk: a.summary.length * 1000, sure: a.summary.time,
    adim: a.maneuvers.map((m, i) => ({ i: m.begin_shape_index, tip: i === 0 ? 'basla' : T[m.type], ad: (m.street_names || [])[0] || '', cikis: m.roundabout_exit_count })).filter(x => x.tip)
  })) };
}
function cozPoli(s) {
  const n = []; let i = 0, la = 0, lo = 0;
  const al = () => { let b, k = 0, r = 0; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << k; k += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < s.length) { la += al(); lo += al(); n.push([lo / 1e6, la / 1e6]); }
  return n;
}

/* ---------- yolculuk ---------- */
let ekranKilidi = null;
async function ekraniAcikTut() { try { ekranKilidi = await navigator.wakeLock.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (gidiyor) ekraniAcikTut(); gpsBaslat(); } });

const KARSILAMA = 'Hayal Pide iyi yolculuklar diler.';
async function yolaCik() {
  if (!duraklar.length) return;
  if (!konum) soyle('Konumun bekleniyor.', true);
  else if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } // iPhone sesi ancak dokununca açar
  if (!konum) { durumYaz('Konumun bekleniyor. Konum izni verdiğinden emin ol.'); return; }
  gidiyor = true; varildi = false; takipAyarla(true); ekraniAcikTut();
  await planla(); const h = hedef(), a = plan && plan.ayak[0]; if (!h) return;
  soyle(`${KARSILAMA} İlk paket ${h.ad}. ${mSoyle(a.uzunluk)}.`, true); bildir(KARSILAMA); benCiz();
}
function yolculukBitir() {
  gidiyor = false; varildi = false; ilkId = null; if (ekranKilidi) { ekranKilidi.release().catch(() => {}); ekranKilidi = null; }
  $('#tabela').hidden = true; $('#aramaKutu').hidden = false; if (harita) harita.easeTo({ pitch: 0, bearing: 0, duration: 400 });
  panelCiz(); ciz();
}
async function teslimEt() {
  const h = hedef(); if (!h) return; const ogrendi = kapiyiOgren(h), eski = duraklar.slice(), gidiyordu = gidiyor;
  duraklar = duraklar.filter(d => d.id !== h.id); if (ilkId === h.id) ilkId = null; kaydet();
  bildir((h.dukkan ? 'Dükkana varıldı: ' : 'Teslim edildi: ') + h.ad + (ogrendi ? '. Kapının yeri kaydedildi.' : ''), 'Geri al', () => { duraklar = eski; kaydet(); if (gidiyordu) gidiyor = true; planla(); });
  if (!duraklar.length) { soyle(h.dukkan ? 'Dükkana geldin.' : 'Bütün paketler teslim edildi.'); plan = null; yolculukBitir(); return; }
  await planla(); const s = hedef(); if (s && plan.ayak[0]) { soyle(`Sıradaki ${s.ad}. ${mSoyle(plan.ayak[0].uzunluk)}.`); if (gidiyor) { takipAyarla(true); benCiz(); } }
}

/* konumu rota çizgisine oturt */
function izle(a) {
  const kx = Math.cos(konum.lat * RAD), N = a.nokta; let en = null;
  const bak = (b, s) => { for (let i = b; i < s; i++) {
    const p = N[i], q = N[i + 1], vx = (q[0] - p[0]) * kx, vy = q[1] - p[1], L = vx * vx + vy * vy;
    const t = L ? Math.max(0, Math.min(1, ((konum.lon - p[0]) * kx * vx + (konum.lat - p[1]) * vy) / L)) : 0, lo = p[0] + (q[0] - p[0]) * t, la = p[1] + (q[1] - p[1]) * t;
    const m = mesafe(konum.lat, konum.lon, la, lo); if (!en || m < en.m - .01) en = { i, m, p: [lo, la], kat: a.kum[i] + (a.kum[i + 1] - a.kum[i]) * t };
  } };
  const b = a.iz ? a.iz.i : 0; let s = b; while (s < N.length - 1 && a.kum[s] < a.kum[b] + 400) s++;
  bak(Math.max(0, b - 1), Math.min(N.length - 1, s + 1)); if (!en || en.m > 35) bak(0, N.length - 1);
  return en;
}
const TARIF = { sag: 'Sağa dön', sol: 'Sola dön', 'hafif-sag': 'Hafif sağa dön', 'hafif-sol': 'Hafif sola dön', 'keskin-sag': 'Keskin sağa dön', 'keskin-sol': 'Keskin sola dön', u: 'Geri dön', varis: 'Hedefe geldin', basla: 'Düz git' };
const tarif = x => x.tip === 'gobek' ? `Göbekten ${x.cikis || 1}. çıkıştan çık` : TARIF[x.tip];

function ilerle(yeni) {
  const a = plan && plan.ayak[0], h = hedef(); if (!a || !h || !konum) return;
  if (a.nokta.length < 2) a.nokta.push([h.lon, h.lat]), a.kum = [0, 0];
  const iz = a.iz = izle(a), esik = Math.max(35, Math.min(80, konum.dogruluk * 1.3));
  const hm = mesafe(konum.lat, konum.lon, h.lat, h.lon), kalan = a.kum[a.kum.length - 1] - iz.kat;
  // yoldan çıktıysa yeniden hesapla
  if (iz.m > esik && !varildi && hm > 30 && plan.kaynak !== 'cizgi') {
    if (++sapma >= 3 || (sapma >= 2 && iz.m > 80)) { sapma = 0; planla({ yeniYol: true }); return; }
  } else sapma = 0;
  if (!varildi && (hm < 25 || (kalan < 18 && iz.m < 30))) { varildi = true; soyle(`Geldin. ${h.ad}.`); if (navigator.vibrate) navigator.vibrate(300); }
  const n = a.adim.findIndex((x, i) => i > 0 && a.kum[x.i] > iz.kat + 4), x = a.adim[n < 0 ? a.adim.length - 1 : n], s = n >= 0 ? a.adim[n + 1] : null;
  const m = Math.max(0, a.kum[x.i] - iz.kat);
  if (!yeni && x.tip !== 'varis' && !varildi) {
    const yakin = Math.max(32, konum.hiz * 6), uzak = Math.max(190, konum.hiz * 20), hemen = s && s.tip !== 'varis' && a.kum[s.i] - a.kum[x.i] < 45;
    const cumle = tarif(x) + (x.ad ? '. ' + x.ad : '') + (hemen ? '. Sonra hemen ' + tarif(s).toLocaleLowerCase('tr') : '');
    if (m <= yakin && !x.dendi) { x.dendi = x.onDendi = true; soyle(cumle, false, true); }
    else if (m <= uzak && m > yakin * 1.7 && !x.onDendi) { x.onDendi = true; soyle(`${mSoyle(m)} sonra ${cumle[0].toLocaleLowerCase('tr') + cumle.slice(1)}`, false, true); }
  }
  tabelaCiz(x, m, s, a, h); hedefCiz(h, kalan, a);
}
const OK = {
  sag: 'M14 42V24a6 6 0 016-6h20M31 8l10 10-10 10', sol: 'M34 42V24a6 6 0 00-6-6H8M17 8L7 18l10 10',
  'hafif-sag': 'M18 42V28L36 10M22 9h15v15', 'hafif-sol': 'M30 42V28L12 10M26 9H11v15',
  'keskin-sag': 'M14 42V8l22 22M37 15v16H21', 'keskin-sol': 'M34 42V8L12 30M11 15v16h16',
  u: 'M34 42V18a10 10 0 00-20 0v18M5 28l9 9 9-9', basla: 'M24 42V8M12 20L24 8l12 12', varis: 'M24 44S10 31 10 20a14 14 0 0128 0c0 11-14 24-14 24zM24 20h.01',
  gobek: 'M24 44V34M24 34a10 10 0 119.5-7M36 16l-2 11-11-3'
};
function tabelaCiz(x, m, s, a, h) {
  $('#tabela').hidden = false; $('#aramaKutu').hidden = true; $('#sonuclar').hidden = true;
  const son = x.tip === 'varis' || varildi;
  $('#tOk').innerHTML = `<path d="${OK[varildi ? 'varis' : x.tip] || OK.basla}"/>`;
  $('#tMesafe').textContent = varildi ? 'Geldin' : mYaz(m);
  $('#tSokak').textContent = son ? h.ad : x.ad || tarif(x);
  $('#tabela').classList.toggle('cadde', /cadde|bulvar/.test(sade(son ? '' : x.ad)));
  const y = !son && s && s.tip !== 'varis' && a.kum[s.i] - a.kum[x.i] < 90;
  $('#tSonra').hidden = !y; if (y) $('#tSonra').textContent = `Sonra ${mYaz(a.kum[s.i] - a.kum[x.i])}: ${tarif(s).toLocaleLowerCase('tr')}${s.ad ? ', ' + s.ad : ''}`;
}
function hedefCiz(h, kalan, a) {
  const k = $('#kalanM'); if (!k) return; k.textContent = mYaz(kalan); $('#kalanD').textContent = dkYaz(a.sure * kalan / Math.max(1, a.uzunluk));
}

/* ---------- alt panel ---------- */
const NOT = { sokak: 'Kapı numarası haritada yok, iğne sokağın ortasında', yakin: 'Yakındaki kapı numarasına göre', kayitli: '' };
function panelCiz() {
  const p = $('#panel'), h = hedef(); $('#hepsi').hidden = !duraklar.length; const c = [];
  if (!duraklar.length) {
    c.push(el('p', { id: 'ipucu' }, 'Mikrofona bas ve ', el('b', { textContent: '“Adres ekle, Lale Sokak 12”' }), ' de. İstersen yukarıya yaz ya da haritaya uzun basıp bina numarasını gir.'));
    c.push(el('button', { className: 'buyuk', textContent: 'Sesle adres ekle', onclick: dinle }));
    if (ayar.dukkan) c.push(el('div', { className: 'sira', style: 'grid-template-columns:1fr' }, el('button', { textContent: 'Dükkana dön', onclick: dukkanaDon })));
  } else if (gidiyor && h) {
    const a = plan.ayak[0];
    c.push(el('div', { id: 'hedef' }, el('b', { textContent: h.ad }), el('small', { textContent: [duraklar.length > 1 ? `${duraklar.length - 1} paket daha var` : 'Son paket', h.alt].filter(Boolean).join(', ') }),
      el('div', {}, el('strong', { id: 'kalanM', textContent: mYaz(a.uzunluk) }), el('span', { id: 'kalanD', textContent: dkYaz(a.sure) }))));
    if (NOT[h.kesin]) c.push(el('p', { id: 'ipucu', textContent: NOT[h.kesin] + '.' }));
    c.push(el('button', { className: 'buyuk tamam', textContent: h.dukkan ? 'Dükkandayım' : 'Teslim ettim', onclick: teslimEt }));
    c.push(el('div', { className: 'sira' }, el('button', { textContent: 'Adres ekle', onclick: dinle }), el('button', { textContent: 'Tekrar söyle', onclick: () => soyle(sonSoz, true) }), el('button', { textContent: 'Bitir', onclick: yolculukBitir })));
  } else {
    if (plan && plan.sira.length) {
      const u = plan.ayak.reduce((t, a) => t + a.uzunluk, 0), s = plan.ayak.reduce((t, a) => t + a.sure, 0);
      c.push(el('div', { id: 'ozet' }, el('strong', { textContent: mYaz(u) }), el('span', { textContent: `${dkYaz(s)}, ${duraklar.length} durak` })));
    } else c.push(el('p', { id: 'ipucu', textContent: konum || ayar.dukkan ? 'Rota hesaplanıyor…' : 'Konumun bekleniyor…' }));
    const sirali = plan ? duraklar.slice().sort((a, b) => (siraNo(a) || 99) - (siraNo(b) || 99)) : duraklar;
    c.push(el('ul', { id: 'liste' }, ...sirali.map(d => {
      const i = siraNo(d), a = i && plan.ayak[i - 1];
      return el('li', { className: i === 1 ? 'simdi' : '' }, el('span', { className: 'no', textContent: i || '·' }),
        el('button', { className: 'ad', onclick: () => { acikDurak = acikDurak === d.id ? null : d.id; takipAyarla(false); harita && harita.easeTo({ center: [d.lon, d.lat], zoom: 17, padding: { top: 60, bottom: panelBoy(), left: 0, right: 0 } }); panelCiz(); } },
          el('b', { textContent: d.ad }), el('small', { textContent: [a ? mYaz(a.uzunluk) : '', d.alt].filter(Boolean).join(', ') }), NOT[d.kesin] ? el('em', { textContent: NOT[d.kesin] + '. Sürükleyip düzeltebilirsin.' }) : null),
        el('button', { className: 'sil', 'aria-label': d.ad + ' durağını sil', innerHTML: '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', onclick: () => durakSil(d) }),
        acikDurak === d.id || (!d.dukkan && !(d.q && d.q.no) && d.kesin === 'sokakadi') ? el('div', { className: 'once' },
          d.dukkan ? null : el('button', { textContent: d.q && d.q.no ? 'Bina no değiştir' : 'Bina no gir', onclick: () => duragaBinaNo(d) }),
          acikDurak === d.id && i !== 1 ? el('button', { textContent: 'Önce buna git', onclick: () => { ilkId = d.id; acikDurak = null; planla(); } }) : null) : null);
    })));
    c.push(el('button', { className: 'buyuk', textContent: 'Yola çık', onclick: yolaCik }));
  }
  p.replaceChildren(...c);
}
new ResizeObserver(() => document.documentElement.style.setProperty('--panel', panelBoy() + 'px')).observe($('#panel'));
function durakSil(d) {
  const eski = duraklar.slice(); duraklar = duraklar.filter(x => x.id !== d.id); if (ilkId === d.id) ilkId = null; kaydet(); planla();
  bildir('Silindi: ' + d.ad, 'Geri al', () => { duraklar = eski; kaydet(); planla(); });
}
function durakEkle(a) {
  const v = duraklar.find(d => d.ad === a.ad && mesafe(d.lat, d.lon, a.lat, a.lon) < 15); if (v) return v;
  const d = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ad: a.ad, alt: a.alt || '', lat: a.lat, lon: a.lon, sokak: a.sokak || '', kesin: a.kesin || '', q: a.q || null, dukkan: !!a.dukkan, son: !!a.dukkan };
  duraklar.push(d); kaydet(); return d;
}
function dukkanaDon() { if (!ayar.dukkan) return bildir('Önce Ayarlar’dan dükkanın yerini kaydet.'); durakEkle({ ...ayar.dukkan, ad: 'Dükkan', dukkan: true }); return planla(); }
const im = q => `${q.sokak}|${q.tur}|${sade(q.no).replace(/[ /]/g, '')}|${q.mah}`;
/* öğrenilen kapı numaraları aynı sokaktaki komşu numaraları bulmaya da yarar */
const kapiBildir = l => motor('kapiEkle', { l: l.filter(x => x.q && x.q.sokak && x.q.no).map(x => [(x.q.sokak + ' ' + (x.q.tur || '')).trim(), x.q.no, x.lat, x.lon]) }).catch(() => {});
function kapiyiKaydet(d, lat, lon) {
  if (!d.q || !d.q.sokak || !d.q.no) return false;
  const k = { ad: d.ad, alt: d.alt, lat, lon, q: d.q }; kayitli[im(d.q)] = k; yaz('kayitli', kayitli); kapiBildir([k]); return true;
}
/* teslim ederken kapıdaysan ve numara haritada yoksa, yerini öğren */
function kapiyiOgren(d) {
  if (!konum || d.dukkan || !['sokak', 'yakin'].includes(d.kesin) || konum.dogruluk > 25 || konum.hiz > 2 || !varildi && mesafe(konum.lat, konum.lon, d.lat, d.lon) > 120) return false;
  return kapiyiKaydet(d, konum.lat, konum.lon);
}
function yeriDuzelt(d, lat, lon) {
  d.lat = lat; d.lon = lon; d.kesin = 'kayitli'; d.sokak = ''; kaydet();
  if (kapiyiKaydet(d, lat, lon)) bildir('Yeri düzeltildi. Bu adresi bir daha aynı yerde bulurum.');
  planla();
}

/* bina numarası penceresi: listedeki durağa ya da haritada basılan yere */
let binaIs = null;
function binaAc(baslik, alt, no, dugme, is) {
  $('#binaBaslik').textContent = baslik; $('#binaAlt').textContent = alt; $('#binaNo').value = no || ''; $('#binaTamam').textContent = dugme; binaIs = is; $('#binaSadece').hidden = true;
  $('#bina').showModal(); $('#binaNo').focus();
}
$('#binaForm').onsubmit = e => { e.preventDefault(); const n = $('#binaNo').value.trim().toLocaleUpperCase('tr'); $('#bina').close(); binaIs && binaIs(n, false); };
$('#binaSadece').onclick = () => { const n = $('#binaNo').value.trim().toLocaleUpperCase('tr'); if (!n) { $('#binaNo').focus(); return; } $('#bina').close(); binaIs && binaIs(n, true); };
$('#binaKapat').onclick = () => $('#bina').close();
$('#bina').onclick = e => { if (e.target === e.currentTarget) e.currentTarget.close(); };
const noSuz = ad => ad.replace(/ No \S+$/, '');
function duragaBinaNo(d) {
  binaAc(noSuz(d.ad), d.alt, d.q && d.q.no, 'Kaydet', async n => {
    if (!n) return; const r = await adresBul(`${noSuz(d.ad)} No ${n}${d.alt ? ', ' + d.alt : ''}`), y = r.l.find(x => mesafe(x.lat, x.lon, d.lat, d.lon) < 2500);
    const q = { ...(d.q || {}), ...((y && y.q) || r.q || {}), no: n };
    // iğne elle konmuşsa yeri değişmesin
    if (y && !['pin', 'kayitli'].includes(d.kesin)) Object.assign(d, { lat: y.lat, lon: y.lon, sokak: y.sokak || d.sokak, kesin: y.kesin });
    d.ad = `${noSuz(d.ad)} No ${n}`; d.q = q; if (d.kesin === 'pin') d.kesin = 'kayitli'; if (d.kesin === 'kayitli') kapiyiKaydet(d, d.lat, d.lon); kaydet(); planla();
  });
}
async function haritadanEkle(p) {
  if (navigator.vibrate) navigator.vibrate(40);
  const s = await motor('yakinSokak', { lat: p.lat, lon: p.lng }).catch(() => null);
  if (!s) { durakEkle({ ad: 'Haritadan seçilen yer', lat: p.lat, lon: p.lng, kesin: 'pin' }); return planla(); }
  binaAc(s.ad, s.alt, '', 'Durak olarak ekle', (n, sadece) => {
    const d = { ad: s.ad + (n ? ' No ' + n : ''), alt: s.alt, lat: p.lat, lon: p.lng, kesin: 'kayitli', q: { ...s.q, no: n } };
    if (n) kapiyiKaydet(d, p.lat, p.lng); if (sadece) return bildir(`Kaydedildi: ${d.ad}`); durakEkle(d); planla();
  });
  $('#binaSadece').hidden = false;
}

/* ---------- adres bulma ---------- */
const temizAdres = m => m.replace(/\b(daire|kat|iç kapı)\s*(no)?\s*[:.]?\s*-?\d+/gi, '').replace(/\s[dk]\s*[:.]\s*\d+/gi, '').replace(/\s+/g, ' ').trim();
function koordinat(m) {
  let u = m; try { u = decodeURIComponent(m); } catch {}
  const e = u.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || u.match(/(-?\d{1,2}\.\d{3,})\s*[, ]\s*(-?\d{1,3}\.\d{3,})/); return e ? { lat: +e[1], lon: +e[2] } : null;
}
async function getir(u, sure = 7000) { const k = new AbortController(), z = setTimeout(() => k.abort(), sure); try { const c = await fetch(u, { signal: k.signal }); if (!c.ok) throw new Error(c.status); return await c.json(); } finally { clearTimeout(z); } }

async function adresBul(metin) {
  const k = koordinat(metin); if (k) return { l: [{ ad: 'Gönderilen konum', alt: '', ...k, kesin: 'pin' }], emin: true };
  const m = konum || ayar.dukkan || oku('sonYer', null);
  const { q, l } = await motor('ara', { metin, merkez: m, adet: 6 }).catch(() => ({ q: { sokak: '', no: '', mah: '', tur: '' }, l: [] }));
  // daha önce elle düzeltilmiş mi?
  if (q.no) {
    const a = Object.values(kayitli).filter(x => x.q.sokak === q.sokak && sade(x.q.no) === sade(q.no) && (!q.tur || !x.q.tur || q.tur === x.q.tur) && (!q.mah || !x.q.mah || q.mah === x.q.mah));
    if (a.length === 1) return { l: [{ ...a[0], kesin: 'kayitli' }], emin: true };
  }
  const uz = x => m ? mesafe(m.lat, m.lon, x.lat, x.lon) : 0;
  let s = l.slice(), t = [];
  const temiz = temizAdres(metin);
  if (ayar.tomtom && navigator.onLine && (!s[0] || (q.no && s[0].kesin !== 'kapi'))) {
    try {
      const j = await getir(`https://api.tomtom.com/search/2/search/${encodeURIComponent(temiz)}.json?key=${encodeURIComponent(ayar.tomtom)}&countrySet=TR&language=tr-TR&limit=5${m ? `&lat=${m.lat}&lon=${m.lon}&radius=20000` : ''}`);
      t = j.results.map(r => { const a = r.address || {}, kapi = r.type === 'Point Address' || r.type === 'Address Range';
        return { ad: r.poi ? r.poi.name : a.streetName ? a.streetName + (kapi && a.streetNumber ? ' No ' + a.streetNumber : '') : a.freeformAddress, alt: [a.municipalitySubdivision, a.municipality].filter(Boolean).join(', '), lat: r.position.lat, lon: r.position.lon, kesin: r.poi ? 'kapi' : kapi ? 'kapi' : 'sokak', kapi, no: a.streetNumber }; });
      if (q.no) {
        const n = t.filter(x => x.kapi && parseInt(x.no, 10) === parseInt(q.no, 10));
        // aynı adlı sokaklardan hangisine ait olduğunu yerinden anla
        for (const x of s) { const e = n.find(y => mesafe(y.lat, y.lon, x.lat, x.lon) < 700 && sade(y.ad).slice(0, 4) === sade(x.ad).slice(0, 4)); if (e) { x.lat = e.lat; x.lon = e.lon; x.kesin = 'kapi'; } }
        if (!s.length) s = n;
      } else if (!s.length) s = t;
    } catch (e) { if (/40[13]/.test(e.message)) bildir('TomTom anahtarı kabul edilmedi. Ayarlar’dan kontrol et.'); }
  }
  if ((!s.length || s[0].puan < 0.74) && navigator.onLine) {
    const kutu = m ? `&viewbox=${m.lon - .25},${m.lat + .18},${m.lon + .25},${m.lat - .18}` : '';
    const nomi = async x => (await getir(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&countrycodes=tr&accept-language=tr${kutu}&q=${encodeURIComponent(x)}`)).map(r => {
      const a = r.address || {}, sk = a.road || '';
      return { ad: r.name && r.name !== sk ? r.name : sk ? sk + (a.house_number ? ' No ' + a.house_number : q.no ? ' No ' + q.no : '') : r.display_name.split(',')[0], alt: [a.suburb || a.quarter || a.neighbourhood, a.town || a.city_district || a.city || a.province].filter(Boolean).join(', '), lat: +r.lat, lon: +r.lon, kesin: a.house_number || (r.name && r.name !== sk) ? 'kapi' : 'sokak' };
    });
    let n = [];
    try { n = await nomi(temiz); if (!n.length && q.no) n = await nomi([q.sokak + ' ' + q.tur, q.mah && q.mah + ' mahallesi', q.kalan].filter(Boolean).join(', ')); } catch {}
    if (!n.length) try {
      n = (await getir(`https://photon.komoot.io/api/?limit=5&q=${encodeURIComponent(temiz)}${m ? `&lat=${m.lat}&lon=${m.lon}` : ''}`)).features.filter(f => f.properties.countrycode === 'TR').map(f => { const p = f.properties; return { ad: p.name || [p.street, p.housenumber].filter(Boolean).join(' No ') || 'Adres', alt: [p.district, p.city].filter(Boolean).join(', '), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], kesin: p.housenumber || p.name ? 'kapi' : 'sokak' }; });
    } catch {}
    if (n.some(x => uz(x) < 40000)) n = n.filter(x => uz(x) < 40000);
    s = s.concat(n);
  }
  const tek = []; for (const x of s) if (!tek.some(y => mesafe(x.lat, x.lon, y.lat, y.lon) < 60)) tek.push({ ...x, uzak: uz(x), q });
  const a = tek[0], b = tek[1];
  const emin = !!a && (!b || (a.puan != null && a.puan >= .8 && (b.puan == null || b.puan < a.puan - .06)));
  return { l: tek.slice(0, 6), emin, q };
}

/* yazılan ya da söylenen cümleyi uygula */
const EKLE_VAR = /(?:adres|durak|paket)(?:i|ı)?\s+ekle/iu;
const EKLE = /(?:adres|durak|paket)(?:i|ı)?\s+ekle(?:r misin|yin|yelim)?/giu;
async function komut(metin, sesli) {
  const s = sade(metin); if (!s) return;
  if (!EKLE_VAR.test(metin)) {
    if (/^(teslim (edildi|ettim|et|oldu)|siradaki( paket| adres)?|sonraki( paket| adres)?|verdim)$/.test(s)) return hedef() ? teslimEt() : bildir('Listede paket yok.');
    if (/^(yola cik|basla|gidelim|hadi gidelim|baslat)$/.test(s)) return yolaCik();
    if (/^(bitir|dur|iptal|navigasyonu kapat)$/.test(s)) return yolculukBitir();
    if (/^(dukkana (don|git|donelim)|dukkan)$/.test(s)) return dukkanaDon();
    if (/^(tekrar( et| soyle)?)$/.test(s)) return soyle(sonSoz, true);
    if (/^(hepsini sil|temizle|listeyi (sil|temizle)|adresleri sil)$/.test(s)) { const e = duraklar; duraklar = []; kaydet(); planla(); return bildir('Bütün duraklar silindi', 'Geri al', () => { duraklar = e; kaydet(); planla(); }); }
  }
  const l = metin.split(EKLE).map(x => x.replace(/^[\s,.:;“”"]+|[\s,.;“”"]+$/g, '').replace(/^(ve|sonra|bir de)\s+/i, '')).filter(x => sade(x).length > 1);
  if (!l.length) { if (sesli) { soyle('Adresi söyle.', true); setTimeout(dinle, 1300); } else { $('#metin').value = ''; $('#metin').focus(); } return; }
  await adresleriEkle(l, sesli);
}
let secimKuyrugu = [];
async function adresleriEkle(l, sesli) {
  durumYaz(l.length > 1 ? 'Adresler aranıyor…' : 'Adres aranıyor…'); let eklenen = 0; const yok = []; secimKuyrugu = [];
  for (const m of l) {
    const r = await adresBul(m);
    if (!r.l.length) yok.push(m); else if (r.emin) { durakEkle(r.l[0]); eklenen++; } else secimKuyrugu.push({ m, l: r.l });
  }
  durumYaz(''); $('#metin').value = ''; $('#temizle').hidden = true; $('#metin').blur();
  if (eklenen) await planla();
  if (yok.length) { bildir(`Bulunamadı: ${yok.join(' / ')}${navigator.onLine ? '' : '. İnternet yok, yalnız indirilen sokaklarda arandı.'}`); $('#metin').value = yok[0]; $('#temizle').hidden = false; }
  if (secimKuyrugu.length) { soyle('Birden fazla sonuç var. Doğru olanı seç.', sesli); secimGoster(); }
  else if (sesli || gidiyor) {
    if (yok.length) soyle((eklenen ? 'Bir adres bulunamadı. ' : '') + yok[0] + ' bulunamadı.', true);
    else if (eklenen) sirayiSoyle(eklenen);
  }
}
function sirayiSoyle(n) {
  if (!plan) return soyle(n > 1 ? n + ' adres eklendi.' : 'Adres eklendi.', true);
  const s = plan.sira.map(id => duraklar.find(d => d.id === id)).filter(Boolean);
  soyle(`${n > 1 ? n + ' adres' : 'Adres'} eklendi. ` + (s.length > 1 ? `Önce ${s[0].ad}, sonra ${s[1].ad}.` : `${s[0].ad}, ${mSoyle(plan.ayak[0].uzunluk)}.`), true);
}
function secimGoster() {
  const k = secimKuyrugu[0], s = $('#sonuclar'); if (!k) { s.hidden = true; return; }
  if (gidiyor) $('#tabela').hidden = true;
  sonucCiz(k.l, `“${k.m}” hangisi?`, async x => { secimKuyrugu.shift(); durakEkle(x); await planla(); if (secimKuyrugu.length) secimGoster(); else { s.hidden = true; sirayiSoyle(1); } });
}
function sonucCiz(l, baslik, sec) {
  const s = $('#sonuclar'); s.replaceChildren(...(baslik ? [el('p', { textContent: baslik })] : []), ...l.map(x => el('button', { type: 'button', onclick: () => sec(x) }, el('b', { textContent: x.ad }), el('i', { textContent: x.uzak ? mYaz(x.uzak) : '' }), el('small', { textContent: x.alt || '' }))));
  s.hidden = !l.length;
}

/* yazarken, indirilen sokaklardan anında öneri */
let yazZ = 0, yazNo = 0, dikteZ = 0;
$('#metin').addEventListener('input', () => {
  const v = $('#metin').value; $('#temizle').hidden = !v; clearTimeout(yazZ); clearTimeout(dikteZ); const no = ++yazNo;
  // klavyenin mikrofonuyla "adres ekle ..." denince, susunca kendiliğinden ekle
  if (EKLE_VAR.test(v)) { $('#sonuclar').hidden = true; dikteZ = setTimeout(() => { if ($('#metin').value === v) komut(v, true); }, 2200); return; }
  if (sade(v).length < 2) { $('#sonuclar').hidden = true; return; }
  yazZ = setTimeout(async () => {
    const r = await motor('ara', { metin: v, merkez: konum || ayar.dukkan || oku('sonYer', null), adet: 6 }).catch(() => null);
    if (r && no === yazNo) sonucCiz(r.l.map(x => ({ ...x, q: r.q })), '', async x => { yazNo++; $('#metin').value = ''; $('#temizle').hidden = true; $('#metin').blur(); $('#sonuclar').hidden = true; durakEkle(x); await planla(); });
  }, 160);
});
$('#aramaKutu').addEventListener('submit', e => { e.preventDefault(); yazNo++; clearTimeout(yazZ); clearTimeout(dikteZ); $('#sonuclar').hidden = true; komut($('#metin').value, false); });
$('#temizle').onclick = () => { $('#metin').value = ''; $('#temizle').hidden = true; $('#sonuclar').hidden = true; secimKuyrugu = []; $('#metin').focus(); };

/* ---------- mikrofon ---------- */
const Tanima = window.SpeechRecognition || window.webkitSpeechRecognition; let tanima = null, dinleZ = 0;
function klavyeyleSoyle(m) {
  $('#aramaKutu').hidden = false; $('#tabela').hidden = true; $('#metin').value = 'Adres ekle '; $('#temizle').hidden = false; $('#metin').focus();
  bildir(m || 'Klavyedeki mikrofon tuşuna bas ve adresi söyle.', oku('sesBozuk', false) ? 'Mikrofonu dene' : '', () => { yaz('sesBozuk', false); dinle(); });
}
function dinle() {
  if (!Tanima || oku('sesBozuk', false)) return klavyeyleSoyle();
  if ('speechSynthesis' in window) speechSynthesis.cancel(); if (tanima) try { tanima.abort(); } catch {}
  const t = tanima = new Tanima(); let son = '', duydu = false, bitti = false;
  t.lang = 'tr-TR'; t.interimResults = true; t.continuous = false; t.maxAlternatives = 1;
  $('#duyulan').textContent = 'Dinliyorum…'; $('#dinle').hidden = false;
  const kapat = () => { bitti = true; clearTimeout(dinleZ); $('#dinle').hidden = true; };
  // iPhone'da ana ekrana eklenen sitelerde mikrofon bazen hiç cevap vermez: klavyeye geç
  const bozuk = () => { if (bitti) return; kapat(); try { t.abort(); } catch {} yaz('sesBozuk', true); klavyeyleSoyle('Telefon burada mikrofonu açmadı. Arama kutusuna dokun, klavyedeki mikrofona basıp söyle.'); };
  dinleZ = setTimeout(() => { if (duydu) return; if (navigator.standalone) return bozuk(); kapat(); try { t.abort(); } catch {} bildir('Ses duyulmadı. Tekrar dene.', 'Klavyeyle söyle', () => klavyeyleSoyle()); }, 9000);
  t.onresult = e => { duydu = true; clearTimeout(dinleZ); son = Array.from(e.results, r => r[0].transcript).join(' ').trim(); $('#duyulan').textContent = son; dinleZ = setTimeout(() => { try { t.stop(); } catch {} setTimeout(() => t.onend && t.onend(), 600); }, 2500); };
  t.onerror = e => {
    if (bitti || e.error === 'aborted') return;
    if (e.error === 'not-allowed' && !matchMedia('(display-mode: standalone)').matches) { kapat(); return bildir('Mikrofon izni kapalı. Tarayıcı ayarlarından izin ver.'); }
    if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(e.error)) return bozuk();
    kapat(); if (e.error === 'network') return klavyeyleSoyle('Ses tanıma internet istiyor. Klavyedeki mikrofonu dene ya da yaz.'); bildir('Ses duyulmadı. Tekrar dene.');
  };
  t.onend = () => { if (bitti) return; if (son) { kapat(); komut(son, true); } else if (!duydu) { kapat(); bildir('Ses duyulmadı. Tekrar dene.', 'Klavyeyle söyle', () => klavyeyleSoyle()); } };
  $('#dinleKapat').onclick = () => { kapat(); try { t.abort(); } catch {} };
  try { t.start(); } catch { bozuk(); }
}
$('#mik').onclick = dinle;

/* ---------- ayarlar ---------- */
const MOD = { kisa: 'Kaç metre olduğuna bakar. Hangi sokaktan kısaysa oradan götürür.', ara: 'Cadde ve bulvarlardan kaçar, yol biraz uzasa da ara sokakları seçer.', hizli: 'Yol biraz uzasa da daha hızlı gidilen caddeleri seçer.' };
function ayarCiz() {
  for (const g of document.querySelectorAll('.secim')) for (const b of g.children) b.setAttribute('aria-pressed', ayar[g.dataset.ayar] === b.dataset.d);
  for (const i of document.querySelectorAll('input[data-ayar]')) i.checked = !!ayar[i.dataset.ayar];
  $('#modAciklama').textContent = MOD[ayar.mod]; $('#tomtom').value = ayar.tomtom;
  $('#dukkanBilgi').textContent = ayar.dukkan ? 'Dükkan kayıtlı. Paketler bitince “Dükkana dön” çıkar.' : 'Kaydedersen paketler bitince tek dokunuşla dönersin.';
  const n = Object.keys(kayitli).length; $('#kayitBilgi').textContent = n ? n + ' bina numarasının yeri kayıtlı.' : 'Kapıda “Teslim ettim” dediğinde, iğneyi düzelttiğinde ya da haritaya uzun basıp numara girdiğinde burada saklanır.'; $('#kayitSil').hidden = !n;
}
function ayarDegis(k, v) { ayar[k] = v; yaz('ayar', ayar); ayarCiz(); if (k === 'tema') temaUygula(); if (['mod', 'otoyolsuz', 'sira'].includes(k) && duraklar.length) planla(); }
for (const g of document.querySelectorAll('.secim')) g.onclick = e => { const b = e.target.closest('button'); if (b) ayarDegis(g.dataset.ayar, b.dataset.d); };
for (const i of document.querySelectorAll('input[data-ayar]')) i.onchange = () => ayarDegis(i.dataset.ayar, i.checked);
$('#tomtom').onchange = e => ayarDegis('tomtom', e.target.value.trim());
$('#ayarAc').onclick = () => { ayarCiz(); paketCiz(); $('#ayarlar').showModal(); };
$('#ayarKapat').onclick = () => $('#ayarlar').close();
$('#ayarlar').onclick = e => { if (e.target === e.currentTarget) e.currentTarget.close(); };
$('#dukkanKur').onclick = () => { if (!konum) { $('#dukkanBilgi').textContent = 'Konum henüz bulunamadı.'; return; } ayarDegis('dukkan', { lat: konum.lat, lon: konum.lon }); panelCiz(); };
$('#kayitSil').onclick = () => { for (const k in kayitli) delete kayitli[k]; yaz('kayitli', kayitli); ayarCiz(); };
$('#ortala').onclick = () => { takipAyarla(true); if (!konum) { gpsBaslat(); durumYaz('GPS aranıyor…'); } else { if (!gidiyor && harita) harita.easeTo({ center: [konum.lon, konum.lat], zoom: 16.5, bearing: 0, pitch: 0 }); benCiz(); } };
$('#hepsi').onclick = hepsiniGoster;

/* ---------- açılış ---------- */
haritaKur(); panelCiz(); gpsBaslat(); kapiBildir(Object.values(kayitli));
if (oku('surum', 0) !== 2) { yaz('surum', 2); yaz('sesBozuk', false); }
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// başka program adres gönderebilir: .../?adres=Lale Sokak 12&adres=Gül Sokak 5
const gelen = new URLSearchParams(location.search).getAll('adres').filter(Boolean);
if (gelen.length) { history.replaceState(null, '', location.pathname); const z = setInterval(() => { if (konum || ayar.dukkan) { clearInterval(z); adresleriEkle(gelen, false); } }, 400); }
