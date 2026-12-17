// tomy-pagos: TOMY Plus. Avisa pagos a Fabian (ntfy), activa Plus con un código al pagar y arma el reporte semanal para padres.
// Necesita: secreto MP_TOKEN, KV "PAGOS", KV "CORREO" (bajas), binding AI, send_email "EMAIL", cron cada 10 minutos.
const PLAN = 'fafe41d0458f433f97dce462a86c6aed';
const TOPIC = 'tomy-pagos-571c5962bd0c';
const MP = 'https://api.mercadopago.com';
const ORIG = ['https://tomykids.app', 'https://www.tomykids.app', 'https://tomykids.pages.dev', 'https://salecaptura.github.io', 'http://localhost:8788'];
const plata = n => '$' + Math.round(n || 0).toLocaleString('es-AR');
const DIA = 864e5;
const WEB = 'https://tomykids.app';

async function mp(env, path) {
  const r = await fetch(MP + path, { headers: { Authorization: 'Bearer ' + env.MP_TOKEN } });
  if (!r.ok) throw new Error('MP ' + r.status + ' ' + path);
  return r.json();
}
async function avisar(title, message, tags) {
  await fetch('https://ntfy.sh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: TOPIC, title, message, tags, priority: 4 }) });
}

/* ---------- avisos de pagos para Fabian ---------- */
async function revisar(env) {
  const out = [];
  const subs = await mp(env, '/preapproval/search?preapproval_plan_id=' + PLAN + '&limit=100');
  let activas = 0, ocupados = 0;
  for (const s of subs.results || []) {
    if (s.status === 'authorized') activas++;
    if (s.status === 'authorized') ocupados++;
    const k = 'sus:' + s.id, antes = await env.PAGOS.get(k);
    if (antes !== s.status) {
      await env.PAGOS.put(k, s.status);
      if (!antes && s.status === 'authorized') out.push(['Nueva familia en TOMY Plus', 'Empezó la prueba de 7 días. Ya recibió su código y su guía.', ['lion_face', 'tada']]);
      else if (antes && s.status === 'cancelled') out.push(['Una familia canceló TOMY Plus', 'Se dio de baja una suscripción.', ['warning']]);
    }
    const pagos = await mp(env, '/authorized_payments/search?preapproval_id=' + s.id + '&limit=50').catch(() => ({ results: [] }));
    for (const p of pagos.results || []) {
      if (!(p.payment && p.payment.status === 'approved')) continue;
      const kp = 'pag:' + p.id;
      if (await env.PAGOS.get(kp)) continue;
      await env.PAGOS.put(kp, JSON.stringify({ monto: p.transaction_amount, fecha: p.date_created }));
      out.push(['Entró un pago de TOMY: ' + plata(p.transaction_amount), 'Pago de TOMY Plus Familia fundadora.', ['moneybag', 'lion_face']]);
    }
  }
  const cu = await guardarCupos(env, ocupados);
  for (const [t, m, g] of out) await avisar(t, m + ' Familias activas: ' + activas + '. Cupos: ' + cu.ocupados + ' de ' + cu.total + '.', g);
  await avisoLleno(env, cu);
  await env.PAGOS.put('ultima', new Date().toISOString() + ' · activas ' + activas + ' · avisos ' + out.length);
  return { activas, avisos: out.length };
}


/* ---------- cupos de a 5 (tandas). Cupo real: cuenta suscripciones activas o en prueba en Mercado Pago ---------- */
const TAM = 5;
async function leerCupos(env) {
  const c = JSON.parse((await env.PAGOS.get('cupos')) || '{}');
  c.tanda = c.tanda || 1; c.ocupados = c.ocupados || 0; c.t = c.t || 0;
  c.total = c.tanda * TAM; c.libres = Math.max(0, c.total - c.ocupados);
  return c;
}
async function guardarCupos(env, ocupados) {
  const c = await leerCupos(env);
  c.ocupados = ocupados; c.t = Date.now();
  await env.PAGOS.put('cupos', JSON.stringify({ tanda: c.tanda, ocupados, t: c.t }));
  c.libres = Math.max(0, c.total - ocupados);
  return c;
}
async function contarOcupados(env) {
  const subs = await mp(env, '/preapproval/search?preapproval_plan_id=' + PLAN + '&limit=100');
  return (subs.results || []).filter(s => s.status === 'authorized').length;
}
async function cuposAhora(env) {
  let c = await leerCupos(env);
  if (Date.now() - c.t > 120e3) { try { c = await guardarCupos(env, await contarOcupados(env)); await avisoLleno(env, c); } catch (e) {} }
  const esp = await env.PAGOS.list({ prefix: 'espera:', limit: 1000 });
  return { tanda: c.tanda, tam: TAM, total: c.total, ocupados: Math.min(c.ocupados, c.total), libres: c.libres, espera: esp.keys.length };
}
async function clave(env) {
  let k = await env.PAGOS.get('cupos:clave');
  if (!k) { k = [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join(''); await env.PAGOS.put('cupos:clave', k); }
  return k;
}
async function avisoLleno(env, c) {
  if (c.libres > 0 || await env.PAGOS.get('lleno:' + c.tanda)) return;
  await env.PAGOS.put('lleno:' + c.tanda, new Date().toISOString());
  const abrir = 'https://tomy-pagos.elmandamas2012.workers.dev/cupos/abrir?k=' + (await clave(env));
  const esp = (await env.PAGOS.list({ prefix: 'espera:', limit: 1000 })).keys.length;
  await fetch('https://ntfy.sh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    topic: TOPIC, title: 'Se llenó la tanda ' + c.tanda + ' de TOMY Plus', priority: 4, tags: ['lion_face', 'tada'], click: abrir,
    message: c.ocupados + ' familias adentro. La página ya muestra lista de espera (' + esp + ' anotados). Cuando quieras abrir 5 cupos más, tocá este aviso.',
    actions: [{ action: 'view', label: 'Abrir 5 cupos más', url: abrir }] }) });
}
async function abrirTanda(env, k) {
  if (!k || k !== (await env.PAGOS.get('cupos:clave'))) return 'Link no válido.';
  const c = await leerCupos(env);
  if (c.libres > 0) return 'Todavía quedan ' + c.libres + ' cupos libres en la tanda ' + c.tanda + '. No hace falta abrir otra.';
  const tanda = c.tanda + 1;
  await env.PAGOS.delete('cupos:clave');
  await env.PAGOS.put('cupos', JSON.stringify({ tanda, ocupados: c.ocupados, t: c.t }));
  // Avisar por mail a la lista de espera (por orden de llegada), una sola vez a cada uno.
  let n = 0, cursor;
  do {
    const l = await env.PAGOS.list({ prefix: 'espera:', cursor });
    for (const x of l.keys) {
      if (n >= 40) break;
      const e = JSON.parse((await env.PAGOS.get(x.name)) || '{}');
      if (e.avisado) continue;
      e.avisado = tanda; await env.PAGOS.put(x.name, JSON.stringify(e));
      const link = WEB + '/conoce/#plus';
      await mandar(env, e.mail, 'Se abrieron cupos de TOMY Plus', 'Hola' + (e.nombre ? ' ' + e.nombre : '') + ': se abrieron 5 cupos nuevos de TOMY Plus (7 días gratis para probar). Se ocupan por orden de llegada: ' + link + '\n\nSi no querés recibir más mails, respondé "baja".',
        caja('Se abrieron cupos de TOMY Plus', '<p>Hola' + (e.nombre ? ' ' + esc(e.nombre) : '') + ', te anotaste en la lista de espera y ya se abrieron <b>5 cupos nuevos</b>. Tenés 7 días gratis para probar.</p><p>Se ocupan por orden de llegada.</p>' + boton(link, 'Quiero mi cupo'))).catch(() => {});
      n++;
    }
    cursor = l.list_complete || n >= 40 ? null : l.cursor;
  } while (cursor);
  await avisar('Abriste la tanda ' + tanda + ' de TOMY Plus', 'Hay 5 cupos nuevos en la página. Avisamos por mail a ' + n + ' familias de la lista de espera.', ['lion_face']);
  return 'Listo: abriste la tanda ' + tanda + ' (5 cupos nuevos). Avisamos por mail a ' + n + ' familias de la lista de espera.';
}
async function anotarEspera(env, b) {
  const mail = okMail(b.mail);
  if (!mail) return { ok: false, error: 'Revisá el mail.' };
  const ya = await env.PAGOS.list({ prefix: 'espera:' });
  if (ya.keys.some(k => k.name.endsWith(':' + mail))) return { ok: true, ya: true };
  const nombre = String(b.nombre || '').replace(/[<>]/g, '').trim().slice(0, 60);
  await env.PAGOS.put('espera:' + Date.now() + ':' + mail, JSON.stringify({ mail, nombre, desde: new Date().toISOString() }));
  await avisar('Alguien se anotó en la lista de espera de TOMY Plus', 'Ya son ' + (ya.keys.length + 1) + ' familias esperando cupo.', ['hourglass']);
  return { ok: true };
}

