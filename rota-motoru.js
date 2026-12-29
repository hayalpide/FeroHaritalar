/* FeroHaritalar - rota motoru
   Telefonun içinde, arka planda çalışır (Web Worker).
   1) OpenStreetMap'ten çevredeki bütün sokakları indirir ve telefonda saklar.
   2) Sokakları bir ağa çevirir (tek yönler, dönüş yasakları, kapılar dahil).
   3) A* algoritması ile en kısa yolu ara sokaklardan bulur.
   4) Durakları en yakından uzağa sıralar.
   5) İndirilen sokaklar içinde adres arar. */
'use strict';

const KARE = 0.04;                 // bir harita karesinin kenarı (derece, yaklaşık 4,4 x 3,4 km)
const EN_FAZLA_KARE = 24;           // bu kadar kareye kadar bütün sokaklar hesaba katılır
const EN_FAZLA_TAM = 36;            // uzun yolda: yol boyunca bütün sokaklar, uzağında yalnız ana yollar
const SUNUCULAR = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];

/* ---------- yardımcılar ---------- */
const RAD = Math.PI / 180;
function mesafe(aLat, aLon, bLat, bLon) {
  const x = (bLon - aLon) * RAD * Math.cos((aLat + bLat) / 2 * RAD);
  const y = (bLat - aLat) * RAD;
  return Math.sqrt(x * x + y * y) * 6371008;
}
function yon(aLat, aLon, bLat, bLon) {
  const x = (bLon - aLon) * Math.cos((aLat + bLat) / 2 * RAD);
  return (Math.atan2(x, bLat - aLat) / RAD + 360) % 360;
}
function aciFarki(a, b) { return ((b - a + 540) % 360) - 180; } // + sağ, - sol

