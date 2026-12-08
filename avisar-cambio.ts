// Supabase Edge Function: manda un correo cuando alguien cambia o pide borrar una receta,
// con lo que ha cambiado y un enlace para aprobarlo o rechazarlo en la web.
// Se crea en Supabase → Edge Functions con el nombre "avisar-cambio" (ver LEEME.md), con "Verify JWT" desactivado.
// Secretos que necesita (Edge Functions → Secrets):
//   RESEND_API_KEY  la clave de resend.com (el servicio que envía el correo)
//   EMAIL_AVISOS    a qué correo llegan los avisos (el mismo con el que te registras en Resend)
//   WEB_URL         la dirección de la web, por ejemplo https://perico3838.github.io/Recetas/
// Solo avisa una vez de cada cambio pendiente, así que nadie puede usarla para mandar correos de más.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (datos: unknown, status = 200) =>
  new Response(JSON.stringify(datos), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Receta = {
  titulo?: string; autor?: string; categoria?: string; raciones?: string;
  ingredientes?: string[]; intro?: string[]; pasos?: (string | { nota: string })[]; notas?: string[]; fotos?: string[];
};

const esc = (t: unknown) =>
  String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const lineas = (l?: unknown[]) => (l || []).map((x) => (x && typeof x === "object" ? "· " + (x as { nota: string }).nota : String(x ?? ""))).filter((x) => x.trim());

// Qué ha cambiado, campo a campo: lo quitado tachado en rojo y lo nuevo en verde.
function diferencias(antes: Receta | null, ahora: Receta): string {
  if (!antes) return '<p style="color:#6d6d6d">No he encontrado cómo estaba antes; en la web verás la receta completa.</p>';
  const out: string[] = [];
  const simple: [keyof Receta, string][] = [["titulo", "Título"], ["autor", "Quién la comparte"], ["categoria", "Tipo de plato"], ["raciones", "Para cuántos"]];
  for (const [k, nombre] of simple) {
    const a = String(antes[k] ?? ""), b = String(ahora[k] ?? "");
    if (a !== b) out.push(`<p><b>${nombre}:</b> <s style="color:#a3321f">${esc(a) || "—"}</s> → <span style="background:#fff1a8">${esc(b) || "—"}</span></p>`);
  }
  const listas: [keyof Receta, string][] = [["ingredientes", "Ingredientes"], ["intro", "Introducción"], ["pasos", "Pasos"], ["notas", "Notas"]];
  for (const [k, nombre] of listas) {
    const a = lineas(antes[k] as unknown[]), b = lineas(ahora[k] as unknown[]);
    const quitadas = a.filter((x) => !b.includes(x)), nuevas = b.filter((x) => !a.includes(x));
    if (!quitadas.length && !nuevas.length) {
      if (a.join("\n") !== b.join("\n")) out.push(`<p><b>${nombre}:</b> cambiados de orden.</p>`);
      continue;
    }
    out.push(`<p style="margin-bottom:4px"><b>${nombre}:</b></p><ul style="margin-top:0;padding-left:18px">` +
      quitadas.map((x) => `<li><s style="color:#a3321f">${esc(x)}</s></li>`).join("") +
      nuevas.map((x) => `<li><span style="background:#fff1a8">${esc(x)}</span></li>`).join("") + "</ul>");
  }
  const fa = (antes.fotos || []).join(" "), fb = (ahora.fotos || []).join(" ");
  if (fa !== fb) out.push("<p><b>Fotos:</b> han cambiado.</p>");
  return out.length ? out.join("") : '<p style="color:#6d6d6d">No se ve ninguna diferencia en el texto.</p>';
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "método no permitido" }, 405);

  let id = "";
  try { id = String((await req.json()).id || ""); } catch { return json({ error: "petición no válida" }, 400); }
  if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: "petición no válida" }, 400);

  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const web = (Deno.env.get("WEB_URL") || "").replace(/#.*$/, "");
  const para = Deno.env.get("EMAIL_AVISOS") || "";
  const resend = Deno.env.get("RESEND_API_KEY") || "";
  if (!web || !para || !resend) return json({ error: "faltan los secretos RESEND_API_KEY, EMAIL_AVISOS o WEB_URL" }, 500);
  const h = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

  // Se marca como avisado antes de mandar nada: si dos peticiones llegan a la vez, solo una manda el correo.
  const marcado = await fetch(`${url}/rest/v1/recetas_cambios?id=eq.${id}&estado=eq.pendiente&avisado=eq.false`, {
    method: "PATCH", headers: { ...h, Prefer: "return=representation" }, body: JSON.stringify({ avisado: true }),
  });
  if (!marcado.ok) return json({ error: "no se ha podido leer el cambio" }, 500);
  const filas = await marcado.json();
  if (!filas.length) return json({ ok: true, yaAvisado: true });
  const c = filas[0];

  // Cómo estaba la receta: la última versión guardada o, si es del libro y nunca se ha tocado, la de recetas.json.
  let antes: Receta | null = null;
  try {
    const r = await fetch(`${url}/rest/v1/recetas?id=eq.${encodeURIComponent(c.receta_id)}&select=datos,borrada`, { headers: h });
    const x = await r.json();
    if (x.length && !x[0].borrada) antes = x[0].datos;
  } catch { /* sigue sin «antes» */ }
  if (!antes) {
    try {
      const libro: (Receta & { id: string })[] = await (await fetch(new URL("recetas.json", web))).json();
      antes = libro.find((r) => r.id === c.receta_id) || null;
    } catch { /* sigue sin «antes» */ }
  }

  const titulo = (c.datos && c.datos.titulo) || (antes && antes.titulo) || c.receta_id;
  const enlace = `${web}#revisar-${c.id}-${c.token}`;
  const borrar = c.accion === "borrar";
  const asunto = borrar ? `${c.quien} quiere borrar «${titulo}»` : `${c.quien} ha editado «${titulo}»`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#fff;color:#111;font:15px/1.5 Helvetica,Arial,sans-serif">
<div style="max-width:560px;margin:0 auto">
  <p style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#6d6d6d;margin:0 0 6px">Recetas de cocina familiares</p>
  <h1 style="font:700 26px/1.15 Georgia,serif;margin:0 0 16px;border-top:1px solid #111;padding-top:12px">${esc(asunto)}</h1>
  ${c.nota ? `<p style="border-left:3px solid #111;padding-left:12px;margin:0 0 18px"><i>«${esc(c.nota)}»</i></p>` : ""}
  ${borrar ? "<p>Si lo apruebas, la receta dejará de verse en la web.</p>" : diferencias(antes, c.datos || {})}
  <p style="margin:26px 0">
    <a href="${esc(enlace)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 20px;font-weight:600">Revisar y aprobar</a>
  </p>
  <p style="font-size:13px;color:#6d6d6d">Hasta que lo apruebes, en la web se sigue viendo la receta como estaba.
  En el enlace verás las dos versiones una al lado de la otra y podrás aprobarlo o rechazarlo.</p>
</div></body></html>`;

  const envio = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resend}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("EMAIL_REMITENTE") || "Recetas familiares <onboarding@resend.dev>",
      to: [para],
      subject: asunto,
      html,
    }),
  });
  if (!envio.ok) {
    // Se deja como no avisado para poder intentarlo de nuevo.
    await fetch(`${url}/rest/v1/recetas_cambios?id=eq.${id}`, { method: "PATCH", headers: h, body: JSON.stringify({ avisado: false }) });
    return json({ error: "no se ha podido mandar el correo" }, 502);
  }
  return json({ ok: true });
});
