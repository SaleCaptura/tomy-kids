// Intermediario de Tomy: esconde la clave de Gemini, genera voz y dibujos con Workers AI,
// FRENA EL GASTO con topes (mes, día, aparato) y junta aprendizaje ANÓNIMO.
const ALLOWED = ['https://salecaptura.github.io', 'https://tomykids.pages.dev'];
const MODELS = ['gemini-flash-latest', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const BAD_IMG = /\b(nud(e|ity)|naked|nsfw|sex\w*|porn\w*|erotic|lingerie|underwear|bikini|topless|breasts?|blood\w*|gore|guts|corpse|dead body|kill\w*|murder|suicide|self.?harm|gun|rifle|pistol|weapon|knife|drugs?|cocaine|weed|cigarettes?|smoking|alcohol|beer|vodka|gambl\w*|casino|nazi|swastika|desnud\w*|sangre|arma|droga|cigarrillo|cerveza)\b/i;

// ===== FRENO DE GASTO (en neuronas de Workers AI; 1.000 neuronas = USD 0,011) =====
// Mes: 1.000.000 ≈ USD 11 de uso, de los que ~USD 3,3 los cubre el cupo gratis diario → ~USD 8 extra por mes.
const TOPE_MES = 1000000, TOPE_DIA = 60000, TOPE_APARATO_DIA = 15000;
const NEU_LETRA = 2.73, NEU_DIBUJO = 77; // voz aura-2: 2.727 por 1.000 letras; dibujo FLUX 1024 a 6 pasos
// Charla (Gemini): pedidos por conexión
const CHARLA_MIN = 20, CHARLA_DIA = 400;

const EV = ['up', 'down', 'noent', 'turno'], TEMAS = ['tarea', 'juego', 'crear', 'dibujo', 'video', 'ciencia', 'charla'], EDADES = ['1-3', '4-6', '7-9', '10-12', '13-15'], LARGOS = ['corto', 'medio', 'largo'];

let tablaOK = false;
async function db(env) {
  if (!env.DB) return null;
  if (!tablaOK) { await env.DB.prepare('CREATE TABLE IF NOT EXISTS cnt (k TEXT PRIMARY KEY, n REAL NOT NULL DEFAULT 0)').run(); tablaOK = true; }
  return env.DB;
}
const sumar = (d, k, n) => d.prepare('INSERT INTO cnt (k, n) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET n = n + ?2').bind(k, n);
async function leer(d, keys) {
  const r = await d.prepare('SELECT k, n FROM cnt WHERE k IN (' + keys.map((_, i) => '?' + (i + 1)).join(',') + ')').bind(...keys).all();
  const o = {}; for (const x of r.results || []) o[x.k] = x.n; return o;
}
async function quien(req) { // aparato/conexión: huella anónima de la IP, nunca se guarda la IP
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tomy:' + ip));
  return [...new Uint8Array(h)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}
// ¿Queda presupuesto para gastar `neu` neuronas? Si sí, lo anota.
async function gastar(env, req, neu) {
  const d = await db(env); if (!d) return true;
  const hoy = new Date().toISOString().slice(0, 10), mes = hoy.slice(0, 7), ap = await quien(req);
  const k = ['g:m:' + mes, 'g:d:' + hoy, 'g:a:' + ap + ':' + hoy];
  const u = await leer(d, k);
  if ((u[k[0]] || 0) + neu > TOPE_MES || (u[k[1]] || 0) + neu > TOPE_DIA || (u[k[2]] || 0) + neu > TOPE_APARATO_DIA) return false;
  await d.batch(k.map(x => sumar(d, x, neu)));
  return true;
}
async function charlaOK(env, req) {
  const d = await db(env); if (!d) return true;
  const now = new Date(), ap = await quien(req), hoy = now.toISOString().slice(0, 10), min = now.toISOString().slice(0, 16);
  const k = ['c:m:' + ap + ':' + min, 'c:d:' + ap + ':' + hoy];
  const u = await leer(d, k);
  if ((u[k[0]] || 0) >= CHARLA_MIN || (u[k[1]] || 0) >= CHARLA_DIA) return false;
  await d.batch(k.map(x => sumar(d, x, 1)));
  return true;
}

// Suma los últimos 7 días y saca consejos automáticos para las instrucciones de Tomy.
async function resumen(env) {
  const d = await db(env); const tot = {};
  if (d) {
    const desde = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
    const r = await d.prepare("SELECT k, n FROM cnt WHERE k >= ?1 AND k < 'f;'").bind('f:' + desde).all();
    for (const x of r.results || []) { const p = x.k.split('|').slice(1).join('|'); tot[p] = (tot[p] || 0) + x.n; }
  }
  const sum = f => Object.entries(tot).filter(([k]) => f(k.split('|'))).reduce((a, [, v]) => a + v, 0);
  const consejos = [], por = {};
  const rate = (ev, f) => { const n = sum(k => (k[0] === 'up' || k[0] === 'down') && f(k)); return n >= 8 ? sum(k => k[0] === ev && f(k)) / n : null; };
  const rl = rate('down', k => k[3] === 'largo'), rc = rate('down', k => k[3] === 'corto');
  if (rl !== null && rc !== null && rl - rc > 0.15) consejos.push('Las respuestas largas gustan menos: priorizá respuestas cortas y preguntá si quiere más.');
  for (const t of TEMAS) {
    const u = rate('up', k => k[1] === t);
    if (u !== null) { por[t] = Math.round(u * 100); if (u > 0.8) consejos.push('A los chicos les encanta ' + t + ': proponelo seguido.'); if (u < 0.5) consejos.push('En ' + t + ' muchos chicos quedan disconformes: probá otro enfoque, más simple y más divertido.'); }
    for (const a of EDADES) {
      const turnos = sum(k => k[0] === 'turno' && k[1] === t && k[2] === a), ne = sum(k => k[0] === 'noent' && k[1] === t && k[2] === a);
      if (turnos >= 10 && ne / turnos > 0.2) consejos.push('Con chicos de ' + a + ' años, en ' + t + ' muchos no entienden: explicá más simple, de a un paso, con ejemplos de su vida.');
    }
  }
  let gasto = null;
  if (d) { const mes = new Date().toISOString().slice(0, 7); const u = await leer(d, ['g:m:' + mes]); gasto = { neuronasMes: Math.round(u['g:m:' + mes] || 0), topeMes: TOPE_MES }; }
  return { dias: 7, turnos: sum(k => k[0] === 'turno'), meGusta: sum(k => k[0] === 'up'), noMeGusta: sum(k => k[0] === 'down'), noEntendio: sum(k => k[0] === 'noent'), gustoPorTema: por, consejos: consejos.slice(0, 6), gasto };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const ok = ALLOWED.includes(origin) || /^https:\/\/[a-z0-9-]+\.tomykids\.pages\.dev$/.test(origin);
    const cors = { 'Access-Control-Allow-Origin': ok ? origin : ALLOWED[0], 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    if (url.pathname === '/resumen') {
      try { return new Response(JSON.stringify(await resumen(env)), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' } }); }
      catch (e) { return new Response('{}', { headers: { ...cors, 'Content-Type': 'application/json' } }); }
    }
    if (req.method !== 'POST' || !ok) return new Response('No permitido', { status: 403, headers: cors });
    const body = await req.text();
    if (body.length > 3e6) return new Response('Muy largo', { status: 413, headers: cors });
    if (url.pathname === '/tts') {
      try {
        const j = JSON.parse(body);
        const text = String(j.text || '').slice(0, 500);
        const speaker = /^[a-z]{3,12}$/.test(j.speaker) ? j.speaker : 'aquila';
        if (!text.trim() || !env.AI) return new Response('Sin voz', { status: 503, headers: cors });
        if (!await gastar(env, req, text.length * NEU_LETRA)) return new Response('Tope de gasto', { status: 429, headers: cors });
        const audio = await env.AI.run('@cf/deepgram/aura-2-es', { text, speaker, encoding: 'mp3' });
        return new Response(audio, { headers: { ...cors, 'Content-Type': 'audio/mpeg' } });
      } catch (e) {
        return new Response('Sin voz: ' + (e && e.message || e), { status: 503, headers: cors });
      }
    }
    if (url.pathname === '/img') {
      try {
        const j = JSON.parse(body);
        const p = String(j.prompt || '').slice(0, 700);
        if (!p.trim() || BAD_IMG.test(p)) return new Response('No apto', { status: 422, headers: cors });
        if (!await gastar(env, req, NEU_DIBUJO)) return new Response('Tope de gasto', { status: 429, headers: cors });
        const prompt = 'Wholesome, child-safe, friendly illustration for kids. ' + p + '. Fully clothed characters, bright cheerful colors, nothing scary or violent.';
        const out = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', { prompt, steps: 6 });
        const bin = Uint8Array.from(atob(out.image), c => c.charCodeAt(0));
        return new Response(bin, { headers: { ...cors, 'Content-Type': 'image/jpeg' } });
      } catch (e) {
        return new Response('Sin dibujo: ' + (e && e.message || e), { status: 503, headers: cors });
      }
    }
    if (url.pathname === '/fb') {
      // Aprendizaje global ANÓNIMO: sólo categorías fijas, nunca textos ni datos del chico.
      try {
        const e = JSON.parse(body);
        if (!EV.includes(e.e) || !TEMAS.includes(e.t) || !EDADES.includes(e.a) || !LARGOS.includes(e.l)) return new Response('', { status: 400, headers: cors });
        const d = await db(env);
        if (d) await sumar(d, 'f:' + new Date().toISOString().slice(0, 10) + '|' + [e.e, e.t, e.a, e.l].join('|'), 1).run();
        return new Response(null, { status: 204, headers: cors });
      } catch (e) { return new Response('', { status: 400, headers: cors }); }
    }
    try { if (!await charlaOK(env, req)) return new Response('{"error":{"code":429,"message":"Tope por minuto"}}', { status: 429, headers: { ...cors, 'Content-Type': 'application/json' } }); } catch (e) { }
    let model = url.searchParams.get('model');
    if (!MODELS.includes(model)) model = MODELS[0];
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':streamGenerateContent?alt=sse', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY }, body
    });
    return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') || 'text/event-stream' } });
  }
};