function sade(s) {
  return String(s || '')
    .replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase()
    .replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/* ---------- yol türleri ---------- */
// hiz: şehir içinde motorla ortalama km/s, ara: "Ara sokak" modundaki uzunluk çarpanı
const YOL = {
  motorway: { hiz: 75, ara: 3 }, trunk: { hiz: 55, ara: 2 }, primary: { hiz: 36, ara: 1.6 },
  secondary: { hiz: 31, ara: 1.4 }, tertiary: { hiz: 27, ara: 1.15 }, unclassified: { hiz: 24, ara: 1 },
  residential: { hiz: 22, ara: 1 }, living_street: { hiz: 15, ara: 1 }, service: { hiz: 14, ara: 1.05 },
  road: { hiz: 18, ara: 1.1 }, track: { hiz: 11, ara: 1.5 }, pedestrian: { hiz: 10, ara: 1.1 }
};
const IZIN_VAR = new Set(['yes', 'designated', 'permissive', 'destination', 'delivery']);

function erisim(t) {
  return t.motorcycle || t.motor_vehicle || t.vehicle || t.access || '';
}

/* Overpass cevabını küçük, saklanabilir bir kareye çevirir */
function kareyiKucult(json) {
  const k = { yol: [], yasak: [], engel: [], kapi: [], alan: [] };
  for (const e of json.elements) {
    const t = e.tags || {};
    if (e.type === 'way' && t.highway && e.geometry && e.nodes) {
      const tur = t.highway.replace('_link', '');
      if (!YOL[tur]) continue;
      const er = erisim(t);
      if (tur === 'pedestrian' && !IZIN_VAR.has(t.motorcycle || t.motor_vehicle || t.vehicle || '')) continue;
      if (['no', 'agricultural', 'forestry', 'emergency', 'bus', 'psv', 'military'].includes(er)) continue;
      if (t.area === 'yes') continue;
      let ceza = 1;
      if (er === 'private') ceza = 8;                       // site içi: kestirme olarak kullanma
      else if (t.service === 'parking_aisle') ceza = 2.5;
      else if (t.service === 'driveway') ceza = 1.6;
      let ty = 0;
      const o = t['oneway:motorcycle'] || t.oneway;
      if (o === 'yes' || o === '1' || o === 'true') ty = 1;
      else if (o === '-1' || o === 'reverse') ty = -1;
      else if (!o && (t.junction === 'roundabout' || t.highway === 'motorway')) ty = 1;
      const g = new Int32Array(e.geometry.length * 2);
      for (let i = 0; i < e.geometry.length; i++) {
        g[2 * i] = Math.round(e.geometry[i].lat * 1e6);
        g[2 * i + 1] = Math.round(e.geometry[i].lon * 1e6);
      }
      k.yol.push({
        id: e.id, t: tur, b: t.highway !== tur ? 1 : 0, n: t.name || t.ref || '', ty, c: ceza,
        r: t.junction === 'roundabout' || t.junction === 'circular' ? 1 : 0, d: e.nodes, g
      });
    } else if (e.type === 'relation' && t.type === 'restriction') {
      const tur = t['restriction:motorcycle'] || t.restriction;
      if (!tur || /motorcycle/.test(t.except || '')) continue;
      const f = e.members.find(m => m.role === 'from' && m.type === 'way');
      const v = e.members.find(m => m.role === 'via' && m.type === 'node');
      const to = e.members.find(m => m.role === 'to' && m.type === 'way');
      if (f && v && to) k.yasak.push({ f: f.ref, v: v.ref, t: to.ref, tek: tur.startsWith('only') ? 1 : 0, u: tur === 'no_u_turn' ? 1 : 0 });
    } else if (e.type === 'relation' && t.boundary === 'administrative') {
      const parca = [];
      let s = 90, w = 180, n = -90, d = -180;
      for (const m of e.members || []) {
        if (m.type !== 'way' || !m.geometry || (m.role !== 'outer' && m.role !== 'inner')) continue;
        const a = [];
        for (const p of m.geometry) {
          if (!p) continue;
          a.push(Math.round(p.lat * 1e5), Math.round(p.lon * 1e5));
          if (p.lat < s) s = p.lat; if (p.lat > n) n = p.lat;
          if (p.lon < w) w = p.lon; if (p.lon > d) d = p.lon;
        }
        parca.push(Int32Array.from(a));
      }
      if (parca.length) k.alan.push({ id: e.id, sv: +t.admin_level, n: t.name || '', p: parca, k: [s, w, n, d] });
    } else if (t['addr:housenumber'] && t['addr:street']) {
      const la = e.lat ?? e.center?.lat, lo = e.lon ?? e.center?.lon;
      if (la != null) k.kapi.push([sokakAnahtari(t['addr:street']), t['addr:housenumber'], la, lo]);
    } else if (e.type === 'node' && t.barrier) {
      const er = erisim(t);
      let c = 0;                                            // geçişin metre cinsinden cezası
      if (IZIN_VAR.has(er)) c = 0;
      else if (er === 'no') c = -1;
      else if (er === 'private') c = 400;
      else if (['bollard', 'block', 'jersey_barrier', 'debris', 'chain', 'log', 'planter', 'cycle_barrier', 'turnstile', 'full-height_turnstile', 'stile', 'kissing_gate'].includes(t.barrier)) c = -1;
      else if (['gate', 'lift_gate', 'swing_gate', 'sliding_gate'].includes(t.barrier)) c = 40;
      if (c) k.engel.push([e.id, c]);
    }
  }
  return k;
}

/* ---------- adres çözümleme ---------- */
const TUR = {};
for (const [t, l] of Object.entries({
  mahalle: ['mah', 'mahalle', 'mahallesi', 'mh', 'mahallesinde', 'mhl'],
  sokak: ['sok', 'sokak', 'sokagi', 'sk', 'sokaginda', 'sokagina', 'cikmazi', 'cikmaz', 'aralik', 'araligi'],
  cadde: ['cad', 'cadde', 'caddesi', 'cd', 'caddesinde', 'caddesine'],
  bulvar: ['bul', 'bulv', 'bulvar', 'bulvari', 'blv', 'bulvarinda']
})) for (const x of l) TUR[x] = t;
const SIRA = {
  birinci: 1, ikinci: 2, ucuncu: 3, dorduncu: 4, besinci: 5, altinci: 6, yedinci: 7, sekizinci: 8, dokuzuncu: 9, onuncu: 10,
  onbirinci: 11, onikinci: 12
};

/* "Lale Sokağı", "LALE SK." -> "lale sokak" */
function sokakAnahtari(ad) {
  return sade(ad).split(' ').map(x => {
    const t = TUR[x];
    if (!t || t === 'mahalle') return SIRA[x] ? String(SIRA[x]) : x;
    return (x.startsWith('cikmaz')) ? 'cikmaz' : t;
  }).join(' ');
}

function adresCoz(metin) {
  let s = ' ' + sade(metin) + ' ';
  s = s.replace(/ (ic kapi|daire|d|kat|k)( no)? -?\d+[a-z]?(?= )/g, '').replace(/ (zemin|giris) kat(?= )/g, '');
  s = s.replace(/ (\d+) (kat|daire)(?= )/g, '');
  s = s.replace(/ (dis kapi( no)?|kapi no) /g, ' no ');
  let no = '';
  let m = s.match(/ (?:no|numara|numarasi|num|nu)\s*(\d+)\s*(?:\/\s*)?([a-z](?= ))?/);
  if (m) { no = m[1] + (m[2] ? '/' + m[2].toUpperCase() : ''); s = s.replace(m[0], ' '); }
  else if ((m = s.match(/ (\d+)(?:\/([a-z]))? (?:no|numara|numarasi|num) /))) { no = m[1] + (m[2] ? '/' + m[2].toUpperCase() : ''); s = s.replace(m[0], ' '); }
  let k = s.trim().split(/\s+/).filter(Boolean).map(x => SIRA[x] ? String(SIRA[x]) : x);
  const tur = i => TUR[k[i]] || '';
  let iM = -1, iS = -1;
  for (let i = 0; i < k.length; i++) {
    if (i === 0) continue;                                  // tür kelimesinden önce ad olmalı
    if (tur(i) === 'mahalle' && iM < 0) iM = i;
    else if (tur(i) && tur(i) !== 'mahalle' && iS < 0) iS = i;
  }
  let mah = '', sokak = '', stur = '', kalan = [];
  if (iS > 0) {
    const bas = iM >= 0 && iM < iS ? iM + 1 : 0;
    sokak = k.slice(bas, iS).join(' ');
    stur = tur(iS);
    // "Lale Sokak 12" -> 12 kapı numarasıdır
    let son = iS + 1;
    if (!no && k[son] && /^\d+(\/[a-z0-9])?$/.test(k[son])) { no = k[son].toUpperCase(); son++; }
    if (iM > iS) { mah = k.slice(son, iM).join(' '); kalan = k.slice(iM + 1); }
    else { if (iM >= 0) mah = k.slice(0, iM).join(' '); kalan = k.slice(son); }
  } else {
    if (iM >= 0) { mah = k.slice(0, iM).join(' '); k = k.slice(iM + 1); }
    if (!no && k.length > 1 && /^\d+(\/[a-z0-9])?$/.test(k[k.length - 1])) no = k.pop().toUpperCase();
    sokak = k.join(' ');
  }
  return { mah, sokak, tur: stur, no, kalan: kalan.join(' ') };
}

function lev(a, b) {
  if (a === b) return 0;
  const n = b.length; let p = new Array(n + 1);
  for (let j = 0; j <= n; j++) p[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let o = p[0]; p[0] = i;
    for (let j = 1; j <= n; j++) {
      const t = p[j];
      p[j] = Math.min(p[j] + 1, p[j - 1] + 1, o + (a[i - 1] === b[j - 1] ? 0 : 1));
      o = t;
    }
  }
  return p[n];
}
function benzer(a, b) {
  a = a.replace(/ /g, ''); b = b.replace(/ /g, '');
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return 0;         // numaralı sokaklarda yanılma payı yok
  if (Math.abs(a.length - b.length) > Math.max(a.length, b.length) * 0.4 && !b.startsWith(a)) return 0;
  const s = 1 - lev(a, b) / Math.max(a.length, b.length);
  if (b.startsWith(a) && a.length >= 3) return Math.max(s, 0.8 + 0.15 * a.length / b.length);
  return s;
}

/* ---------- öncelik kuyruğu ---------- */
class Yigin {
  constructor() { this.k = []; this.v = []; }
  get boy() { return this.k.length; }
  koy(k, v) {
    const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  al() {
    const K = this.k, V = this.v; const rk = K[0], rv = V[0]; const k = K.pop(), v = V.pop(); const n = K.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; }
      K[i] = k; V[i] = v;
    }
    this.sonK = rk; return rv;
  }
}

/* ---------- sokak ağı ---------- */
const HUCRE = 0.002;
const hucreNo = (la, lo) => Math.floor(la / HUCRE) * 200000 + Math.floor(lo / HUCRE);

