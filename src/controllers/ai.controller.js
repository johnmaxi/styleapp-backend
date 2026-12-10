// src/controllers/ai.controller.js
// OpenRouter con router automatico de modelos gratuitos

const HAIRCUT_CATALOG = [
  { id: "fade_bajo",       name: "Fade Bajo",        desc: "degradado suave desde la nuca" },
  { id: "fade_medio",      name: "Fade Medio",       desc: "degradado desde la mitad de la cabeza" },
  { id: "fade_alto",       name: "Fade Alto",        desc: "degradado alto con contraste marcado" },
  { id: "undercut",        name: "Undercut",         desc: "lados y nuca rapados, volumen arriba" },
  { id: "pompadour",       name: "Pompadour",        desc: "cabello peinado hacia atras con volumen frontal" },
  { id: "texturizado",     name: "Texturizado",      desc: "capas con textura natural y movimiento" },
  { id: "clasico_lateral", name: "Clasico con Raya", desc: "raya lateral, formal y elegante" },
  { id: "buzz_cut",        name: "Buzz Cut",         desc: "corte al ras uniforme muy corto" },
  { id: "corte_redondo",   name: "Corte Redondo",    desc: "forma redondeada que suaviza rasgos" },
  { id: "mohawk_suave",    name: "Mohawk Suave",     desc: "tira central con lados degradados" },
  { id: "flequillo",       name: "Con Flequillo",    desc: "flequillo frontal recto o lateral" },
  { id: "crop_frances",    name: "Crop Frances",     desc: "flequillo corto con textura superior" },
];

const buildPrompt = (catalogText) =>
`Eres un experto estilista y barbero profesional. Analiza la foto y recomienda cortes de cabello.

CATALOGO:
${catalogText}

Responde SOLO en JSON sin markdown:
{
  "face_shape": "forma del rostro",
  "hair_type": "tipo de cabello",
  "top_picks": [
    {"id": "id_corte", "name": "nombre", "score": 95, "reason": "por que le favorece", "tips": "consejo"}
  ],
  "avoid": ["corte que no le favorece"],
  "general_advice": "consejo general"
}

Exactamente 4 cortes en top_picks. IDs exactos del catalogo.`;

function extractJSON(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) return JSON.parse(fenced[1]);
  const obj = text.match(/(\{[\s\S]*\})/);
  if (obj) return JSON.parse(obj[1]);
  return JSON.parse(text);
}

// ── OpenRouter — segundo proveedor ─────────────────────────────────────────
// Modelos de pago con entrada de imagen (verificado en openrouter.ai/api/v1/models, dic 2026).
// Las variantes :free de estos modelos ya no existen en OpenRouter.
const DEFAULT_OPENROUTER_MODELS = "google/gemma-3-27b-it,mistralai/mistral-small-3.1-24b-instruct";

async function callOpenRouter(image_base64, media_type, catalogText) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY no configurada");

  const models = [...new Set(
    (process.env.OPENROUTER_MODELS ?? DEFAULT_OPENROUTER_MODELS)
      .split(",").map((m) => m.trim()).filter(Boolean)
  )];
  if (models.length === 0) throw new Error("OPENROUTER_MODELS esta vacia");

  const failures = [];
  for (const model of models) {
    try {
      console.log(`AI: intentando OpenRouter modelo ${model}`);
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://styleapp.co",
          "X-Title": "StyleApp Haircut AI",
        },
        body: JSON.stringify({
          model,
          max_tokens: 1200,
          messages: [{
            role: "user",
            content: [
              { type: "image_url", image_url: { url: `data:${media_type};base64,${image_base64}` } },
              { type: "text", text: buildPrompt(catalogText) },
            ],
          }],
        }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        const msg = data.error?.message || `HTTP ${response.status}`;
        throw new Error(`OpenRouter ${model}: ${msg}`);
      }

      const text = data.choices?.[0]?.message?.content;
      if (!text) throw new Error(`OpenRouter ${model} sin texto en respuesta`);

      console.log(`AI: OpenRouter OK con ${model}`);
      return text;
    } catch (err) {
      console.warn(`OpenRouter ${model} fallo:`, err.message);
      failures.push(shorten(err.message.replace(/^OpenRouter /, "")));
    }
  }
  throw new MultiFailureError("OpenRouter", failures);
}