/* ---------- códigos de TOMY Plus ---------- */
const ABC = 'ACDEFGHJKMNPQRTUVWXYZ2346789';
function nuevoCodigo() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  const c = [...b].map(x => ABC[x % ABC.length]).join('');
  return 'LEON-' + c.slice(0, 4) + '-' + c.slice(4);
}
const limpio = c => String(c || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);

async function codigoPara(env, s) {
  let c = await env.PAGOS.get('pre:' + s.id);
  if (!c) {
    c = nuevoCodigo();
    await env.PAGOS.put('pre:' + s.id, c);
    await env.PAGOS.put('fam:' + c, JSON.stringify({ pre: s.id, desde: Date.now() }));
  }
  return c;
}
const ACTIVO = ['authorized', 'pending'];

async function activar(env, body) {
  let s = null;
  if (body.id) {
    s = await mp(env, '/preapproval/' + encodeURIComponent(String(body.id).slice(0, 64))).catch(() => null);
  } else if (body.email) {
    const em = String(body.email).trim().toLowerCase().slice(0, 120);
    const r = await mp(env, '/preapproval/search?preapproval_plan_id=' + PLAN + '&payer_email=' + encodeURIComponent(em) + '&limit=10').catch(() => ({ results: [] }));
    s = (r.results || []).find(x => ACTIVO.includes(x.status)) || null;
  }
  if (!s || s.preapproval_plan_id !== PLAN) return { ok: false, error: 'No encontramos una suscripción de TOMY Plus con esos datos.' };
  if (!ACTIVO.includes(s.status)) return { ok: false, error: 'La suscripción no está activa.' };
  const codigo = await codigoPara(env, s);
  if (!body.id) {
    // Por mail: el código NO se muestra en pantalla, se manda a ese mail (así nadie ve el reporte de otra familia).
    const em = okMail(body.email);
    if (await env.PAGOS.get('reenv:' + codigo)) return { ok: true, enviado: true };
    await env.PAGOS.put('reenv:' + codigo, '1', { expirationTtl: 3600 });
    const f = JSON.parse((await env.PAGOS.get('fam:' + codigo)) || '{}');
    if (!f.mail) { f.mail = em; await env.PAGOS.put('fam:' + codigo, JSON.stringify(f)); }
    await bienvenidaMail(env, codigo, em);
    return { ok: true, enviado: true };
  }
  const mail = okMail(body.mail) || okMail(s.payer_email);
  if (mail) await ponerMail(env, codigo, mail);
  const f = JSON.parse((await env.PAGOS.get('fam:' + codigo)) || '{}');
  return { ok: true, codigo, mail: !!f.mail };
}