class Ag {
  constructor(kareler) {
    const yollar = new Map(), engel = new Map(), yasaklar = [], yasakVar = new Set();
    for (const k of kareler) {
      for (const y of k.yol) if (!yollar.has(y.id)) yollar.set(y.id, y);
      for (const [id, c] of k.engel) engel.set(id, c);
      for (const y of k.yasak) { const im = y.f + '_' + y.v + '_' + y.t + y.tek; if (!yasakVar.has(im)) { yasakVar.add(im); yasaklar.push(y); } }
    }
    this.yollar = [...yollar.values()];

    // kavşakları bul
    const say = new Map();
    for (const y of this.yollar) {
      const d = y.d;
      for (let i = 0; i < d.length; i++) say.set(d[i], (say.get(d[i]) || 0) + (i === 0 || i === d.length - 1 || engel.has(d[i]) ? 2 : 1));
    }
    const no = new Map(); this.lat = []; this.lon = []; this.gecis = [];
    const dugum = (id, la, lo) => {
      let n = no.get(id);
      if (n === undefined) { n = this.lat.length; no.set(id, n); this.lat.push(la); this.lon.push(lo); this.gecis.push(engel.get(id) || 0); }
      return n;
    };
    // kenarlar: iki kavşak arasındaki sokak parçası. Yay = kenar*2 (ileri) ve kenar*2+1 (geri)
    this.kA = []; this.kB = []; this.kU = []; this.kY = []; this.k0 = []; this.k1 = [];
    this.yollar.forEach((y, yi) => {
      let bas = 0;
      for (let i = 1; i < y.d.length; i++) {
        if (say.get(y.d[i]) < 2) continue;
        let u = 0;
        for (let j = bas; j < i; j++) u += mesafe(y.g[2 * j] / 1e6, y.g[2 * j + 1] / 1e6, y.g[2 * j + 2] / 1e6, y.g[2 * j + 3] / 1e6);
        this.kA.push(dugum(y.d[bas], y.g[2 * bas] / 1e6, y.g[2 * bas + 1] / 1e6));
        this.kB.push(dugum(y.d[i], y.g[2 * i] / 1e6, y.g[2 * i + 1] / 1e6));
        this.kU.push(u); this.kY.push(yi); this.k0.push(bas); this.k1.push(i);
        bas = i;
      }
    });
    const E = this.kA.length, N = this.lat.length;
    this.E = E;
    // çıkış listesi
    const bas = new Int32Array(N + 1);
    const acik = new Uint8Array(2 * E);
    for (let e = 0; e < E; e++) {
      const ty = this.yollar[this.kY[e]].ty;
      if (ty >= 0) { acik[2 * e] = 1; bas[this.kA[e] + 1]++; }
      if (ty <= 0) { acik[2 * e + 1] = 1; bas[this.kB[e] + 1]++; }
    }
    for (let i = 0; i < N; i++) bas[i + 1] += bas[i];
    const imlec = bas.slice(), cik = new Int32Array(bas[N]);
    for (let e = 0; e < E; e++) {
      if (acik[2 * e]) cik[imlec[this.kA[e]]++] = 2 * e;
      if (acik[2 * e + 1]) cik[imlec[this.kB[e]]++] = 2 * e + 1;
    }
    this.cikBas = bas; this.cik = cik; this.acik = acik;
    // kavşağa bağlı sokak sayısı (tek yönler dahil) ve ağın parçaları
    this.derece = new Uint8Array(N);
    const ata = Int32Array.from({ length: N }, (_, i) => i);
    const kok = x => { while (ata[x] !== x) { ata[x] = ata[ata[x]]; x = ata[x]; } return x; };
    for (let e = 0; e < E; e++) {
      this.derece[this.kA[e]]++; this.derece[this.kB[e]]++;
      if (this.gecis[this.kA[e]] >= 0 && this.gecis[this.kB[e]] >= 0) ata[kok(this.kA[e])] = kok(this.kB[e]);
    }
    const boy = new Int32Array(N); let enb = 0;
    for (let e = 0; e < E; e++) { const r = kok(this.kA[e]); if (++boy[r] > enb) enb = boy[r]; }
    this.uygun = new Uint8Array(E);
    for (let e = 0; e < E; e++) this.uygun[e] = boy[kok(this.kA[e])] >= Math.min(40, enb * 0.5) ? 1 : 0;
    // dönüş açıları
    this.yCik = new Float32Array(2 * E); this.yVar = new Float32Array(2 * E);
    for (let e = 0; e < E; e++) {
      const p = this.ucYon(e, false), q = this.ucYon(e, true);
      this.yCik[2 * e] = p; this.yVar[2 * e + 1] = (p + 180) % 360;
      this.yCik[2 * e + 1] = q; this.yVar[2 * e] = (q + 180) % 360;
    }
    // dönüş yasakları
    const yolNo = new Map(this.yollar.map((y, i) => [y.id, i]));
    this.yasak = new Map();
    for (const r of yasaklar) {
      const v = no.get(r.v), f = yolNo.get(r.f), t = yolNo.get(r.t);
      if (v === undefined || f === undefined || t === undefined) continue;
      if (!this.yasak.has(v)) this.yasak.set(v, []);
      this.yasak.get(v).push([f, t, r.tek, r.u]);
    }
    // yakın sokak bulma ızgarası
    this.izgara = new Map();
    for (let e = 0; e < E; e++) {
      const y = this.yollar[this.kY[e]]; let son = null;
      const ekle = (la, lo) => {
        const h = hucreNo(la, lo); if (h === son) return; son = h;
        let l = this.izgara.get(h); if (!l) this.izgara.set(h, l = []);
        if (l[l.length - 1] !== e) l.push(e);
      };
      for (let j = this.k0[e]; j < this.k1[e]; j++) {
        const a = y.g[2 * j] / 1e6, b = y.g[2 * j + 1] / 1e6, c = y.g[2 * j + 2] / 1e6, d = y.g[2 * j + 3] / 1e6;
        const p = Math.ceil(Math.max(Math.abs(c - a), Math.abs(d - b)) / (HUCRE / 3)) || 1;
        for (let i = 0; i <= p; i++) ekle(a + (c - a) * i / p, b + (d - b) * i / p);
      }
    }
    this.g = new Float64Array(2 * E); this.onceki = new Int32Array(2 * E); this.damga = new Int32Array(2 * E); this.kapali = new Int32Array(2 * E); this.tur = 0;
  }

  /* kenarın ucundan ~12 m içeri bakan yön */
  ucYon(e, ters) {
    const g = this.yollar[this.kY[e]].g; const a = ters ? this.k1[e] : this.k0[e], b = ters ? this.k0[e] : this.k1[e], s = ters ? -1 : 1;
    const la = g[2 * a] / 1e6, lo = g[2 * a + 1] / 1e6;
    let i = a, x = la, z = lo;
    do { i += s; x = g[2 * i] / 1e6; z = g[2 * i + 1] / 1e6; } while (i !== b && mesafe(la, lo, x, z) < 12);
    return yon(la, lo, x, z);
  }
  varis(y) { return y & 1 ? this.kA[y >> 1] : this.kB[y >> 1]; }

