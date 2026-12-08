// Supabase Edge Function: reescribe una receta nueva con el estilo del libro familiar.
// Se crea en Supabase → Edge Functions con el nombre "reescribir-receta" (ver LEEME.md).
// Necesita el secreto ANTHROPIC_API_KEY y tener desactivado "Verify JWT".
import Anthropic from "npm:@anthropic-ai/sdk";
import { zodOutputFormat } from "npm:@anthropic-ai/sdk/helpers/zod";
import { z } from "npm:zod";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const Receta = z.object({
  titulo: z.string(),
  categoria: z.enum(["Entrantes y ensaladas", "Sopas y cremas", "Verduras", "Legumbres y guisos", "Arroces y pasta", "Huevos",
    "Pescados y mariscos", "Carnes", "Panes y masas", "Postres"]),
  raciones: z.string(),
  ingredientes: z.array(z.string()),
  intro: z.array(z.string()),
  pasos: z.array(z.string()),
  notas: z.array(z.string()),
});

const ESTILO = `Eres quien pasa a limpio el libro "Recetas de cocina familiares", un recetario que una tía diseñó para toda la familia. Recibes una receta tal como la ha escrito o pegado un familiar (a veces copiada de un Word, desordenada o con faltas) y la devuelves con la misma forma y el mismo tono que las del libro.

Cómo son las recetas del libro:
- titulo: corto, solo la primera letra en mayúscula (salvo nombres propios), sin punto final. Si la receta es "de la abuela Concha", "de Mamá"…, se mantiene.
- categoria: el tipo de plato, una de la lista (la que mejor encaje).
- raciones: siempre "Ingredientes para N personas:" (o "Ingredientes para N raciones:", "para 4 horneadas:", lo que corresponda). Si el texto no dice cuántos comen, pon "Ingredientes:".
- ingredientes: uno por línea, cantidad primero y en cifras ("1 kg de carne picada de ternera", "2 dientes de ajo", "50 gr de almendras sin piel", "5 cucharadas soperas de AOVE", "1 vaso de vino blanco"). Sin viñetas ni punto final. Los que no llevan cantidad van solos con mayúscula inicial: "Sal", "Perejil", "Aceite de oliva virgen extra". Si la receta tiene partes (salsa, aliño, masa…), deja una línea vacía "" y después una línea con el nombre de la parte ("Salsa"), seguida de sus ingredientes.
- intro: casi siempre vacía. Solo si el texto cuenta de dónde viene el plato o un truco importante, uno o dos párrafos breves.
- pasos: numerados por la web, así que no escribas números. Cada paso es una o dos frases claras, en presente y en primera persona del plural ("Ponemos el aceite a calentar…", "Añadimos el vino dejándolo cocer un rato.") o con "se" impersonal ("Se pican la cebolla y el puerro."). Elige una de las dos formas y úsala en toda la receta. Tono casero y cercano: se conservan los comentarios personales de quien la escribe ("a mí me gustan pequeñas", "¡Riquísimas!!!", "es más rico que no cueza"). Tiempos, temperaturas y utensilios concretos (olla rápida, minipimer, 180º, 10 minutos).
- notas: consejos finales, con qué se acompaña, cómo se conserva, variantes. Párrafos cortos. Vacío si no hay.

Reglas:
- No inventes ingredientes, cantidades, tiempos ni pasos que no estén en el texto. Si algo falta, no lo rellenes.
- Todo ingrediente que aparezca en los pasos debe estar en la lista de ingredientes (sin cantidad si no la dan).
- Corrige faltas de ortografía y tildes; respeta las palabras de la familia (minipimer, AOVE, pochar…).
- Escribe en español de España.
- Si el texto no es una receta de cocina, devuelve el título vacío y todo lo demás vacío.`;

const EJEMPLO = `Ejemplo de receta del libro (autor: Nacha y Pedro):
titulo: Almejas de la abuela Nachi
categoria: Pescados y mariscos
raciones: Ingredientes para 5 personas:
ingredientes: ["1 kg de almejas", "3 cucharadas de aceite", "2 cebollas", "2 dientes de ajo", "Un ramito de perejil", "1 vaso de vino blanco", "No sal", "Opcional ½ cuchara de harina"]
pasos: ["Ponemos el aceite a calentar en una olla y le echamos la cebolla y el ajo picaditos dejándolos pochar (que no se dore).", "Luego añadimos el vino dejándolo cocer un rato.", "Si queremos que la salsa sea espesa, añadiríamos la harina cociéndola también un ratito.", "A continuación, echamos las almejas poniendo el fuego fuerte. Y un ratito antes de que se abran todas, echamos el perejil (es más rico que este no cueza)."]
notas: []`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

async function claveOk(clave: string): Promise<boolean> {
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${url}/rest/v1/rpc/comprobar_clave_recetas`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_clave: clave }),
  });
  return r.ok && (await r.json()) === true;
}

const client = new Anthropic(); // lee ANTHROPIC_API_KEY de los secretos de la función

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "método no permitido" }, 405);

  let entrada: { clave?: string; texto?: string; titulo?: string; autor?: string };
  try { entrada = await req.json(); } catch { return json({ error: "petición no válida" }, 400); }
  const texto = (entrada.texto || "").trim();
  if (!texto) return json({ error: "falta el texto de la receta" }, 400);
  if (texto.length > 30000) return json({ error: "el texto es demasiado largo" }, 400);
  if (!(await claveOk(entrada.clave || ""))) return json({ error: "clave incorrecta" }, 401);

  const peticion = [
    entrada.autor ? `Quién la comparte: ${entrada.autor}` : "",
    entrada.titulo ? `Título que ha puesto: ${entrada.titulo}` : "",
    "Receta tal como la han escrito:",
    "<<<",
    texto,
    ">>>",
  ].filter(Boolean).join("\n");

  try {
    const respuesta = await client.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low", format: zodOutputFormat(Receta) },
      system: `${ESTILO}\n\n${EJEMPLO}`,
      messages: [{ role: "user", content: peticion }],
    });
    if (respuesta.stop_reason === "refusal") return json({ error: "no se ha podido reescribir esta receta" }, 422);
    const receta = respuesta.parsed_output;
    if (!receta || !receta.titulo) return json({ error: "el texto no parece una receta" }, 422);
    return json({ receta });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ error: "demasiadas peticiones, prueba en un minuto" }, 429);
    if (e instanceof Anthropic.APIError) return json({ error: "el servicio de reescritura ha fallado" }, 502);
    return json({ error: "error inesperado" }, 500);
  }
});