/* ---------- mail del adulto (para el reporte) ---------- */
const okMail = m => { m = String(m || '').trim().toLowerCase().slice(0, 120); return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(m) ? m : ''; };
async function ponerMail(env, c, mail) {
  const raw = await env.PAGOS.get('fam:' + c);
  if (!raw) return false;
  const f = JSON.parse(raw);
  const nuevo = f.mail !== mail;
  f.mail = mail;
  await env.PAGOS.put('fam:' + c, JSON.stringify(f));
  if (nuevo) await bienvenidaMail(env, c, mail).catch(() => {});
  return true;
}
async function mandar(env, to, subject, text, html) {
  if (!env.EMAIL) return false;
  if (env.CORREO && await env.CORREO.get('baja:' + to)) return false;
  await env.EMAIL.send({ from: { email: 'hola@tomykids.app', name: 'TOMY KIDS' }, to, subject, text, html });
  return true;
}
const esc = t => String(t == null ? '' : t).replace(/[&<>"]/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]));
function caja(titulo, cuerpo) {
  return '<!doctype html><html><body style="margin:0;background:#fff7ec;font-family:Arial,Helvetica,sans-serif;color:#2b2118">' +
    '<div style="max-width:560px;margin:0 auto;padding:24px 18px"><div style="font-size:26px;font-weight:bold;color:#e8741c">🦁 TOMY KIDS</div>' +
    '<h1 style="font-size:22px;margin:14px 0 8px">' + esc(titulo) + '</h1>' + cuerpo +
    '<p style="font-size:12px;color:#8a7a6a;margin-top:28px">TOMY Plus · Si no querés recibir más mails, respondé "baja".</p></div></body></html>';
}
const boton = (href, txt) => '<p style="margin:18px 0"><a href="' + href + '" style="background:#e8741c;color:#fff;text-decoration:none;padding:12px 18px;border-radius:12px;font-weight:bold;display:inline-block">' + esc(txt) + '</a></p>';
async function bienvenidaMail(env, c, mail) {
  const abrir = WEB + '/?plus=' + c, rep = WEB + '/reporte/?c=' + c;
  const text = '¡Bienvenidos a TOMY Plus!\n\nSu código familiar es: ' + c + '\n\n1) Abran Tomy en cada aparato de los chicos con este link (queda activado solo): ' + abrir +
    '\n2) Cada domingo les llega por acá el reporte de la semana. También lo pueden ver cuando quieran en: ' + rep +
    '\n3) Guía de instalación y filtro: ' + WEB + '/bienvenida/\n\nPara cancelar: Mercado Pago > Suscripciones. Guarden este mail.';
  const html = caja('¡Bienvenidos a TOMY Plus!', '<p>Su código familiar es:</p><p style="font-size:26px;font-weight:bold;letter-spacing:2px;background:#fff;border:2px dashed #e8741c;border-radius:12px;padding:12px;text-align:center">' + esc(c) + '</p>' +
    '<p><b>1.</b> Abran Tomy en cada aparato de los chicos con este botón. Queda activado solo.</p>' + boton(abrir, 'Abrir Tomy con Plus') +
    '<p><b>2.</b> Cada domingo les llega por acá el reporte de la semana. También lo pueden ver cuando quieran:</p>' + boton(rep, 'Ver el reporte') +
    '<p><b>3.</b> La guía para dejar instalado Tomy y el filtro en cada aparato: <a href="' + WEB + '/bienvenida/">tomykids.app/bienvenida</a></p>' +
    '<p style="color:#8a7a6a">Para cancelar: Mercado Pago &gt; Suscripciones. Guarden este mail, tiene su código.</p>');
  return mandar(env, mail, 'Su código de TOMY Plus: ' + c, text, html);
}

/* ---------- reporte semanal por mail (domingos) ---------- */
function reporteMail(c, r) {
  const rep = WEB + '/reporte/?c=' + c;
  const h = Math.floor(r.total / 60), m = r.total % 60;
  const tiempo = r.total ? (h ? h + ' h ' : '') + m + ' min' : 'Esta semana no usó Tomy';
  const nom = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const filas = Object.entries(r.porDia).map(([f, v]) => {
    const d = new Date(f + 'T12:00:00Z');
    return '<tr><td style="padding:3px 8px 3px 0">' + nom[d.getUTCDay()] + ' ' + f.slice(8) + '/' + f.slice(5, 7) + '</td><td style="padding:3px 0"><div style="background:#e8741c;height:12px;border-radius:6px;width:' + Math.max(2, Math.min(300, v * 3)) + 'px"></div></td><td style="padding:3px 0 3px 8px">' + v + ' min</td></tr>';
  }).join('');
  const ia = r.ia || {};
  const av = r.avisos.length;
  let cuerpo = '<p style="font-size:18px"><b>Tiempo con Tomy:</b> ' + tiempo + '</p><table style="font-size:14px;border-collapse:collapse">' + filas + '</table>';
  if (ia.temas) cuerpo += '<h3 style="margin:20px 0 6px">De qué charló</h3><p>' + esc(ia.temas) + '</p>';
  if (ia.aprendio) cuerpo += '<h3 style="margin:16px 0 6px">Lo que aprendió o trabajó</h3><p>' + esc(ia.aprendio) + '</p>';
  if (ia.charla) cuerpo += '<h3 style="margin:16px 0 6px">Para charlar en casa</h3><p>' + esc(ia.charla) + '</p>';
  cuerpo += '<h3 style="margin:16px 0 6px">Avisos de cuidado</h3><p>' + (av ? 'Esta semana hubo ' + av + (av === 1 ? ' tema' : ' temas') + ' para que lo miren con atención. Están en el reporte completo.' : 'Ninguno. Todo tranquilo. ✅') + '</p>';
  cuerpo += boton(rep, 'Ver el reporte completo');
  const text = 'Reporte semanal de TOMY (' + r.desde + ' al ' + r.hasta + ')\n\nTiempo con Tomy: ' + tiempo +
    (ia.temas ? '\nDe qué charló: ' + ia.temas : '') + (ia.aprendio ? '\nLo que aprendió: ' + ia.aprendio : '') + (ia.charla ? '\nPara charlar en casa: ' + ia.charla : '') +
    '\nAvisos de cuidado: ' + (av || 'ninguno') + '\n\nReporte completo: ' + rep;
  return { subject: 'Reporte semanal de TOMY · ' + tiempo, text, html: caja('Así fue la semana con Tomy', cuerpo) };
}
async function reportesSemanales(env) {
  const ar = new Date(Date.now() - 3 * 3600e3);
  if (ar.getUTCDay() !== 0 || ar.getUTCHours() < 10) return 0;
  const sem = ar.toISOString().slice(0, 10);
  if (await env.PAGOS.get('envios:' + sem)) return 0;
  let n = 0, cursor;
  do {
    const l = await env.PAGOS.list({ prefix: 'fam:', cursor });
    for (const k of l.keys) {
      if (n >= 15) return n;
      const c = k.name.slice(4);
      if (await env.PAGOS.get('env:' + c + ':' + sem)) continue;
      await env.PAGOS.put('env:' + c + ':' + sem, '1', { expirationTtl: 10 * 86400 });
      const f = JSON.parse((await env.PAGOS.get(k.name)) || '{}');
      if (!f.mail) continue;
      const r = await reporte(env, c).catch(() => null);
      if (!r || !r.ok) continue;
      const m = reporteMail(c, r);
      await mandar(env, f.mail, m.subject, m.text, m.html).catch(() => {});
      n++;
    }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  await env.PAGOS.put('envios:' + sem, '1', { expirationTtl: 10 * 86400 });
  return n;
}

async function estado(env, c) {
  const raw = await env.PAGOS.get('fam:' + c);
  if (!raw) return { ok: false };
  const f = JSON.parse(raw);
  const ck = await env.PAGOS.get('est:' + c);
  if (ck) return { ok: ck === '1' };
  let ok = true;
  try { const s = await mp(env, '/preapproval/' + f.pre); ok = ACTIVO.includes(s.status); } catch (e) { ok = true; }
  await env.PAGOS.put('est:' + c, ok ? '1' : '0', { expirationTtl: 6 * 3600 });
  return { ok };
}

/* ---------- datos del día que manda la app (solo con Plus) ---------- */
const recorta = (t, n) => String(t || '').replace(/\s+/g, ' ').slice(0, n);
async function diario(env, b) {
  const c = limpio(b.c);
  if (!(await estado(env, c)).ok) return { ok: false };
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha) ? b.fecha : new Date().toISOString().slice(0, 10);
  const ap = recorta(b.ap || 'aparato', 24);
  const d = {
    ap, edad: Math.max(1, Math.min(15, +b.edad || 0)), min: Math.max(0, Math.min(1440, Math.round(+b.min || 0))),
    dijo: (Array.isArray(b.dijo) ? b.dijo : []).slice(-40).map(t => recorta(t, 160)),
    avisos: (Array.isArray(b.avisos) ? b.avisos : []).slice(-20).map(a => ({ tema: recorta(a.tema, 40), dijo: recorta(a.dijo, 160), t: +a.t || 0 }))
  };
  await env.PAGOS.put('dia:' + c + ':' + fecha + ':' + ap, JSON.stringify(d), { expirationTtl: 40 * 86400 });
  return { ok: true };
}

/* ---------- reporte semanal para padres ---------- */
async function resumenIA(env, dijo, edad) {
  if (!dijo.length || !env.AI) return null;
  const prompt = 'Sos el asistente de TOMY KIDS para padres. Estas son frases que un chico de ' + (edad || 'unos 8') +
    ' años le dijo a Tomy (un compañero con IA) esta semana:\n- ' + dijo.slice(-80).join('\n- ') +
    '\n\nEscribí en español rioplatense, cálido y breve, para la mamá o el papá: 1) "Temas": de qué charló (máximo 6 temas, separados por coma). ' +
    '2) "Lo que aprendió o trabajó": 1 o 2 frases. 3) "Para charlar en casa": una idea concreta para conversar con el chico sobre algo que le interesó. ' +
    'No inventes nada que no esté en las frases. No copies frases textuales. Respondé solo con JSON: {"temas":"...","aprendio":"...","charla":"..."}';
  for (const m of ['@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-4-scout-17b-16e-instruct']) {
    try {
      const r = await env.AI.run(m, { messages: [{ role: 'user', content: prompt }], max_tokens: 400, chat_template_kwargs: { enable_thinking: false } });
      const t = typeof r.response === 'string' ? r.response : JSON.stringify(r.response || r);
      const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
      if (j.temas) return j;
    } catch (e) {}
  }
  return null;
}

async function reporte(env, c) {
  if (!(await estado(env, c)).ok) return { ok: false, error: 'Código no válido o TOMY Plus no está activo.' };
  const hoy = new Date();
  const dias = [];
  for (let i = 6; i >= 0; i--) dias.push(new Date(hoy.getTime() - i * DIA).toISOString().slice(0, 10));
  const porDia = {}, aparatos = new Set();
  let dijo = [], avisos = [], edad = 0;
  for (const f of dias) {
    porDia[f] = 0;
    const l = await env.PAGOS.list({ prefix: 'dia:' + c + ':' + f + ':' });
    for (const k of l.keys) {
      const d = JSON.parse((await env.PAGOS.get(k.name)) || '{}');
      porDia[f] += d.min || 0; aparatos.add(d.ap); edad = d.edad || edad;
      dijo = dijo.concat(d.dijo || []); avisos = avisos.concat(d.avisos || []);
    }
  }
  const vistos = new Set();
  avisos = avisos.filter(a => { const k = a.tema + a.dijo + a.t; if (vistos.has(k)) return false; vistos.add(k); return a.t > hoy.getTime() - 7 * DIA; }).slice(-30);
  dijo = [...new Set(dijo)];
  const semana = dias[0] + '_' + dias[6] + '_' + dijo.length;
  let ia = null;
  const ck = await env.PAGOS.get('rep:' + c + ':' + semana);
  if (ck) ia = JSON.parse(ck);
  else { ia = await resumenIA(env, dijo, edad); if (ia) await env.PAGOS.put('rep:' + c + ':' + semana, JSON.stringify(ia), { expirationTtl: 3 * 86400 }); }
  const total = Object.values(porDia).reduce((a, b) => a + b, 0);
  return { ok: true, desde: dias[0], hasta: dias[6], porDia, total, aparatos: [...aparatos], charlas: dijo.length, avisos, ia };
}

/* ---------- servidor ---------- */
function cors(req) {
  const o = req.headers.get('Origin') || '';
  return { 'Access-Control-Allow-Origin': ORIG.includes(o) ? o : ORIG[0], 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
}
async function limite(env, req, que, max) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const k = 'lim:' + que + ':' + ip + ':' + new Date().toISOString().slice(0, 13);
  const n = +((await env.PAGOS.get(k)) || 0);
  if (n >= max) return false;
  await env.PAGOS.put(k, String(n + 1), { expirationTtl: 3700 });
  return true;
}

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(revisar(env).catch(() => {}).then(() => reportesSemanales(env))); },
  async fetch(req, env) {
    const u = new URL(req.url), H = cors(req);
    const J = (o, s) => Response.json(o, { status: s || 200, headers: H });
    if (req.method === 'OPTIONS') return new Response(null, { headers: H });
    try {
      if (u.pathname === '/activar' && req.method === 'POST') {
        if (!(await limite(env, req, 'act', 20))) return J({ ok: false, error: 'Demasiados intentos. Probá en un rato.' }, 429);
        return J(await activar(env, await req.json()));
      }
      if (u.pathname === '/mail' && req.method === 'POST') {
        if (!(await limite(env, req, 'mail', 10))) return J({ ok: false }, 429);
        const b = await req.json(), c = limpio(b.c), m = okMail(b.mail);
        if (!m) return J({ ok: false, error: 'Revisá el mail.' });
        if (!(await estado(env, c)).ok) return J({ ok: false, error: 'Código no válido.' });
        return J({ ok: await ponerMail(env, c, m) });
      }
      if (u.pathname === '/plus') return J(await estado(env, limpio(u.searchParams.get('c'))));
      if (u.pathname === '/diario' && req.method === 'POST') {
        if (!(await limite(env, req, 'dia', 60))) return J({ ok: false }, 429);
        return J(await diario(env, await req.json()));
      }
      if (u.pathname === '/reporte') {
        if (!(await limite(env, req, 'rep', 60))) return J({ ok: false, error: 'Demasiados intentos. Probá en un rato.' }, 429);
        return J(await reporte(env, limpio(u.searchParams.get('c'))));
      }
      if (u.pathname === '/cupos') return J(await cuposAhora(env));
      if (u.pathname === '/cupos/abrir') {
        const HT = { 'Content-Type': 'text/html; charset=utf-8' };
        const pag = t => '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:Arial;padding:30px;font-size:20px;background:#fff7ec">' + t + '</body>';
        if (req.method === 'POST') { const f = await req.formData(); return new Response(pag('🦁 ' + esc(await abrirTanda(env, f.get('k')))), { headers: HT }); }
        const k = String(u.searchParams.get('k') || '').replace(/[^a-f0-9]/g, '');
        const c = await leerCupos(env);
        return new Response(pag('<h2>🦁 TOMY Plus</h2><p>Tanda ' + c.tanda + ': ' + c.ocupados + ' de ' + c.total + ' cupos ocupados.</p><form method="post"><input type="hidden" name="k" value="' + k + '"><button style="font-size:22px;padding:16px 22px;border-radius:14px;border:0;background:#e8741c;color:#fff">Sí, abrir 5 cupos más</button></form>'), { headers: HT });
      }
      if (u.pathname === '/espera' && req.method === 'POST') {
        if (!(await limite(env, req, 'esp', 5))) return J({ ok: false, error: 'Demasiados intentos. Probá en un rato.' }, 429);
        return J(await anotarEspera(env, await req.json()));
      }
      if (u.pathname === '/prueba') { await avisar('Prueba de TOMY', 'Si ves esto, los avisos de pagos de TOMY funcionan.', ['lion_face']); return new Response('Aviso de prueba enviado'); }
      if (u.pathname === '/revisar') return J(await revisar(env));
    } catch (e) { return J({ ok: false, error: 'Error: ' + e.message }, 500); }
    return new Response('TOMY pagos. Última revisión: ' + ((await env.PAGOS.get('ultima')) || 'todavía ninguna'), { headers: H });
  }
};