  /* noktaya en yakın sokak parçaları */
  yakin(la, lo, { sokak = '', adet = 4 } = {}) {
    const gorulen = new Set(), l = [];
    const ci = Math.floor(la / HUCRE), cj = Math.floor(lo / HUCRE), kx = Math.cos(la * RAD);
    let durak = 12;
    for (let r = 0; r <= durak; r++) {
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        for (const e of this.izgara.get((ci + i) * 200000 + cj + j) || []) {
          if (gorulen.has(e) || !this.uygun[e]) continue; gorulen.add(e);
          const y = this.yollar[this.kY[e]]; let en = null, u = 0;
          for (let s = this.k0[e]; s < this.k1[e]; s++) {
            const a = y.g[2 * s] / 1e6, b = y.g[2 * s + 1] / 1e6, c = y.g[2 * s + 2] / 1e6, d = y.g[2 * s + 3] / 1e6;
            const vx = (d - b) * kx, vy = c - a, wx = (lo - b) * kx, wy = la - a, L = vx * vx + vy * vy;
            const t = L ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / L)) : 0;
            const pa = a + (c - a) * t, pb = b + (d - b) * t, m = mesafe(la, lo, pa, pb), us = mesafe(a, b, c, d);
            if (!en || m < en.m) en = { e, s, la: pa, lo: pb, m, of: u + us * t };
            u += us;
          }
          if (en) l.push(en);
        }
      }
      if (l.length >= adet && durak > r + 1) durak = r + 1;  // bir halka daha bak, sonra dur
    }
    l.sort((a, b) => a.m - b.m);
    if (sokak && l.length) {
      const i = l.findIndex(x => x.m < l[0].m + 80 && this.yollar[this.kY[x.e]].n.split(';').some(n => sokakAnahtari(n) === sokak));
      if (i > 0) l.unshift(l.splice(i, 1)[0]);
    }
    return l.slice(0, adet);
  }

  /* 1 metrenin bedeli */
  bedelleri(o) {
    return this.yollar.map(y => {
      const t = YOL[y.t]; let c = y.c;
      if (o.mod === 'ara') c *= t.ara;
      else if (o.mod === 'hizli') c *= 30 / t.hiz;           // 30 km/s = 1
      if (o.otoyolsuz !== false) { if (y.t === 'motorway') c *= 12; else if (y.t === 'trunk') c *= 4; }
      return c;
    });
  }
  donus(a, b, v) {                                           // -1: yasak
    const gc = this.gecis[v]; if (gc < 0) return -1;
    const u = (a >> 1) === (b >> 1);
    if (this.yasak.size) {
      const l = this.yasak.get(v);
      if (l) {
        const f = this.kY[a >> 1], t = this.kY[b >> 1];
        for (const r of l) {
          if (r[0] !== f) continue;
          if (r[2]) { if (r[1] !== t) return -1; }
          else if (r[3] ? u : (r[1] === t && !u)) return -1;
        }
      }
    }
    if (u) return gc + (this.derece[v] === 1 ? 10 : 90);     // çıkmazda dönmek serbest
    const d = Math.abs(aciFarki(this.yVar[a], this.yCik[b]));
    return gc + (d < 30 ? 0 : d < 120 ? 7 : 12);             // eşit yollarda az dönüşlü olanı seç
  }

  /* bir noktadan bir ya da daha çok noktaya A* / Dijkstra. hedefler: yakin() sonuçları */
  tara(kay, hedefler, bedel, yonum) {
    const son = hedefler.map(() => ({ g: Infinity, yay: -1, on: -1 }));
    const hy = new Map();
    hedefler.forEach((h, i) => {
      for (const t of [0, 1]) {
        const y = 2 * h.e + t; if (!this.acik[y]) continue;
        const of = t ? this.kU[h.e] - h.of : h.of;
        if (!hy.has(y)) hy.set(y, []);
        hy.get(y).push([i, of]);
      }
    });
    const tek = hedefler.length === 1 ? hedefler[0] : null;
    const enAz = Math.min(1, this.enAzBedel);
    const kalan = v => tek ? mesafe(this.lat[v], this.lon[v], tek.la, tek.lo) * enAz * 0.999 : 0;
    const G = this.g, O = this.onceki, D = this.damga, K = this.kapali, T = ++this.tur, q = new Yigin();
    for (const t of [0, 1]) {
      const y = 2 * kay.e + t; if (!this.acik[y]) continue;
      const of = t ? this.kU[kay.e] - kay.of : kay.of, c = bedel[this.kY[kay.e]];
      let g0 = 0;
      if (yonum != null) {
        const ge = this.yollar[this.kY[kay.e]].g, s = kay.s;
        let b = yon(ge[2 * s] / 1e6, ge[2 * s + 1] / 1e6, ge[2 * s + 2] / 1e6, ge[2 * s + 3] / 1e6); if (t) b = (b + 180) % 360;
        if (Math.abs(aciFarki(b, yonum)) > 120) g0 = 60;     // gidiş yönünün tersine başlamak pahalı
      }
      for (const [i, ho] of hy.get(y) || []) if (ho >= of - 0.01) {
        const g = g0 + (ho - of) * c; if (g < son[i].g) son[i] = { g, yay: y, on: -2 };
      }
      const g = g0 + (this.kU[kay.e] - of) * c;
      G[y] = g; D[y] = T; O[y] = -1; q.koy(g + kalan(this.varis(y)), y);
    }
    let bulunacak = Infinity;
    while (q.boy) {
      const y = q.al();
      if (K[y] === T) continue;
      bulunacak = 0; for (const s of son) if (s.g > bulunacak) bulunacak = s.g;
      if (q.sonK >= bulunacak) break;
      K[y] = T;
      const v = this.varis(y), g = G[y];
      for (let i = this.cikBas[v]; i < this.cikBas[v + 1]; i++) {
        const z = this.cik[i], d = this.donus(y, z, v); if (d < 0) continue;
        const c = bedel[this.kY[z >> 1]];
        const hl = hy.get(z);
        if (hl) for (const [j, of] of hl) { const t = g + d + of * c; if (t < son[j].g) son[j] = { g: t, yay: z, on: y }; }
        const t = g + d + this.kU[z >> 1] * c;
        if (D[z] !== T || t < G[z]) { G[z] = t; D[z] = T; O[z] = y; q.koy(t + kalan(this.varis(z)), z); }
      }
    }
    return son;
  }

  /* iki nokta arası tam rota */
  rota(a, b, o = {}) {
    const bedel = this.bedelleri(o); this.enAzBedel = Math.min(...new Set(bedel));
    const ka = this.yakin(a.lat, a.lon, { adet: 3 }), kb = this.yakin(b.lat, b.lon, { sokak: b.sokak || '', adet: 4 });
    for (const s of ka) for (const h of kb) {
      const r = this.tara(s, [h], bedel, a.yon)[0];
      if (r.g < Infinity) return this.ciz(s, h, r);
    }
    return null;
  }

  ciz(s, h, r) {
    const yaylar = [r.yay];
    if (r.on !== -2) for (let y = r.on; y !== -1; y = this.onceki[y]) yaylar.unshift(y);
    const n = [], adim = []; let sure = 0, uz = 0;
    const koy = (la, lo) => { const x = n[n.length - 1]; if (!x || Math.abs(x[1] - la) > 1e-7 || Math.abs(x[0] - lo) > 1e-7) n.push([lo, la]); };
    const adi = y => this.yollar[this.kY[y >> 1]].n.split(';')[0];
    const dy = y => this.yollar[this.kY[y >> 1]].r;
    koy(s.la, s.lo);
    adim.push({ i: 0, tip: 'basla', ad: adi(yaylar[0]) });
    let cikis = 0;
    yaylar.forEach((y, i) => {
      const e = y >> 1, yo = this.yollar[this.kY[e]], ilk = i === 0, sonu = i === yaylar.length - 1;
      if (i > 0) {
        const p = yaylar[i - 1], v = this.varis(p), d = aciFarki(this.yVar[p], this.yCik[y]), m = Math.abs(d);
        const ind = n.length - 1, ad = adi(y);
        if (dy(y) && !dy(p)) { adim.push({ i: ind, tip: 'gobek', ad: '', cikis: 1 }); cikis = 1; }
        else if (dy(p)) {
          const sa = adim[adim.length - 1];
          if (!dy(y)) { if (sa.tip === 'gobek') { sa.cikis = cikis; sa.ad = ad; } }
          else { for (let k = this.cikBas[v]; k < this.cikBas[v + 1]; k++) if (!dy(this.cik[k])) { cikis++; break; } }
        } else if ((p >> 1) === e) adim.push({ i: ind, tip: 'u', ad });
        else if (this.derece[v] > 2) {
          const ayni = ad && ad === adi(p);
          if (m >= 160) adim.push({ i: ind, tip: 'u', ad });
          else if (m >= 45 || (m >= 28 && !ayni)) adim.push({ i: ind, tip: (m < 45 ? 'hafif-' : m > 125 ? 'keskin-' : '') + (d > 0 ? 'sag' : 'sol'), ad });
        }
        if (m > 40) sure += 3;
      }
      const ters = y & 1, bas = ilk ? (ters ? this.kU[e] - s.of : s.of) : 0, bit = sonu ? (ters ? this.kU[e] - h.of : h.of) : this.kU[e];
      const u = Math.max(0, bit - bas); uz += u; sure += u / (YOL[yo.t].hiz / 3.6);
      const ks = ilk ? s.s : -1, hs = sonu ? h.s : -1;
      if (!ters) {
        for (let j = ilk ? ks + 1 : this.k0[e]; j <= (sonu ? hs : this.k1[e]); j++) koy(yo.g[2 * j] / 1e6, yo.g[2 * j + 1] / 1e6);
      } else {
        for (let j = ilk ? ks : this.k1[e]; j >= (sonu ? hs + 1 : this.k0[e]); j--) koy(yo.g[2 * j] / 1e6, yo.g[2 * j + 1] / 1e6);
      }
    });
    koy(h.la, h.lo);
    adim.push({ i: n.length - 1, tip: 'varis', ad: adi(yaylar[yaylar.length - 1]) });
    return { nokta: n, adim, uzunluk: uz, sure, bedel: r.g };
  }

  /* a'dan her durağa giden yolun bedeli */
  bedeller(a, l, o) {
    const bedel = this.bedelleri(o); this.enAzBedel = 0;
    const s = this.yakin(a.lat, a.lon, { adet: 1 })[0];
    const h = l.map(x => this.yakin(x.lat, x.lon, { sokak: x.sokak || '', adet: 1 })[0]);
    const kus = x => mesafe(a.lat, a.lon, x.lat, x.lon) * 1.6;
    if (!s || h.some(x => !x)) return l.map(kus);
    return this.tara(s, h, bedel, a.yon).map((r, i) => r.g < Infinity ? r.g : kus(l[i]));
  }
}