// ── Gemini — proveedor principal ───────────────────────────────────────────
// Modelos configurables para no tocar codigo cuando Google retire uno.
// Respaldo por defecto (docs Gemini, dic 2026): estables, sin fecha de retiro y con entrada de imagen.
// gemini-2.5-flash ya esta deprecado (Google lo redirige a gemini-3.5-flash-lite).
const DEFAULT_GEMINI_MODEL           = "gemini-3.6-flash";
const DEFAULT_GEMINI_FALLBACK_MODELS = "gemini-3.8-flash,gemini-3.5-flash-lite";
const GEMINI_RETRY_DELAYS_MS         = [1000]; // un solo reintento en 503/429, luego siguiente modelo
const GEMINI_RETRYABLE_STATUS        = new Set([429, 503]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shorten = (s, n = 200) => (s.length > n ? s.slice(0, n) + "..." : s);

// Error que reune varios fallos para poder mostrarlos todos al final
class MultiFailureError extends Error {
  constructor(label, failures) {
    super(`${label}: ${failures.join(" | ")}`);
    this.failures = failures;
  }
}

function geminiModels() {
  const primary   = (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const fallbacks = (process.env.GEMINI_FALLBACK_MODELS ?? DEFAULT_GEMINI_FALLBACK_MODELS)
    .split(",").map((m) => m.trim()).filter(Boolean);
  return [...new Set([primary, ...fallbacks])];
}

// Una llamada a un modelo concreto. Devuelve { text } o { status, error }.
async function geminiRequest(apiKey, model, image_base64, media_type, catalogText, withThinking) {
  // Gemini 3.x: los tokens de "thinking" cuentan contra maxOutputTokens.
  // "low" reduce latencia/costo; 3.8 Flash acepta low | medium | high (minimal da error).
  const generationConfig = { maxOutputTokens: 8192 }; // temperature eliminado: Gemini 3.6+ no lo soporta
  if (withThinking) {
    generationConfig.thinkingConfig = { thinkingLevel: process.env.GEMINI_THINKING_LEVEL || "low" };
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ parts: [
        { inlineData: { mimeType: media_type, data: image_base64 } },
        { text: buildPrompt(catalogText) },
      ]}],
      generationConfig,
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!response.ok) {
    return { status: response.status, error: shorten(await response.text()) };
  }

  const data = await response.json();
  const candidate = data.candidates?.[0];
  // Ignorar partes de "thought" y unir solo el texto de la respuesta
  const text = (candidate?.content?.parts || [])
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("");
  if (!text) return { status: 200, error: `sin texto (finishReason: ${candidate?.finishReason || "?"})` };
  return { text };
}

async function callGemini(image_base64, media_type, catalogText) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY no configurada");

  const failures = [];

  for (const model of geminiModels()) {
    let withThinking = true;

    for (let attempt = 0; attempt <= GEMINI_RETRY_DELAYS_MS.length; attempt++) {
      let result;
      try {
        result = await geminiRequest(apiKey, model, image_base64, media_type, catalogText, withThinking);
      } catch (err) {
        // Error de red o timeout: no se reintenta, se pasa al siguiente modelo
        result = { status: "red", error: err.message };
      }

      if (result.text) {
        if (model !== geminiModels()[0] || attempt > 0) {
          console.log(`AI: Gemini OK con ${model} (intento ${attempt + 1})`);
        }
        return result.text;
      }

      // Un modelo de respaldo podria no aceptar thinkingLevel: repetir sin el (no cuenta como reintento)
      if (result.status === 400 && withThinking && /thinking/i.test(result.error)) {
        withThinking = false;
        attempt--;
        continue;
      }

      const retryable = GEMINI_RETRYABLE_STATUS.has(result.status);
      const hasRetry  = attempt < GEMINI_RETRY_DELAYS_MS.length;
      if (retryable && hasRetry) {
        const wait = GEMINI_RETRY_DELAYS_MS[attempt];
        console.warn(`Gemini ${model} respondio ${result.status}, reintento ${attempt + 1}/${GEMINI_RETRY_DELAYS_MS.length} en ${wait} ms`);
        await sleep(wait);
        continue;
      }

      const tries = attempt + 1;
      failures.push(`${model} ${result.status}${tries > 1 ? ` tras ${tries} intentos` : ""}: ${result.error}`);
      console.warn(`Gemini ${model} fallo:`, failures[failures.length - 1]);
      break;
    }
  }

  throw new MultiFailureError("Gemini", failures);
}

// ── Anthropic — ultimo recurso ─────────────────────────────────────────────
// Si la clave da 401 se deshabilita hasta reiniciar el servidor (no tiene sentido repetirla).
let anthropicDisabledReason = null;

