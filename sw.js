/* FeroHaritalar - internet zayıfken de açılması için dosyaları telefonda tutar.
   Uygulama dosyalarında önce internete bakar: GitHub'a yeni sürüm atınca kendiliğinden gelir. */
const KABUK = 'fero-kabuk-1', HARITA = 'fero-harita-1', EN_FAZLA = 2500;
const ML = 'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/';
const DOSYALAR = ['./', 'uygulama.js', 'rota-motoru.js', 'manifest.json', 'ikon-192.png', ML + 'maplibre-gl.js', ML + 'maplibre-gl.css'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(KABUK).then(c => Promise.all(DOSYALAR.map(d => c.add(d).catch(() => {})))));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('fero-') && k !== KABUK && k !== HARITA) await caches.delete(k);
  await self.clients.claim();
})()));

let sayac = 0;
async function buda(c) {
  if (++sayac % 150) return;
  const k = await c.keys();
  for (const x of k.slice(0, Math.max(0, k.length - EN_FAZLA))) await c.delete(x);
}
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (u.origin === location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(KABUK), anahtar = r.mode === 'navigate' ? './' : r;
      const ag = fetch(r.mode === 'navigate' ? r.url : r, { cache: 'no-cache' }).then(y => { if (y.ok) c.put(anahtar, y.clone()); return y; });
      const sakli = await c.match(anahtar, { ignoreSearch: true });
      if (!sakli) return ag;
      return Promise.race([ag.catch(() => sakli), new Promise(ok => setTimeout(() => ok(sakli), 3500))]);
    })());
  } else if (r.url.startsWith(ML)) {
    e.respondWith(caches.match(r.url).then(s => s || fetch(r)));
  } else if (u.hostname === 'tiles.openfreemap.org') {
    e.respondWith((async () => {
      const c = await caches.open(HARITA), sakli = await c.match(r);
      const tazele = () => fetch(r).then(y => { if (y.ok) c.put(r, y.clone()).then(() => buda(c)).catch(() => {}); return y; });
      if (!sakli) return tazele();
      if (!/\.pbf$/.test(u.pathname)) e.waitUntil(tazele().catch(() => {}));
      return sakli;
    })());
  }
});
