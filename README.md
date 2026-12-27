# Recetas de cocina familiares

Una web con las 53 recetas del libro y un sitio para añadir recetas nuevas, con el mismo diseño que los PDFs.
Es la misma web que se ha preparado en Claude; la única diferencia es `config.js`, que la conecta con la base de datos.

- **Ver recetas:** cualquiera con el enlace. Buscador (por nombre o ingrediente), filtros por tipo de plato y por familia, y favoritas (cada uno las suyas).
- **En cada receta:** cambiar el número de personas, modo cocina (tachar lo hecho; la pantalla no se apaga), temporizadores en los tiempos de los pasos,
  y pasar a la receta anterior o siguiente (también deslizando el dedo).
- **Añadir una receta:** escribiéndola en la web o subiendo un Word (.docx). La foto es obligatoria (si el Word trae una, se usa esa).
  Se pasa a limpio con el estilo del libro, se revisa y se publica directamente.
- **Editar o borrar una receta:** el cambio **no se publica hasta que lo apruebes**. Te llega un correo con lo que ha cambiado y un botón
  «Revisar y aprobar» que abre una página con las dos versiones, una al lado de la otra, para aprobarlo o rechazarlo.
  Mientras tanto, en la web se sigue viendo la receta como estaba.
- **Imprimir:** cada receta se imprime como una página del libro.
- **Compartir:** botón en cada receta y «Compartir la web» en el índice. En el móvil abre el menú del teléfono
  (WhatsApp, Telegram, correo, SMS…); en el ordenador, una ventana con varias opciones y «Copiar enlace».
  Las recetas del libro salen en el chat con su foto y su título.
- **Instalarla como app:** botón «Instalar app» en el índice (en iPhone explica cómo hacerlo desde Safari).
  Una vez abierta, se ve sin internet: las recetas del libro, las nuevas que se hayan visto y sus fotos.
- **No hace falta clave:** cualquiera con el enlace puede añadir recetas, y los cambios y borrados esperan tu aprobación.

## Qué es cada archivo

Todo va en la misma carpeta (así se puede subir a GitHub de una vez desde la tablet).

| Archivo | Qué es |
|---|---|
| `index.html`, `app.js` | La web |
| `config.js` | Conexión con Supabase (la base de datos donde se guardan las recetas nuevas y los cambios) |
| `recetas.json` y los `.jpg` | Las recetas y fotos del libro |
| `recetas.sql` | Las tablas, los cambios pendientes y la carpeta de fotos (se pega en Supabase) |
| `avisar-cambio.ts` | La función que te manda el correo cuando alguien edita o quiere borrar una receta (se pega en Supabase) |
| `reescribir-receta.ts` | La función que reescribe las recetas nuevas al estilo del libro (opcional, se pega en Supabase) |
| `mammoth.browser.min.js` | Lector de archivos Word (licencia BSD en `mammoth-LICENSE.txt`) |
| `sw.js`, `manifest.webmanifest`, `icono-*.png` | Lo que permite instalarla como app y verla sin internet |
| carpeta `fuentes/` | Las tipografías, para que se vean igual sin internet |
| carpeta `app-android/` y `.github/` | La app de Android (ver más abajo) |
| carpeta `r/` y `portada-compartir.jpg` | Una página por receta del libro para que al compartirla salgan su foto y su título |

## Ponerla en marcha (una sola vez, todo se puede hacer desde la tablet con Chrome)

La app de GitHub para Android no deja subir archivos: usa github.com en el navegador.

### A. Subir la web a GitHub
1. Descomprime `recetas-familiares.zip` en la tablet (en la app Archivos: mantener pulsado → Extraer).
2. En github.com, entra con tu cuenta → botón **+** (arriba) → **New repository**.
   Nombre: `Recetas`, marca **Public** y pulsa **Create repository**.
3. En la página del repositorio vacío, pulsa **uploading an existing file**. Elige **todos** los archivos de la carpeta descomprimida
   (son 121, con la carpeta `r`) → espera a que terminen de subir → **Commit changes**.
