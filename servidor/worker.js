// Intermediario de Tomy: cerebro, voz y dibujos con Workers AI (modelos abiertos, sin Google),
// FRENA EL GASTO con topes (mes, día, aparato) y junta aprendizaje ANÓNIMO.
const ALLOWED = ['https://salecaptura.github.io', 'https://tomykids.pages.dev', 'https://tomykids.app', 'https://www.tomykids.app'];
// Cerebros (neuronas por millón de tokens de entrada / salida, según la lista de precios de Workers AI)
const CEREBROS = {
  gemma4: { id: '@cf/google/gemma-4-26b-a4b-it', inN: 9091, outN: 27273, vision: true, extra: { chat_template_kwargs: { enable_thinking: false } } },
  scout: { id: '@cf/meta/llama-4-scout-17b-16e-instruct', inN: 24545, outN: 77273, vision: true },
  mistral: { id: '@cf/mistralai/mistral-small-3.1-24b-instruct', inN: 31876, outN: 50488, vision: true },
  // liviano = el mismo Gemma 4 con menos memoria de la charla (lo que más cuesta es la entrada): ~40 % más barato
  liviano: { id: '@cf/google/gemma-4-26b-a4b-it', inN: 9091, outN: 27273, vision: true, corto: true, extra: { chat_template_kwargs: { enable_thinking: false } } },
};
// CHARLA: su propio presupuesto, separado de voz y dibujos, para que Tomy NUNCA se quede sin cerebro por eso.
// Pasado el tope normal, sigue con el modelo liviano (más barato); sólo se corta al tope duro.
// Un turno típico cuesta ~30 neuronas con gemma4 (≈ USD 0,0003) → 3 horas seguidas (~360 turnos) ≈ 11.000 neuronas.
const CH_AP = 30000, CH_AP_DURO = 100000;   // por conexión por día (casa o colegio con varios chicos)
const CH_MES = 600000, CH_MES_DURO = 750000; // por mes, todos juntos (≈ USD 6,6 / 8,3)
// Pedido con forma de Gemini (lo que manda la app) → mensajes estilo chat
function aMensajes(j, vision, corto) {
  const out = [];
  const sys = j.systemInstruction && j.systemInstruction.parts ? j.systemInstruction.parts.map(p => p.text || '').join('\n') : '';
  if (sys) out.push({ role: 'system', content: sys });
  for (const m of (j.contents || []).slice(corto ? -6 : -14)) {
    const role = m.role === 'model' ? 'assistant' : 'user';
    const parts = [];
    for (const p of m.parts || []) {
      if (p.text) parts.push({ type: 'text', text: p.text });
      else if (p.inline_data && vision && role === 'user') parts.push({ type: 'image_url', image_url: { url: 'data:' + (p.inline_data.mime_type || 'image/jpeg') + ';base64,' + p.inline_data.data } });
      else if (p.file_data) parts.push({ type: 'text', text: '(El chico pasó este link de video, que no podés ver: ' + p.file_data.file_uri + '. Ayudalo con lo que te cuente.)' });
    }
    if (!parts.length) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === role && prev.role !== 'system') { prev._p.push(...parts); continue; }
    out.push({ role, _p: parts });
  }
  for (const m of out) if (m._p) { m.content = m._p.some(p => p.type !== 'text') ? m._p : m._p.map(p => p.text).join('\n'); delete m._p; }
  if (out.length && out[out.length - 1].role !== 'user') out.push({ role: 'user', content: 'Seguí.' });
  return out;
}
// Stream de Workers AI → stream con forma de Gemini (la app ya lo entiende)
function aGemini(st) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const chunk = (t, fin) => enc.encode('data: ' + JSON.stringify({ candidates: [{ content: { parts: t ? [{ text: t }] : [] }, ...(fin ? { finishReason: 'STOP' } : {}) }] }) + '\n\n');
  let buf = '', pens = false;
  return st.pipeThrough(new TransformStream({
    transform(c, ctl) {
      buf += dec.decode(c, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const d = line.slice(5).trim(); if (!d || d === '[DONE]') continue;
        try { const x = JSON.parse(d); const t = typeof x.response === 'string' ? x.response : (x.choices && x.choices[0] && x.choices[0].delta && x.choices[0].delta.content) || ''; if (t) { if (t.includes('<think>')) pens = true; if (!pens) ctl.enqueue(chunk(t)); if (t.includes('</think>')) { pens = false; const r = t.split('</think>').pop(); if (r.trim()) ctl.enqueue(chunk(r)); } } } catch (e) { }
      }
    },
    flush(ctl) { ctl.enqueue(chunk('', true)); }
  }));
}
const BAD_IMG = /\b(nud(e|ity)|naked|nsfw|sex\w*|porn\w*|erotic|lingerie|underwear|bikini|topless|breasts?|blood\w*|gore|guts|corpse|dead body|kill\w*|murder|suicide|self.?harm|gun|rifle|pistol|weapon|knife|drugs?|cocaine|weed|cigarettes?|smoking|alcohol|beer|vodka|gambl\w*|casino|nazi|swastika|desnud\w*|sangre|arma|droga|cigarrillo|cerveza)\b/i;

