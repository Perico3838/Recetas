/* Recetas de cocina familiares
   - Las recetas del libro están en recetas.json (con sus fotos al lado).
   - Las nuevas, y los cambios a las del libro, se guardan en Supabase (ver recetas.sql).
   - Al añadir una receta, una función de Supabase la reescribe con el estilo del libro; si no está activada,
     la web la ordena ella sola (ingredientes, pasos numerados, notas) y se puede retocar antes de publicar.
   - Sin config.js la web funciona en modo prueba: lo nuevo se guarda solo en este navegador. */
(function () {
  'use strict';

  const CFG = window.RECETAS_CONFIG || {};
  const DEMO = !CFG.url || !CFG.anonKey;
  const BUCKET = CFG.bucket || 'recetas';
  const FUNCION = CFG.funcionReescribir || 'reescribir-receta';
  const MAX_FOTOS = 4;
  const DIAS_NUEVA = 60;
  // Familias que salen en el índice aunque todavía no tengan recetas.
  const FAMILIAS = ['Javi y Ana'];
  const familias = () => [...new Set(FAMILIAS.concat(recetas.map((r) => r.autor)).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const CATEGORIAS = ['Entrantes y ensaladas', 'Sopas y cremas', 'Verduras', 'Legumbres y guisos', 'Arroces y pasta', 'Huevos',
    'Pescados y mariscos', 'Carnes', 'Panes y masas', 'Postres'];

  const $app = document.getElementById('app');
  let libro = [];
  let remotas = {};
  let pendientes = new Set(); // ids de recetas con algún cambio esperando aprobación
  let pideClave = false;
  let deCopia = false;          // true si, sin internet, se usan las recetas nuevas guardadas en el móvil        // true solo si en Supabase se ha puesto una clave de la familia
  let recetas = [];
  let estado = 'cargando'; // cargando | ok | demo | sin-tablas | sin-conexion
  let filtro = { q: '', autor: '', cat: '', fav: false };
  let scrollIndice = 0;
  let rutaAnterior = '';
  let form = null;

  /* ---------- utilidades ---------- */
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const leer = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const escribir = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} };
  const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const slug = (t) => sinTildes(t).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'receta';
  const mayus = (t) => { t = String(t || '').trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; };
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const fFecha = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.getDate() + ' de ' + MESES[d.getMonth()] + ' de ' + d.getFullYear(); };
  const urlSegura = (u) => typeof u === 'string' && (/^[\w-]+\.jpg$/.test(u) || /^https:\/\//.test(u) || /^data:image\/(jpeg|png|webp);base64,/.test(u) || /^blob:/.test(u));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- favoritas (se guardan en este móvil u ordenador) ---------- */
  const favoritas = (() => {
    let s;
    try { s = new Set(JSON.parse(leer('recetas-favoritas') || '[]')); } catch (e) { s = new Set(); }
    return {
      tiene: (id) => s.has(id),
      cuantas: () => recetas.filter((r) => s.has(r.id)).length,
      cambiar(id) { if (s.has(id)) s.delete(id); else s.add(id); escribir('recetas-favoritas', JSON.stringify([...s])); return s.has(id); }
    };
  })();
  const corazon = (id, clase) => {
    const si = favoritas.tiene(id);
    return '<button type="button" class="' + clase + '" data-fav="' + esc(id) + '" aria-pressed="' + si + '" aria-label="' + (si ? 'Quitar de favoritas' : 'Guardar en favoritas') + '" title="' + (si ? 'Quitar de favoritas' : 'Guardar en favoritas') + '">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.5 8.2 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.5 3.7 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>' +
      (clase === 'corazon' ? '' : '<span>' + (si ? 'En favoritas' : 'Favorita') + '</span>') + '</button>';
  };

  /* ---------- datos ---------- */
  function cabeceras(extra) {
    const h = Object.assign({ apikey: CFG.anonKey }, extra || {});
    if (/^eyJ/.test(CFG.anonKey)) h.Authorization = 'Bearer ' + CFG.anonKey;
    return h;
  }
  async function rpc(fn, args) {
    let r;
    try {
      r = await fetch(CFG.url.replace(/\/$/, '') + '/rest/v1/rpc/' + fn, {
        method: 'POST', headers: cabeceras({ 'Content-Type': 'application/json' }), body: JSON.stringify(args || {})
      });
    } catch (e) { throw { code: 'red' }; }
    if (!r.ok) {
      let cuerpo = {};
      try { cuerpo = await r.json(); } catch (e) {}
      if (cuerpo.code === '28000' || /clave incorrecta/.test(cuerpo.message || '')) {
        if (fn !== 'resolver_cambio') pideClave = true;  // si algún día se pone clave, el formulario la pedirá
        throw { code: 'clave' };
      }
      if (r.status === 404 || cuerpo.code === 'PGRST202' || cuerpo.code === '42883') throw { code: 'sin-tablas' };
      throw { code: 'servidor', message: cuerpo.message || ('Error ' + r.status) };
    }
    return r.json();
  }

  const demo = {
    KEY: 'recetas-demo',
    memoria: null, // si el navegador no deja guardar, se guarda mientras la página esté abierta
    todo() { if (this.memoria) return this.memoria; try { return JSON.parse(leer(this.KEY) || '{}'); } catch (e) { return {}; } },
    guardar(id, datos, borrada) {
      const t = this.todo();
      const ahora = new Date().toISOString();
      t[id] = { id, datos, borrada: !!borrada, creada: (t[id] && t[id].creada) || ahora, actualizada: ahora };
      try { localStorage.setItem(this.KEY, JSON.stringify(t)); this.memoria = null; } catch (e) { this.memoria = t; }
      return t[id];
    }
  };

  // Modo prueba: los cambios pendientes también se guardan en este navegador.
  const demoCambios = {
    KEY: 'recetas-demo-cambios',
    memoria: null,
    todo() { if (this.memoria) return this.memoria; try { return JSON.parse(leer(this.KEY) || '{}'); } catch (e) { return {}; } },
    poner(t) { try { localStorage.setItem(this.KEY, JSON.stringify(t)); this.memoria = null; } catch (e) { this.memoria = t; } }
  };
  const nuevoCodigo = () => {
    const h = () => Math.random().toString(16).slice(2, 10).padEnd(8, '0');
    return { id: [h(), h().slice(0, 4), '4' + h().slice(0, 3), 'a' + h().slice(0, 3), h() + h().slice(0, 4)].join('-'), token: h() + h() + h() + h() + h() + h() + h() + h() };
  };

  const api = {
    async listar() {
      if (DEMO) return Object.values(demo.todo());
      return rpc('listar_recetas', {});
    },
    async comprobarClave(clave) {
      if (DEMO) return true;
      return rpc('comprobar_clave_recetas', { p_clave: clave });
    },
    async guardar(clave, id, datos) {
      if (DEMO) return demo.guardar(id, datos, false);
      return rpc('guardar_receta', { p_clave: clave, p_id: id, p_datos: datos });
    },
    // Editar o borrar una receta que ya existe: se queda pendiente hasta que se apruebe desde el correo.
    async proponerCambio(clave, id, accion, datos, quien, nota) {
      if (DEMO) {
        const t = demoCambios.todo();
        const c = nuevoCodigo();
        t[c.id] = { id: c.id, token: c.token, receta_id: id, accion, datos: accion === 'editar' ? datos : null, quien, nota: nota || null, estado: 'pendiente', creado: new Date().toISOString() };
        demoCambios.poner(t);
        return { id: c.id, token: c.token };
      }
      return { id: await rpc('proponer_cambio', { p_clave: clave, p_id: id, p_accion: accion, p_datos: datos || null, p_quien: quien, p_nota: nota || null }) };
    },
    async avisar(cambioId) {
      if (DEMO) return false;
      try {
        const r = await fetch(CFG.url.replace(/\/$/, '') + '/functions/v1/' + (CFG.funcionAvisar || 'avisar-cambio'), {
          method: 'POST', headers: cabeceras({ 'Content-Type': 'application/json' }), body: JSON.stringify({ id: cambioId })
        });
        return r.ok;
      } catch (e) { return false; }
    },
    async pendientes() {
      if (DEMO) return Object.values(demoCambios.todo()).filter((c) => c.estado === 'pendiente').map((c) => c.receta_id);
      return rpc('cambios_pendientes', {});
    },
    async verCambio(id, token) {
      if (DEMO) { const c = demoCambios.todo()[id]; return c && c.token === token ? c : null; }
      return rpc('ver_cambio', { p_id: id, p_token: token });
    },
    async resolverCambio(id, token, aprobar) {
      if (DEMO) {
        const t = demoCambios.todo();
        const c = t[id];
        if (!c || c.token !== token) throw { code: 'clave' };
        if (c.estado !== 'pendiente') return c.estado;
        if (aprobar) demo.guardar(c.receta_id, c.datos || {}, c.accion === 'borrar');
        c.estado = aprobar ? 'aprobado' : 'rechazado';
        c.resuelto = new Date().toISOString();
        demoCambios.poner(t);
        return c.estado;
      }
      return rpc('resolver_cambio', { p_id: id, p_token: token, p_aprobar: aprobar });
    },
    async subirFoto(blob, id) {
      if (DEMO) return blobADataURL(await reducirImagen(blob, 900, 0.8));
      const ruta = id + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.jpg';
      let r;
      try {
        r = await fetch(CFG.url.replace(/\/$/, '') + '/storage/v1/object/' + BUCKET + '/' + ruta, {
          method: 'POST', headers: cabeceras({ 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }), body: blob
        });
      } catch (e) { throw { code: 'red' }; }
      if (!r.ok) throw { code: 'foto', message: 'No se ha podido subir la foto (' + r.status + ').' };
      return CFG.url.replace(/\/$/, '') + '/storage/v1/object/public/' + BUCKET + '/' + ruta;
    },
    async reescribir(payload) {
      if (DEMO) throw { code: 'sin-ia' };
      let r;
      try {
        r = await fetch(CFG.url.replace(/\/$/, '') + '/functions/v1/' + FUNCION, {
          method: 'POST', headers: cabeceras({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload)
        });
      } catch (e) { throw { code: 'sin-ia' }; }
      let cuerpo = {};
      try { cuerpo = await r.json(); } catch (e) {}
      if (r.status === 401 && /clave/.test(cuerpo.error || '')) { pideClave = true; throw { code: 'clave' }; }
      if (!r.ok || !cuerpo.receta) throw { code: 'sin-ia', message: cuerpo.error };
      return cuerpo.receta;
    }
  };

  function mezclar() {
    const porId = {};
    libro.forEach((r) => { porId[r.id] = Object.assign({ deLibro: true }, r); });
    Object.values(remotas).forEach((row) => {
      if (row.borrada) { delete porId[row.id]; return; }
      const base = porId[row.id];
      porId[row.id] = Object.assign({}, row.datos, { id: row.id, deLibro: !!(base && base.deLibro), creada: row.creada, actualizada: row.actualizada });
    });
    recetas = Object.values(porId).sort((a, b) => sinTildes(a.titulo).localeCompare(sinTildes(b.titulo), 'es'));
  }

  async function cargar() {
    try {
      const r = await fetch('recetas.json', { cache: 'no-cache' });
      libro = await r.json();
    } catch (e) { libro = []; }
    mezclar();
    estado = DEMO ? 'demo' : 'cargando';
    render();
    await cargarRemotas();
    mirarVersion();
  }

  async function cargarRemotas() {
    try {
      const filas = await api.listar();
      if (!DEMO) escribir('recetas-copia', JSON.stringify(filas || []));
      deCopia = false;
      remotas = {};
      (filas || []).forEach((f) => { remotas[f.id] = f; });
      guardarFotos();
      estado = DEMO ? 'demo' : 'ok';
      await Promise.all([cargarPendientes(), mirarClave()]);
    } catch (e) {
      estado = e.code === 'sin-tablas' ? 'sin-tablas' : 'sin-conexion';
      // Sin internet: las recetas nuevas que se vieron la última vez siguen guardadas en este móvil.
      let copia = null;
      try { copia = JSON.parse(leer('recetas-copia') || 'null'); } catch (x) {}
      if (estado === 'sin-conexion' && Array.isArray(copia)) {
        remotas = {}; copia.forEach((f) => { remotas[f.id] = f; }); deCopia = true;
      }
    }
    mezclar();
    // No se repinta un formulario que ya se está rellenando.
    if (!document.getElementById('f1') && !document.getElementById('f2')) render();
    pintarModo();
  }

  // Sin clave de la familia (lo normal) no se pide nada; solo si en Supabase se pone una.
  async function mirarClave() {
    if (DEMO) return;
    try { pideClave = !(await api.comprobarClave('')); } catch (e) { /* se queda como estaba */ }
  }

  async function cargarPendientes() {
    try { pendientes = new Set(await api.pendientes()); } catch (e) { pendientes = new Set(); }
  }

  function pintarModo() {
    const m = document.getElementById('modo');
    if (!m) return;
    m.textContent = {
      demo: 'Modo prueba: lo que añadas se guarda solo en este navegador.',
      'sin-tablas': 'Falta preparar la base de datos (ver LEEME.md).',
      'sin-conexion': deCopia ? 'Sin conexión: recetas guardadas en este móvil.' : 'Sin conexión: se muestran las recetas del libro.',
      ok: recetas.length + ' recetas', cargando: ''
    }[estado] || '';
  }

  /* ---------- rutas ---------- */
  // Rutas con #nombre sencillo (también funcionan dentro de Claude): #nueva, #receta-<id>, #editar-<id>.
  const enlace = (vista, id) => '#' + (vista === 'inicio' ? 'inicio' : id ? vista + '-' + id : vista);
  function ruta() {
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
    const m = h.match(/^(receta|editar)[-\/](.+)$/);
    if (m) return { vista: m[1], id: m[2] };
    const v = h.match(/^revisar-([0-9a-f-]{36})-([0-9a-f]{16,128})$/);
    if (v) return { vista: 'revisar', id: v[1], token: v[2] };
    if (h === 'enviado') return { vista: 'enviado', id: '' };
    if (h === 'compra' || h === 'libro') return { vista: h, id: '' };
    const est = h.match(/^estadisticas(?:-(.+))?$/);
    if (est) return { vista: 'estadisticas', id: est[1] || '' };
    return { vista: h === 'nueva' ? 'nueva' : 'inicio', id: '' };
  }
  const ir = (vista, id) => { location.hash = enlace(vista, id); };
  const enMarco = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  // Dentro de la app de Android (Capacitor) la web va guardada en el móvil.
  const NATIVO = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const plugin = (n) => NATIVO && window.Capacitor.Plugins ? window.Capacitor.Plugins[n] : null;
  const APK = 'https://github.com/Perico3838/Recetas/releases/download/app/recetas.apk';
  const esAndroid = /Android/i.test(navigator.userAgent);

  const ICONO_COMPARTIR = '<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';

  // Compartir: en el móvil abre el menú del teléfono (WhatsApp, Telegram, correo, SMS…);
  // donde no lo hay, una ventana con varias opciones y «Copiar enlace».
  async function compartir(titulo, texto, url) {
    const nativo = plugin('Share');
    if (nativo) {
      try { await nativo.share(Object.assign({ title: titulo, text: texto, dialogTitle: 'Compartir' }, url ? { url } : {})); return; }
      catch (e) { if (/cancel/i.test(String(e && e.message))) return; }
    }
    if (navigator.share && !enMarco) {
      try { await navigator.share(Object.assign({ title: titulo, text: texto }, url ? { url } : {})); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const todo = url ? texto + '\n' + url : texto, c = encodeURIComponent;
    let opciones = [
      ['WhatsApp', 'https://wa.me/?text=' + c(todo)],
      ['Telegram', 'https://t.me/share/url?url=' + c(url) + '&text=' + c(texto)],
      ['Correo', 'mailto:?subject=' + c(titulo) + '&body=' + c(todo)],
      ['SMS', 'sms:?&body=' + c(todo)],
      ['Facebook', 'https://www.facebook.com/sharer/sharer.php?u=' + c(url)],
      ['X (Twitter)', 'https://twitter.com/intent/tweet?text=' + c(texto) + '&url=' + c(url)]
    ];
    if (!url) opciones = opciones.filter(([n]) => ['WhatsApp', 'Correo', 'SMS'].includes(n)).concat([['Telegram', 'https://t.me/share/url?url=' + c(' ') + '&text=' + c(texto)]]);
    const d = document.createElement('div');
    d.className = 'dialogo';
    d.innerHTML = '<div class="caja compartir" role="dialog" aria-modal="true" aria-labelledby="dlg-c"><p id="dlg-c"></p>' +
      '<div class="opciones">' + opciones.map(([n, u]) => '<a class="btn" target="_blank" rel="noopener" href="' + esc(u) + '">' + esc(n) + '</a>').join('') + '</div>' +
      '<div class="copiar">' + (url ? '<input class="input" readonly aria-label="Enlace">' : '<textarea class="input" readonly rows="4" aria-label="Texto"></textarea>') +
      '<button class="btn solid" type="button" data-copiar>' + (url ? 'Copiar enlace' : 'Copiar') + '</button></div>' +
      '<div class="form-actions"><button class="btn quiet" type="button" data-cerrar>Cerrar</button></div></div>';
    d.querySelector('p').textContent = url ? 'Compartir «' + titulo + '»' : 'Compartir la ' + titulo.toLowerCase();
    const valor = url || texto;
    const campo = d.querySelector('.copiar .input'); campo.value = valor;
    const cerrar = () => { d.remove(); document.removeEventListener('keydown', tecla); };
    const tecla = (e) => { if (e.key === 'Escape') cerrar(); };
    d.addEventListener('click', async (e) => {
      if (e.target === d || e.target.closest('[data-cerrar]')) return cerrar();
      const b = e.target.closest('[data-copiar]');
      if (b) {
        let ok = false;
        try { await navigator.clipboard.writeText(valor); ok = true; } catch (x) {
          campo.focus(); campo.select(); try { ok = document.execCommand('copy'); } catch (y) {}
        }
        b.textContent = ok ? '✓ Copiado' : 'Cópialo de la casilla';
      }
    });
    document.addEventListener('keydown', tecla);
    document.body.appendChild(d);
    d.querySelector('.opciones a').focus();
  }

  // Ventana de confirmación propia (los avisos del navegador no siempre están permitidos).
  function preguntar(texto, si, peligro, sinCancelar) {
    return new Promise((ok) => {
      const d = document.createElement('div');
      d.className = 'dialogo';
      d.innerHTML = '<div class="caja" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t"><p id="dlg-t"></p>' +
        '<div class="form-actions"><button class="btn solid' + (peligro ? ' danger-solid' : '') + '" type="button" data-r="1"></button><button class="btn quiet" type="button" data-r="0">Cancelar</button></div></div>';
      d.querySelector('p').textContent = texto;
      if (sinCancelar) d.querySelector('[data-r="0"]').remove();
      d.querySelector('[data-r="1"]').textContent = si;
      const cerrar = (v) => { d.remove(); document.removeEventListener('keydown', tecla); ok(v); };
      const tecla = (e) => { if (e.key === 'Escape') cerrar(false); };
      d.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) cerrar(b.dataset.r === '1'); else if (e.target === d) cerrar(false); });
      document.addEventListener('keydown', tecla);
      document.body.appendChild(d);
      d.querySelector('[data-r="1"]').focus();
    });
  }
  window.addEventListener('hashchange', () => { render(); });

  /* ---------- app de Android ---------- */
  // Las fotos de las recetas nuevas (las del libro ya van dentro de la app) se guardan para verlas sin internet.
  async function guardarFotos() {
    if (!NATIVO || !window.caches) return;
    try {
      const c = await caches.open('recetas-fotos');
      const urls = Object.values(remotas).flatMap((f) => (f.datos && f.datos.fotos) || []).filter((u) => /^https:/.test(u));
      for (const u of urls) if (!(await c.match(u))) await c.add(u).catch(() => {});
    } catch (e) {}
  }
  document.addEventListener('error', async (e) => {
    const img = e.target;
    if (!NATIVO || !(img instanceof HTMLImageElement) || !/^https:/.test(img.src) || img.dataset.copia || !window.caches) return;
    img.dataset.copia = '1';
    try { const r = await caches.match(img.src); if (r) img.src = URL.createObjectURL(await r.blob()); } catch (x) {}
  }, true);
  // Avisa si hay una versión nueva de la app para descargar.
  let versionNueva = false;
  async function mirarVersion() {
    if (!NATIVO) return;
    try {
      const mia = (await (await fetch('version-app.json', { cache: 'no-store' })).json()).version;
      const rel = await (await fetch('https://api.github.com/repos/Perico3838/Recetas/releases/tags/app', { cache: 'no-store' })).json();
      const otra = +((rel.name || '').match(/\d+/) || [0])[0];
      if (otra > mia) { versionNueva = true; if (ruta().vista === 'inicio') render(); }
    } catch (e) {}
  }
  // (Los enlaces a otras webs, como el de descargar, la app los abre en el navegador del móvil.)

  /* ---------- instalar como app y funcionar sin internet ---------- */
  const instalada = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const esIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let pedirInstalar = null;  // lo da Chrome (Android y ordenador) cuando se puede instalar
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedirInstalar = e; pintarInstalar(); });
  window.addEventListener('appinstalled', () => { pedirInstalar = null; pintarInstalar(); });
  function pintarInstalar() {
    const b = document.getElementById('instalar');
    if (!b) return;
    if (esAndroid && !NATIVO && !enMarco) { b.hidden = false; b.textContent = 'Descargar la app'; return; }
    b.hidden = NATIVO || enMarco || instalada() || !(pedirInstalar || esIOS);
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('#compartir-web')) contar('compartir', 'web') || compartir('Recetas de cocina familiares', 'El recetario de la familia', WEB);
  });
  document.addEventListener('click', async (e) => {
    if (!e.target.closest('#instalar')) return;
    if (esAndroid && !NATIVO) {
      const ok = await preguntar('Se descargará la app de Android («recetas.apk»). Ábrela al terminar y pulsa «Instalar». ' +
        'Si el móvil pregunta, permite instalar apps de este navegador.', 'Descargar');
      if (ok) location.href = APK;
      return;
    }
    if (pedirInstalar) { pedirInstalar.prompt(); await pedirInstalar.userChoice.catch(() => {}); pedirInstalar = null; pintarInstalar(); return; }
    preguntar('Para tenerla como una app: en Safari pulsa el botón Compartir (el cuadrado con una flecha hacia arriba) y luego «Añadir a pantalla de inicio».', 'Entendido', false, true);
  });
  if ('serviceWorker' in navigator && !enMarco && !NATIVO && location.protocol === 'https:') {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
  }
  window.addEventListener('scroll', () => { document.getElementById('bar').classList.toggle('scrolled', window.scrollY > 10); }, { passive: true });

  function render() {
    const r = ruta();
    const key = r.vista + '/' + r.id;
    const cambio = key !== rutaAnterior;
    if (cambio && rutaAnterior === 'inicio/') scrollIndice = window.scrollY;
    if (cambio && (r.vista === 'receta' || r.vista === 'compra' || r.vista === 'libro')) contar(r.vista === 'receta' ? 'receta' : r.vista + '-ver', r.id);
    document.getElementById('btn-nueva').hidden = r.vista === 'nueva' || r.vista === 'editar';
    if (r.vista !== 'receta' && bloqueoPantalla) mantenerPantalla(false);
    if (r.vista === 'receta') vistaReceta(r.id);
    else if (r.vista === 'nueva') vistaFormulario(null);
    else if (r.vista === 'editar') vistaFormulario(r.id);
    else if (r.vista === 'revisar') vistaRevisar(r.id, r.token);
    else if (r.vista === 'enviado') vistaEnviado();
    else if (r.vista === 'compra') vistaCompra();
    else if (r.vista === 'libro') vistaLibro();
    else if (r.vista === 'estadisticas') vistaEstadisticas(r.id);
    else vistaInicio();
    if (cambio && rutaAnterior) window.scrollTo(0, r.vista === 'inicio' ? scrollIndice : 0);
    rutaAnterior = key;
    document.body.classList.toggle('vista-libro', r.vista === 'libro');
    pintarModo();
    pintarInstalar();
    pintarCuentaCompra();
  }

  /* ---------- portada e índice ---------- */
  function vistaInicio() {
    document.title = 'Recetas de cocina familiares';
    const autores = familias();
    $app.innerHTML =
      '<section class="cover">' +
        '<span aria-hidden="true"></span>' +
        '<h1 class="serif">Recetas de cocina<br>familiares</h1>' +
        '<a class="scroll caps" href="#indice" id="ir-indice"><span>Ver las recetas</span><span aria-hidden="true">↓</span></a>' +
      '</section>' +
      '<section class="index" id="indice">' +
        avisoEstado() +
        '<div class="index-head">' +
          '<h2 class="serif">Índice<span class="count" id="cuenta"></span></h2>' +
          '<div class="tools">' +
            '<input class="search" id="buscar" type="search" placeholder="Buscar receta o ingrediente" value="' + esc(filtro.q) + '" aria-label="Buscar">' +
            '<a class="btn" href="#nueva">+ Añadir receta</a>' +
            '<a class="btn" href="#compra">' + ICONO_CESTA + 'Lista de la compra</a>' +
            '<a class="btn" href="#libro">Libro en PDF</a>' +
            '<button class="btn quiet" id="compartir-web" type="button">Compartir la web</button>' +
            '<button class="btn quiet" id="instalar" type="button" hidden>Instalar app</button>' +
          '</div>' +
        '</div>' +
        '<div class="filtros">' +
          '<div class="families" role="group" aria-label="Filtrar por tipo de plato">' +
            '<span class="fila-t">Platos</span>' +
            '<button class="fam" data-cat="" aria-pressed="' + (!filtro.cat) + '">Todos</button>' +
            CATEGORIAS.map((c) => '<button class="fam" data-cat="' + esc(c) + '" aria-pressed="' + (filtro.cat === c) + '">' + esc(c) + '</button>').join('') +
          '</div>' +
          '<div class="families" role="group" aria-label="Filtrar por familia">' +
            '<span class="fila-t">Familias</span>' +
            '<button class="fam" data-autor="" aria-pressed="' + (!filtro.autor) + '">Todas</button>' +
            autores.map((a) => '<button class="fam" data-autor="' + esc(a) + '" aria-pressed="' + (filtro.autor === a) + '">' + esc(a) + '</button>').join('') +
            '<button class="fam fav-filtro" id="solo-fav" aria-pressed="' + filtro.fav + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.5 8.2 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.5 3.7 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>Mis favoritas <span id="n-fav"></span></button>' +
          '</div>' +
        '</div>' +
        '<ul class="grid" id="lista"></ul>' +
      '</section>';
    pintarLista();
    document.getElementById('buscar').addEventListener('input', (e) => { filtro.q = e.target.value; pintarLista(); });
    const marcar = (sel, b) => $app.querySelectorAll(sel).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $app.querySelectorAll('[data-autor]').forEach((b) => b.addEventListener('click', () => { filtro.autor = b.dataset.autor; marcar('[data-autor]', b); pintarLista(); }));
    $app.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { filtro.cat = b.dataset.cat; marcar('[data-cat]', b); pintarLista(); }));
    document.getElementById('solo-fav').addEventListener('click', (e) => {
      filtro.fav = !filtro.fav; e.currentTarget.setAttribute('aria-pressed', String(filtro.fav)); pintarLista();
    });
    document.getElementById('lista').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fav]');
      if (!b) return;
      e.preventDefault();
      favoritas.cambiar(b.dataset.fav);
      if (filtro.fav) pintarLista();
      else { b.outerHTML = corazon(b.dataset.fav, 'corazon'); pintarCuentaFav(); }
    });
    document.getElementById('ir-indice').addEventListener('click', (e) => {
      e.preventDefault(); document.getElementById('indice').scrollIntoView({ behavior: 'smooth' });
    });
  }

  function avisoEstado() {
    if (versionNueva) return '<p class="notice">Hay una versión nueva de la app. <a href="' + APK + '">Descargarla</a> y abrir el archivo para instalarla (no se pierde nada).</p>' + avisoConexion();
    return avisoConexion();
  }
  function avisoConexion() {
    if (estado === 'sin-conexion') return deCopia
      ? '<p class="notice warn">Sin conexión. Se muestran las recetas guardadas en este móvil; para añadir o editar hace falta internet.</p>'
      : '<p class="notice warn">No se ha podido conectar para ver las recetas nuevas. Se muestran las del libro.</p>';
    return '';
  }

  function esNueva(r) {
    if (r.deLibro || !r.creada) return false;
    return (Date.now() - new Date(r.creada).getTime()) < DIAS_NUEVA * 864e5;
  }

  const hayFiltro = () => !!(filtro.q.trim() || filtro.autor || filtro.cat || filtro.fav);
  function listaFiltrada() {
    const q = sinTildes(filtro.q).trim();
    return recetas.filter((r) => {
      if (filtro.autor && r.autor !== filtro.autor) return false;
      if (filtro.cat && r.categoria !== filtro.cat) return false;
      if (filtro.fav && !favoritas.tiene(r.id)) return false;
      if (!q) return true;
      const texto = sinTildes([r.titulo, r.autor, r.categoria].concat(r.ingredientes || []).join(' '));
      return q.split(/\s+/).every((p) => texto.includes(p));
    });
  }
  function pintarCuentaFav() {
    const n = document.getElementById('n-fav');
    if (n) { const k = favoritas.cuantas(); n.textContent = k ? '(' + k + ')' : ''; }
  }

  function pintarLista() {
    const q = sinTildes(filtro.q).trim();
    const lista = listaFiltrada();
    pintarCuentaFav();
    document.getElementById('cuenta').textContent = lista.length === recetas.length ? recetas.length + ' recetas' : lista.length + ' de ' + recetas.length;
    const $l = document.getElementById('lista');
    if (!lista.length) {
      $l.innerHTML = filtro.fav && !favoritas.cuantas()
        ? '<li class="empty-msg">Todavía no tienes favoritas. Pulsa el corazón de una receta para guardarla aquí.</li>'
        : filtro.autor && !q && !filtro.cat && !filtro.fav
        ? '<li class="empty-msg">' + esc(filtro.autor) + ' todavía no tienen recetas. <a href="#nueva" id="anadir-familia">Añadid la primera</a>.</li>'
        : '<li class="empty-msg">No hay ninguna receta con eso. <a href="#nueva">¿La añades?</a></li>';
      const a = document.getElementById('anadir-familia');
      if (a) a.addEventListener('click', () => { if (!form || form.editId) form = formVacio(); if (!form.autor) form.autor = filtro.autor; });
      return;
    }
    $l.innerHTML = lista.map((r) => {
      const foto = (r.fotos || []).find(urlSegura);
      return '<li class="card"><a href="' + enlace('receta', r.id) + '">' +
        (foto ? '<div class="ph"><img loading="lazy" src="' + esc(foto) + '" alt=""></div>'
              : '<div class="ph empty"><span>' + esc((r.titulo || '?').charAt(0)) + '</span></div>') +
        '<div class="meta"><div class="who"><span>' + esc(r.autor) + '</span>' + (esNueva(r) ? '<span class="new">Nueva</span>' : '') + '</div>' +
        '<h3>' + esc(r.titulo) + '</h3></div></a>' + corazon(r.id, 'corazon') + '</li>';
    }).join('');
  }

  /* ---------- receta ---------- */
  /* ---------- cambiar raciones: recalcula la cantidad del principio de cada ingrediente ---------- */
  const FRAC = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
  const N = '(?:\\d+(?:[.,]\\d+)?\\s?[½¼¾⅓⅔]?|[½¼¾⅓⅔]|\\d+\\/\\d+)';
  const RE_CANT = new RegExp('^(' + N + ')(\\s*-\\s*(' + N + '))?');
  function aNumero(t) {
    t = t.replace(/\s/g, '');
    if (/^\d+\/\d+$/.test(t)) { const [a, b] = t.split('/'); return +a / +b; }
    const f = t.match(/[½¼¾⅓⅔]$/);
    const ent = t.replace(/[½¼¾⅓⅔]$/, '').replace(',', '.');
    return (ent ? parseFloat(ent) : 0) + (f ? FRAC[f[0]] : 0);
  }
  function tipoUnidad(resto) {
    const u = resto.trim().toLowerCase();
    if (/^(g|gr|grs|gramos?|ml|cl|dl)\b/.test(u)) return 'fino';
    if (/^(kg|kilos?|l|litros?)\b/.test(u)) return 'decimal';
    return 'medio';
  }
  function redondear(v, tipo, resto) {
    if (tipo === 'fino') {
      if (v >= 200) return String(Math.round(v / 10) * 10);
      if (v >= 20) return String(Math.round(v / 5) * 5);
      return String(Math.max(1, Math.round(v)));
    }
    if (tipo === 'decimal') return (Math.round(v * 10) / 10).toLocaleString('es-ES', { maximumFractionDigits: 1 });
    // Medias solo en cantidades pequeñas o en cucharadas, vasos, tazas…: «2½ huevos» se queda en 2.
    const medias = v < 2 || /^(cucharad|cucharadit|vasos?|tazas?|cazos?|latas?|botes?|sobres?|pizcas?)/i.test((resto || '').trim());
    const m = medias ? Math.max(0.5, Math.round(v * 2) / 2) : Math.max(1, Math.round(v));
    const ent = Math.floor(m);
    return (ent ? String(ent) : '') + (m - ent ? '½' : '');
  }
  function escalar(ing, factor) {
    if (!ing || factor === 1) return ing;
    const m = ing.match(RE_CANT);
    if (!m) return ing;
    const resto = ing.slice(m[0].length);
    const tipo = tipoUnidad(resto);
    const a = redondear(aNumero(m[1]) * factor, tipo, resto);
    const b = m[3] ? '-' + redondear(aNumero(m[3]) * factor, tipo, resto) : '';
    return a + b + m[0].match(/\s*$/)[0] + resto;
  }
  const basePersonas = (r) => { const m = (r.raciones || '').match(/\d+/); return m ? +m[0] : 0; };

  /* ---------- lista de la compra ---------- */
  // Secciones con los nombres que usa Mercadona, en un orden razonable para recorrer la tienda.
  const SECCIONES = ['Fruta y verdura', 'Panadería y pastelería', 'Carne', 'Marisco y pescado', 'Charcutería y quesos',
    'Huevos, leche y mantequilla', 'Postres y yogures', 'Aceite, especias y salsas', 'Arroz, legumbres y pasta',
    'Conservas, caldos y cremas', 'Azúcar, caramelos y chocolate', 'Aperitivos', 'Bodega', 'Otros'];
  const [FV, PAN, CAR, PES, CHQ, HUE, YOG, ACE, ARR, CON, AZU, APE, BOD] = SECCIONES;
  // [qué buscar en el ingrediente (sin tildes), producto, sección, ¿básico que suele haber en casa?, palabra para el buscador]
  // El orden importa: lo más concreto primero («tomate frito» antes que «tomate», «pimentón» antes que «pimiento»).
  const PRODUCTOS = [
    [/agua de azahar/, 'Agua de azahar', PAN],
    [/tomate frito|tomate ida/, 'Tomate frito', CON],
    [/pure de patata/, 'Puré de patata', CON],
    [/caldo de pescado|fume|fumet/, 'Caldo de pescado (fumet)', CON, false, 'caldo pescado'],
    [/caldo de pollo/, 'Caldo de pollo', CON],
    [/caldo de (carne|verdura)/, 'Caldo de carne o de verduras', CON, false, 'caldo'],
    [/\bpasas\b/, 'Pasas', APE],
    [/limon para limpiar/, 'Limones', FV, false, 'limón'],
    [/carne picada/, 'Carne picada', CAR],
    [/\bagua\b/, null],
    [/tinta de calamar/, 'Tinta de calamar', PES],
    [/sepia|jibia/, 'Sepia', PES],
    [/calamar|chipiron|chopito/, 'Calamares o chipirones', PES, false, 'calamar'],
    [/almeja/, 'Almejas', PES],
    [/mejillon/, 'Mejillones', PES],
    [/gamba/, 'Gambas', PES],
    [/bacalao/, 'Bacalao', PES],
    [/caballa/, 'Caballa', PES],
    [/merluza|pescadilla/, 'Merluza o pescadilla', PES, false, 'merluza'],
    [/\brape\b/, 'Rape', PES],
    [/salmon ahumado/, 'Salmón ahumado', PES],
    [/anchoa/, 'Anchoas', CON],
    [/\batun|bonito/, 'Atún en lata', CON, false, 'atún'],
    [/\bpescado\b/, 'Pescado', PES],
    [/callos|menudo/, 'Callos', CAR],
    [/\brabo\b/, 'Rabo de toro o de ternera', CAR, false, 'rabo'],
    [/ossobuco/, 'Ossobuco de ternera', CAR, false, 'ossobuco'],
    [/codillos? salmuer|codillos\b/, 'Codillo', CAR],
    [/hueso o codillo de jamon|hueso de jamon/, 'Hueso de jamón', CHQ],
    [/hueso/, 'Hueso para caldo', CAR, false, 'hueso caldo'],
    [/lomo de cerdo/, 'Lomo de cerdo', CAR],
    [/solomillo/, 'Solomillo de ternera', CAR],
    [/cordero/, 'Cordero', CAR],
    [/perdic|codorni/, 'Perdices o codornices', CAR, false, 'codorniz'],
    [/pollo/, 'Carcasas de pollo', CAR, false, 'carcasa pollo'],
    [/morcillo|carne de segunda|fada|costilla de vacuno/, 'Carne de vacuno para guisar', CAR, false, 'ternera guisar'],
    [/chorizo/, 'Chorizo', CHQ],
    [/jamon york/, 'Jamón york', CHQ, false, 'jamón cocido'],
    [/taquitos de jamon/, 'Taquitos de jamón', CHQ],
    [/jamon/, 'Jamón serrano', CHQ],
    [/queso.*(parmesano|grana)|(parmesano|grana padano)/, 'Queso grana padano o parmesano', CHQ, false, 'grana padano'],
    [/filadelfia|queso crema|queso de untar/, 'Queso crema', CHQ],
    [/queso/, 'Queso en lonchas', CHQ],
    [/huevo|yema/, 'Huevos', HUE],
    [/leche evaporada|nata/, 'Nata para cocinar o leche evaporada', HUE, false, 'nata cocinar'],
    [/leche/, 'Leche', HUE],
    [/mantequilla/, 'Mantequilla', HUE],
    [/yogurt? natural/, 'Yogur natural', YOG, false, 'yogur natural'],
    [/mayonesa/, 'Mayonesa', ACE],
    [/mostaza/, 'Mostaza', ACE],
    [/worcester/, 'Salsa Worcestershire', ACE, false, 'salsa worcestershire'],
    [/tabasco/, 'Tabasco', ACE],
    [/vinagre balsamico/, 'Vinagre balsámico', ACE],
    [/vinagre/, 'Vinagre', ACE, true],
    [/aceite|\baove\b/, 'Aceite de oliva', ACE, true],
    [/sal y pimienta/, 'Sal y pimienta', ACE, true, 'pimienta'],
    [/pimenton/, 'Pimentón', ACE],
    [/pimienta/, 'Pimienta', ACE, true],
    [/^no sal\b/, null],
    [/\bsal\b/, 'Sal', ACE, true],
    [/azafran|colorante/, 'Azafrán o colorante', ACE, false, 'azafrán'],
    [/laurel/, 'Laurel', ACE, true],
    [/nuez moscada/, 'Nuez moscada', ACE],
    [/comino/, 'Comino', ACE],
    [/cilantro/, 'Cilantro en grano', ACE, false, 'cilantro'],
    [/clavo/, 'Clavo', ACE],
    [/ajo en polvo/, 'Ajo en polvo', ACE],
    [/especias/, 'Especias', ACE],
    [/romero|tomillo/, 'Tomillo o romero', ACE, false, 'tomillo'],
    [/\bmalta\b/, 'Malta', PAN],
    [/alcaparra/, 'Alcaparras', CON],
    [/aceituna/, 'Aceitunas', CON],
    [/piquillo/, 'Pimientos del piquillo', CON],
    [/chucrut/, 'Chucrut', CON],
    [/pimientos? secos?|nora/, 'Ñoras (pimientos secos)', ACE, false, 'ñora'],
    [/(bote|cocidas?).*judias|judias blancas cocidas|bote de judias/, 'Judías blancas cocidas (bote)', CON, false, 'alubia cocida'],
    [/judias/, 'Judías blancas', ARR, false, 'alubia blanca'],
    [/garbanzo/, 'Garbanzos', ARR],
    [/lenteja|legumbre/, 'Legumbres', ARR],
    [/arroz/, 'Arroz', ARR],
    [/espagueti/, 'Espaguetis', ARR],
    [/canelon/, 'Placas de canelones', ARR, false, 'canelones'],
    [/pasta brisa|hojaldre/, 'Masa brisa u hojaldre', PAN, false, 'masa hojaldre'],
    [/semola/, 'Sémola de trigo', PAN],
    [/harina/, 'Harina', PAN, true],
    [/levadura/, 'Levadura', PAN],
    [/pan rallado/, 'Pan rallado', PAN],
    [/english muffin|pan de molde|volovan/, 'Pan de molde', PAN],
    [/\bpan\b/, 'Pan', PAN],
    [/azucar/, 'Azúcar', AZU, true],
    [/\bmiel\b/, 'Miel', AZU],
    [/mermelada/, 'Mermelada', AZU],
    [/sirope/, 'Sirope de arce', AZU],
    [/almendra/, 'Almendras', APE],
    [/pinones/, 'Piñones', APE],
    [/vino blanco/, 'Vino blanco', BOD],
    [/vino tinto/, 'Vino tinto', BOD],
    [/jerez|vino anejo/, 'Vino de Jerez', BOD],
    [/cebolla tierna|cebolleta/, 'Cebolleta', FV],
    [/tomate/, 'Tomates', FV, false, 'tomate'],
    [/cebolla/, 'Cebollas', FV, false, 'cebolla'],
    [/\bajos?\b/, 'Ajos', FV, false, 'ajo'],
    [/pimiento/, 'Pimientos', FV, false, 'pimiento'],
    [/patata/, 'Patatas', FV, false, 'patata'],
    [/zanahoria/, 'Zanahorias', FV, false, 'zanahoria'],
    [/puerro/, 'Puerros', FV, false, 'puerro'],
    [/calabacin/, 'Calabacín', FV],
    [/berenjena/, 'Berenjenas', FV, false, 'berenjena'],
    [/calabaza/, 'Calabaza', FV],
    [/\bapio\b/, 'Apio', FV],
    [/\bnabo/, 'Nabo', FV],
    [/coliflor/, 'Coliflor', FV],
    [/acelga/, 'Acelgas', FV],
    [/espinaca/, 'Espinacas', FV],
    [/alcachofa/, 'Alcachofas', FV],
    [/esparrago/, 'Espárragos trigueros', FV],
    [/hinojo/, 'Hinojos', FV, false, 'hinojo'],
    [/endivia/, 'Endivias', FV],
    [/rucula/, 'Rúcula', FV],
    [/canonigo/, 'Canónigos', FV],
    [/lechuga|brotes/, 'Lechuga o brotes tiernos', FV, false, 'lechuga'],
    [/limon/, 'Limones', FV, false, 'limón'],
    [/naranja/, 'Naranjas', FV, false, 'naranja'],
    [/manzana/, 'Manzanas', FV, false, 'manzana'],
    [/melocoton/, 'Melocotones', FV, false, 'melocotón'],
    [/perejil/, 'Perejil', FV],
    [/hierbabuena|menta/, 'Hierbabuena o menta', FV, false, 'hierbabuena']
  ];
  // Líneas que no son ingredientes (títulos como «Para la bechamel:» o restos de una línea anterior).
  const noEsIngrediente = (t) => /^para\b|:\s*$|^(alino|salsa)\.?$/i.test(sinTildes(t).trim());

  const PALABRAS_N = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, media: 0.5, medio: 0.5 };
  const RE_UNIDAD = /^(kg|kilos?|g|gr|grs|gramos?|ml|cl|l|litros?|cucharadas? (?:soperas?|de postre|pequenas?)|cucharadas?|cucharaditas?|cucharas? (?:grandes?)?|cucharas?|vasos?|botes?|latas?|latitas?|bolsas?|bolsitas?|sobres?|manojos?|dientes?|ramas?|ramitas?|hojas?|trozos?|rebanadas?|lomos?|filetes?|rodajas?|punados?|medidas?|granos?|paquetes?|cajas?|pizcas?|chorros?|chorritos?)\b\.?/;
  // Cantidad y unidad de una línea ya ajustada a las personas: «2 dientes de ajo» → { n: 2, unidad: 'dientes', texto: '2 dientes' }
  function cantidadDe(linea) {
    let t = String(linea).trim(), n = null;
    const m = t.match(RE_CANT);
    const fr = t.match(/^(\d+)\/(\d+)/);
    if (fr) { n = +fr[1] / +fr[2]; t = t.slice(fr[0].length).trim(); }
    else if (m) { n = aNumero(m[1]); t = t.slice(m[0].length).trim(); if (m[3]) n = aNumero(m[3]); }
    else {
      const w = sinTildes(t).match(/^(un|una|uno|dos|tres|cuatro|cinco|seis|media|medio)\b/);
      if (w) { n = PALABRAS_N[w[1]]; t = t.slice(w[0].length).trim(); }
    }
    if (n == null) return { n: null, unidad: '', texto: '' };
    t = t.replace(/^de\s+/i, '');
    const u = sinTildes(t).match(RE_UNIDAD);
    let unidad = '';
    if (u) unidad = t.slice(0, u[0].length).replace(/\.$/, '').trim().toLowerCase();
    const texto = (fr ? fr[0] : m ? m[0].trim() : fNum(n)) + (unidad ? ' ' + unidad : '');
    return { n, unidad, texto: texto.replace(/\s+/g, ' ') };
  }
  function clasificar(linea) {
    const t = sinTildes(linea);
    for (const p of PRODUCTOS) {
      if (p[0].test(t)) return p[1] ? { nombre: p[1], seccion: p[2], basico: !!p[3], buscar: p[4] || p[1].toLowerCase() } : null;
    }
    return undefined;
  }
  const fNum = (v) => {
    const ent = Math.floor(v + 1e-9), resto = v - ent;
    const fr = Math.abs(resto - 0.5) < 0.01 ? '½' : Math.abs(resto - 0.25) < 0.01 ? '¼' : Math.abs(resto - 0.75) < 0.01 ? '¾' : '';
    if (fr || resto < 0.01) return (ent ? String(ent) : '') + fr || '0';
    return v.toLocaleString('es-ES', { maximumFractionDigits: 2 });
  };
  const unidadBase = (u) => sinTildes(u).replace(/s\b/g, '').replace(/^(gr|gramo)$/, 'g').replace(/^kilo$/, 'kg').replace(/^litro$/, 'l');

  const compra = (() => {
    let d;
    try { d = JSON.parse(leer('recetas-compra') || 'null'); } catch (e) { d = null; }
    d = Object.assign({ recetas: [], hechos: {}, extra: [], modo: 'recetas' }, d || {});
    const guardar = () => { escribir('recetas-compra', JSON.stringify(d)); pintarCuentaCompra(); };
    return {
      datos: () => d,
      tiene: (id) => d.recetas.some((x) => x.id === id),
      cuantas: () => d.recetas.filter((x) => recetas.some((r) => r.id === x.id)).length + d.extra.length,
      poner(id, personas) { const x = d.recetas.find((y) => y.id === id); if (x) x.personas = personas; else d.recetas.push({ id, personas }); guardar(); },
      quitar(id) { d.recetas = d.recetas.filter((x) => x.id !== id); Object.keys(d.hechos).forEach((k) => { if (k.startsWith('r:' + id + ':')) delete d.hechos[k]; }); guardar(); },
      marcar(k, si) { if (si) d.hechos[k] = 1; else delete d.hechos[k]; guardar(); },
      hecho: (k) => !!d.hechos[k],
      anadir(t) { t = String(t || '').trim().slice(0, 120); if (t) { d.extra.push(t); guardar(); } },
      quitarExtra(i) { d.extra.splice(i, 1); guardar(); },
      modo(m) { if (m) { d.modo = m; guardar(); } return d.modo; },
      vaciar() { d = { recetas: [], hechos: {}, extra: [], modo: d.modo }; guardar(); },
      limpiarHechos() { d.hechos = {}; guardar(); }
    };
  })();
  function pintarCuentaCompra() {
    const b = document.getElementById('cuenta-compra');
    if (!b) return;
    const n = compra.cuantas();
    b.textContent = n || '';
    b.hidden = !n;
  }

  // Lo que hay que comprar de cada receta, ya ajustado a las personas elegidas.
  function lineasDe(x) {
    const r = recetas.find((y) => y.id === x.id);
    if (!r) return null;
    const base = basePersonas(r);
    const factor = base && x.personas ? x.personas / base : 1;
    return { r, base, lineas: (r.ingredientes || []).map((i, k) => ({ k, texto: escalar(i, factor) })).filter((l) => l.texto && l.texto.trim() && !noEsIngrediente(l.texto)) };
  }

  // Lista para Mercadona: todo junto, por producto y por sección.
  function listaMercadona() {
    const prod = {};
    const meter = (texto, receta, k) => {
      const c = clasificar(texto);
      if (c === null) return; // agua, «no sal»…
      if (c === undefined && /^[a-zñáéíóú]/.test(texto.trim()) && texto.trim().split(/\s+/).length <= 3) return; // resto de una línea anterior
      const info = c || { nombre: mayus(texto.replace(/\.$/, '')), seccion: 'Otros', basico: false, buscar: texto };
      const p = prod[info.nombre] || (prod[info.nombre] = Object.assign({ usos: [] }, info));
      p.usos.push({ receta, cant: cantidadDe(texto), original: texto, k });
    };
    compra.datos().recetas.forEach((x) => { const l = lineasDe(x); if (l) l.lineas.forEach((li) => meter(li.texto, l.r.titulo)); });
    compra.datos().extra.forEach((t) => meter(t, ''));
    Object.values(prod).forEach((p) => {
      // Si todas las cantidades tienen la misma unidad, se suman.
      const us = p.usos;
      const misma = us.every((u) => u.cant.n != null) && new Set(us.map((u) => unidadBase(u.cant.unidad))).size === 1;
      if (misma) p.total = fNum(us.reduce((s, u) => s + u.cant.n, 0)) + (us[0].cant.unidad ? ' ' + us[0].cant.unidad : '');
      else p.total = '';
    });
    const secciones = SECCIONES.map((s) => ({ s, items: Object.values(prod).filter((p) => p.seccion === s && !p.basico).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) }))
      .filter((x) => x.items.length);
    const basicos = Object.values(prod).filter((p) => p.basico).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    return { secciones, basicos };
  }
  const urlMercadona = (q) => 'https://tienda.mercadona.es/search-results?query=' + encodeURIComponent(q);

  /* ---------- tiempos de los pasos: «10 minutos», «media hora», «de 15 a 20mins»… se convierten en botones ---------- */
  const PALABRAS = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
    quince: 15, veinte: 20, veinticinco: 25, treinta: 30, cuarenta: 40, 'cuarenta y cinco': 45, cincuenta: 50, sesenta: 60, noventa: 90 };
  const NUM_T = '(\\d+(?:[.,]\\d+)?|' + Object.keys(PALABRAS).sort((a, b) => b.length - a.length).join('|') + ')';
  const RE_TIEMPO = new RegExp(
    '\\b(?:una|1)\\s+hora\\s+y\\s+media\\b|\\bmedia\\s+hora\\b|¾\\s+de\\s+hora\\b|\\b(?:un\\s+)?cuarto\\s+de\\s+hora\\b|\\bun\\s+par\\s+de\\s+minutos\\b|' +
    '\\b' + NUM_T + '(?:\\s*(?:a|o|-|–)\\s*' + NUM_T + ')?\\s*(minutos?\\b|mins?\\b\\.?|m\\b\\.?|horas?\\b)', 'gi');
  const aCifra = (t) => { t = t.toLowerCase(); return PALABRAS[t] != null ? PALABRAS[t] : parseFloat(t.replace(',', '.')); };
  function minutosDe(m) {
    const t = m[0].toLowerCase();
    if (/hora\s+y\s+media/.test(t)) return 90;
    if (/media\s+hora/.test(t)) return 30;
    if (/¾/.test(t)) return 45;
    if (/cuarto/.test(t)) return 15;
    if (/par\s+de/.test(t)) return 2;
    const n = aCifra(m[1]);
    return /^h/i.test(m[3]) ? n * 60 : n;
  }
  function conTiempos(texto, conBotones) {
    texto = String(texto || '');
    if (!conBotones) return esc(texto);
    let out = '', i = 0, m;
    RE_TIEMPO.lastIndex = 0;
    while ((m = RE_TIEMPO.exec(texto))) {
      const min = minutosDe(m);
      if (!(min > 0 && min <= 360)) continue; // «48 horas» de remojo no es un temporizador
      out += esc(texto.slice(i, m.index)) +
        '<button type="button" class="tiempo" data-min="' + min + '" title="Poner un temporizador de ' + esc(duracion(min)) + '">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.5M9.5 3h5"/></svg>' + esc(m[0]) + '</button>';
      i = m.index + m[0].length;
    }
    return out + esc(texto.slice(i));
  }
  function duracion(min) {
    if (min < 60) return min + ' min';
    const h = Math.floor(min / 60), r = Math.round(min % 60);
    return h + ' h' + (r ? ' ' + r + ' min' : '');
  }

  /* opts: { personas, cocina, hechos (Set) } — solo en la vista de la receta */
  function hojaHTML(r, opts) {
    opts = opts || {};
    const base = basePersonas(r);
    const personas = opts.personas || base;
    const factor = base && personas ? personas / base : 1;
    // En la revisión de un cambio se marcan las líneas que cambian.
    const clase = (t) => opts.resaltar && opts.resaltar.has(String(t)) ? ' class="cambio"' : '';
    const marca = (k) => opts.cocina ? ' data-k="' + k + '" role="checkbox" tabindex="0" aria-checked="' + !!(opts.hechos && opts.hechos.has(k)) + '"' + (opts.hechos && opts.hechos.has(k) ? ' class="hecho"' : '') : '';
    const ing = r.ingredientes || [];
    let pasosHTML = '';
    let lista = [];
    let n = 1;
    let np = 0;
    const cerrar = () => {
      if (lista.length) { pasosHTML += '<ol start="' + n + '">' + lista.map((p) => '<li' + marca('p' + np++) + clase(p) + '>' + conTiempos(p, opts.herramientas) + '</li>').join('') + '</ol>'; n += lista.length; lista = []; }
    };
    (r.pasos || []).forEach((p) => {
      if (p && typeof p === 'object') {
        cerrar();
        if (p.reinicia) n = 1;
        pasosHTML += '<p class="nota' + (clase(p.nota) ? ' cambio' : '') + '">' + esc(p.nota) + '</p>';
      } else if (p) lista.push(p);
    });
    cerrar();
    const raciones = factor !== 1 ? (r.raciones || '').replace(/\d+/, personas) : (r.raciones || 'Ingredientes:');
    const herr = opts.herramientas
      ? '<div class="herr">' +
          (base ? '<div class="personas" role="group" aria-label="Personas"><span>Personas</span>' +
            '<button type="button" class="paso-n" data-d="-1" aria-label="Menos personas"' + (personas <= 1 ? ' disabled' : '') + '>−</button>' +
            '<output aria-live="polite">' + personas + '</output>' +
            '<button type="button" class="paso-n" data-d="1" aria-label="Más personas"' + (personas >= 40 ? ' disabled' : '') + '>+</button></div>' +
            (personas !== base ? '<button type="button" class="btn quiet restablecer">↺ Volver a ' + base + '</button>' : '') : '') +
          '<span class="herr-der">' + corazon(r.id, 'btn fav-btn') +
          '<button type="button" class="btn cocina-btn" aria-pressed="' + !!opts.cocina + '">' + (opts.cocina ? '✓ Modo cocina' : 'Modo cocina') + '</button></span>' +
        '</div>'
      : '';
    return '<article class="sheet' + (opts.cocina ? ' cocinando' : '') + '">' +
      '<div class="who"><span>' + esc(r.autor) + '</span>' + (r.categoria ? '<span class="cat">' + esc(r.categoria) + '</span>' : '') + '</div>' +
      '<h1 class="serif' + (clase(r.titulo) ? ' cambio' : '') + '">' + esc(r.titulo) + '</h1>' +
      herr +
      (opts.cocina ? '<p class="aviso-cocina small">Toca un ingrediente o un paso para tacharlo.' + (pantallaEncendida ? ' La pantalla no se apagará.' : '') + '</p>' : '') +
      '<div class="cols">' +
        '<div class="ing">' +
          '<p' + clase(raciones) + '>' + esc(raciones) + '</p><p class="dash">—</p>' +
          '<ul>' + ing.map((i, k) => i ? '<li' + marca('i' + k) + clase(i) + '>' + esc(escalar(i, factor)) + '</li>' : '<li class="gap" aria-hidden="true"></li>').join('') + '</ul>' +
          (factor !== 1 ? '<p class="ajuste small">Cantidades calculadas para ' + personas + ' y redondeadas: revísalas a ojo. Los pasos no cambian.</p>' : '') +
        '</div>' +
        '<div class="prep">' +
          (r.intro || []).map((p) => '<p class="intro' + (clase(p) ? ' cambio' : '') + '">' + conTiempos(p, opts.herramientas) + '</p>').join('') +
          pasosHTML +
          ((r.notas || []).length ? '<div class="notas">' + r.notas.map((p) => '<p' + clase(p) + '>' + conTiempos(p, opts.herramientas) + '</p>').join('') + '</div>' : '') +
        '</div>' +
      '</div>' +
    '</article>';
  }

  /* ---------- estado de la receta abierta: personas, modo cocina y lo tachado ---------- */
  let modoCocina = false;
  let pantallaEncendida = false;
  let bloqueoPantalla = null;
  const enCocina = { id: '', personas: 0, hechos: new Set() };
  async function mantenerPantalla(si) {
    try {
      if (si && 'wakeLock' in navigator) {
        bloqueoPantalla = await navigator.wakeLock.request('screen');
        pantallaEncendida = true;
        bloqueoPantalla.addEventListener('release', () => { pantallaEncendida = false; });
      } else if (!si && bloqueoPantalla) { await bloqueoPantalla.release(); bloqueoPantalla = null; pantallaEncendida = false; }
    } catch (e) { pantallaEncendida = false; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && modoCocina && ruta().vista === 'receta') mantenerPantalla(true);
  });

  function fotosHTML(r, alt) {
    const fotos = (r.fotos || []).filter(urlSegura);
    if (!fotos.length) return '<p class="nophoto small">Esta receta aún no tiene foto.</p>';
    return '<div class="photos">' + fotos.map((f) => '<img src="' + esc(f) + '" alt="' + esc(alt || r.titulo) + '">').join('') + '</div>';
  }

  /* Anterior / siguiente: en el orden del libro, o dentro de lo que se estaba mirando en el índice (una categoría, las favoritas…). */
  function vecinas(r) {
    let lista = hayFiltro() ? listaFiltrada() : recetas;
    let dentro = hayFiltro() && lista.length > 1 && lista.some((x) => x.id === r.id);
    if (!dentro) lista = recetas;
    const i = lista.findIndex((x) => x.id === r.id);
    return { ant: lista[i - 1], sig: lista[i + 1], dentro };
  }
  function pasarPagina(r) {
    const v = vecinas(r);
    if (!v.ant && !v.sig) return '';
    const que = v.dentro ? (filtro.fav ? 'en tus favoritas' : filtro.cat && !filtro.autor && !filtro.q.trim() ? 'en ' + filtro.cat.toLowerCase() : 'en tu búsqueda') : '';
    return '<nav class="pasar" aria-label="Pasar página">' +
      (v.ant ? '<a href="' + enlace('receta', v.ant.id) + '" rel="prev" data-tecla="ArrowLeft"><span class="small muted">← Anterior</span><span class="t">' + esc(v.ant.titulo) + '</span></a>' : '<span></span>') +
      (v.sig ? '<a href="' + enlace('receta', v.sig.id) + '" rel="next" data-tecla="ArrowRight" class="sig"><span class="small muted">Siguiente →</span><span class="t">' + esc(v.sig.titulo) + '</span></a>' : '<span></span>') +
      (que ? '<p class="small muted pasar-que">Pasando páginas ' + esc(que) + '</p>' : '') +
    '</nav>';
  }
  // Con el teclado (flechas) o deslizando el dedo en la tableta.
  document.addEventListener('keydown', (e) => {
    if (ruta().vista !== 'receta' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable], .dialogo')) return;
    const a = document.querySelector('.pasar [data-tecla="' + e.key + '"]');
    if (a) { e.preventDefault(); location.hash = a.getAttribute('href'); }
  });
  let toque = null;
  document.addEventListener('touchstart', (e) => {
    toque = e.touches.length === 1 && ruta().vista === 'receta' && !e.target.closest('.relojes') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!toque) return;
    const dx = e.changedTouches[0].clientX - toque.x, dy = e.changedTouches[0].clientY - toque.y;
    const rapido = Date.now() - toque.t < 700;
    toque = null;
    if (!rapido || Math.abs(dx) < 90 || Math.abs(dy) > Math.abs(dx) * 0.5) return;
    const a = document.querySelector('.pasar [data-tecla="' + (dx < 0 ? 'ArrowRight' : 'ArrowLeft') + '"]');
    if (a) location.hash = a.getAttribute('href');
  }, { passive: true });

  // Para imprimir: las recetas muy largas llevan la letra un poco más pequeña, como en el libro, para que quepan en una hoja.
  const largoTexto = (r) => [].concat(r.intro || [], r.notas || [], (r.pasos || []).map((p) => (p && typeof p === 'object') ? p.nota : p)).join('').length;

  // Dirección pública de la web (dentro de Claude se usa la de GitHub, que es la que tiene la familia).
  const WEB = CFG.web || (/\.github\.io$/.test(location.hostname) ? location.origin + location.pathname.replace(/[^/]*$/, '') : 'https://perico3838.github.io/Recetas/');
  // Las recetas del libro tienen su propia página (r/<id>) para que en WhatsApp salgan su foto y su título.
  const enlacePublico = (r) => r.deLibro && libro.some((x) => x.id === r.id) ? WEB + 'r/' + r.id : WEB + '#receta-' + encodeURIComponent(r.id);
  const compartirReceta = (r) => contar('compartir', r.id) || compartir(r.titulo, r.titulo + (r.autor ? ' · receta de ' + r.autor : ''), enlacePublico(r));

  const ICONO_CESTA = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2l2.2 10.2a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.5L20.5 8H6.2"/><circle cx="10" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/></svg>';

  function vistaCompra() {
    document.title = 'Lista de la compra · Recetas de cocina familiares';
    const d = compra.datos();
    const modo = d.modo === 'mercadona' ? 'mercadona' : 'recetas';
    const filas = d.recetas.map((x) => ({ x, l: lineasDe(x) })).filter((f) => f.l);
    const vacia = !filas.length && !d.extra.length;
    const caja = (k, contenido, extraClase) =>
      '<li class="item' + (compra.hecho(k) ? ' hecho' : '') + (extraClase ? ' ' + extraClase : '') + '"><label><input type="checkbox" data-k="' + esc(k) + '"' + (compra.hecho(k) ? ' checked' : '') + '><span class="texto">' + contenido + '</span></label>';
    let cuerpo = '';
    if (modo === 'recetas') {
      cuerpo = filas.map(({ x, l }) =>
        '<section class="grupo"><h2 class="serif"><a href="' + enlace('receta', x.id) + '">' + esc(l.r.titulo) + '</a></h2>' +
        '<ul class="items">' + l.lineas.map((li) => caja('r:' + x.id + ':' + li.k, esc(li.texto)) + '</li>').join('') + '</ul></section>').join('') +
        (d.extra.length ? '<section class="grupo"><h2 class="serif">Otras cosas</h2><ul class="items">' +
          d.extra.map((t, i) => caja('e:' + t, esc(t)) + '<button type="button" class="quitar-extra" data-i="' + i + '" aria-label="Quitar ' + esc(t) + '">×</button></li>').join('') + '</ul></section>' : '');
    } else {
      const m = listaMercadona();
      const fila = (p) => caja('m:' + p.nombre,
        '<span class="prod">' + esc(p.nombre) + '</span>' + (p.total ? ' <span class="total">' + esc(p.total) + '</span>' : '') +
        '<span class="det">' + p.usos.map((u) => esc([p.usos.length === 1 && p.total ? '' : u.cant.texto, u.receta || 'añadido por ti'].filter(Boolean).join(' · '))).join('<br>') + '</span>') +
        '<a class="buscar" href="' + esc(urlMercadona(p.buscar)) + '" target="_blank" rel="noopener" aria-label="Buscar ' + esc(p.nombre) + ' en Mercadona">Buscar</a></li>';
      cuerpo = '<p class="small muted ayuda">Todo junto y ordenado por las secciones de Mercadona. Si un ingrediente sale en varias recetas, se suma. «Buscar» lo abre en la web de Mercadona.</p>' +
        m.secciones.map((s) => '<section class="grupo"><h2 class="caps">' + esc(s.s) + '</h2><ul class="items">' + s.items.map(fila).join('') + '</ul></section>').join('') +
        (m.basicos.length ? '<section class="grupo basicos"><h2 class="caps">Lo básico: mira si te falta</h2><ul class="items">' + m.basicos.map(fila).join('') + '</ul></section>' : '');
    }
    $app.innerHTML =
      '<div class="compra">' +
        '<p class="caps volver"><a href="#inicio">← Índice</a></p>' +
        '<h1 class="serif">Lista de la compra</h1>' +
        (vacia
          ? '<p class="vacia">Todavía no hay nada. Abre una receta, elige para cuántas personas y pulsa <b>«Añadir a la lista de la compra»</b>.</p>' +
            '<p><a class="btn" href="#inicio">Ver las recetas</a></p>'
          : '<div class="pestanas" role="tablist" aria-label="Tipo de lista">' +
              '<button type="button" role="tab" data-modo="recetas" aria-selected="' + (modo === 'recetas') + '">Por recetas</button>' +
              '<button type="button" role="tab" data-modo="mercadona" aria-selected="' + (modo === 'mercadona') + '">Para Mercadona</button>' +
            '</div>' +
            (filas.length ? '<div class="en-lista">' + filas.map(({ x, l }) =>
              '<div class="chip-receta"><span class="t">' + esc(l.r.titulo) + '</span>' +
              (l.base ? '<span class="personas mini" role="group" aria-label="Personas para ' + esc(l.r.titulo) + '">' +
                '<button type="button" data-id="' + esc(x.id) + '" data-d="-1" aria-label="Menos personas"' + (x.personas <= 1 ? ' disabled' : '') + '>−</button>' +
                '<output>' + x.personas + ' pers.</output>' +
                '<button type="button" data-id="' + esc(x.id) + '" data-d="1" aria-label="Más personas"' + (x.personas >= 40 ? ' disabled' : '') + '>+</button></span>' : '') +
              '<button type="button" class="quitar" data-quitar="' + esc(x.id) + '" aria-label="Quitar ' + esc(l.r.titulo) + ' de la lista">×</button></div>').join('') + '</div>' : '') +
            cuerpo) +
        '<form class="extra" id="f-extra"><input class="input" id="extra-t" maxlength="120" placeholder="Añadir algo más (por ejemplo, papel de cocina)" aria-label="Añadir algo más a la lista"><button class="btn" type="submit">Añadir</button></form>' +
        (vacia ? '' : '<div class="form-actions acciones-compra">' +
          '<button type="button" class="btn solid" id="compartir-lista">' + ICONO_COMPARTIR + 'Compartir la lista</button>' +
          '<button type="button" class="btn" id="desmarcar">Desmarcar todo</button>' +
          '<button type="button" class="btn quiet" id="vaciar">Vaciar la lista</button></div>' +
          '<p class="small muted">La lista se guarda en este móvil u ordenador. Lo que vas tachando no se comparte.</p>') +
      '</div>';

    const $c = $app.querySelector('.compra');
    $c.addEventListener('change', (e) => {
      const k = e.target.dataset && e.target.dataset.k;
      if (!k) return;
      compra.marcar(k, e.target.checked);
      e.target.closest('.item').classList.toggle('hecho', e.target.checked);
    });
    $c.addEventListener('click', async (e) => {
      if (e.target.closest('a.buscar')) contar('mercadona-buscar');
      const t = e.target.closest('[data-modo]');
      if (t) { compra.modo(t.dataset.modo); vistaCompra(); return; }
      const p = e.target.closest('[data-d][data-id]');
      if (p) {
        const x = compra.datos().recetas.find((y) => y.id === p.dataset.id);
        if (x) { compra.poner(x.id, Math.min(40, Math.max(1, x.personas + +p.dataset.d))); vistaCompra(); }
        const igual = $app.querySelector('[data-id="' + p.dataset.id + '"][data-d="' + p.dataset.d + '"]');
        if (igual && !igual.disabled) igual.focus();
        return;
      }
      const q = e.target.closest('[data-quitar]');
      if (q) { compra.quitar(q.dataset.quitar); vistaCompra(); return; }
      const qe = e.target.closest('.quitar-extra');
      if (qe) { compra.quitarExtra(+qe.dataset.i); vistaCompra(); return; }
      if (e.target.closest('#desmarcar')) { compra.limpiarHechos(); vistaCompra(); return; }
      if (e.target.closest('#vaciar')) {
        if (await preguntar('¿Vaciar la lista de la compra? Se quitan todas las recetas y lo que hayas añadido.', 'Vaciar', true)) { compra.vaciar(); vistaCompra(); }
        return;
      }
      if (e.target.closest('#compartir-lista')) { contar('compra-compartir'); compartir('Lista de la compra', textoLista(), ''); }
    });
    document.getElementById('f-extra').addEventListener('submit', (e) => {
      e.preventDefault();
      const i = document.getElementById('extra-t');
      compra.anadir(i.value);
      vistaCompra();
      const n = document.getElementById('extra-t'); if (n) n.focus();
    });
  }

  // La lista como texto para mandarla (solo lo que queda por comprar).
  function textoLista() {
    const d = compra.datos();
    const out = [];
    if (d.modo === 'mercadona') {
      out.push('Lista de la compra para Mercadona');
      const m = listaMercadona();
      const linea = (p) => compra.hecho('m:' + p.nombre) ? null : '- ' + p.nombre + (p.total ? ': ' + p.total : '');
      m.secciones.forEach((s) => { const ls = s.items.map(linea).filter(Boolean); if (ls.length) out.push('', s.s.toUpperCase(), ...ls); });
      const bs = m.basicos.map(linea).filter(Boolean);
      if (bs.length) out.push('', 'LO BÁSICO (MIRA SI TE FALTA)', ...bs);
    } else {
      out.push('Lista de la compra');
      d.recetas.forEach((x) => {
        const l = lineasDe(x); if (!l) return;
        const ls = l.lineas.filter((li) => !compra.hecho('r:' + x.id + ':' + li.k)).map((li) => '- ' + li.texto);
        if (ls.length) out.push('', l.r.titulo + (l.base ? ' (' + x.personas + ' personas)' : ''), ...ls);
      });
      const es = d.extra.filter((t) => !compra.hecho('e:' + t)).map((t) => '- ' + t);
      if (es.length) out.push('', 'Otras cosas', ...es);
    }
    return out.join('\n');
  }

  /* ---------- el libro en PDF: portada, índice y una receta por página, como el libro ---------- */
  const PDF_LIBRO = 'https://github.com/Perico3838/Recetas/releases/download/libro/recetas-de-cocina-familiares.pdf';
  const OTRAS = 'Otras recetas';
  const catDe = (r) => CATEGORIAS.includes(r.categoria) ? r.categoria : OTRAS;
  function ordenLibro() {
    const cats = CATEGORIAS.concat([OTRAS]);
    return recetas.slice().sort((a, b) => cats.indexOf(catDe(a)) - cats.indexOf(catDe(b)) || sinTildes(a.titulo).localeCompare(sinTildes(b.titulo), 'es'));
  }
  function vistaLibro() {
    document.title = 'El libro en PDF · Recetas de cocina familiares';
    delete document.body.dataset.libroListo;
    if (estado === 'cargando') { $app.innerHTML = '<div class="form-wrap"><p class="muted">Preparando el libro…</p></div>'; return; }
    const lista = ordenLibro();
    // Índice: las categorías y sus recetas, repartidas en páginas de tres columnas.
    const lineas = [];
    let cat = null;
    lista.forEach((r) => { if (catDe(r) !== cat) { cat = catDe(r); lineas.push({ cat }); } lineas.push({ r }); });
    const paginasIndice = [];
    let actual = [], usadas = 0;
    lineas.forEach((l, i) => {
      const coste = l.cat ? 3 : 1;
      const tope = paginasIndice.length ? 120 : 108;
      // Una categoría no se queda sola al final de una página.
      if (usadas + coste + (l.cat ? 1 : 0) > tope) { paginasIndice.push(actual); actual = []; usadas = 0; }
      actual.push(l); usadas += coste;
    });
    if (actual.length) paginasIndice.push(actual);
    const primera = 2 + paginasIndice.length;
    const pag = new Map(lista.map((r, i) => [r.id, primera + i]));
    const hoy = new Date();
    $app.innerHTML =
      '<div class="libro-barra form-wrap">' +
        '<p class="caps volver"><a href="#inicio">← Índice</a></p>' +
        '<h1 class="serif">El libro en PDF</h1>' +
        '<p>Todas las recetas (' + lista.length + '), con portada e índice y una receta por página, como el libro.</p>' +
        '<div class="form-actions">' +
          '<a class="btn solid" id="descargar-libro" href="' + PDF_LIBRO + '" target="_blank" rel="noopener">Descargar el PDF</a>' +
          (enMarco || NATIVO ? '' : '<button class="btn" type="button" id="imprimir-libro">Imprimir o guardar como PDF</button>') +
        '</div>' +
        '<p class="small muted">El PDF se actualiza solo cada día con las recetas nuevas. «Imprimir» usa las recetas tal como están ahora mismo.</p>' +
        '<p class="caps vista-previa">Vista previa</p>' +
      '</div>' +
      '<div class="libro" id="libro">' +
        '<section class="hoja portada"><div class="portada-in">' +
          '<h1 class="serif">Recetas de cocina<br>familiares</h1>' +
          '<p class="caps">' + lista.length + ' recetas · ' + MESES[hoy.getMonth()] + ' de ' + hoy.getFullYear() + '</p>' +
        '</div></section>' +
        paginasIndice.map((p, n) =>
          '<section class="hoja indice' + (n ? ' sigue' : '') + '">' + (n ? '' : '<h2 class="serif">Índice</h2>') +
          '<div class="indice-cols">' + p.map((l) => l.cat
            ? '<h3>' + esc(l.cat) + '</h3>'
            : '<a class="ent" href="#pag-' + pag.get(l.r.id) + '"><span>' + esc(l.r.titulo) + '</span><span class="pn">' + pag.get(l.r.id) + '</span></a>').join('') +
          '</div><span class="num">' + (2 + n) + '</span></section>').join('') +
        lista.map((r) =>
          '<section class="hoja receta" id="pag-' + pag.get(r.id) + '"><div class="spread">' +
            '<div class="page">' + hojaHTML(r, {}) + '</div>' +
            '<div class="page photo-page">' + fotosHTML(r) + '</div>' +
          '</div><span class="num">' + pag.get(r.id) + '</span></section>').join('') +
      '</div>';
    const imp = document.getElementById('imprimir-libro');
    if (imp) imp.addEventListener('click', () => { contar('libro-imprimir'); window.print(); });
    document.getElementById('descargar-libro').addEventListener('click', () => contar('libro-pdf'));
    document.getElementById('libro').addEventListener('click', (e) => {
      const a = e.target.closest('a.ent');
      if (!a) return;
      e.preventDefault();
      const destino = document.getElementById(a.getAttribute('href').slice(1));
      if (destino) destino.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    ajustarLibro();
  }
  // En pantalla el libro se ve reducido para que quepa; al imprimir, a tamaño real.
  function zoomLibro() {
    const el = document.getElementById('libro');
    if (el) el.style.setProperty('--z', Math.min(1, (document.documentElement.clientWidth - 24) / (273 * 96 / 25.4)).toFixed(3));
  }
  window.addEventListener('resize', zoomLibro);
  // Las recetas muy largas llevan la letra un poco más pequeña, hasta que caben en su página.
  async function ajustarLibro() {
    const el = document.getElementById('libro');
    if (!el) return;
    zoomLibro();
    try { await document.fonts.ready; } catch (e) {}
    await Promise.all([...el.querySelectorAll('img')].map((i) => i.complete ? 0 : new Promise((ok) => { i.onload = i.onerror = ok; })));
    if (document.getElementById('libro') !== el) return;
    const sobra = (s) => s.scrollHeight > s.clientHeight + 1 || s.scrollWidth > s.clientWidth + 1;
    el.querySelectorAll('.hoja.receta .spread, .hoja.indice').forEach((s) => {
      let fs = s.classList.contains('spread') ? 7.3 : 7.6;
      while (sobra(s) && fs > 5.4) { fs -= 0.2; s.style.fontSize = fs.toFixed(1) + 'pt'; }
    });
    if (ruta().vista === 'libro') document.body.dataset.libroListo = '1';
  }

  /* ---------- estadísticas: solo se cuenta cuántas veces pasa cada cosa (sin datos de nadie) ---------- */
  const NO_CONTAR = 'recetas-no-contar', CLAVE_EST = 'recetas-estadisticas';
  function contar(tipo, ref) {
    if (DEMO || enMarco || navigator.webdriver || leer(NO_CONTAR) === '1') return;
    try {
      fetch(CFG.url.replace(/\/$/, '') + '/rest/v1/rpc/contar_visita', {
        method: 'POST', keepalive: true, headers: cabeceras({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ p_tipo: tipo, p_ref: String(ref || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 80) })
      }).catch(() => {});
    } catch (e) {}
  }
  function contarVisita() {
    try { if (sessionStorage.getItem('recetas-contada')) return; sessionStorage.setItem('recetas-contada', '1'); } catch (e) {}
    contar('visita', NATIVO ? 'app' : instalada() ? 'instalada' : 'web');
  }

  const USOS = [
    ['compra-ver', 'Lista de la compra abierta'],
    ['compra-anadir', 'Recetas añadidas a la lista'],
    ['compra-compartir', 'Listas compartidas'],
    ['mercadona-buscar', 'Búsquedas en Mercadona'],
    ['libro-ver', 'Libro en PDF abierto'],
    ['libro-pdf', 'PDF descargado'],
    ['libro-imprimir', 'Libro impreso'],
    ['compartir', 'Recetas o web compartidas'],
    ['imprimir', 'Recetas impresas'],
    ['cocinar', 'Modo cocina activado']
  ];
  const DIAS_SEM = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  let estDias = 30;
  const fmtN = (n) => Number(n || 0).toLocaleString('es-ES');
  const fechaLarga = (s) => { const d = new Date(s + 'T12:00:00'); return d.getDate() + ' de ' + MESES[d.getMonth()] + ' de ' + d.getFullYear(); };

  async function vistaEstadisticas(claveEnlace) {
    document.title = 'Estadísticas · Recetas de cocina familiares';
    if (claveEnlace) {
      escribir(CLAVE_EST, claveEnlace);
      if (leer(NO_CONTAR) === null) escribir(NO_CONTAR, '1');   // tus visitas no cuentan
      history.replaceState(null, '', '#estadisticas');                 // que la clave no quede a la vista
    }
    const cab = '<p class="caps volver"><a href="#inicio">← Índice</a></p><h1 class="serif">Estadísticas</h1>';
    if (DEMO) {
      $app.innerHTML = '<div class="estad">' + cab + '<p>Las estadísticas solo funcionan en la web publicada.</p></div>';
      return;
    }
    const clave = (leer(CLAVE_EST) || '');
    if (!clave) return pedirClaveEst(cab, '');
    $app.innerHTML = '<div class="estad">' + cab + '<p class="muted">Cargando…</p></div>';
    let d;
    const diasPedidos = estDias === 365 ? (() => { const h = new Date(), i = new Date(h.getFullYear(), h.getMonth() - 11, 1); return Math.round((new Date(h.getFullYear(), h.getMonth(), h.getDate()) - i) / 864e5) + 1; })() : estDias;
    try { d = await rpc('ver_estadisticas', { p_clave: clave, p_dias: diasPedidos }); }
    catch (e) {
      if (ruta().vista !== 'estadisticas') return;
      $app.innerHTML = '<div class="estad">' + cab + '<p>No se han podido cargar ahora mismo (¿hay internet?). <a href="#estadisticas" id="reintentar">Volver a intentarlo</a></p></div>';
      document.getElementById('reintentar').addEventListener('click', (ev) => { ev.preventDefault(); vistaEstadisticas(); });
      return;
    }
    if (ruta().vista !== 'estadisticas') return;
    if (!d) { escribir(CLAVE_EST, null); return pedirClaveEst(cab, 'Esa clave ya no vale. Escribe la nueva.'); }
    pintarEstadisticas(cab, d);
  }

  function pedirClaveEst(cab, aviso) {
    $app.innerHTML = '<div class="estad">' + cab +
      '<p>Las estadísticas son privadas. Escribe la clave de estadísticas (o abre el enlace con la clave).</p>' +
      '<form id="f-est" class="extra"><input class="input" id="clave-est" type="password" autocomplete="current-password" aria-label="Clave de estadísticas" placeholder="Clave de estadísticas"><button class="btn solid" type="submit">Entrar</button></form>' +
      '<p class="small aviso-est" role="alert">' + esc(aviso) + '</p></div>';
    document.getElementById('f-est').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = document.getElementById('clave-est').value.trim();
      if (!v) return;
      let ok = null;
      try { ok = await rpc('ver_estadisticas', { p_clave: v, p_dias: 1 }); } catch (x) {}
      if (!ok) { document.querySelector('.aviso-est').textContent = 'Esa clave no es correcta.'; return; }
      escribir(CLAVE_EST, v);
      if (leer(NO_CONTAR) === null) escribir(NO_CONTAR, '1');
      vistaEstadisticas();
    });
  }

  function pintarEstadisticas(cab, d) {
    const filas = d.filas || [];
    const suma = (t, f) => filas.reduce((s, x) => s + (x.t === t && (!f || f(x)) ? x.n : 0), 0);
    const porRef = (t) => {
      const m = new Map();
      filas.forEach((x) => { if (x.t === t) m.set(x.r, (m.get(x.r) || 0) + x.n); });
      return [...m].sort((a, b) => b[1] - a[1]);
    };
    const titulo = (id) => id === 'web' ? 'La web entera' : ((recetas.find((r) => r.id === id) || {}).titulo || id);

    // Visitas por día (o por mes si es el año entero), con los días sin visitas a cero.
    const mensual = estDias > 62;
    const cubos = [];
    const ini = new Date(d.desde + 'T12:00:00'), fin = new Date(d.hoy + 'T12:00:00');
    const clave = (dt) => mensual ? dt.toISOString().slice(0, 7) : dt.toISOString().slice(0, 10);
    for (const dt = new Date(ini); dt <= fin; dt.setDate(dt.getDate() + 1)) {
      const k = clave(dt);
      if (!cubos.length || cubos[cubos.length - 1].k !== k) cubos.push({ k, n: 0, dt: new Date(dt) });
    }
    const idx = new Map(cubos.map((c, i) => [c.k, i]));
    filas.forEach((x) => { if (x.t === 'visita') { const i = idx.get(mensual ? x.d.slice(0, 7) : x.d); if (i !== undefined) cubos[i].n += x.n; } });
    const etiqueta = (c) => mensual ? MESES[c.dt.getMonth()] + ' ' + c.dt.getFullYear() : DIAS_SEM[c.dt.getDay()] + ' ' + c.dt.getDate() + ' ' + MESES[c.dt.getMonth()].slice(0, 3);
    const corta = (c) => mensual ? MESES[c.dt.getMonth()].slice(0, 3) : c.dt.getDate() + ' ' + MESES[c.dt.getMonth()].slice(0, 3);
    const max = Math.max(1, ...cubos.map((c) => c.n));
    const tope = max <= 5 ? max : Math.ceil(max / 5) * 5;
    const marcas = [0, Math.floor((cubos.length - 1) / 2), cubos.length - 1].filter((v, i, a) => a.indexOf(v) === i);

    const visitas = suma('visita');
    const hoy = filas.reduce((s, x) => s + (x.t === 'visita' && x.d === d.hoy ? x.n : 0), 0);
    const nombrePeriodo = estDias === 7 ? 'los últimos 7 días' : estDias === 30 ? 'los últimos 30 días' : 'los últimos 12 meses';
    const tile = (n, t) => '<div class="tile"><span class="num-g">' + fmtN(n) + '</span><span class="lab">' + t + '</span></div>';
    const lista = (pares, vacio, n) => {
      const top = pares.slice(0, n || 10);
      if (!top.length) return '<p class="muted small">' + vacio + '</p>';
      const m = top[0][1];
      return '<ol class="ranking">' + top.map(([id, v]) =>
        '<li><span class="t">' + (id && id !== 'web' && recetas.some((r) => r.id === id) ? '<a href="' + enlace('receta', id) + '">' + esc(titulo(id)) + '</a>' : esc(titulo(id))) + '</span>' +
        '<span class="v">' + fmtN(v) + '</span><span class="barra" style="width:' + (v / m * 100).toFixed(1) + '%"></span></li>').join('') + '</ol>';
    };
    const origen = porRef('visita');
    const nomOrigen = { web: 'Navegador', instalada: 'Instalada en el móvil (desde la web)', app: 'App de Android' };

    $app.innerHTML =
      '<div class="estad">' + cab +
      '<p class="small muted privado">Solo las ves tú: hacen falta la clave, que está guardada en este dispositivo. No se guarda nada de las personas (ni nombres, ni IP, ni cookies): solo cuántas veces pasa cada cosa.</p>' +
      '<div class="pestanas" role="tablist" aria-label="Periodo">' +
        [[7, '7 días'], [30, '30 días'], [365, '12 meses']].map(([v, t]) => '<button type="button" role="tab" data-dias="' + v + '" aria-selected="' + (estDias === v) + '">' + t + '</button>').join('') +
      '</div>' +
      '<div class="tiles">' +
        tile(visitas, 'visitas en ' + nombrePeriodo) + tile(hoy, 'visitas hoy') + tile(suma('receta'), 'recetas abiertas') +
        tile(suma('compra-anadir'), 'recetas añadidas a la lista de la compra') + tile(d.anadidas_periodo, 'recetas nuevas añadidas') +
      '</div>' +
      '<section class="bloque"><h2 class="caps">Visitas ' + (mensual ? 'por mes' : 'por día') + '</h2>' +
        '<div class="grafica" role="img" aria-label="Visitas ' + (mensual ? 'por mes' : 'por día') + ' en ' + nombrePeriodo + '; máximo ' + max + '">' +
          '<div class="eje-y"><span>' + fmtN(tope) + '</span><span>0</span></div>' +
          '<div class="zona"><span class="guia"></span><div class="barras">' +
            cubos.map((c, i) => '<span class="b" tabindex="0" data-i="' + i + '"><span class="r" style="height:' + (c.n / tope * 100).toFixed(2) + '%"></span></span>').join('') +
          '</div><div class="eje-x">' + marcas.map((i) => '<span style="left:' + ((i + .5) / cubos.length * 100).toFixed(2) + '%">' + corta(cubos[i]) + '</span>').join('') + '</div>' +
          '<div class="globo" hidden></div></div>' +
        '</div>' +
        '<details class="datos"><summary>Ver los datos</summary><table><thead><tr><th>' + (mensual ? 'Mes' : 'Día') + '</th><th>Visitas</th></tr></thead><tbody>' +
          cubos.slice().reverse().map((c) => '<tr><td>' + etiqueta(c) + '</td><td>' + fmtN(c.n) + '</td></tr>').join('') + '</tbody></table></details>' +
      '</section>' +
      '<div class="dos-col">' +
        '<section class="bloque"><h2 class="caps">Recetas más vistas</h2>' + lista(porRef('receta'), 'Todavía ninguna.') + '</section>' +
        '<section class="bloque"><h2 class="caps">Más añadidas a la lista de la compra</h2>' + lista(porRef('compra-anadir'), 'Todavía ninguna.', 5) +
          '<h2 class="caps sub">Más compartidas</h2>' + lista(porRef('compartir'), 'Todavía ninguna.', 5) + '</section>' +
      '</div>' +
      '<div class="dos-col">' +
        '<section class="bloque"><h2 class="caps">Cómo se usa</h2><table class="usos"><tbody>' +
          USOS.map(([t, n]) => '<tr><td>' + n + '</td><td>' + fmtN(suma(t)) + '</td></tr>').join('') + '</tbody></table></section>' +
        '<section class="bloque"><h2 class="caps">Desde dónde entran</h2><table class="usos"><tbody>' +
          (origen.length ? origen.map(([r, n]) => '<tr><td>' + esc(nomOrigen[r] || r) + '</td><td>' + fmtN(n) + '</td></tr>').join('') : '<tr><td class="muted">Todavía nada</td><td></td></tr>') +
          '</tbody></table>' +
          '<h2 class="caps sub">Desde siempre</h2><table class="usos"><tbody>' +
          '<tr><td>Recetas añadidas en la web</td><td>' + fmtN(d.recetas_anadidas) + '</td></tr>' +
          '<tr><td>Cambios esperando tu aprobación</td><td>' + fmtN(d.cambios_pendientes) + '</td></tr>' +
          '<tr><td>Descargas de la app (según GitHub)</td><td id="desc-app">…</td></tr>' +
          '<tr><td>Descargas del PDF (según GitHub)</td><td id="desc-pdf">…</td></tr>' +
          '</tbody></table></section>' +
      '</div>' +
      '<p class="small muted">Se empezó a contar el ' + (d.primer_dia ? fechaLarga(d.primer_dia) : fechaLarga(d.hoy)) + '. Las visitas se cuentan una vez cada vez que alguien abre la web.</p>' +
      '<div class="ajustes-est">' +
        '<label><input type="checkbox" id="no-contar"' + (leer(NO_CONTAR) === '1' ? ' checked' : '') + '> No contar mis visitas desde este dispositivo</label>' +
        '<button type="button" class="btn quiet" id="olvidar-est">Olvidar la clave en este dispositivo</button>' +
      '</div></div>';

    const $e = $app.querySelector('.estad');
    $e.addEventListener('click', (e) => {
      const t = e.target.closest('[data-dias]');
      if (t) { estDias = +t.dataset.dias; vistaEstadisticas(); return; }
      if (e.target.closest('#olvidar-est')) { escribir(CLAVE_EST, null); vistaEstadisticas(); }
    });
    document.getElementById('no-contar').addEventListener('change', (e) => escribir(NO_CONTAR, e.target.checked ? '1' : '0'));

    // Globo con el valor de cada barra (ratón, dedo o teclado).
    const $area = $e.querySelector('.zona'), $g = $e.querySelector('.globo');
    const ver = (b) => {
      if (!b) { $g.hidden = true; return; }
      const c = cubos[+b.dataset.i];
      $g.innerHTML = '<b>' + fmtN(c.n) + '</b> ' + (c.n === 1 ? 'visita' : 'visitas') + '<span>' + etiqueta(c) + '</span>';
      $g.hidden = false;
      const ra = $area.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const x = rb.left - ra.left + rb.width / 2;
      const rr = b.querySelector('.r').getBoundingClientRect();
      $g.style.top = Math.max(0, rr.top - ra.top - 8) + 'px';
      $g.style.left = Math.max($g.offsetWidth / 2, Math.min(ra.width - $g.offsetWidth / 2, x)) + 'px';
      $e.querySelectorAll('.b.activa').forEach((y) => y.classList.remove('activa'));
      b.classList.add('activa');
    };
    $area.addEventListener('pointermove', (e) => { const b = e.target.closest('.b'); if (b) ver(b); });
    $area.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { ver(null); $e.querySelectorAll('.b.activa').forEach((y) => y.classList.remove('activa')); } });
    $area.addEventListener('focusin', (e) => ver(e.target.closest('.b')));
    $area.addEventListener('focusout', () => { ver(null); $e.querySelectorAll('.b.activa').forEach((y) => y.classList.remove('activa')); });

    // Descargas totales, de GitHub.
    fetch('https://api.github.com/repos/Perico3838/Recetas/releases', { cache: 'no-store' }).then((r) => r.json()).then((rs) => {
      const n = (tag, nombre) => { const r = rs.find((x) => x.tag_name === tag); const a = r && r.assets.find((x) => x.name === nombre); return a ? fmtN(a.download_count) : '—'; };
      const a = document.getElementById('desc-app'), p = document.getElementById('desc-pdf');
      if (a) a.textContent = n('app', 'recetas.apk');
      if (p) p.textContent = n('libro', 'recetas-de-cocina-familiares.pdf');
    }).catch(() => {
      ['desc-app', 'desc-pdf'].forEach((id) => { const el = document.getElementById(id); if (el) el.textContent = '—'; });
    });
  }

  function botonCompra(r) {
    const x = compra.datos().recetas.find((y) => y.id === r.id);
    const ahora = enCocina.id === r.id ? enCocina.personas : basePersonas(r);
    if (x && x.personas === ahora) return '<span class="en-la-lista">' + ICONO_CESTA + 'En la lista de la compra' + (x.personas ? ' (' + x.personas + ' personas)' : '') + '</span> <a class="btn" href="#compra">Ver la lista</a>';
    return '<button type="button" class="btn" id="a-compra">' + ICONO_CESTA + (x ? 'Cambiar en la lista a ' + ahora + ' personas' : 'Añadir a la lista de la compra') + '</button>' +
      (x ? ' <a class="btn quiet" href="#compra">Ver la lista</a>' : '');
  }

  function vistaReceta(id) {
    const r = recetas.find((x) => x.id === id);
    if (!r) {
      if (estado === 'cargando') { $app.innerHTML = '<div class="form-wrap"><p class="muted">Cargando…</p></div>'; return; }
      $app.innerHTML = '<div class="form-wrap"><h1 class="serif">No encuentro esta receta</h1><p><a href="#inicio">Volver al índice</a></p></div>';
      return;
    }
    if (enCocina.id !== id) { enCocina.id = id; enCocina.personas = basePersonas(r); enCocina.hechos = new Set(); }
    document.title = r.titulo + ' · Recetas de cocina familiares';
    const sello = r.deLibro && !r.actualizada ? '' :
      (r.actualizada && (r.deLibro || (r.creada && r.actualizada !== r.creada)) ? 'Actualizada el ' + fFecha(r.actualizada) : r.creada ? 'Añadida el ' + fFecha(r.creada) : '');
    $app.innerHTML =
      '<div class="spread' + (largoTexto(r) > 2000 ? ' larga' : '') + '">' +
        '<div class="page"><div id="hoja"></div>' +
          '<div class="recipe-actions">' +
            '<a class="btn" href="#inicio">← Índice</a>' +
            (DEMO && !r.deLibro ? '' : '<button class="btn compartir-btn" id="compartir" type="button">' + ICONO_COMPARTIR + 'Compartir</button>') +
            (enMarco || NATIVO ? '' : '<button class="btn" id="imprimir" type="button">Imprimir</button>') +
            '<a class="btn quiet" href="' + enlace('editar', r.id) + '">Editar</a>' +
          '</div>' +
          '<div class="recipe-actions compra-acciones" id="compra-acciones">' + botonCompra(r) +
          '</div>' +
          (sello ? '<p class="stamp">' + esc(sello) + '</p>' : '') +
          (pendientes.has(r.id) ? '<p class="stamp">Hay un cambio de esta receta esperando a que lo aprueben.</p>' : '') +
          pasarPagina(r) +
        '</div>' +
        '<div class="page photo-page">' + fotosHTML(r) + '</div>' +
      '</div>';
    document.getElementById('compra-acciones').addEventListener('click', (e) => {
      if (!e.target.closest('#a-compra')) return;
      compra.poner(r.id, enCocina.personas || basePersonas(r));
      contar('compra-anadir', r.id);
      document.getElementById('compra-acciones').innerHTML = botonCompra(r);
      const v = document.querySelector('#compra-acciones a'); if (v) v.focus();
    });
    const comp = document.getElementById('compartir');
    if (comp) comp.addEventListener('click', () => compartirReceta(r));
    const imp = document.getElementById('imprimir');
    if (imp) imp.addEventListener('click', () => { contar('imprimir', r.id); window.print(); });
    if (modoCocina) mantenerPantalla(true);

    const $h = document.getElementById('hoja');
    const pintar = () => {
      $h.innerHTML = hojaHTML(r, { herramientas: true, personas: enCocina.personas, cocina: modoCocina, hechos: enCocina.hechos });
    };
    $h.addEventListener('click', async (e) => {
      const n = e.target.closest('.paso-n');
      if (n) {
        enCocina.personas = Math.min(40, Math.max(1, enCocina.personas + +n.dataset.d));
        pintar();
        document.getElementById('compra-acciones').innerHTML = botonCompra(r);
        const igual = $h.querySelector('.paso-n[data-d="' + n.dataset.d + '"]');
        if (igual && !igual.disabled) igual.focus();
        return;
      }
      if (e.target.closest('.restablecer')) {
        enCocina.personas = basePersonas(r);
        pintar();
        document.getElementById('compra-acciones').innerHTML = botonCompra(r);
        const mas = $h.querySelector('.paso-n[data-d="1"]');
        if (mas) mas.focus();
        return;
      }
      if (e.target.closest('.cocina-btn')) {
        modoCocina = !modoCocina;
        if (modoCocina) contar('cocinar', r.id);
        await mantenerPantalla(modoCocina);
        pintar();
        $h.querySelector('.cocina-btn').focus();
        return;
      }
      const t = e.target.closest('.tiempo');
      if (t) { relojes.nuevo(+t.dataset.min, r.titulo, t.textContent); return; }
      const f = e.target.closest('[data-fav]');
      if (f) { favoritas.cambiar(r.id); pintar(); $h.querySelector('[data-fav]').focus(); return; }
      const li = e.target.closest('[data-k]');
      if (li) tachar(li);
    });
    $h.addEventListener('keydown', (e) => {
      const li = e.target.closest('[data-k]');
      if (li && !e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); tachar(li); }
    });
    function tachar(li) {
      const k = li.dataset.k;
      if (enCocina.hechos.has(k)) enCocina.hechos.delete(k); else enCocina.hechos.add(k);
      const si = enCocina.hechos.has(k);
      li.classList.toggle('hecho', si);
      li.setAttribute('aria-checked', String(si));
    }
    pintar();
  }

  /* ---------- ordenar un texto con la forma del libro (sin IA) ---------- */
  const NUMS = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12 };
  function racionesDe(texto) {
    const m = texto.match(/para\s+(\d+|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce)\s*(?:-\s*\d+\s*)?(personas?|raciones|comensales|unidades|horneadas)/i) ||
              texto.match(/\b(\d+)\s+(personas|raciones|comensales)\b/i);
    if (!m) return 'Ingredientes:';
    const n = /^\d+$/.test(m[1]) ? m[1] : NUMS[m[1].toLowerCase()] || m[1];
    let u = m[2].toLowerCase();
    if (u === 'persona') u = 'personas';
    if (u === 'comensales') u = 'personas';
    return 'Ingredientes para ' + n + ' ' + (n == 1 && u === 'personas' ? 'persona' : u) + ':';
  }
  const RE_ING = /^(?:los\s+)?ingredientes\b\s*(?:para[^:]*)?:?\s*/i;
  const RE_PREP = /^(?:preparaci[oó]n|elaboraci[oó]n|modo de (?:hacer(?:lo)?|preparaci[oó]n|elaboraci[oó]n)|pasos|instrucciones|procedimiento|c[oó]mo (?:se hace|hacerlo|lo hago))\b\s*:?\s*/i;
  const RE_NOTA = /^(?:notas?|consejos?|trucos?|sugerencias?|observaciones|acompañamiento)\b\s*:?\s*/i;
  const RE_MARCA = /^\s*(?:\d{1,2}\s*[.)º-]|[-•*·–—▪●◦]|paso\s+\d+\s*[:.-]?)\s*/i;
  const parecePaso = (l) => l.length > 70 || /^\d{1,2}\s*[.)]/.test(l) || /^paso\s+\d/i.test(l);

  function ordenarTexto(texto, tituloDado) {
    const lineas = texto.replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim());
    const sec = { inicio: [], ing: [], prep: [], notas: [] };
    let actual = 'inicio';
    let hayIng = false, hayPrep = false;
    lineas.forEach((l) => {
      const limpia = l.replace(/^[#*_\s]+|[*_]+$/g, '');
      if (RE_ING.test(limpia) && limpia.length < 60) { actual = 'ing'; hayIng = true; const resto = limpia.replace(RE_ING, ''); if (resto && !/^para\b/i.test(resto)) sec.ing.push(resto); return; }
      if (RE_PREP.test(limpia) && limpia.length < 50) { actual = 'prep'; hayPrep = true; const resto = limpia.replace(RE_PREP, ''); if (resto) sec.prep.push(resto); return; }
      if (RE_NOTA.test(limpia) && actual !== 'inicio' && (limpia.length < 40 || /^\w+\s*:/.test(limpia))) { actual = 'notas'; const resto = limpia.replace(RE_NOTA, ''); if (resto) sec.notas.push(resto); return; }
      sec[actual].push(l);
    });

    let titulo = (tituloDado || '').trim();
    let inicio = sec.inicio;
    const primera = inicio.findIndex((l) => l);
    if (!titulo && primera >= 0 && inicio[primera].length < 80 && !parecePaso(inicio[primera])) {
      titulo = inicio[primera].replace(RE_MARCA, '');
      inicio = inicio.slice(primera + 1);
    }
    // La línea "Para 4 personas" ya va en las raciones.
    const esRaciones = (l) => /^(?:receta\s+)?para\s+\S+\s+(?:personas?|raciones|comensales|unidades|horneadas)\.?:?$/i.test(l);
    inicio = inicio.filter((l) => !esRaciones(l));
    sec.ing = sec.ing.filter((l) => !esRaciones(l));
    let intro = [];
    if (hayPrep && !hayIng) {
      // Sin "Ingredientes:" pero con "Preparación:": lo de antes son los ingredientes (y alguna frase larga, introducción).
      sec.ing = inicio.filter((l) => !l || l.length <= 70);
      intro = parrafos(inicio.filter((l) => l.length > 70));
    } else if (!hayIng && !hayPrep) {
      // Sin encabezados: las líneas cortas del principio son los ingredientes; el resto, los pasos.
      const corte = inicio.findIndex((l) => l && parecePaso(l));
      sec.ing = corte < 0 ? inicio : inicio.slice(0, corte);
      sec.prep = corte < 0 ? [] : inicio.slice(corte);
    } else {
      intro = parrafos(inicio);
      if (hayIng && !hayPrep) {
        const corte = sec.ing.findIndex((l) => l && parecePaso(l));
        if (corte >= 0) { sec.prep = sec.ing.slice(corte); sec.ing = sec.ing.slice(0, corte); }
      }
    }

    const ingredientes = [];
    sec.ing.forEach((l) => {
      if (!l) { if (ingredientes.length && ingredientes[ingredientes.length - 1] !== '') ingredientes.push(''); return; }
      let t = l.replace(RE_MARCA, '').replace(/[.;,]+$/, '').trim();
      if (!t) return;
      if (/:$/.test(t)) { if (ingredientes.length && ingredientes[ingredientes.length - 1] !== '') ingredientes.push(''); t = t.replace(/:$/, '').replace(/^para (?:el|la|los|las)\s+/i, ''); }
      ingredientes.push(mayus(t));
    });
    while (ingredientes.length && ingredientes[ingredientes.length - 1] === '') ingredientes.pop();

    const pasos = [];
    const conMarcas = sec.prep.some((l) => RE_MARCA.test(l));
    let cur = null;
    sec.prep.forEach((l) => {
      if (!l) { cur = conMarcas ? cur : null; return; }
      if (conMarcas && !RE_MARCA.test(l) && cur !== null) { pasos[cur] += ' ' + l; return; }
      pasos.push(mayus(l.replace(RE_MARCA, '')));
      cur = pasos.length - 1;
    });

    return {
      titulo: mayus(titulo).replace(/\.$/, ''),
      raciones: racionesDe(texto),
      ingredientes,
      intro,
      pasos: pasos.filter(Boolean).map(frases),
      notas: parrafos(sec.notas).map(frases)
    };
  }

  // Mayúscula después de punto: "por los dos lados. a mí" → "por los dos lados. A mí"
  const frases = (t) => t.replace(/([.!?]\s+)([a-záéíóúñ])/g, (m, a, b) => a + b.toUpperCase());

  function parrafos(lineas) {
    const out = [];
    let buf = [];
    lineas.forEach((l) => { if (!l) { if (buf.length) out.push(buf.join(' ')); buf = []; } else buf.push(l.replace(RE_MARCA, '')); });
    if (buf.length) out.push(buf.join(' '));
    return out.map(mayus).filter(Boolean);
  }

  /* ---------- Word (.docx) ---------- */
  let mammothCargando = null;
  function cargarMammoth() {
    if (window.mammoth) return Promise.resolve(window.mammoth);
    if (!mammothCargando) {
      mammothCargando = new Promise((ok, mal) => {
        const s = document.createElement('script');
        s.src = 'mammoth.browser.min.js';
        s.onload = () => ok(window.mammoth);
        s.onerror = () => { mammothCargando = null; mal(new Error('No se ha podido cargar el lector de Word.')); };
        document.head.appendChild(s);
      });
    }
    return mammothCargando;
  }

  async function leerWord(file) {
    const nombre = file.name.toLowerCase();
    if (/\.txt$/.test(nombre)) return { texto: await file.text(), titulo: '', imagenes: [] };
    if (/\.doc$/.test(nombre)) throw new Error('Ese archivo es de un Word antiguo (.doc). Ábrelo en Word y elige «Guardar como» → «Documento de Word (.docx)».');
    if (!/\.docx$/.test(nombre)) throw new Error('Sube un archivo de Word (.docx).');
    const mammoth = await cargarMammoth();
    const res = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    const doc = new DOMParser().parseFromString(res.value, 'text/html');
    const lineas = [];
    let titulo = '';
    const imagenes = [...doc.querySelectorAll('img')].map((i) => i.getAttribute('src')).filter((s) => /^data:image\//.test(s || ''));
    [...doc.body.children].forEach((el, idx) => {
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const t = el.textContent.trim();
        if (!t) return;
        if (!titulo && idx === 0) { titulo = t; return; }
        lineas.push('', t);
      } else if (tag === 'ol' || tag === 'ul') {
        [...el.querySelectorAll(':scope > li')].forEach((li, k) => lineas.push((tag === 'ol' ? (k + 1) + '. ' : '- ') + li.textContent.trim()));
        lineas.push('');
      } else if (tag === 'table') {
        [...el.querySelectorAll('tr')].forEach((tr) => lineas.push([...tr.children].map((c) => c.textContent.trim()).filter(Boolean).join(' ')));
      } else {
        const t = el.textContent.trim();
        lineas.push(t);
      }
    });
    return { texto: lineas.join('\n').replace(/\n{3,}/g, '\n\n').trim(), titulo, imagenes };
  }

  /* ---------- fotos ---------- */
  async function reducirImagen(blob, max, calidad) {
    let fuente;
    try { fuente = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
    catch (e) {
      fuente = await new Promise((ok, mal) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = () => mal(new Error('No puedo leer esa foto. Prueba con una JPG o PNG.'));
        img.src = URL.createObjectURL(blob);
      });
    }
    const w = fuente.width, h = fuente.height;
    const k = Math.min(1, max / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(fuente, 0, 0, c.width, c.height);
    return new Promise((ok) => c.toBlob(ok, 'image/jpeg', calidad));
  }
  const blobADataURL = (b) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
  async function dataURLABlob(u) { return (await fetch(u)).blob(); }

  /* ---------- formulario: añadir / editar ---------- */
  function formVacio() {
    let borrador = {};
    try { borrador = JSON.parse(leer('recetas-borrador') || '{}'); } catch (e) {}
    return {
      editId: null, paso: 1, modo: borrador.modo || 'escribir',
      autor: borrador.autor || leer('recetas-autor') || '', titulo: borrador.titulo || '', texto: borrador.texto || '',
      wordNombre: '', fotos: [], receta: null, origen: '', errores: {}, ocupado: false, aviso: ''
    };
  }
  function guardarBorrador() {
    if (!form || form.editId) return;
    escribir('recetas-borrador', JSON.stringify({ modo: form.modo, autor: form.autor, titulo: form.titulo, texto: form.texto }));
  }

  function vistaFormulario(editId) {
    if (editId) {
      const r = recetas.find((x) => x.id === editId);
      if (!r) {
        $app.innerHTML = '<div class="form-wrap"><p class="muted">' + (estado === 'cargando' ? 'Cargando…' : 'No encuentro esta receta. <a href="#inicio">Volver</a>') + '</p></div>';
        return;
      }
      if (!form || form.editId !== editId) {
        form = formVacio();
        Object.assign(form, {
          editId, paso: 2, autor: r.autor || '', titulo: r.titulo, texto: r.texto_original || '',
          fotos: (r.fotos || []).filter(urlSegura).map((u) => ({ url: u })),
          receta: { titulo: r.titulo, categoria: r.categoria || '', raciones: r.raciones || '', ingredientes: (r.ingredientes || []).slice(), intro: (r.intro || []).slice(), pasos: (r.pasos || []).slice(), notas: (r.notas || []).slice() },
          original: r, quien: leer('recetas-quien') || leer('recetas-autor') || ''
        });
      }
    } else if (!form || form.editId) {
      form = formVacio();
    }
    document.title = (editId ? 'Editar receta' : 'Añadir receta') + ' · Recetas de cocina familiares';
    if (form.paso === 1) pasoUno(); else pasoDos();
  }

  const clave = () => leer('recetas-clave') || '';
  function campoClave() {
    if (DEMO || !pideClave || clave()) return '';
    return '<div class="field"><label for="f-clave">Clave de la familia</label>' +
      '<input class="input" id="f-clave" type="password" autocomplete="current-password" value="' + esc(form.claveTmp || '') + '">' +
      '<p class="hint">La que habéis acordado para poder añadir recetas. Solo se pide una vez en cada móvil u ordenador.</p>' +
      (form.errores.clave ? '<p class="err">' + esc(form.errores.clave) + '</p>' : '') + '</div>';
  }
  async function validarClave() {
    if (DEMO || !pideClave || clave()) return true;
    const c = (form.claveTmp || '').trim();
    if (!c) { form.errores.clave = 'Escribe la clave de la familia.'; return false; }
    try {
      const ok = await api.comprobarClave(c);
      if (!ok) { form.errores.clave = 'Esa clave no es correcta.'; return false; }
      escribir('recetas-clave', c);
      return true;
    } catch (e) {
      form.errores.clave = e.code === 'sin-tablas' ? 'La base de datos aún no está preparada (ver LEEME.md).' : 'No se ha podido comprobar la clave. ¿Hay conexión?';
      return false;
    }
  }

  function autoresDatalist() {
    const autores = familias();
    return '<datalist id="autores">' + autores.map((a) => '<option value="' + esc(a) + '">').join('') + '</datalist>';
  }

  function fotosCampo() {
    return '<div class="field"><span class="label">Foto del plato <span class="muted">(obligatoria)</span></span>' +
      '<label class="drop" id="drop-foto"><input type="file" id="f-foto" accept="image/*" multiple>' +
        '<strong>Elige una foto</strong><span class="small muted">o arrástrala aquí · hasta ' + MAX_FOTOS + ' fotos</span></label>' +
      '<div class="thumbs" id="thumbs">' + form.fotos.map((f, i) => '<div class="thumb"><img src="' + esc(f.preview || f.url) + '" alt=""><button type="button" data-quitar="' + i + '" aria-label="Quitar foto">×</button></div>').join('') + '</div>' +
      (form.aviso ? '<p class="hint">' + esc(form.aviso) + '</p>' : '') +
      (form.errores.fotos ? '<p class="err">' + esc(form.errores.fotos) + '</p>' : '') + '</div>';
  }
  function conectarFotos(alCambiar) {
    const input = document.getElementById('f-foto');
    const drop = document.getElementById('drop-foto');
    const anadir = async (files) => {
      const imgs = [...files].filter((f) => /^image\//.test(f.type) || /\.(heic|heif|jpe?g|png|webp)$/i.test(f.name));
      for (const f of imgs) {
        if (form.fotos.length >= MAX_FOTOS) break;
        try {
          const blob = await reducirImagen(f, 1600, 0.85);
          form.fotos.push({ blob, preview: URL.createObjectURL(blob) });
          form.errores.fotos = '';
        } catch (e) { form.errores.fotos = e.message || 'No se ha podido leer la foto.'; }
      }
      alCambiar();
    };
    input.addEventListener('change', () => anadir(input.files));
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => anadir(e.dataTransfer.files));
    document.querySelectorAll('[data-quitar]').forEach((b) => b.addEventListener('click', () => { form.fotos.splice(+b.dataset.quitar, 1); alCambiar(); }));
  }

  function pasoUno() {
    $app.innerHTML =
      '<div class="form-wrap">' +
        '<h1 class="serif">Añadir una receta</h1>' +
        '<p class="lead">Escríbela como te salga o sube el Word donde la tengas. Después la pasamos a limpio con el estilo del libro y la puedes revisar antes de publicarla.</p>' +
        '<div class="steps-nav"><span class="on">1. Tu receta</span><span>2. Revisar y publicar</span></div>' +
        (estado === 'sin-tablas' ? '<p class="notice warn">La base de datos todavía no está preparada, así que aún no se pueden publicar recetas (ver LEEME.md).</p>' : '') +
        '<form id="f1" novalidate>' +
          '<div class="row2">' +
            '<div class="field"><label for="f-autor">¿Quién la comparte?</label><input class="input" id="f-autor" list="autores" required placeholder="Por ejemplo: Nacha y Pedro" value="' + esc(form.autor) + '">' + autoresDatalist() +
              (form.errores.autor ? '<p class="err">' + esc(form.errores.autor) + '</p>' : '') + '</div>' +
            '<div class="field"><label for="f-titulo">Nombre de la receta</label><input class="input" id="f-titulo" placeholder="Por ejemplo: Tortilla de la abuela" value="' + esc(form.titulo) + '"></div>' +
          '</div>' +
          '<div class="field">' +
            '<div class="tabs" role="tablist">' +
              '<button type="button" class="tab" role="tab" data-modo="escribir" aria-selected="' + (form.modo === 'escribir') + '">Escribirla aquí</button>' +
              '<button type="button" class="tab" role="tab" data-modo="word" aria-selected="' + (form.modo === 'word') + '">Subir un Word</button>' +
            '</div>' +
            '<div class="tabpanel">' +
              (form.modo === 'word'
                ? '<label class="drop" id="drop-word"><input type="file" id="f-word" accept=".docx,.doc,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document">' +
                    '<strong>' + (form.wordNombre ? esc(form.wordNombre) : 'Elige el archivo de Word') + '</strong><span class="small muted">' + (form.wordNombre ? 'Pulsa para cambiarlo' : 'o arrástralo aquí (.docx)') + '</span></label>' +
                  (form.errores.word ? '<p class="err">' + esc(form.errores.word) + '</p>' : '') +
                  (form.texto ? '<p class="hint" style="margin-top:14px">Esto es lo que hemos leído del Word. Puedes corregirlo aquí mismo:</p><textarea class="area" id="f-texto">' + esc(form.texto) + '</textarea>' : '')
                : '<textarea class="area tall" id="f-texto" placeholder="Ingredientes para 4 personas:\n500 g de garbanzos\n2 zanahorias\n...\n\nPreparación:\nPonemos los garbanzos en remojo la noche anterior...\n\nTambién vale escribirla seguida, como la contarías.">' + esc(form.texto) + '</textarea>') +
              (form.errores.texto ? '<p class="err">' + esc(form.errores.texto) + '</p>' : '') +
            '</div>' +
          '</div>' +
          fotosCampo() +
          campoClave() +
          '<div class="form-actions">' +
            '<button class="btn solid" type="submit" id="b-limpio"' + (form.ocupado ? ' disabled' : '') + '>' + (form.ocupado ? '<span class="spinner"></span> Pasando a limpio…' : 'Pasar a limpio →') + '</button>' +
            '<a class="btn quiet" href="#inicio">Cancelar</a>' +
            (form.texto || form.titulo ? '<button class="btn quiet" type="button" id="b-vaciar">Empezar de cero</button>' : '') +
          '</div>' +
        '</form>' +
      '</div>';

    const sync = () => {
      const a = document.getElementById('f-autor'), t = document.getElementById('f-titulo'), x = document.getElementById('f-texto'), c = document.getElementById('f-clave');
      if (a) form.autor = a.value; if (t) form.titulo = t.value; if (x) form.texto = x.value; if (c) form.claveTmp = c.value;
      guardarBorrador();
    };
    $app.querySelectorAll('input, textarea').forEach((el) => el.addEventListener('input', sync));
    $app.querySelectorAll('[data-modo]').forEach((b) => b.addEventListener('click', () => { sync(); form.modo = b.dataset.modo; guardarBorrador(); pasoUno(); }));
    const vaciar = document.getElementById('b-vaciar');
    if (vaciar) vaciar.addEventListener('click', async () => { if (await preguntar('¿Borrar lo escrito y empezar de cero?', 'Sí, borrar')) { escribir('recetas-borrador', null); form = formVacio(); form.autor = leer('recetas-autor') || ''; pasoUno(); } });
    conectarFotos(() => { sync(); pasoUno(); });

    const word = document.getElementById('f-word');
    if (word) {
      const dropW = document.getElementById('drop-word');
      const leerArchivo = async (file) => {
        if (!file) return;
        sync();
        form.errores.word = '';
        form.wordNombre = file.name;
        try {
          const res = await leerWord(file);
          form.texto = res.texto;
          if (!form.titulo && res.titulo) form.titulo = res.titulo;
          if (!form.fotos.length && res.imagenes.length) {
            for (const src of res.imagenes.slice(0, MAX_FOTOS)) {
              try { const blob = await reducirImagen(await dataURLABlob(src), 1600, 0.85); form.fotos.push({ blob, preview: URL.createObjectURL(blob) }); } catch (e) {}
            }
            if (form.fotos.length) form.aviso = 'Hemos usado la foto que venía en el Word. Puedes cambiarla.';
          }
          if (!form.texto.trim()) form.errores.word = 'El Word parece vacío.';
        } catch (e) { form.errores.word = e.message || 'No se ha podido leer el archivo.'; form.wordNombre = ''; }
        guardarBorrador();
        pasoUno();
      };
      word.addEventListener('change', () => leerArchivo(word.files[0]));
      ['dragenter', 'dragover'].forEach((ev) => dropW.addEventListener(ev, (e) => { e.preventDefault(); dropW.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((ev) => dropW.addEventListener(ev, (e) => { e.preventDefault(); dropW.classList.remove('over'); }));
      dropW.addEventListener('drop', (e) => leerArchivo(e.dataTransfer.files[0]));
    }

    document.getElementById('f1').addEventListener('submit', async (e) => {
      e.preventDefault();
      sync();
      form.errores = {};
      if (!form.autor.trim()) form.errores.autor = 'Dinos quién comparte la receta.';
      if (!form.texto.trim()) form.errores.texto = form.modo === 'word' ? 'Sube el Word con la receta.' : 'Escribe la receta.';
      if (!form.fotos.length) form.errores.fotos = 'Hace falta al menos una foto del plato.';
      if (Object.keys(form.errores).length) { pasoUno(); enfocarError(); return; }
      form.ocupado = true; pasoUno();
      if (!(await validarClave())) { form.ocupado = false; pasoUno(); enfocarError(); return; }
      escribir('recetas-autor', form.autor.trim());
      let receta, origen;
      try {
        receta = await api.reescribir({ clave: clave(), texto: form.texto, titulo: form.titulo, autor: form.autor });
        origen = 'ia';
      } catch (err) {
        if (err.code === 'clave') { escribir('recetas-clave', null); form.errores.clave = 'Esa clave no es correcta.'; form.ocupado = false; pasoUno(); return; }
        receta = ordenarTexto(form.texto, form.titulo);
        origen = 'auto';
      }
      if (form.titulo.trim() && origen === 'auto') receta.titulo = mayus(form.titulo.trim());
      if (!receta.titulo) receta.titulo = mayus(form.titulo.trim()) || 'Receta sin nombre';
      if (CATEGORIAS.indexOf(receta.categoria) < 0) receta.categoria = adivinarCategoria(receta);
      form.receta = receta; form.origen = origen; form.ocupado = false; form.paso = 2;
      pasoDos();
      window.scrollTo(0, 0);
    });
  }

  function enfocarError() {
    const el = $app.querySelector('.err');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* Texto de los pasos para editar: un paso por línea; "# " delante = subtítulo entre pasos. */
  function pasosATexto(pasos) {
    return (pasos || []).map((p) => (p && typeof p === 'object') ? '# ' + p.nota : p).join('\n');
  }
  function textoAPasos(t) {
    const out = [];
    t.split('\n').map((l) => l.trim()).filter(Boolean).forEach((l) => {
      if (/^#\s*/.test(l)) out.push({ nota: l.replace(/^#\s*/, ''), reinicia: true });
      else out.push(l.replace(/^\d{1,2}\s*[.)]\s*/, ''));
    });
    return out;
  }
  const textoAParrafos = (t) => t.split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  function textoAIngredientes(t) {
    const out = [];
    t.split('\n').forEach((l) => {
      l = l.trim().replace(/^[-•*·]\s*/, '');
      if (!l) { if (out.length && out[out.length - 1] !== '') out.push(''); } else out.push(l);
    });
    while (out.length && out[out.length - 1] === '') out.pop();
    return out;
  }

  function pasoDos() {
    const r = form.receta;
    const editando = !!form.editId;
    const badge = editando ? '' : form.origen === 'ia'
      ? '<span class="badge">Pasada a limpio con el estilo del libro. Repásala antes de publicar.</span>'
      : '<span class="badge warn">Ordenada automáticamente. Repasa que los ingredientes y los pasos estén bien.</span>';
    $app.innerHTML =
      '<div class="form-wrap">' +
        '<h1 class="serif">' + (editando ? 'Editar receta' : 'Así quedará') + '</h1>' +
        (editando ? '<p class="lead">Cambia lo que quieras; a la derecha ves cómo quedará. Antes de verse en la web, el cambio se manda a revisar.</p>'
                  : '<div class="steps-nav"><span>1. Tu receta</span><span class="on">2. Revisar y publicar</span></div>') +
        '<div class="editor">' +
          '<form id="f2" novalidate>' +
            badge +
            '<div class="field"><label for="e-autor">Quién la comparte</label><input class="input" id="e-autor" list="autores" value="' + esc(form.autor) + '">' + autoresDatalist() +
              (form.errores.autor ? '<p class="err">' + esc(form.errores.autor) + '</p>' : '') + '</div>' +
            '<div class="field"><label for="e-titulo">Título</label><input class="input" id="e-titulo" value="' + esc(r.titulo) + '">' +
              (form.errores.titulo ? '<p class="err">' + esc(form.errores.titulo) + '</p>' : '') + '</div>' +
            '<div class="field"><label for="e-cat">Tipo de plato</label><select class="input" id="e-cat">' +
              '<option value="">Sin clasificar</option>' + CATEGORIAS.map((c) => '<option' + (r.categoria === c ? ' selected' : '') + '>' + esc(c) + '</option>').join('') +
              '</select></div>' +
            '<div class="field"><label for="e-raciones">Para cuántos</label><input class="input" id="e-raciones" value="' + esc(r.raciones) + '" placeholder="Ingredientes para 4 personas:"></div>' +
            '<div class="field"><label for="e-ing">Ingredientes</label><p class="hint">Uno por línea. Una línea en blanco separa partes (por ejemplo, la salsa).</p><textarea class="area" id="e-ing">' + esc((r.ingredientes || []).join('\n')) + '</textarea></div>' +
            '<div class="field"><label for="e-intro">Introducción <span class="muted">(opcional)</span></label><p class="hint">Sale en negrita antes de los pasos, como en el All Cremat.</p><textarea class="area short" id="e-intro">' + esc((r.intro || []).join('\n\n')) + '</textarea></div>' +
            '<div class="field"><label for="e-pasos">Pasos</label><p class="hint">Uno por línea; se numeran solos. Para un subtítulo entre pasos (por ejemplo «Para la bechamel:») empieza la línea con #.</p><textarea class="area tall" id="e-pasos">' + esc(pasosATexto(r.pasos)) + '</textarea>' +
              (form.errores.pasos ? '<p class="err">' + esc(form.errores.pasos) + '</p>' : '') + '</div>' +
            '<div class="field"><label for="e-notas">Notas y consejos <span class="muted">(opcional)</span></label><textarea class="area short" id="e-notas">' + esc((r.notas || []).join('\n\n')) + '</textarea></div>' +
            fotosCampo() +
            (editando
              ? '<div class="field revision-campos"><label for="e-quien">Tu nombre</label><input class="input" id="e-quien" autocomplete="name" value="' + esc(form.quien || '') + '" placeholder="Quién hace el cambio">' +
                  (form.errores.quien ? '<p class="err">' + esc(form.errores.quien) + '</p>' : '') + '</div>' +
                '<div class="field"><label for="e-nota">Qué has cambiado <span class="muted">(opcional)</span></label><input class="input" id="e-nota" value="' + esc(form.nota || '') + '" placeholder="Por ejemplo: le faltaba la sal">' +
                  '<p class="hint">Va en el correo con el que se pide el visto bueno.</p></div>'
              : '') +
            campoClave() +
            (form.errores.general ? '<p class="err">' + esc(form.errores.general) + '</p>' : '') +
            '<div class="form-actions">' +
              '<button class="btn solid" type="submit"' + (form.ocupado ? ' disabled' : '') + '>' + (form.ocupado ? '<span class="spinner"></span> ' + (editando ? 'Enviando…' : 'Guardando…') : (editando ? 'Enviar cambio a revisar' : 'Publicar receta')) + '</button>' +
              (editando ? '<a class="btn quiet" href="' + enlace('receta', form.editId) + '">Cancelar</a>' : '<button class="btn quiet" type="button" id="b-volver">← Volver al texto</button>') +
            '</div>' +
            (editando ? '<div class="form-actions" style="margin-top:40px"><button class="btn danger" type="button" id="b-borrar">Borrar esta receta</button></div>' : '') +
          '</form>' +
          '<aside class="preview" aria-label="Vista previa"><div id="previa"></div></aside>' +
        '</div>' +
      '</div>';

    const leerCampos = () => {
      form.autor = document.getElementById('e-autor').value;
      r.titulo = document.getElementById('e-titulo').value;
      r.raciones = document.getElementById('e-raciones').value;
      r.categoria = document.getElementById('e-cat').value;
      r.ingredientes = textoAIngredientes(document.getElementById('e-ing').value);
      r.intro = textoAParrafos(document.getElementById('e-intro').value);
      r.pasos = textoAPasos(document.getElementById('e-pasos').value);
      r.notas = textoAParrafos(document.getElementById('e-notas').value);
      const c = document.getElementById('f-clave'); if (c) form.claveTmp = c.value;
      const q = document.getElementById('e-quien'); if (q) form.quien = q.value;
      const n = document.getElementById('e-nota'); if (n) form.nota = n.value;
    };
    const previa = () => {
      const datos = Object.assign({}, r, { autor: form.autor, fotos: form.fotos.map((f) => f.preview || f.url) });
      document.getElementById('previa').innerHTML = hojaHTML(datos) + fotosHTML(datos, 'Foto');
    };
    previa();
    $app.querySelectorAll('#f2 input:not([type=file]), #f2 textarea, #f2 select').forEach((el) => el.addEventListener('input', () => { leerCampos(); previa(); }));
    conectarFotos(() => { leerCampos(); pasoDos(); });
    const volver = document.getElementById('b-volver');
    if (volver) volver.addEventListener('click', () => { leerCampos(); form.paso = 1; form.errores = {}; pasoUno(); window.scrollTo(0, 0); });
    const borrar = document.getElementById('b-borrar');
    if (borrar) borrar.addEventListener('click', async () => {
      leerCampos();
      form.errores = {};
      if (!(form.quien || '').trim()) { form.errores.quien = 'Pon tu nombre para pedir que se borre.'; pasoDos(); enfocarError(); return; }
      if (!(await preguntar('¿Pedir que se borre «' + r.titulo + '»? Dejará de verse en la web cuando se apruebe.', 'Pedir que se borre', true))) return;
      if (!(await validarClave())) { pasoDos(); enfocarError(); return; }
      try {
        await enviarCambio(form.editId, 'borrar', null, r.titulo);
      } catch (e) { if (e.code === 'clave') escribir('recetas-clave', null); form.errores.general = mensajeError(e); pasoDos(); }
    });

    document.getElementById('f2').addEventListener('submit', async (e) => {
      e.preventDefault();
      leerCampos();
      form.errores = {};
      r.titulo = r.titulo.trim().replace(/\.$/, '');
      if (!form.autor.trim()) form.errores.autor = 'Dinos quién comparte la receta.';
      if (!r.titulo) form.errores.titulo = 'Ponle un título.';
      if (!r.pasos.length) form.errores.pasos = 'Faltan los pasos.';
      if (!form.fotos.length) form.errores.fotos = 'Hace falta al menos una foto del plato.';
      if (form.editId && !(form.quien || '').trim()) form.errores.quien = 'Pon tu nombre: va en el aviso del cambio.';
      if (form.editId && !hayCambios(form.original || {}, Object.assign({}, r, { autor: form.autor.trim(), fotos: form.fotos.map((f) => f.url || 'nueva') }))) {
        form.errores.general = 'No has cambiado nada todavía.';
      }
      if (Object.keys(form.errores).length) { pasoDos(); enfocarError(); return; }
      form.ocupado = true; pasoDos();
      if (!(await validarClave())) { form.ocupado = false; pasoDos(); enfocarError(); return; }
      try {
        const id = form.editId || idNuevo(r.titulo);
        const fotos = [];
        for (const f of form.fotos) fotos.push(f.url || await api.subirFoto(f.blob, id));
        const previo = form.editId ? (form.original || {}) : {};
        const datos = {
          autor: form.autor.trim(), titulo: r.titulo, categoria: r.categoria || '', raciones: (r.raciones || '').trim() || 'Ingredientes:',
          ingredientes: r.ingredientes, intro: r.intro, pasos: r.pasos, notas: r.notas, fotos,
          texto_original: form.editId ? (previo.texto_original || '') : form.texto
        };
        if (form.editId) { await enviarCambio(id, 'editar', datos, r.titulo); return; }
        const fila = await api.guardar(clave(), id, datos);
        remotas[id] = fila;
        mezclar();
        escribir('recetas-borrador', null);
        form = null;
        ir('receta', id);
      } catch (err) {
        if (err.code === 'clave') escribir('recetas-clave', null);
        form.ocupado = false;
        form.errores.general = mensajeError(err);
        pasoDos();
        enfocarError();
      }
    });
  }

  /* Tipo de plato de una receta nueva, por palabras del título (y si no, de los ingredientes). Se puede cambiar antes de publicar. */
  const PISTAS = [
    ['Postres', /\b(bizcochos?|tartas?|flan|natillas|galletas|magdalenas|arroz con leche|torrijas|helados?|mousse|brownie|compota|postre|dulces?|roscon|rosquillas|bunuelos|crema catalana|chocolate)\b/],
    ['Panes y masas', /\b(pan|panes|picos|migas|empanadas?|empanadillas|masa|pizzas?|focaccia|regañas|tortas?)\b/],
    ['Sopas y cremas', /\b(sopas?|cremas?|pures? de verduras|gazpacho|salmorejo|consome|caldo|vichyssoise)\b/],
    ['Entrantes y ensaladas', /\b(ensaladas?|ensaladilla|entrantes?|aperitivo|tapas?|hummus|pate|croquetas|tostas?)\b/],
    ['Huevos', /\b(huevos?|tortillas?|revuelto)\b/],
    ['Arroces y pasta', /\b(arroz|arroces|paella|risotto|pasta|espaguetis|macarrones|canelones|lasana|fideos|fideua|tallarines|noodles)\b/],
    ['Legumbres y guisos', /\b(lentejas|garbanzos|judias|alubias|fabada|potaje|cocido|callos|guiso|estofado|puchero)\b/],
    ['Pescados y mariscos', /\b(pescados?|bacalao|merluza|atun|bonito|salmon|dorada|lubina|rape|sardinas|boquerones|calamar(es)?|sepia|jibia|pulpo|gambas|langostinos|almejas|mejillones|chipirones|caballa|mariscos?)\b/],
    ['Carnes', /\b(carne|pollo|cerdo|ternera|cordero|lomo|solomillo|costillas|albondigas|filetes?|chuletas?|conejo|pavo|codillo|rabo|hamburguesas?|carrillada|secreto|presa|pato|perdiz|codornices)\b/],
    ['Verduras', /\b(verduras?|berenjenas?|calabacin|alcachofas|coliflor|brocoli|espinacas|acelgas|esparragos|pimientos|setas|champinones|judias verdes|patatas?|zanahorias?|puerros?|pisto)\b/]
  ];
  function adivinarCategoria(r) {
    const t = sinTildes(r.titulo || '');
    const ing = sinTildes((r.ingredientes || []).join(' '));
    for (const [c, re] of PISTAS) if (re.test(t)) return c;
    for (const [c, re] of PISTAS) if (c !== 'Huevos' && c !== 'Verduras' && re.test(ing)) return c;
    return '';
  }

  const CAMPOS = ['autor', 'titulo', 'categoria', 'raciones', 'ingredientes', 'intro', 'pasos', 'notas', 'fotos'];
  const hayCambios = (a, b) => CAMPOS.some((k) => JSON.stringify(a[k] == null ? (k === 'categoria' ? '' : []) : a[k]) !== JSON.stringify(b[k] == null ? (k === 'categoria' ? '' : []) : b[k]));

  /* Editar o borrar: se guarda como pendiente y se avisa por correo para que se apruebe. */
  let ultimoEnvio = null;
  async function enviarCambio(id, accion, datos, titulo) {
    const quien = form.quien.trim();
    const c = await api.proponerCambio(clave(), id, accion, datos, quien, (form.nota || '').trim());
    escribir('recetas-quien', quien);
    const avisado = await api.avisar(c.id);
    pendientes.add(id);
    ultimoEnvio = { id, accion, titulo, avisado, revisar: DEMO ? enlace('revisar', c.id + '-' + c.token) : '' };
    form = null;
    ir('enviado');
  }

  function vistaEnviado() {
    const e = ultimoEnvio;
    document.title = 'Cambio enviado · Recetas de cocina familiares';
    if (!e) { $app.innerHTML = '<div class="form-wrap"><p><a href="#inicio">Volver al índice</a></p></div>'; return; }
    $app.innerHTML =
      '<div class="form-wrap enviado">' +
        '<h1 class="serif">' + (e.accion === 'borrar' ? 'Petición enviada' : 'Cambio enviado') + '</h1>' +
        '<p class="lead">' + (e.accion === 'borrar'
          ? 'Has pedido que se borre «' + esc(e.titulo) + '». Seguirá en la web hasta que se apruebe.'
          : 'Tu cambio en «' + esc(e.titulo) + '» está guardado. Se verá en la web en cuanto se apruebe; mientras, se sigue viendo como estaba.') + '</p>' +
        (DEMO
          ? '<p class="notice">Modo prueba: aquí no se mandan correos. En la web publicada llegaría un correo con un botón «Revisar y aprobar» que lleva a esta página: <a href="' + e.revisar + '">abrir la revisión</a>.</p>'
          : e.avisado ? '' : '<p class="notice warn">El cambio está guardado, pero no se ha podido mandar el correo de aviso. Díselo a quien revisa los cambios.</p>') +
        '<div class="form-actions"><a class="btn solid" href="' + enlace('receta', e.id) + '">Volver a la receta</a><a class="btn quiet" href="#inicio">Ir al índice</a></div>' +
      '</div>';
  }

  /* Revisar un cambio desde el enlace del correo: las dos versiones, una al lado de la otra. */
  async function vistaRevisar(id, token) {
    document.title = 'Revisar un cambio · Recetas de cocina familiares';
    $app.innerHTML = '<div class="form-wrap"><p class="muted">Cargando el cambio…</p></div>';
    let c;
    try { c = await api.verCambio(id, token); } catch (e) { c = undefined; }
    if (ruta().vista !== 'revisar' || ruta().id !== id) return;
    if (c === undefined) { $app.innerHTML = '<div class="form-wrap"><h1 class="serif">No se ha podido cargar</h1><p>Comprueba la conexión y vuelve a abrir el enlace del correo.</p></div>'; return; }
    if (!c) { $app.innerHTML = '<div class="form-wrap"><h1 class="serif">Enlace no válido</h1><p>Este enlace de revisión no existe o está incompleto. Ábrelo otra vez desde el correo.</p><p><a href="#inicio">Ir al índice</a></p></div>'; return; }
    const actual = recetas.find((x) => x.id === c.receta_id) || null;
    const nueva = c.accion === 'editar' ? Object.assign({}, c.datos, { id: c.receta_id }) : null;
    const lineasDe = (x) => !x ? [] : [x.titulo, x.raciones || 'Ingredientes:'].concat(x.ingredientes || [], x.intro || [], x.notas || [],
      (x.pasos || []).map((p) => (p && typeof p === 'object') ? p.nota : p)).filter(Boolean).map(String);
    const la = lineasDe(actual), ln = lineasDe(nueva);
    const quitado = new Set(la.filter((t) => ln.indexOf(t) < 0));
    const puesto = new Set(ln.filter((t) => la.indexOf(t) < 0));
    const resuelto = c.estado !== 'pendiente';
    const quien = esc(c.quien) + (c.accion === 'borrar' ? ' quiere borrar ' : ' ha editado ') + '«' + esc((nueva || actual || {}).titulo || c.receta_id) + '»';
    const columna = (titulo, receta, marcas, clase) =>
      '<section class="rev-col ' + clase + '"><h2 class="caps">' + titulo + '</h2>' +
        (receta ? hojaHTML(receta, { resaltar: marcas }) + fotosHTML(receta) : '<p class="muted">Esta receta ya no está en la web.</p>') +
      '</section>';
    $app.innerHTML =
      '<div class="form-wrap revisar">' +
        '<h1 class="serif">Revisar un cambio</h1>' +
        '<p class="lead">' + quien + ' el ' + esc(fFecha(c.creado)) + '.' + (c.nota ? '<br><i>«' + esc(c.nota) + '»</i>' : '') + '</p>' +
        (resuelto
          ? '<p class="notice">' + (c.estado === 'aprobado' ? 'Este cambio ya está aprobado' : 'Este cambio se rechazó') + (c.resuelto ? ' (' + esc(fFecha(c.resuelto)) + ')' : '') + '.</p>'
          : '<div class="form-actions rev-botones"><button class="btn solid" type="button" id="b-aprobar">' + (c.accion === 'borrar' ? 'Aprobar y borrar' : 'Aprobar y publicar') + '</button>' +
              '<button class="btn danger" type="button" id="b-rechazar">Rechazar</button></div>' +
            (c.accion === 'editar' ? '<p class="small muted leyenda"><span class="marca-q">Tachado</span>: lo que se quita. <span class="marca-p">Resaltado</span>: lo nuevo.</p>' : '')) +
        (c.accion === 'editar' ? resumenCambios(actual, nueva, quitado, puesto) : '') +
        '<p class="err" id="rev-err" hidden></p>' +
        '<div class="rev-cols">' +
          (c.accion === 'borrar'
            ? columna('Receta que se borraría', actual, null, 'rev-antes')
            : columna('Cómo está ahora', actual, quitado, 'rev-antes') + columna('Con el cambio', nueva, puesto, 'rev-despues')) +
        '</div>' +
      '</div>';
    if (resuelto) return;
    const decidir = async (aprobar) => {
      if (!aprobar && !(await preguntar('¿Rechazar este cambio? La receta se queda como está.', 'Rechazar', true))) return;
      $app.querySelectorAll('.rev-botones button').forEach((b) => { b.disabled = true; });
      try {
        const est = await api.resolverCambio(id, token, aprobar);
        await cargarRemotas();
        if (ruta().vista !== 'revisar') return;
        $app.innerHTML = '<div class="form-wrap"><h1 class="serif">' + (est === 'aprobado' ? (c.accion === 'borrar' ? 'Receta borrada' : 'Cambio publicado') : 'Cambio rechazado') + '</h1>' +
          '<p class="lead">' + (est === 'aprobado' ? (c.accion === 'borrar' ? 'Ya no se ve en la web.' : 'Ya se ve en la web.') : 'La receta se queda como estaba.') + '</p>' +
          '<div class="form-actions">' + (est === 'aprobado' && c.accion === 'borrar' ? '' : '<a class="btn solid" href="' + enlace('receta', c.receta_id) + '">Ver la receta</a>') +
          '<a class="btn quiet" href="#inicio">Ir al índice</a></div></div>';
        window.scrollTo(0, 0);
      } catch (e) {
        $app.querySelectorAll('.rev-botones button').forEach((b) => { b.disabled = false; });
        const er = document.getElementById('rev-err');
        if (er) { er.hidden = false; er.textContent = e.code === 'clave' ? 'Este enlace de revisión no es válido.' : mensajeError(e); }
      }
    };
    document.getElementById('b-aprobar').addEventListener('click', () => decidir(true));
    document.getElementById('b-rechazar').addEventListener('click', () => decidir(false));
  }

  function resumenCambios(antes, ahora, quitado, puesto) {
    const otros = [];
    if (antes && ahora) {
      if ((antes.autor || '') !== (ahora.autor || '')) otros.push('Quién la comparte: ' + (antes.autor || '—') + ' → ' + (ahora.autor || '—'));
      if ((antes.categoria || '') !== (ahora.categoria || '')) otros.push('Tipo de plato: ' + (antes.categoria || '—') + ' → ' + (ahora.categoria || '—'));
      if (JSON.stringify(antes.fotos || []) !== JSON.stringify(ahora.fotos || [])) otros.push('Las fotos han cambiado.');
    }
    const items = [...quitado].map((t) => '<li class="q"><span class="marca-q">' + esc(t) + '</span></li>')
      .concat([...puesto].map((t) => '<li class="p"><span class="marca-p">' + esc(t) + '</span></li>'))
      .concat(otros.map((t) => '<li>' + esc(t) + '</li>'));
    return '<div class="rev-resumen"><h2 class="caps">Qué cambia</h2>' +
      (items.length ? '<ul>' + items.join('') + '</ul>' : '<p class="muted">Solo cambia el orden o detalles de formato.</p>') + '</div>';
  }

  function idNuevo(titulo) {
    const base = slug(titulo);
    let id = base, n = 2;
    while (recetas.some((x) => x.id === id) || remotas[id]) id = base + '-' + n++;
    return id;
  }

  function mensajeError(e) {
    switch (e && e.code) {
      case 'clave': return 'La clave de la familia no es correcta. Escríbela otra vez.';
      case 'red': return 'No hay conexión. Inténtalo de nuevo en un momento.';
      case 'sin-tablas': return 'La base de datos aún no está preparada (ver LEEME.md).';
      default: return (e && e.message) || 'Algo ha fallado. Inténtalo de nuevo.';
    }
  }

  /* ---------- temporizadores: panel flotante, siguen contando aunque cambies de receta ---------- */
  const relojes = (() => {
    const KEY = 'recetas-relojes';
    let lista = [];
    try { lista = JSON.parse(leer(KEY) || '[]').filter((x) => x && x.id && x.total > 0); } catch (e) { lista = []; }
    let audio = null, tic = null, $p = null, $vivo = null;
    const guardar = () => escribir(KEY, lista.length ? JSON.stringify(lista) : null);
    const queda = (x) => (x.fin ? x.fin - Date.now() : x.resta);
    const listo = (x) => queda(x) <= 0;
    const fmt = (ms) => {
      const s = Math.max(0, Math.ceil(ms / 1000));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
      return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(ss).padStart(2, '0');
    };
    function prepararAudio() {
      try {
        audio = audio || new (window.AudioContext || window.webkitAudioContext)();
        if (audio.state === 'suspended') audio.resume();
      } catch (e) { audio = null; }
    }
    function pitar() {
      try {
        prepararAudio();
        if (audio) {
          const t0 = audio.currentTime + 0.02;
          [0, 0.28, 0.56].forEach((d) => {
            const o = audio.createOscillator(), g = audio.createGain();
            o.type = 'sine'; o.frequency.value = 880;
            g.gain.setValueAtTime(0.0001, t0 + d);
            g.gain.exponentialRampToValueAtTime(0.35, t0 + d + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.2);
            o.connect(g); g.connect(audio.destination);
            o.start(t0 + d); o.stop(t0 + d + 0.22);
          });
        }
      } catch (e) {}
      try { if (navigator.vibrate) navigator.vibrate([300, 150, 300]); } catch (e) {}
    }
    function pintar() {
      if (!$p) {
        $p = document.createElement('aside');
        $p.className = 'relojes';
        $p.setAttribute('aria-label', 'Temporizadores');
        $p.addEventListener('click', accion);
        document.body.appendChild($p);
        $vivo = document.createElement('p');
        $vivo.className = 'solo-lector';
        $vivo.setAttribute('aria-live', 'assertive');
        document.body.appendChild($vivo);
      }
      $p.hidden = !lista.length;
      document.body.classList.toggle('con-relojes', !!lista.length);
      $p.innerHTML = lista.map((x) => {
        const fin = listo(x);
        return '<div class="reloj' + (fin ? ' listo' : x.fin ? '' : ' parado') + '" data-id="' + esc(x.id) + '">' +
          '<div class="r-t"><span class="r-n">' + esc(x.receta) + '</span><span class="small">' + esc(x.etiqueta) + '</span></div>' +
          '<div class="r-c">' + (fin ? '¡Listo!' : fmt(queda(x))) + '</div>' +
          '<div class="r-b">' +
            (fin ? '<button type="button" data-a="mas">+1 min</button><button type="button" data-a="quitar" class="r-ok">Hecho</button>'
                 : '<button type="button" data-a="pausa">' + (x.fin ? 'Pausa' : 'Seguir') + '</button><button type="button" data-a="mas">+1 min</button>' +
                   '<button type="button" data-a="quitar" aria-label="Quitar el temporizador">×</button>') +
          '</div></div>';
      }).join('');
      arrancar();
    }
    function actualizar() {
      let cambia = false;
      lista.forEach((x) => {
        const el = $p && $p.querySelector('.reloj[data-id="' + x.id + '"] .r-c');
        if (listo(x)) {
          if (!x.avisado) { x.avisado = Date.now(); cambia = true; if ($vivo) $vivo.textContent = '¡Listo! ' + x.receta + ': ' + x.etiqueta + '.'; }
          // Vuelve a sonar cada 4 segundos durante un minuto, o hasta pulsar «Hecho».
          if (Date.now() - x.avisado < 60000 && Math.round((Date.now() - x.avisado) / 1000) % 4 === 0) pitar();
        } else if (el) el.textContent = fmt(queda(x));
      });
      if (cambia) { guardar(); pintar(); }
      if (!lista.some((x) => x.fin && (!listo(x) || Date.now() - x.avisado < 60000))) { clearInterval(tic); tic = null; }
    }
    function arrancar() { if (!tic && lista.some((x) => x.fin)) tic = setInterval(actualizar, 1000); }
    function accion(e) {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      prepararAudio();
      const id = b.closest('.reloj').dataset.id;
      const x = lista.find((y) => y.id === id);
      if (!x) return;
      const ahora = Date.now();
      if (b.dataset.a === 'quitar') lista = lista.filter((y) => y !== x);
      else if (b.dataset.a === 'pausa') {
        if (x.fin) { x.resta = x.fin - ahora; x.fin = null; } else { x.fin = ahora + x.resta; x.resta = null; }
      } else if (b.dataset.a === 'mas') {
        if (listo(x)) { x.fin = ahora + 60000; x.resta = null; x.avisado = 0; } else if (x.fin) x.fin += 60000; else x.resta += 60000;
        x.total += 60000;
      }
      guardar();
      pintar();
      const igual = $p.querySelector('.reloj[data-id="' + id + '"] [data-a="' + b.dataset.a + '"]');
      if (igual) igual.focus();
    }
    function nuevo(min, receta, texto) {
      prepararAudio();
      const ms = Math.round(min * 60000);
      if (lista.length >= 6) lista.shift();
      const x = { id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), receta, etiqueta: duracion(min), total: ms, fin: Date.now() + ms, resta: null, avisado: 0 };
      lista.push(x);
      guardar();
      pintar();
      const el = $p.querySelector('.reloj[data-id="' + x.id + '"]');
      if (el) { el.classList.add('recien'); setTimeout(() => el.classList.remove('recien'), 900); }
      if ($vivo) $vivo.textContent = 'Temporizador de ' + x.etiqueta + ' en marcha.';
    }
    if (lista.length) setTimeout(pintar, 0);
    return { nuevo };
  })();

  contarVisita();

  // Para pruebas desde la consola.
  window.__recetas = { ordenarTexto, conTiempos, adivinarCategoria, clasificar, cantidadDe, listaMercadona, estado: () => estado };

  cargar();
})();
