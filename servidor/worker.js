// Intermediario de Tomy: guarda la clave de Gemini en secreto (variable GEMINI_KEY)
// y sólo acepta pedidos desde la página de Tomy.
const ALLOWED = ['https://salecaptura.github.io', 'https://tomykids.pages.dev'];
const MODELS = ['gemini-flash-latest', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const ok = ALLOWED.includes(origin) || /^https:\/\/[a-z0-9-]+\.tomykids\.pages\.dev$/.test(origin);
    const cors = { 'Access-Control-Allow-Origin': ok ? origin : ALLOWED[0], 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST' || !ok) return new Response('No permitido', { status: 403, headers: cors });
    const body = await req.text();
    if (body.length > 3000000) return new Response('Muy largo', { status: 413, headers: cors });
    let model = new URL(req.url).searchParams.get('model');
    if (!MODELS.includes(model)) model = MODELS[0];
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY }, body });
    return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') || 'text/event-stream' } });
  }
};