// ===== FRENO DE GASTO (en neuronas de Workers AI; 1.000 neuronas = USD 0,011) =====
// Mes: 1.000.000 ≈ USD 11 de uso, de los que ~USD 3,3 los cubre el cupo gratis diario → ~USD 8 extra por mes.
const TOPE_MES = 400000, TOPE_DIA = 40000, TOPE_APARATO_DIA = 15000; // sólo voz de la nube y dibujos: al tope, voz del aparato y sin dibujos
const NEU_LETRA = 2.73, NEU_DIBUJO = 77; // voz aura-2: 2.727 por 1.000 letras; dibujo FLUX 1024 a 6 pasos
// Charla: pedidos por conexión (además se cobra en neuronas dentro del freno de gasto)
const CHARLA_MIN = 60, CHARLA_DIA = 3000;

const EV = ['up', 'down', 'noent', 'turno'], TEMAS = ['tarea', 'juego', 'crear', 'dibujo', 'video', 'ciencia', 'charla'], EDADES = ['1-3', '4-6', '7-9', '10-12', '13-15'], LARGOS = ['corto', 'medio', 'largo'];

// Señales de MEJORA CONTINUA (anónimas, sólo categorías fijas: nunca texto, nombre, foto ni aparato).
// e = qué pasó · m = materia · a = edad (tramo) · o = dónde (app de chicos, modo profe, para los grandes)
const SE = ['tarea', 'foto', 'traba', 'logro', 'deja', 'pausa', 'plan', 'ficha', 'eval', 'corregir', 'proyectar', 'grandes'];
const MATERIAS = ['mate', 'lengua', 'ciencias', 'sociales', 'ingles', 'otra'], ORIGEN = ['app', 'profe', 'grandes'];
const EDADES_SE = ['1-3', '4-6', '7-9', '10-12', '13-15', 'na'];

