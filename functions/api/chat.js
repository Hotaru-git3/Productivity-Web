// Cloudflare Pages Function: proxy chat Co-Dash di /api/chat.
// Kunci NVIDIA hanya dibaca dari environment server NVIDIA_API_KEY.
// Jalur lama Netlify Function pensiun sesudah jalur ini terbukti
// di deploy Cloudflare asli.

const UPSTREAM_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const ALLOWED_MODELS = new Set([
  "deepseek-ai/deepseek-v4-flash",
  "meta/llama-4-maverick-17b-128e-instruct",
]);
const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);
const MAX_MESSAGES = 20;
const MAX_TEXT_LENGTH = 40000;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function errorResponse(status, message) {
  return jsonResponse(status, { error: { message } });
}

function isSameOrigin(request) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return false;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite && !["same-origin", "none"].includes(fetchSite)) return false;
  return true;
}

function validateContent(content) {
  if (typeof content === "string") {
    return content.length <= MAX_TEXT_LENGTH ? content : null;
  }
  if (!Array.isArray(content) || content.length === 0 || content.length > 4) {
    return null;
  }
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") return null;
    if (part.type === "text") {
      if (typeof part.text !== "string" || part.text.length > MAX_TEXT_LENGTH) return null;
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "image_url") {
      const imageUrl = part.image_url?.url;
      if (typeof imageUrl !== "string") return null;
      const match = imageUrl.match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!match || !ALLOWED_IMAGE_TYPES.has(match[1])) return null;
      parts.push({ type: "image_url", image_url: { url: imageUrl } });
    } else {
      return null;
    }
  }
  return parts;
}

function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (!ALLOWED_MODELS.has(payload.model)) return null;
  if (!Array.isArray(payload.messages) ||
      payload.messages.length === 0 ||
      payload.messages.length > MAX_MESSAGES) return null;
  if (payload.stream !== undefined && payload.stream !== false) return null;

  const messages = [];
  for (const message of payload.messages) {
    if (!message || typeof message !== "object") return null;
    if (!ALLOWED_ROLES.has(message.role)) return null;
    const content = validateContent(message.content);
    if (content === null) return null;
    messages.push({ role: message.role, content });
  }

  const clean = { model: payload.model, messages, stream: false };
  if (payload.temperature !== undefined) {
    if (!Number.isFinite(payload.temperature) ||
        payload.temperature < 0 || payload.temperature > 2) return null;
    clean.temperature = payload.temperature;
  }
  if (payload.top_p !== undefined) {
    if (!Number.isFinite(payload.top_p) || payload.top_p < 0 || payload.top_p > 1) return null;
    clean.top_p = payload.top_p;
  }
  if (payload.max_tokens !== undefined) {
    if (!Number.isInteger(payload.max_tokens) ||
        payload.max_tokens < 1 || payload.max_tokens > 4096) return null;
    clean.max_tokens = payload.max_tokens;
  }
  return clean;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== "POST") {
    return errorResponse(405, "Metode tidak diizinkan.");
  }
  if (!isSameOrigin(request)) {
    return errorResponse(403, "Permintaan tidak diizinkan.");
  }
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return errorResponse(415, "Isi permintaan harus JSON.");
  }
  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return errorResponse(413, "Isi permintaan terlalu besar.");
  }

  const apiKey = env?.NVIDIA_API_KEY;
  if (!apiKey) {
    return errorResponse(500, "Layanan AI belum dikonfigurasi.");
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return errorResponse(400, "Isi permintaan tidak bisa dibaca.");
  }
  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return errorResponse(413, "Isi permintaan terlalu besar.");
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return errorResponse(400, "Isi permintaan bukan JSON yang valid.");
  }

  const cleanPayload = validatePayload(payload);
  if (!cleanPayload) {
    return errorResponse(400, "Isi permintaan tidak valid.");
  }

  let upstream;
  try {
    upstream = await fetch(UPSTREAM_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(cleanPayload),
    });
  } catch {
    return errorResponse(502, "Layanan AI tidak bisa dihubungi. Coba lagi nanti.");
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return errorResponse(502, "Respons layanan AI tidak valid. Coba lagi nanti.");
  }

  if (!upstream.ok) {
    // Detail upstream tidak diteruskan apa adanya supaya kunci dan
    // keterangan internal tidak bocor ke klien.
    return errorResponse(
      upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
      "Layanan AI menolak permintaan. Coba lagi nanti."
    );
  }

  return jsonResponse(200, data);
}
