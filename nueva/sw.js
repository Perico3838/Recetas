// Hace que la web se pueda instalar como app y que se vean las recetas sin internet.
// Lo que viene de la web se pide primero a internet (así siempre está al día) y, si no hay conexión, se usa lo guardado.
// Las fotos se guardan la primera vez y después salen del móvil.
const VERSION = 'recetas-nueva-v1';
const PRECARGA = ["./","index.html","app.js","config.js","recetas.json","manifest.webmanifest","icono-192.png","icono-512.png","icono-180.png","fuentes/fraunces-latin.woff2","fuentes/fraunces-latin-ext.woff2","fuentes/hanken-grotesk-latin.woff2","fuentes/hanken-grotesk-latin-ext.woff2","albondigas-de-mama.jpg","alcachofas-con-limon-de-la-abuela-concha.jpg","all-cremat.jpg","almejas-de-la-abuela-nachi.jpg","arroz-blanco-olla-rapida.jpg","arroz-con-acelgas.jpg","bacalao-a-la-riojana.jpg","bacalao-con-salsa-verde-y-almejas.jpg","bacalao-dourada.jpg","bacalao-skrei-con-tomate.jpg","berenjenas-rellenas.jpg","bicocho-1-2-3.jpg","caballa-a-la-parrilla-con-aceitunas-verdes-apio-y-salsa-de-p.jpg","calamares-en-aceite.jpg","calamares-en-su-tinta.jpg","callos-con-garbanzos-o-menudo-gaditano.jpg","canelones-de-atun-de-mama.jpg","chipirones-encebollados.jpg","codillo-cocido-al-estilo-aleman.jpg","coliflor.jpg","ensalada-de-melocoton-y-jamon-serrano-con-salsa-de-agua-de-a.jpg","esparragos-trigueros-de-la-abuela-concha.jpg","gazpacho-perez-de-los-cobos.jpg","huevos-benedict-new-york-style.jpg","huevos-fritos-con-pimenton.jpg","huevos-rellenos-con-bechamel-o-mayonesa.jpg","jibia-o-sepia-a-la-plancha.jpg","judias-con-almejas.jpg","judias-o-lentejas-con-verduras-en-olla-rapida.jpg","lomo-de-cerdo-al-horno-con-mostaza-y-miel.jpg","merluza-al-horno-con-mayonesa.jpg","migas-de-harina-de-trigo-en-microondas.jpg","naranjas-con-aceite-de-oliva-miel-y-hierbabuena.jpg","ossobuco-2.jpg","ossobuco.jpg","paella-de-calamares-en-olla-rapida.jpg","paletilla-o-pata-de-cordero-al-horno-estilo-castellano.jpg","perdices-o-codornices-en-escabeche.jpg","pescado-al-horno-con-patatas.jpg","pescado-en-blanco.jpg","picos-2.jpg","picos.jpg","potaje-de-hinojos.jpg","potaje-de-vigilia-en-olla-rapida.jpg","pure-de-dos-pisos.jpg","rabo-de-toro-2.jpg","rabo-de-toro.jpg","sopa-de-huevo-frito.jpg","sopaconsome.jpg","steak-tartar.jpg","tarta-de-manzana.jpg","zarangollo.jpg"];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(PRECARGA.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('recetas-nueva-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const esFoto = (u) => /\.(jpe?g|png|webp|gif)$/i.test(u.pathname);

async function primeroRed(req) {
  const c = await caches.open(VERSION);
  try {
    const r = await fetch(req);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch (err) {
    const g = await c.match(req, { ignoreSearch: true });
    if (g) return g;
    if (req.mode === 'navigate') { const i = await c.match('./'); if (i) return i; }
    throw err;
  }
}

async function primeroGuardado(req) {
  const c = await caches.open(VERSION);
  const g = await c.match(req, { ignoreSearch: true });
  if (g) return g;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') c.put(req, r.clone());
  return r;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === location.origin) {
    e.respondWith(esFoto(u) ? primeroGuardado(req) : primeroRed(req));
  } else if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith(primeroGuardado(req));             // tipografías
  } else if (/\/storage\/v1\/object\/public\//.test(u.pathname)) {
    e.respondWith(primeroGuardado(req));             // fotos de las recetas nuevas
  }
  // Lo demás (la base de datos) va siempre directo a internet.
});
