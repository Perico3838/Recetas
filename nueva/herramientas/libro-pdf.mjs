// Genera el libro en PDF con todas las recetas (portada, índice y una receta por página).
// Uso: node libro-pdf.mjs <dirección de la web nueva> <archivo.pdf>
// Lo usa el flujo .github/workflows/libro-pdf.yml cada día y cuando cambia la web.
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://localhost:8080/nueva/';
const salida = process.argv[3] || 'recetas-de-cocina-familiares.pdf';

const navegador = await chromium.launch();
const pagina = await navegador.newPage({ viewport: { width: 1200, height: 900 } });
pagina.on('pageerror', (e) => console.error('Error en la página:', e.message));
await pagina.emulateMedia({ media: 'print' });
await pagina.goto(url.replace(/#.*$/, '') + '#libro', { waitUntil: 'networkidle' });
await pagina.waitForFunction(() => document.body.dataset.libroListo === '1', null, { timeout: 120000 });
const estado = await pagina.evaluate(() => window.__recetas.estado());
const hojas = await pagina.locator('.libro .hoja').count();
console.log('Estado:', estado, '· hojas:', hojas);
if (estado !== 'ok' && !process.env.LIBRO_DEMO) throw new Error('No se han podido leer las recetas (estado: ' + estado + ')');
const fotosRotas = await pagina.evaluate(() => [...document.querySelectorAll('.libro img')].filter((i) => !i.naturalWidth).map((i) => i.src));
if (fotosRotas.length) console.warn('Fotos que no cargan:', fotosRotas);
await pagina.pdf({ path: salida, preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
await navegador.close();
console.log('Hecho:', salida);
