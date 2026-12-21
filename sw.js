/* Service worker de la web del club: que se pueda abrir sin cobertura (en el pabellón) con lo último que se vio.

   Reglas, por orden de importancia:
   · Siempre se pide primero a internet. La copia guardada solo se usa si no hay conexión o si tarda más de 6 s, y entonces la
     respuesta lleva «x-mp-copia» («sinred» o «lenta») y «x-mp-guardado» (cuándo se guardó), para que la web lo avise.
   · Solo se guarda lo de esta web y lo que se pide con GET. Nada de GoatCounter, el directo ni otros sitios.
   · De cada fichero se guarda una sola versión, la última: los «?v=» viejos se borran.
   · Fotos, escudos, iconos y fuentes: de la copia si la hay (y se refrescan por detrás). Como mucho 400.
   · No se guardan el audio, los calendarios .ics ni la comprobación de versión nueva (index.html?_=…).
   · La primera vez, lo que la web pide antes de que este fichero la controle no pasa por aquí: la web avisa con la lista
     (app.js, «controllerchange») y se guarda entonces.

   Para retirarlo de todos los móviles, publicar un sw.js que solo tenga esto:
     self.addEventListener('install', () => self.skipWaiting());
     self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.map(k => caches.delete(k))))
       .then(() => self.registration.unregister())));
*/
const WEB = 'mp-web-1', IMG = 'mp-img-1', MAX_IMG = 400, ESPERA = 6000;
const BASE = new URL('./', self.registration.scope).href;   // la portada (index.html) se guarda con esta clave

// una respuesta con la hora a la que se guarda
async function sellada(r) {
  const h = new Headers(r.headers);
  h.set('x-mp-guardado', new Date().toISOString());
  return new Response(await r.blob(), { status: r.status, statusText: r.statusText, headers: h });
}
function marcada(r, tipo) {
  const h = new Headers(r.headers);
  h.set('x-mp-copia', tipo);
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
const sirve = r => r && r.ok && r.type === 'basic';
// lo que no se toca (va tal cual a internet) y lo que va con las imágenes
const fuera = u => !u.href.startsWith(BASE) || u.searchParams.has('_') || /\/assets\/audio\/|\/cal\//.test(u.pathname) || u.pathname.endsWith('/sw.js');
const esImagen = u => /\/(?:fotos|escudos)\/|\.(?:png|jpe?g|webp|svg|woff2)$/.test(u.pathname);

// de cada fichero, solo la última versión (mismo camino, otro «?v=»)
async function soloLaUltima(c, clave) {
  const u = new URL(clave);
  for (const k of await c.keys()) {
    const x = new URL(k.url);
    if (x.pathname === u.pathname && x.href !== u.href) await c.delete(k);
  }
}
async function guarda(c, clave, r) {
  await c.put(clave, await sellada(r));
  await soloLaUltima(c, clave);
}
async function guardaImagen(c, clave, r) {
  await c.put(clave, r);
  const ks = await c.keys();
  for (const k of ks.slice(0, Math.max(0, ks.length - MAX_IMG))) await c.delete(k);
}

// Al instalarse: la portada y lo que carga nada más abrirla (el código, los estilos, las fuentes y los datos del principio)
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const c = await caches.open(WEB);
    const r = await fetch(BASE, { cache: 'no-cache' });
    if (!sirve(r)) return;
    const html = await r.clone().text();
    await guarda(c, BASE, r);
    const urls = new Set(['manifest.webmanifest', 'data/servicio.json']);
    for (const m of html.matchAll(/(?:href|src)="((?:assets|data)\/[^"#]+)"/g)) if (!/^assets\/audio\//.test(m[1])) urls.add(m[1]);
    await Promise.all([...urls].map(async u => {
      const url = new URL(u, BASE).href;
      try {
        const x = await fetch(url, { cache: 'no-cache' });
        if (!sirve(x)) return;
        if (esImagen(new URL(url))) await guardaImagen(await caches.open(IMG), url, x);
        else await guarda(c, url, x);
      } catch (err) { /* lo que falte se guardará al usarlo */ }
    }));
  })().catch(() => { /* sin conexión al instalarse: se guardará al usar la web */ }));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('mp-') && k !== WEB && k !== IMG).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Internet primero; si falla o tarda más de 6 s, la copia (marcada). Sin copia, lo que diga internet.
async function redPrimero(e, clave) {
  const c = await caches.open(WEB);
  const red = fetch(e.request).then(r => { if (sirve(r)) e.waitUntil(guarda(c, clave, r.clone()).catch(() => {})); return r; });   // se guarda por detrás
  const copia = async () => (await c.match(clave)) || (await c.match(clave, { ignoreSearch: true }));
  let reloj;
  const lenta = new Promise(ok => { reloj = setTimeout(() => ok('lenta'), ESPERA); });
  try {
    const gana = await Promise.race([red, lenta]);
    if (gana !== 'lenta') return gana;
    const g = await copia();
    if (!g) return await red;
    e.waitUntil(red.catch(() => {}));   // que se guarde lo nuevo cuando llegue
    return marcada(g, 'lenta');
  } catch (err) {
    const g = await copia();
    if (g) return marcada(g, 'sinred');
    throw err;
  } finally {
    clearTimeout(reloj);
  }
}

// La copia primero (y se refresca por detrás): fotos, escudos, iconos y fuentes
async function copiaPrimero(e) {
  const c = await caches.open(IMG);
  const g = await c.match(e.request);
  const red = fetch(e.request).then(r => { if (sirve(r)) e.waitUntil(guardaImagen(c, e.request, r.clone()).catch(() => {})); return r; });
  if (g) { e.waitUntil(red.catch(() => {})); return g; }
  return red;
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || req.headers.has('range') || fuera(url)) return;   // fuera de la web: tal cual
  if (req.mode === 'navigate') return e.respondWith(redPrimero(e, BASE));
  if (esImagen(url)) return e.respondWith(copiaPrimero(e));
  e.respondWith(redPrimero(e, req.url));
});

// La primera vez: la lista de lo que la web ya había pedido (app.js). Se guarda lo que sea de esta web y aún no esté.
self.addEventListener('message', e => {
  const lista = e.data && e.data.guarda;
  if (!Array.isArray(lista)) return;
  e.waitUntil(Promise.all(lista.slice(0, 300).map(async u => {
    try {
      const url = new URL(u, BASE);
      if (fuera(url) || url.href === BASE || url.pathname.endsWith('/index.html')) return;   // la portada ya está
      const img = esImagen(url), c = await caches.open(img ? IMG : WEB);
      if (await c.match(url.href)) return;
      const x = await fetch(url.href);   // normalmente sale de la caché del navegador: no se descarga otra vez
      if (sirve(x)) await (img ? guardaImagen(c, url.href, x) : guarda(c, url.href, x));
    } catch (err) { /* se guardará al usarlo */ }
  })));
});