/* ---------- adres dizini ---------- */
/* nokta hangi mahalle / ilçe sınırının içinde? */
function bolge(la, lo, liste) {
  for (const a of liste) {
    if (la < a.k[0] || la > a.k[2] || lo < a.k[1] || lo > a.k[3]) continue;
    const x = lo * 1e5, y = la * 1e5; let ic = false;
    for (const p of a.p) for (let i = 0; i + 3 < p.length; i += 2) {
      const y1 = p[i], x1 = p[i + 1], y2 = p[i + 2], x2 = p[i + 3];
      if ((y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1) ic = !ic;
    }
    if (ic) return a;
  }
  return null;
}

/* bir kareden küçük adres listesi çıkarır: arama için bütün sokakları belleğe almaya gerek kalmaz */
function dizinCikar(k) {
  const mahalleler = k.alan.filter(a => a.sv === 8), ilceler = k.alan.filter(a => a.sv === 6);
  const m = [], mNo = new Map(), s = new Map();
  for (const y of k.yol) {
    if (!y.n || y.b) continue;
    const o = y.d.length >> 1, la = y.g[2 * o] / 1e6, lo = y.g[2 * o + 1] / 1e6;
    const mh = bolge(la, lo, mahalleler), ic = bolge(la, lo, ilceler), mk = (mh ? mh.n : '') + '|' + (ic ? ic.n : '');
    if (!mNo.has(mk)) { mNo.set(mk, m.length); m.push([mh ? mh.n : '', ic ? ic.n : '']); }
    const n = []; let pa, po;
    for (let i = 0; i < y.d.length; i++) {
      const a = y.g[2 * i] / 1e6, b = y.g[2 * i + 1] / 1e6;
      if (i === 0 || i === y.d.length - 1 || mesafe(pa, po, a, b) > 60) { n.push(a, b); pa = a; po = b; }
    }
    for (const ad0 of y.n.split(';')) {
      const ad = ad0.trim(); if (!ad) continue;
      const im = ad + '|' + mNo.get(mk); let x = s.get(im);
      if (!x) s.set(im, x = [ad, mNo.get(mk), []]);
      x[2].push(...n);
    }
  }
  return { m, s: [...s.values()], kapi: k.kapi };
}
/* bir karenin yalnız ana yolları: uzun yolculukta ağın geri kalanını bağlar */
const ANA = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
function anaCikar(k) {
  const yol = k.yol.filter(y => ANA.has(y.t)), id = new Set(yol.map(y => y.id)), d = new Set(yol.flatMap(y => y.d));
  return { yol, yasak: k.yasak.filter(y => id.has(y.f) && id.has(y.t)), engel: k.engel.filter(e => d.has(e[0])) };
}

class Dizin {
  constructor() { this.adlar = new Map(); this.kapi = new Map(); this.kapiVar = new Set(); this.mah = new Map(); this.ilce = new Set(); this.boy = 0; }
  ekle(r) {
    const ml = r.m.map(([n, ilce]) => {
      const im = n + '|' + ilce; let x = this.mah.get(im);
      if (!x) { this.mah.set(im, x = { n, ilce, mk: sade(n).replace(/ mahallesi$/, ''), ik: sade(ilce) }); if (x.ik) this.ilce.add(x.ik); }
      return x;
    });
    for (const [ad, mi, n] of r.s) {
      const mh = ml[mi], k = sokakAnahtari(ad); if (!k) continue;
      let a = this.adlar.get(k);
      if (!a) {
        const p = k.split(' '), t = p.length > 1 && ['sokak', 'cadde', 'bulvar', 'cikmaz'].includes(p[p.length - 1]) ? p.pop() : '';
        this.adlar.set(k, a = { k, oz: p.join(' '), tur: t, y: new Map() });
      }
      // mahalle sınırı yoksa aynı adlı uzak sokaklar birbirine karışmasın
      const im = mh.mk ? mh.mk + '|' + mh.ik : Math.round(n[0] / 0.012) + ',' + Math.round(n[1] / 0.015);
      const s = a.y.get(im); if (s) { if (s.n.length < 400) s.n = s.n.concat(n); s.lat = undefined; if (!s.mh.ik && mh.ik) s.mh = mh; } else { a.y.set(im, { ad, k, a, mh, n }); this.boy++; }
    }
    for (const x of r.kapi) {
      const im = x[0] + x[1] + x[2]; if (this.kapiVar.has(im)) continue; this.kapiVar.add(im);
      if (!this.kapi.has(x[0])) this.kapi.set(x[0], []);
      this.kapi.get(x[0]).push(x);
    }
  }
  yakinSokak(lat, lon) {
    let en = 90, y = null;
    for (const a of this.adlar.values()) for (const s of a.y.values()) {
      if (Math.abs(s.n[0] - lat) > .03 || Math.abs(s.n[1] - lon) > .04) continue;
      for (let i = 0; i + 3 < s.n.length; i += 2) {
        const p = s.n, L = mesafe(p[i], p[i + 1], p[i + 2], p[i + 3]); if (L > 400) continue;   // iki ayrı parçanın arası
        const kx = Math.cos(lat * RAD), vx = (p[i + 3] - p[i + 1]) * kx, vy = p[i + 2] - p[i], q = vx * vx + vy * vy;
        const t = q ? Math.max(0, Math.min(1, ((lon - p[i + 1]) * kx * vx + (lat - p[i]) * vy) / q)) : 0;
        const d = mesafe(lat, lon, p[i] + (p[i + 2] - p[i]) * t, p[i + 1] + (p[i + 3] - p[i + 1]) * t); if (d < en) { en = d; y = s; }
      }
    }
    return y && { ad: y.ad, alt: [y.mh.n, y.mh.ilce].filter(Boolean).join(', '), q: { sokak: y.a.oz, tur: y.a.tur, no: '', mah: y.mh.mk, kalan: '' } };
  }
  /* sokağın ortasına en yakın kendi noktası */
  orta(s) {
    if (s.lat !== undefined) return;
    const n = s.n; let la = 0, lo = 0; for (let i = 0; i < n.length; i += 2) { la += n[i]; lo += n[i + 1]; } la /= n.length / 2; lo /= n.length / 2;
    let en = Infinity; for (let i = 0; i < n.length; i += 2) { const d = mesafe(la, lo, n[i], n[i + 1]); if (d < en) { en = d; s.lat = n[i]; s.lon = n[i + 1]; } }
  }
  ara(metin, merkez, adet = 6) {
    const q = adresCoz(metin); if (q.sokak.replace(/ /g, '').length < 2 && !/^\d+$/.test(q.sokak)) return { q, l: [] };
    const ek = ' ' + q.kalan + ' ';
    let ilceQ = ''; for (const i of this.ilce) if (ek.includes(' ' + i + ' ')) ilceQ = i;
    // "Siyavuşpaşa Lale Sokak", "Lale Esenyurt": mahalle ya da ilçe, türü söylenmeden sokağa yapışmış
    const bicim = [{ s: q.sokak, mah: q.mah, ilce: ilceQ }];
    if (q.sokak.includes(' ')) {
      const ayir = (x, alan) => {
        if (!x) return;
        if (q.sokak.startsWith(x + ' ')) bicim.push({ s: q.sokak.slice(x.length + 1), mah: q.mah, ilce: ilceQ, [alan]: x });
        if (!q.tur && q.sokak.endsWith(' ' + x)) bicim.push({ s: q.sokak.slice(0, -x.length - 1), mah: q.mah, ilce: ilceQ, [alan]: x });
      };
      if (!q.mah) for (const x of new Set([...this.mah.values()].map(v => v.mk))) ayir(x, 'mah');
      if (!ilceQ) for (const x of this.ilce) ayir(x, 'ilce');
    }
    const l = [];
    for (const a of this.adlar.values()) {
      for (let b = 0; b < bicim.length; b++) {
        const f = bicim[b]; let p0 = benzer(f.s, a.oz); if (p0 < 0.7) continue;
        if (q.tur && a.tur && q.tur !== a.tur && !(q.tur === 'sokak' && a.tur === 'cikmaz')) p0 -= 0.15;
        for (const s of a.y.values()) {
          let p = p0; const mk = s.mh.mk, ik = s.mh.ik;
          if (b && (f.mah !== q.mah && f.mah !== mk || f.ilce !== ilceQ && f.ilce !== ik)) continue;
          if (f.mah && mk) p += benzer(f.mah, mk) > 0.78 ? 0.25 : -0.3;
          else if (mk && ek.includes(' ' + mk + ' ')) p += 0.2;
          if (f.ilce && ik) p += f.ilce === ik ? 0.2 : -0.3;
          if (p < 0.66) continue;
          this.orta(s);
          const m = merkez ? mesafe(merkez.lat, merkez.lon, s.lat, s.lon) : 0;
          p -= Math.min(0.15, m / 1000 * 0.012);
          if (p >= 0.66) l.push({ s, p, m });
        }
      }
    }
    l.sort((a, b) => b.p - a.p || a.m - b.m);
    const gor = new Set(), t = []; for (const x of l) { if (gor.has(x.s)) continue; gor.add(x.s); t.push(x); if (t.length === adet) break; }
    return { q, l: t.map(x => this.kapiBul(x, q.no)) };
  }
  kapiBul({ s, p, m }, no) {
    const r = { ad: s.ad + (no ? ' No ' + no : ''), alt: [s.mh.n, s.mh.ilce].filter(Boolean).join(', '), lat: s.lat, lon: s.lon, sokak: s.k, puan: p, uzak: m, kesin: no ? 'sokak' : 'sokakadi' };
    if (!no) return r;
    const n = parseInt(no, 10), tam = sade(no).replace(/[ /]/g, ''); let en = null;
    for (const k of this.kapi.get(s.k) || []) {
      let d = Infinity; for (let i = 0; i < s.n.length; i += 2) d = Math.min(d, mesafe(k[2], k[3], s.n[i], s.n[i + 1]));
      if (d > 120) continue;
      const kn = parseInt(k[1], 10); if (!Number.isFinite(kn)) continue;
      const f = sade(k[1]).replace(/[ /]/g, '') === tam ? 0 : kn === n ? 0.5 : Math.abs(kn - n) + ((kn - n) % 2 ? 1 : 0);
      if (!en || f < en.f) en = { f, k };
    }
    if (en && en.f <= 8) { r.lat = en.k[2]; r.lon = en.k[3]; r.kesin = en.f < 1 ? 'kapi' : 'yakin'; }
    return r;
  }
}

/* ---------- durak sırası ---------- */
function sirala(ag, bas, duraklar, o) {
  const n = duraklar.length; if (n < 2) return duraklar.map((_, i) => i);
  const ilk = o.ilk != null && duraklar[o.ilk] ? o.ilk : null;
  if (o.sira === 'toplam' && n <= 9) {
    // bütün sıraları dene, toplam yolu en kısa olanı seç
    const D = [bas, ...duraklar].map(a => ag.bedeller(a, duraklar, o));
    let en = Infinity, eniyi = null; const yol = [], gor = new Array(n).fill(false);
    (function git(son, top) {
      if (top >= en) return;
      if (yol.length === n) { en = top; eniyi = yol.slice(); return; }
      for (let i = 0; i < n; i++) {
        if (gor[i] || (yol.length === 0 && ilk != null && i !== ilk)) continue;
        gor[i] = true; yol.push(i); git(i + 1, top + D[son][i]); yol.pop(); gor[i] = false;
      }
    })(0, 0);
    if (eniyi) return eniyi;
  }
  // önce en yakın, sonra ona en yakın...
  const kalan = duraklar.map((_, i) => i), sira = []; let yer = bas;
  if (ilk != null) { sira.push(ilk); kalan.splice(ilk, 1); yer = duraklar[ilk]; }
  while (kalan.length) {
    const b = ag.bedeller(yer, kalan.map(i => duraklar[i]), o);
    let e = 0; for (let i = 1; i < b.length; i++) if (b[i] < b[e]) e = i;
    const s = kalan.splice(e, 1)[0]; sira.push(s); yer = duraklar[s];
  }
  return sira;
}

/* ---------- harita kareleri ---------- */
const kareAdi = (i, j) => i + '_' + j;
function kutuKareleri(s, w, n, e) {
  const l = [];
  for (let i = Math.floor(s / KARE); i <= Math.floor(n / KARE); i++) for (let j = Math.floor(w / KARE); j <= Math.floor(e / KARE); j++) l.push([i, j]);
  return l;
}
const kareUzakligi = (i, j, la, lo) => mesafe(la, lo, Math.max(i * KARE, Math.min((i + 1) * KARE, la)), Math.max(j * KARE, Math.min((j + 1) * KARE, lo)));
/* noktanın çevresindeki dairenin değdiği kareler, yakından uzağa */
function daireKareleri(lat, lon, km) {
  const dl = km / 111.2, dn = dl / Math.cos(lat * RAD), f = ([i, j]) => kareUzakligi(i, j, lat, lon);
  return kutuKareleri(lat - dl, lon - dn, lat + dl, lon + dn).filter(x => f(x) <= km * 1000).sort((a, b) => f(a) - f(b));
}
/* tam: bütün sokakları gereken kareler. ana: yalnız ana yolları işe yarayacak kareler */
function gerekenKareler(noktalar, pay = 0.007) {
  const kutu = p => { let s = 90, w = 180, n = -90, e = -180; for (const x of noktalar) { s = Math.min(s, x.lat); n = Math.max(n, x.lat); w = Math.min(w, x.lon); e = Math.max(e, x.lon); } return kutuKareleri(s - p, w - p, n + p, e + p); };
  const dis = kutu(0.05); let tam = kutu(pay);
  if (tam.length > EN_FAZLA_KARE) {
    // önce en yakın sırasıyla gidilecek hatlar
    const hat = [], kalan = noktalar.slice(1); let yer = noktalar[0];
    while (kalan.length) { let e = 0; kalan.forEach((x, i) => { if (mesafe(yer.lat, yer.lon, x.lat, x.lon) < mesafe(yer.lat, yer.lon, kalan[e].lat, kalan[e].lon)) e = i; }); const y = kalan.splice(e, 1)[0]; hat.push([yer, y]); yer = y; }
    for (const gen of [2200, 1200, 500, 60]) {
      const m = new Map();
      for (const [a, b] of hat) {
        const n = Math.max(1, Math.ceil(mesafe(a.lat, a.lon, b.lat, b.lon) / 700));
        for (let i = 0; i <= n; i++) for (const k of daireKareleri(a.lat + (b.lat - a.lat) * i / n, a.lon + (b.lon - a.lon) * i / n, gen / 1000)) m.set(kareAdi(...k), k);
      }
      tam = [...m.values()]; if (tam.length <= EN_FAZLA_TAM) break;
    }
  }
  const t = new Set(tam.map(k => kareAdi(...k)));
  return { tam, ana: dis.length <= 400 ? dis.filter(k => !t.has(kareAdi(...k))) : [] };
}
function sorgu(i, j) {
  const k = `(${(i * KARE).toFixed(4)},${(j * KARE).toFixed(4)},${((i + 1) * KARE).toFixed(4)},${((j + 1) * KARE).toFixed(4)})`;
  const orta = `${((i + .5) * KARE).toFixed(4)},${((j + .5) * KARE).toFixed(4)}`;
  return '[out:json][timeout:50];' +
    `way["highway"~"^((motorway|trunk|primary|secondary|tertiary)(_link)?|unclassified|residential|living_street|service|track|road|pedestrian)$"]${k};out body geom qt;` +
    `rel["type"="restriction"]${k};out body qt;` +
    `node["barrier"]${k};out body qt;` +
    `nwr["addr:housenumber"]["addr:street"]${k};out tags center qt;` +
    `is_in(${orta})->.a;(rel["boundary"="administrative"]["admin_level"~"^[68]$"]${k};rel(pivot.a)["boundary"="administrative"]["admin_level"~"^[68]$"];);out geom qt;`;
}

if (typeof module !== 'undefined') module.exports = { Ag, Dizin, dizinCikar, anaCikar, daireKareleri, KARE, adresCoz, sokakAnahtari, sade, kareyiKucult, sirala, mesafe, sorgu, gerekenKareler, YOL };

/* ---------- işçi (worker) kısmı ---------- */
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const kayit = new Map();       // telefonda duran kareler: ad -> indirilme zamanı
  const bellek = new Map();      // yalnız kayıt yeri yoksa (gizli sekme) karelerin kendisi
  const indirilen = new Map();   // süren indirmeler
  const dizin = new Dizin();
  let ag = null, agKare = new Set(), paketNo = 0;

  const DEPO = ['tam', 'ana', 'dizin'];
  const db = new Promise(ok => {
    try {
      const r = indexedDB.open('feroharitalar', 2);
      r.onupgradeneeded = () => { const d = r.result; for (const x of [...d.objectStoreNames]) d.deleteObjectStore(x); for (const x of DEPO) d.createObjectStore(x); };
      r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ok(null);
    } catch { ok(null); }
  });
  /* açılışta adres listesini belleğe al */
  const hazir = (async () => {
    const d = await db; if (!d) return;
    await new Promise(ok => {
      const r = d.transaction('dizin').objectStore('dizin').openCursor();
      r.onsuccess = () => { const c = r.result; if (!c) return ok(); kayit.set(c.key, c.value.z); dizin.ekle(c.value); c.continue(); };
      r.onerror = ok;
    });
  })();
  async function oku(depo, l) {
    const d = await db; if (!d) return l.map(k => bellek.get(k)).filter(Boolean);
    return new Promise((ok, no) => {
      const t = d.transaction(depo), s = t.objectStore(depo), c = [];
      for (const k of l) { const r = s.get(k); r.onsuccess = () => { if (r.result) c.push(r.result); }; }
      t.oncomplete = () => ok(c); t.onerror = t.onabort = () => no(new Error('okunamadı'));
    });
  }
  async function sakla(k, v) {
    const z = Date.now(), dz = { ...dizinCikar(v), z }, d = await db, tam = { yol: v.yol, yasak: v.yasak, engel: v.engel };
    if (!d) bellek.set(k, tam);
    else await new Promise((ok, no) => {
      let t; try { t = d.transaction(DEPO, 'readwrite'); t.objectStore('tam').put(tam, k); t.objectStore('ana').put(anaCikar(v), k); t.objectStore('dizin').put(dz, k); } catch (e) { return no(new Error('yer')); }
      t.oncomplete = ok; t.onerror = t.onabort = () => no(new Error('yer'));
    });
    kayit.set(k, z); dizin.ekle(dz); if (agKare.has(k)) ag = null;
  }

  const bekle = ms => new Promise(r => setTimeout(r, ms));
  let sunucu = 0, kuyruk = Promise.resolve();
  async function cek(i, j) {
    let hata;
    for (let d = 0; d < SUNUCULAR.length * 2; d++) {
      const u = SUNUCULAR[(sunucu + d) % SUNUCULAR.length], k = new AbortController(), z = setTimeout(() => k.abort(), 60000);
      try {
        const c = await fetch(u, { method: 'POST', body: new URLSearchParams({ data: sorgu(i, j) }), signal: k.signal });
        const y = await c.text();
        if (!c.ok || y.trimStart()[0] !== '{') throw new Error('sunucu ' + c.status);
        const json = JSON.parse(y);
        if (/error/i.test(json.remark || '')) throw new Error(json.remark);
        sunucu = (sunucu + d) % SUNUCULAR.length;
        return kareyiKucult(json);
      } catch (e) { hata = e; if (!navigator.onLine) break; if (d >= SUNUCULAR.length - 1) await bekle(5000); }
      finally { clearTimeout(z); }
    }
    throw hata || new Error('indirilemedi');
  }
  /* sunucuyu yormamak için kareler tek tek indirilir */
  function indir(i, j, eskiyse = 0) {
    const k = kareAdi(i, j);
    if (indirilen.has(k)) return indirilen.get(k);
    const p = (kuyruk = kuyruk.catch(() => {}).then(async () => { if (!(kayit.get(k) > eskiyse)) await sakla(k, await cek(i, j)); })).finally(() => indirilen.delete(k));
    indirilen.set(k, p); return p;
  }
  const eksikler = (l, eskiyse = 0) => l.filter(([i, j]) => !(kayit.get(kareAdi(i, j)) > eskiyse));
  async function hepsiniIndir(l) {
    let biten = 0, hata = 0;
    postMessage({ olay: 'indirme', biten, toplam: l.length });
    for (const [i, j] of l) {
      try { await indir(i, j); biten++; } catch { hata++; if (!navigator.onLine) { hata = l.length - biten; break; } }
      postMessage({ olay: 'indirme', biten, hata, toplam: l.length });
    }
    postMessage({ olay: 'indirmeBitti', biten, hata, toplam: l.length });
  }
  async function agiKur({ tam, ana }) {
    const t = tam.map(k => kareAdi(...k)).filter(k => kayit.has(k));
    if (ag && t.every(k => agKare.has(k))) return ag;         // eldeki ağ zaten yetiyor
    ag = null;
    const a = ana.map(k => kareAdi(...k)).filter(k => kayit.has(k));
    ag = new Ag([...await oku('tam', t), ...await oku('ana', a)]); agKare = new Set(t);
    return ag;
  }

  const isler = {
    /* çevredeki sokakları hazırla. yaricap km */
    async cevre({ lat, lon, yaricap = 1 }) {
      const e = eksikler(daireKareleri(lat, lon, yaricap));
      if (e.length && navigator.onLine) hepsiniIndir(e);
      return { eksik: e.length };
    },
    async planla({ bas, duraklar, o }) {
      const l = gerekenKareler([bas, ...duraklar]), eksik = eksikler(l.tam);
      if (eksik.length && navigator.onLine) {
        if (l.tam.length > EN_FAZLA_KARE) return { uzak: true };
        hepsiniIndir(eksik); return { eksik: eksik.length };
      }
      if (eksik.length === l.tam.length) return { eksik: eksik.length };
      const a = await agiKur(l), ayak = [];
      // "Dükkana dön" gibi sona bırakılan duraklar sıralamaya girmez
      const on = [], son = []; duraklar.forEach((d, i) => (d.son ? son : on).push(i));
      const ilk = on.indexOf(o.ilk);
      const sira = sirala(a, bas, on.map(i => duraklar[i]), { ...o, ilk: ilk < 0 ? null : ilk }).map(i => on[i]).concat(son);
      let yer = bas;
      for (const i of sira) {
        const h = duraklar[i], r = a.rota(yer, h, o), b = r && r.nokta[r.nokta.length - 1], s = r && r.nokta[0];
        // sokağı inmemiş bir yere yarım yol gösterme
        if (!r || eksik.length && (mesafe(b[1], b[0], h.lat, h.lon) > 400 || mesafe(s[1], s[0], yer.lat, yer.lon) > 400)) return { yolYok: true };
        ayak.push(r); yer = { lat: h.lat, lon: h.lon };
      }
      return { sira, ayak };
    },
    async ara({ metin, merkez, adet }) { return dizin.ara(metin, merkez, adet); },
    async kapiEkle({ l }) { dizin.ekle({ m: [], s: [], kapi: l }); },
    /* basılan noktaya en yakın adlı sokak */
    async yakinSokak({ lat, lon }) { return dizin.yakinSokak(lat, lon); },
    /* internetsiz kullanım için geniş indirme. yarım kalırsa kaldığı yerden sürer */
    async paket({ lat, lon, km, eskiyse = 0 }) {
      const no = ++paketNo, l = daireKareleri(lat, lon, km); let e = eksikler(l, eskiyse), hata = 0, ust = 0, neden = '';
      const bildir = ek => postMessage({ olay: 'paket', biten: l.length - eksikler(l, eskiyse).length, toplam: l.length, ...ek });
      bildir();
      (async () => {
        for (const [i, j] of e) {
          if (no !== paketNo) return;
          try { await indir(i, j, eskiyse); ust = 0; } catch (x) {
            hata++; ust++;
            if (x.message === 'yer') { neden = 'yer'; break; }
            if (!navigator.onLine) { neden = 'internet'; break; }
            if (ust >= 4) { neden = 'sunucu'; break; }
          }
          if (no !== paketNo) return;
          bildir();
        }
        bildir({ bitti: true, hata, neden });
      })();
      return { toplam: l.length, eksik: e.length };
    },
    async paketDur() { paketNo++; },
    async paketDurum({ lat, lon, km, eskiyse = 0 }) { const l = daireKareleri(lat, lon, km); return { toplam: l.length, biten: l.length - eksikler(l, eskiyse).length }; },
    async durum() { return { adet: kayit.size, eski: kayit.size ? Math.min(...kayit.values()) : 0, sokak: dizin.boy }; },
    async sil() {
      paketNo++; const d = await db;
      if (d) await new Promise(ok => { const t = d.transaction(DEPO, 'readwrite'); for (const x of DEPO) t.objectStore(x).clear(); t.oncomplete = t.onerror = t.onabort = ok; });
      kayit.clear(); bellek.clear(); ag = null; agKare = new Set(); Object.assign(dizin, new Dizin());
    }
  };
  onmessage = async m => {
    const { id, is, veri } = m.data;
    try { await hazir; postMessage({ id, sonuc: await isler[is](veri || {}) }); }
    catch (e) { postMessage({ id, hata: String(e && e.message || e) }); }
  };
}