4. **Settings** → **Pages** → en «Build and deployment», Source: **Deploy from a branch**, rama **main**, carpeta **/ (root)** → **Save**.
   A los 1-2 minutos la web está en `https://perico3838.github.io/Recetas/`.

### B. Preparar la base de datos (Supabase)
5. En supabase.com → tu proyecto → **SQL Editor** → **New query**. Pega todo el contenido de `recetas.sql`
   (lo más fácil: ábrelo en GitHub → botón «Copy raw file») y pulsa **Run**.
   Se puede volver a ejecutar más adelante sin perder nada.

### C. Que te lleguen los correos para aprobar los cambios
6. Entra en **resend.com** y regístrate **con el correo donde quieres recibir los avisos** (es gratis).
   Ve a **API Keys** → **Create API Key** → copia la clave (empieza por `re_`).
7. En Supabase, en el menú de la izquierda (en el móvil, el botón ☰ de arriba): **Edge Functions** (el icono de rayo/llaves `{ }`) → **Secrets**.
   También se llega desde **Project Settings** → **Edge Functions**. Añade estos tres secretos:
   - `RESEND_API_KEY` = la clave de Resend
   - `EMAIL_AVISOS` = tu correo (el mismo con el que te registraste en Resend)
   - `WEB_URL` = `https://perico3838.github.io/Recetas/`
8. En Supabase → **Edge Functions** → **Deploy a new function** → **Via editor**. Llámala exactamente `avisar-cambio`,
   borra el código de ejemplo, pega el contenido de `avisar-cambio.ts` y pulsa **Deploy**.
   Después, en los ajustes de la función, desactiva **Verify JWT** (Enforce JWT verification) y guarda.

### D. (Opcional) Reescritura con el estilo del libro
9. Consigue una clave de la API de Claude en console.anthropic.com → API Keys, y añádela en Supabase → Edge Functions → Secrets como `ANTHROPIC_API_KEY`.
10. Crea otra función como en el paso 8, llamada `reescribir-receta`, con el contenido de `reescribir-receta.ts`, y desactiva también «Verify JWT».
    Sin este paso la web funciona igual: ordena la receta ella sola (ingredientes, pasos numerados, notas), pero sin corregir el tono ni las faltas.

### E. Probarla y compartirla
11. Abre la web, entra en una receta → **Editar** → cambia algo → pon tu nombre → **Enviar cambio a revisar**.
    Te tiene que llegar el correo (mira también en Spam la primera vez). Pulsa «Revisar y aprobar» → **Aprobar y publicar**.
12. Manda a la familia el enlace de la web.

## App de Android

La app es la misma web, pero guardada dentro del móvil: las 53 recetas del libro, sus fotos y las tipografías vienen dentro,
así que se ven sin internet. Las recetas nuevas se descargan solas cuando hay conexión y se quedan guardadas (también sus fotos).

- **Descargarla:** desde la web en un móvil Android, botón **«Descargar la app»** en el índice, o directamente
  `https://github.com/Perico3838/Recetas/releases/download/app/recetas.apk`.
  Al abrir el archivo, Android pide permiso para «instalar apps de origen desconocido» desde el navegador: se acepta una vez.
- **Actualizarla:** GitHub construye una versión nueva sola cada vez que cambia la web (no hace falta para las recetas nuevas).
  La app avisa en el índice y basta con descargarla e instalarla encima: no se pierde nada (favoritas incluidas).
- **iPhone:** las apps de iPhone no se pueden instalar con un archivo; allí se usa la web con «Instalar app» (Compartir → «Añadir a pantalla de inicio»).
- **Firma:** para que Android acepte las actualizaciones, todas las versiones van firmadas con la misma firma. Se crea sola la primera vez
  y se guarda cifrada en `app-android/firma.enc`; la contraseña es el secreto `CLAVE_APP` de GitHub
  (Settings → Secrets and variables → Actions). **No borres ese secreto ni `firma.enc`**: sin ellos, para actualizar habría que desinstalar la app.
- Cómo se construye: `.github/workflows/app-android.yml` (Capacitor). Para construirla a mano: en GitHub → Actions → «App de Android» → Run workflow.

## Lista de la compra y libro en PDF