let tablaOK = false;
async function db(env) {
  if (!env.DB) return null;
  if (!tablaOK) { await env.DB.prepare('CREATE TABLE IF NOT EXISTS cnt (k TEXT PRIMARY KEY, n REAL NOT NULL DEFAULT 0)').run();
    // Ajustes que deja la revisión semanal (texto escrito por la revisión, nunca por los chicos). estado: activo | propuesto | apagado
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS ajustes (id INTEGER PRIMARY KEY, ts TEXT, alcance TEXT, texto TEXT, estado TEXT, motivo TEXT)').run(); tablaOK = true; }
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
async function gastarCharla(env, req, neu) {
  const d = await db(env); if (!d) return 'ok';
  const hoy = new Date().toISOString().slice(0, 10), mes = hoy.slice(0, 7), ap = await quien(req);
  const k = ['h:m:' + mes, 'h:a:' + ap + ':' + hoy];
  const u = await leer(d, k), m = u[k[0]] || 0, a = u[k[1]] || 0;
  if (m + neu > CH_MES_DURO || a + neu > CH_AP_DURO) return false;
  await d.batch(k.map(x => sumar(d, x, neu)));
  return (m > CH_MES || a > CH_AP) ? 'liviano' : 'ok';
}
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
  let ajustes = [];
  if (d) { try { const r = await d.prepare("SELECT alcance, texto FROM ajustes WHERE estado = 'activo' ORDER BY id DESC LIMIT 12").all(); ajustes = (r.results || []).map(x => ({ alcance: String(x.alcance || 'todos').slice(0, 40), texto: String(x.texto || '').slice(0, 220) })); } catch (e) { } }
  return { ajustes, dias: 7, turnos: sum(k => k[0] === 'turno'), meGusta: sum(k => k[0] === 'up'), noMeGusta: sum(k => k[0] === 'down'), noEntendio: sum(k => k[0] === 'noent'), gustoPorTema: por, consejos: consejos.slice(0, 6), gasto };
}

// Tendencias para la REVISIÓN SEMANAL: esta semana contra la anterior, por materia y edad.
// Sólo números agrupados (nada que identifique a un chico ni a un aparato).
async function tendencias(env) {
  const d = await db(env); if (!d) return {};
  const dia = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const r = await d.prepare("SELECT k, n FROM cnt WHERE k >= ?1 AND k < 's;'").bind('s:' + dia(13)).all();
  const sem = [{}, {}], corte = dia(6);
  for (const x of r.results || []) { const [f, ...p] = x.k.slice(2).split('|'); const o = sem[f >= corte ? 0 : 1]; const k = p.join('|'); o[k] = (o[k] || 0) + x.n; }
  const tabla = o => { const t = {}; for (const [k, n] of Object.entries(o)) { const [e, m, a, w] = k.split('|'); const id = w === 'app' ? m + '|' + a : w + '|' + m; (t[id] = t[id] || {})[e] = ((t[id] || {})[e] || 0) + n; } return t; };
  const ahora = tabla(sem[0]), antes = tabla(sem[1]);
  // Dificultad = trabas + abandonos por cada 10 pasos de tarea; pasos por logro = cuántas pistas hacen falta para llegar.
  const ind = t => { const tar = t.tarea || 0; return tar < 5 ? null : { pasos: tar, trabasC10: +((t.traba || 0) * 10 / tar).toFixed(1), dejaC10: +((t.deja || 0) * 10 / tar).toFixed(1), pasosPorLogro: t.logro ? +(tar / t.logro).toFixed(1) : null }; };
  const materias = [];
  for (const id of Object.keys(ahora)) { if (!/^(mate|lengua|ciencias|sociales|ingles|otra)\|/.test(id)) continue; const i = ind(ahora[id]); if (i) materias.push({ id, ...i, antes: ind(antes[id] || {}) }); }
  materias.sort((x, y) => (y.trabasC10 + y.dejaC10) - (x.trabasC10 + x.dejaC10));
  const resto = {}; for (const [id, v] of Object.entries(ahora)) if (!/^(mate|lengua|ciencias|sociales|ingles|otra)\|/.test(id)) resto[id] = v;
  return { desde: corte, materias, profesYGrandes: resto, gusto: await resumen(env) };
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
    if (url.pathname === '/tendencias') {
      try { return new Response(JSON.stringify(await tendencias(env)), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' } }); }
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
    if (url.pathname === '/lista') {
      // Lista de espera de familias (datos de un adulto). Sin ruta de lectura: se ve en Cloudflare > D1 > Console.
      try {
        const j = JSON.parse(body); const c = v => String(v == null ? '' : v).slice(0, 120).trim();
        const r = { nombre: c(j.nombre), contacto: c(j.contacto), edades: c(j.edades), origen: c(j.origen) };
        if (!/@.+\.|\d{6,}/.test(r.contacto.replace(/[\s()+-]/g, ''))) return new Response('{"ok":false,"error":"contacto"}', { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } });
        const d = await db(env); if (!d) return new Response('{"ok":false}', { status: 503, headers: cors });
        await d.prepare('CREATE TABLE IF NOT EXISTS lista (id INTEGER PRIMARY KEY, ts TEXT, nombre TEXT, contacto TEXT, edades TEXT, origen TEXT)').run();
        const k = 'l:' + await quien(req) + ':' + new Date().toISOString().slice(0, 10);
        const u = await leer(d, [k]);
        if ((u[k] || 0) >= 5) return new Response('{"ok":false,"error":"tope"}', { status: 429, headers: { ...cors, 'Content-Type': 'application/json' } });
        await d.batch([sumar(d, k, 1), d.prepare('INSERT INTO lista (ts, nombre, contacto, edades, origen) VALUES (?1, ?2, ?3, ?4, ?5)').bind(new Date().toISOString(), r.nombre, r.contacto, r.edades, r.origen)]);
        return new Response('{"ok":true}', { headers: { ...cors, 'Content-Type': 'application/json' } });
      } catch (e) { return new Response('{"ok":false}', { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } }); }
    }
    if (url.pathname === '/acepto') {
      // Aceptación de las Reglas de TOMY por un adulto (firma simple: nombre + fecha + versión + huella del texto).
      // No se guarda la dirección de internet ni nada del chico. Sin ruta de lectura: se ve en Cloudflare > D1 > Console.
      const J = { ...cors, 'Content-Type': 'application/json' };
      try {
        const j = JSON.parse(body); const c = (v, n) => String(v == null ? '' : v).slice(0, n).trim();
        const r = { aparato: c(j.aparato, 32).replace(/[^a-z0-9-]/gi, ''), v: parseInt(j.v, 10) || 0, hash: c(j.hash, 64).replace(/[^a-f0-9]/g, ''), nombre: c(j.nombre, 80).replace(/\s+/g, ' '), rol: c(j.rol, 20), idioma: j.idioma === 'en' ? 'en' : 'es', tsc: c(j.ts, 30) };
        if (r.v < 1 || r.nombre.length < 3) return new Response('{"ok":false,"error":"datos"}', { status: 400, headers: J });
        const d = await db(env); if (!d) return new Response('{"ok":false}', { status: 503, headers: J });
        await d.prepare('CREATE TABLE IF NOT EXISTS aceptaciones (n INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, ts_cliente TEXT, aparato TEXT, version INTEGER, hash TEXT, nombre TEXT, rol TEXT, idioma TEXT)').run();
        const k = 'a:' + await quien(req) + ':' + new Date().toISOString().slice(0, 10);
        const u = await leer(d, [k]);
        if ((u[k] || 0) >= 5) return new Response('{"ok":false,"error":"tope"}', { status: 429, headers: J });
        const ts = new Date().toISOString();
        const res = await d.batch([sumar(d, k, 1), d.prepare('INSERT INTO aceptaciones (ts, ts_cliente, aparato, version, hash, nombre, rol, idioma) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)').bind(ts, r.tsc, r.aparato, r.v, r.hash, r.nombre, r.rol, r.idioma)]);
        const n = res[1] && res[1].meta && res[1].meta.last_row_id;
        return new Response(JSON.stringify({ ok: true, n, ts }), { headers: J });
      } catch (e) { return new Response('{"ok":false}', { status: 400, headers: J }); }
    }
    if (url.pathname === '/se') {
      // Mejora continua ANÓNIMA: sólo categorías de listas fijas. Cualquier otra cosa se rechaza.
      try {
        const e = JSON.parse(body);
        if (!SE.includes(e.e) || !MATERIAS.includes(e.m) || !EDADES_SE.includes(e.a) || !ORIGEN.includes(e.o)) return new Response('', { status: 400, headers: cors });
        const d = await db(env);
        if (d) await sumar(d, 's:' + new Date().toISOString().slice(0, 10) + '|' + [e.e, e.m, e.a, e.o].join('|'), 1).run();
        return new Response(null, { status: 204, headers: cors });
      } catch (x) { return new Response('', { status: 400, headers: cors }); }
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
    // Cerebro de Tomy: modelos abiertos de Cloudflare Workers AI (no entrenan con los datos). Sin Google.
    let j; try { j = JSON.parse(body); } catch (e) { return new Response('Mal pedido', { status: 400, headers: cors }); }
    let key = CEREBROS[url.searchParams.get('model')] ? url.searchParams.get('model') : 'gemma4';
    let tier = 'ok'; try { tier = await gastarCharla(env, req, Math.ceil(JSON.stringify(j).length / 3.5 * 9091 / 1e6 + 400 * 27273 / 1e6)); } catch (e) { }
    if (tier === 'liviano' && key === 'gemma4') key = 'liviano';
    const cb = CEREBROS[key];
    const messages = aMensajes(j, cb.vision, cb.corto);
    if (tier === false) return new Response('{"error":{"code":429,"message":"Tope de gasto"}}', { status: 429, headers: { ...cors, 'Content-Type': 'application/json' } });
    let st;
    try {
      st = await env.AI.run(cb.id, { messages, stream: true, max_tokens: Math.min(+(j.generationConfig && j.generationConfig.maxOutputTokens) || 1200, 1500), temperature: 0.8, ...(cb.extra || {}) });
    } catch (e) {
      return new Response(JSON.stringify({ error: { code: 503, message: String(e && e.message || e).slice(0, 300) } }), { status: 503, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    return new Response(aGemini(st), { headers: { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
  }
};