async function callAnthropic(image_base64, media_type, catalogText) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurada");
  const Anthropic = require("@anthropic-ai/sdk");
  const client = new Anthropic.Anthropic({ apiKey });
  let response;
  try {
    response = await client.messages.create({
      model: "claude-opus-4-5",
      max_tokens: 1200,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type, data: image_base64 } },
        { type: "text", text: buildPrompt(catalogText) },
      ]}],
    });
  } catch (err) {
    if (err.status === 401) {
      anthropicDisabledReason = "clave invalida (401)";
      console.error("Anthropic: ANTHROPIC_API_KEY invalida (401). Se deshabilita hasta reiniciar el servidor.");
    }
    throw err;
  }
  return response.content[0]?.text || "";
}

// ── Controller ─────────────────────────────────────────────────────────────
exports.analyzHaircut = async (req, res) => {
  try {
    const { image_base64, media_type = "image/jpeg" } = req.body;

    if (!image_base64)
      return res.status(400).json({ ok: false, error: "Se requiere la imagen en base64" });

    if (image_base64.length > 7_000_000)
      return res.status(400).json({ ok: false, error: "Imagen demasiado grande. Usa foto menor a 5MB" });

    const catalogText = HAIRCUT_CATALOG.map((c, i) => `${i + 1}. ${c.name}: ${c.desc}`).join("\n");

    const providers = [];
    // Orden: Gemini -> OpenRouter -> Anthropic
    if (process.env.GEMINI_API_KEY)     providers.push({ name: "gemini",     fn: callGemini     });
    if (process.env.OPENROUTER_API_KEY) providers.push({ name: "openrouter", fn: callOpenRouter });
    if (process.env.ANTHROPIC_API_KEY && !anthropicDisabledReason)
      providers.push({ name: "anthropic", fn: callAnthropic });

    if (providers.length === 0)
      return res.status(500).json({ ok: false, error: "No hay proveedor de IA configurado" });

    let rawText, providerUsed;
    const failures = []; // resumen de TODOS los fallos, no solo el ultimo

    for (const p of providers) {
      try {
        rawText = await p.fn(image_base64, media_type, catalogText);
        providerUsed = p.name;
        break;
      } catch (err) {
        console.warn(`${p.name} fallo:`, err.message);
        failures.push(err instanceof MultiFailureError ? err.message : `${p.name}: ${shorten(err.message)}`);
      }
    }

    if (!rawText) {
      if (process.env.ANTHROPIC_API_KEY && !providers.some((p) => p.name === "anthropic")) {
        failures.push(`anthropic: omitido, ${anthropicDisabledReason} en una peticion anterior (reinicia el servidor tras corregir la clave)`);
      }
      console.error("Todos los proveedores de IA fallaron:\n - " + failures.join("\n - "));
      return res.status(503).json({
        ok: false,
        error: "Servicio de IA no disponible. Intenta mas tarde.",
        details: failures,
      });
    }

    let analysis;
    try {
      analysis = extractJSON(rawText);
    } catch (e) {
      console.error("JSON parse error:", e.message, "| Raw:", rawText.substring(0, 300));
      return res.status(500).json({ ok: false, error: "No se pudo procesar el analisis. Intenta con otra foto." });
    }

    if (analysis.top_picks) {
      analysis.top_picks = analysis.top_picks.map((pick) => {
        const cat = HAIRCUT_CATALOG.find((c) => c.id === pick.id);
        return { ...pick, name: cat?.name || pick.name };
      });
    }

    // Limpiar "avoid" — modelos free a veces retornan numeros en vez de texto
    if (analysis.avoid && Array.isArray(analysis.avoid)) {
      analysis.avoid = analysis.avoid.map((item) => {
        const num = parseInt(item, 10);
        if (!isNaN(num) && num >= 1 && num <= HAIRCUT_CATALOG.length) {
          const cat = HAIRCUT_CATALOG[num - 1];
          return cat.name + ": no complementa bien tu forma de rostro";
        }
        const byId = HAIRCUT_CATALOG.find((c) => c.id === String(item));
        if (byId) return byId.name + ": no complementa bien tu forma de rostro";
        return typeof item === "string" && item.length > 3 ? item : null;
      }).filter(Boolean);

      if (analysis.avoid.length === 0) {
        analysis.avoid = ["Cortes con mucho volumen lateral si tienes rostro redondo o cuadrado"];
      }
    }

    return res.json({ ok: true, data: analysis, provider: providerUsed });

  } catch (err) {
    console.error("AI HAIRCUT ERROR:", err);
    return res.status(500).json({ ok: false, error: "Error inesperado en el analisis de IA" });
  }
};