- **Lista de la compra.** En cada receta, «Añadir a la lista de la compra» (con las personas que tengas puestas).
  El carrito de arriba lleva a la lista, que tiene dos pestañas:
  - *Por recetas:* los ingredientes de cada receta, para ir tachando.
  - *Para Mercadona:* todo junto, sumado (si dos recetas llevan ajo, sale una vez con el total) y ordenado por las secciones
    de Mercadona. Cada cosa tiene un botón «Buscar» que la abre en la web de Mercadona. Lo que casi siempre hay en casa
    (sal, aceite, harina…) va aparte, en «Lo básico: mira si te falta».
  - Se pueden cambiar las personas de cada receta, añadir cosas sueltas y compartir la lista (sale lo que falta por comprar).
  - La lista se guarda en cada móvil u ordenador.
- **Libro en PDF.** Botón «Libro en PDF» en el índice: portada, índice con páginas y una receta por página, como el libro.
  - «Descargar el PDF» baja `recetas-de-cocina-familiares.pdf`, que GitHub rehace solo cada noche (y cada vez que cambia
    la web), con las recetas añadidas. Lo hace `.github/workflows/libro-pdf.yml` con `herramientas/libro-pdf.mjs`
    y queda en https://github.com/Perico3838/Recetas/releases/download/libro/recetas-de-cocina-familiares.pdf
  - «Imprimir o guardar como PDF» lo hace al momento desde el navegador.
  - GitHub para las tareas de cada noche si el repositorio pasa 60 días sin cambios; se vuelven a activar en Actions → Libro en PDF.

## Estadísticas (solo para ti)

La web cuenta cuántas veces pasa cada cosa (visitas, recetas abiertas, listas de la compra, PDF descargado…),
sin guardar nada de las personas: ni nombres, ni IP, ni cookies. Se ven en `#estadisticas`, que no sale en ningún menú
y pide la **clave de estadísticas**. Abriendo una vez el enlace con la clave (`…/Recetas/#estadisticas-LA-CLAVE`)
queda guardada en ese móvil u ordenador, y desde ese dispositivo ya no se cuentan tus visitas.
La base de datos solo guarda la huella de la clave; para cambiarla, ver el final de `recetas.sql`.

## Cambiar cosas más adelante

- **Poner una clave de la familia** (si algún día hace falta), en SQL Editor. La web la pedirá sola una vez en cada móvil:
  ```sql
  update public.recetas_ajustes set valor = 'la-clave' where clave = 'clave_familia';
  ```
  Para quitarla otra vez, lo mismo con `valor = ''`.
- **Correo de los avisos:** cambia el secreto `EMAIL_AVISOS` (y regístrate en Resend con ese correo: sin un dominio propio, Resend solo envía a la dirección de tu cuenta).
- **Actualizar la web:** en GitHub → **Add file** → **Upload files**, sube los archivos nuevos (sustituyen a los que tienen el mismo nombre) → **Commit changes**.
- **Cambios pendientes:** si se perdiera algún correo, en Supabase → **Table Editor** → `recetas_cambios` se ven todos (los de estado `pendiente` esperan tu visto bueno).

## Notas

- Las tipografías del libro (Noe Display y Founders Grotesk) son de pago; la web usa Fraunces y Hanken Grotesk, gratuitas (licencia SIL OFL) y muy parecidas.
- Las recetas nuevas guardan también el texto tal como lo escribió cada uno (`texto_original`), por si hay que recuperarlo.
- Si en `config.js` se dejan vacíos `url` y `anonKey`, la web funciona en modo prueba (como en Claude): lo que se añade se queda solo en ese navegador,
  y en lugar de mandar el correo enseña directamente el enlace de revisión.
- `config.js` apunta al proyecto de Supabase que ya tenías. Si prefieres uno solo para las recetas, crea otro proyecto gratis en supabase.com y cambia `url` y `anonKey` (Project Settings → API).
- En el texto del libro se corrigieron erratas de ortografía de los PDFs. El texto tal cual venía en los PDFs está aparte, en `recetas-texto-original-pdf.json` (no hace falta subirlo a GitHub).
