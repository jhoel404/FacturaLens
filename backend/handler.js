/*
 * FacturaLens: API (AWS Lambda detrás de API Gateway).
 * Guarda las compras en DynamoDB y las revisa con la misma lógica que usa la página.
 */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, QueryCommand, PutCommand, DeleteCommand, UpdateCommand, GetCommand } = require('@aws-sdk/lib-dynamodb');
const { SNSClient, PublishCommand, SubscribeCommand, ListSubscriptionsByTopicCommand, UnsubscribeCommand, GetSubscriptionAttributesCommand } = require('@aws-sdk/client-sns');
const crypto = require('crypto');
let Core;
try { Core = require('./core.js'); } catch (e) { Core = require('../src/core.js'); }

const dbBase = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
// Los datos de un espacio se borran solos a los 30 días sin uso (TTL de DynamoDB sobre el atributo "expira", en segundos).
const DIAS_VIDA = 30;
const vence = () => Math.floor(Date.now() / 1000) + DIAS_VIDA * 86400;
const db = { send: cmd => { const it = cmd.input && cmd.input.Item; if (it && it.expira === undefined) it.expira = vence(); return dbBase.send(cmd); } };
const TABLE = process.env.TABLE;
const TOPIC = process.env.TOPIC_ARN;
const sns = new SNSClient({});
// Cada negocio tiene su propio espacio: la llave privada llega en el encabezado x-espacio y solo se guarda su huella (SHA-256).
const loteDe = event => { const k = String((event.headers || {})['x-espacio'] || ''); return /^[a-f0-9]{32}$/.test(k) ? 'e-' + crypto.createHash('sha256').update(k).digest('hex').slice(0, 40) : null; };
const MAX_COMPRAS = 150;
const MAX_BODY = 60000;
const ESTADOS = ['pendiente', 'ok', 'aprobada', 'rechazada'];

// La función contesta también la verificación previa (CORS) del navegador.
const CORS = { 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-headers': 'content-type,x-espacio', 'access-control-max-age': '600', vary: 'origin' };
// Solo la página de la demo (y localhost, para desarrollar) puede llamar a la API desde un navegador.
const ORIGENES = (process.env.ORIGENES || 'https://main.d27fugeh4prqhp.amplifyapp.com').split(',').map(o => o.trim()).filter(Boolean);
let origenOk = null;
const origenPermitido = event => { const o = (event.headers || {}).origin; return o && (ORIGENES.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) ? o : null; };
const corsAhora = () => origenOk ? Object.assign({ 'access-control-allow-origin': origenOk }, CORS) : CORS;
const res = (code, body) => ({ statusCode: code, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, corsAhora()), body: JSON.stringify(body) });
const fail = (code, msg) => res(code, { error: msg });

async function cargar(LOTE) {
  const out = await db.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: 'lote = :l', ExpressionAttributeValues: { ':l': LOTE } }));
  const todo = out.Items || [];
  const ajustes = Object.assign({}, Core.AJUSTES, (todo.find(i => i.id === '_ajustes') || {}).valores);
  const plan = Object.assign({ demand: {}, cap: {}, quotes: {}, ship: {}, stock: {}, stockDate: {}, min: {}, free: {} }, (todo.find(i => i.id === '_plan') || {}).valores);
  const salidas = (todo.find(i => i.id === '_salidas') || {}).valores || [];
  const av = todo.find(i => i.id === '_aviso');
  return { compras: todo.filter(i => !i.id.startsWith('_')).map(({ expira, ...r }) => r), ajustes, plan, salidas, aviso: av ? { correo: av.correo } : null, _items: todo };
}
// Mientras alguien use su espacio, sus datos no vencen: se renueva el plazo de lo que le queda menos de 25 días (así como máximo una vez cada 5 días por dato).
async function renovar(LOTE, items) {
  const ahora = Math.floor(Date.now() / 1000), limite = ahora + (DIAS_VIDA - 5) * 86400, nuevo = vence();
  const viejos = items.filter(i => !(i.expira > limite));
  for (let i = 0; i < viejos.length; i += 25) {
    await Promise.all(viejos.slice(i, i + 25).map(it => dbBase.send(new UpdateCommand({ TableName: TABLE, Key: { lote: LOTE, id: it.id }, UpdateExpression: 'SET expira = :x', ExpressionAttributeValues: { ':x': nuevo } })).catch(() => null)));
  }
}
const nuevoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function limpiar(b) {
  return {
    type: b.type, number: String(b.number || '').trim(), date: b.date, supplier: String(b.supplier || '').trim(),
    emergency: !!b.emergency, source: String(b.source || 'Manual').slice(0, 30),
    items: (b.items || []).map(i => ({ name: String(i.name).trim(), unit: String(i.unit || '').trim().slice(0, 20), qty: Number(i.qty), price: Number(i.price), total: Number(i.total), ...(Number(i.desc) > 0 && Number(i.lista) > 0 ? { lista: Number(i.lista), desc: Number(i.desc) } : {}) })),
    subtotal: Number(b.subtotal), tax: Number(b.tax), total: Number(b.total),
    ...(b.ivaPct != null && b.ivaPct !== '' && Number.isFinite(Number(b.ivaPct)) ? { ivaPct: Number(b.ivaPct) } : {})
  };
}
// Aviso por correo (Amazon SNS): solo si el negocio activó los avisos con su propio correo y lo confirmó. El mensaje lleva el espacio
// como atributo y cada suscripción tiene un filtro con el suyo, así que nadie recibe avisos de otro negocio. Si falla, no se interrumpe el guardado.
async function avisar(item, LOTE) {
  if (!TOPIC || !(item.risk > 0)) return;
  const conf = await db.send(new GetCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_aviso' } })).catch(() => ({}));
  if (!conf.Item || !conf.Item.correo) return;
  const texto = [`Compra: ${item.supplier} ${item.number ? '(' + item.number + ')' : ''}, ${item.date}`, `Dinero en riesgo: ${Core.money(item.risk)}`, '', ...item.checks.filter(k => !k.ok).map(k => '- ' + k.t), '', 'Revisa la compra en FacturaLens antes de pagarla.'].join('\n');
  try { await sns.send(new PublishCommand({ TopicArn: TOPIC, Subject: `FacturaLens: revisa la compra de ${item.supplier}`.slice(0, 95), Message: texto, MessageAttributes: { espacio: { DataType: 'String', StringValue: LOTE } } })); }
  catch (e) { console.error('No se pudo enviar el aviso', e.name); }
}
function estadoDe(r) { return r.alerts.length ? 'pendiente' : 'ok'; }

exports.handler = async (event) => {
  try {
    origenOk = origenPermitido(event);
    const metodo = event.requestContext.http.method, ruta = event.rawPath.replace(/\/+$/, '') || '/';
    if (metodo === 'OPTIONS') return { statusCode: 204, headers: corsAhora(), body: '' };
    const LOTE = loteDe(event);
    if (!LOTE) return fail(401, 'Falta la llave de tu espacio. Recarga la página.');
    let body = {};
    if (event.body) {
      if (event.body.length > MAX_BODY) return fail(413, 'La solicitud es demasiado grande.');
      try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); }
      catch (e) { return fail(400, 'El contenido no es JSON válido.'); }
    }
    const partes = ruta.split('/').filter(Boolean);

    if (metodo === 'GET' && ruta === '/compras') {
      const { compras, ajustes, plan, salidas, aviso, _items } = await cargar(LOTE);
      await renovar(LOTE, _items);
      compras.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
      return res(200, { compras, ajustes, plan, salidas, aviso });
    }
    if (metodo === 'GET' && ruta === '/precios') {
      const { compras, ajustes } = await cargar(LOTE);
      return res(200, { precios: Core.priceTable(compras, ajustes), ajustes });
    }
    if (metodo === 'POST' && ruta === '/revisar') {
      const err = Core.validate(body); if (err) return fail(400, err);
      const { compras, ajustes } = await cargar(LOTE);
      const inv = Object.assign(limpiar(body), body.id ? { id: String(body.id).slice(0, 40) } : {});
      return res(200, { resultado: Core.audit(inv, compras, ajustes) });
    }
    if (metodo === 'POST' && ruta === '/compras') {
      const err = Core.validate(body); if (err) return fail(400, err);
      const { compras, ajustes } = await cargar(LOTE);
      if (compras.length >= MAX_COMPRAS) return fail(409, 'La demo está llena. Reinicia los datos de prueba para seguir.');
      const inv = limpiar(body);
      const r = Core.audit(inv, compras, ajustes);
      const item = Object.assign({ lote: LOTE, id: nuevoId(), createdAt: Date.now() }, inv, { alerts: r.alerts, checks: r.checks, risk: r.risk, status: estadoDe(r) });
      await db.send(new PutCommand({ TableName: TABLE, Item: item }));
      await avisar(item, LOTE);
      return res(201, { compra: item });
    }
    if (partes[0] === 'compras' && partes[1] && partes[1] !== '_ajustes') {
      const id = partes[1];
      if (metodo === 'DELETE') {
        await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id } }));
        return res(200, { ok: true });
      }
      if (metodo === 'PUT') {
        // Corrige una compra ya guardada: se vuelve a revisar contra las demás y vuelve a quedar por aprobar.
        const err = Core.validate(body); if (err) return fail(400, err);
        const { compras, ajustes } = await cargar(LOTE);
        const antes = compras.find(p => p.id === id);
        if (!antes) return fail(404, 'No existe esa compra.');
        const inv = Object.assign(limpiar(body), { id });
        const r = Core.audit(inv, compras, ajustes);
        const item = Object.assign({ lote: LOTE, id, createdAt: antes.createdAt }, limpiar(body), { alerts: r.alerts, checks: r.checks, risk: r.risk, status: estadoDe(r) });
        await db.send(new PutCommand({ TableName: TABLE, Item: item }));
        await avisar(item, LOTE);
        return res(200, { compra: item });
      }
      if (metodo === 'PATCH') {
        if (!ESTADOS.includes(body.status)) return fail(400, 'Estado no válido.');
        try {
          const o = await db.send(new UpdateCommand({ TableName: TABLE, Key: { lote: LOTE, id }, UpdateExpression: 'SET #s = :s', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':s': body.status }, ConditionExpression: 'attribute_exists(id)', ReturnValues: 'ALL_NEW' }));
          return res(200, { compra: o.Attributes });
        } catch (e) { if (e.name === 'ConditionalCheckFailedException') return fail(404, 'No existe esa compra.'); throw e; }
      }
    }
    if (metodo === 'PUT' && ruta === '/ajustes') {
      const alza = Number(body.alzaPct), ivaPct = body.ivaPct == null || body.ivaPct === '' ? Core.AJUSTES.ivaPct : Number(body.ivaPct);
      if (typeof body.contribuyenteIVA !== 'boolean' || !Number.isFinite(alza) || alza < 1 || alza > 50) return fail(400, 'Ajustes no válidos.');
      if (!Number.isFinite(ivaPct) || ivaPct < 1 || ivaPct > 30) return fail(400, 'El IVA debe estar entre 1 y 30 %.');
      const ajustes = { contribuyenteIVA: body.contribuyenteIVA, alzaPct: alza, ivaPct };
      await db.send(new PutCommand({ TableName: TABLE, Item: { lote: LOTE, id: '_ajustes', valores: ajustes } }));
      return res(200, { ajustes });
    }
    if (metodo === 'PUT' && ruta === '/plan') {
      // Lo que el negocio necesita, lo que puede vender cada proveedor, precios cotizados y envíos.
      const plan = { demand: {}, cap: {}, quotes: {}, ship: {}, stock: {}, stockDate: {}, min: {}, free: {} };
      for (const campo of Object.keys(plan)) {
        const src = body[campo];
        if (src == null) continue;
        if (typeof src !== 'object' || Array.isArray(src)) return fail(400, 'El plan no es válido.');
        const claves = Object.keys(src);
        if (claves.length > 200) return fail(400, 'El plan es demasiado grande.');
        for (const k of claves) {
          const v = src[k];
          if (k.length > 160) return fail(400, 'El plan no es válido.');
          if (v === '' || v === null) continue;
          if (!Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > 1e8) return fail(400, 'El plan tiene números no válidos.');
          plan[campo][k] = Number(v);
        }
      }
      await db.send(new PutCommand({ TableName: TABLE, Item: { lote: LOTE, id: '_plan', valores: plan } }));
      return res(200, { plan });
    }
    if (metodo === 'POST' && ruta === '/recalcular') {
      // Vuelve a revisar todas las compras, de la más antigua a la más nueva, con los ajustes actuales.
      const { compras, ajustes } = await cargar(LOTE);
      compras.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
      const hechas = [];
      for (const p of compras) {
        const r = Core.audit(p, hechas, ajustes);
        const estado = ['aprobada', 'rechazada'].includes(p.status) ? p.status : estadoDe(r);
        const nueva = Object.assign({}, p, { alerts: r.alerts, checks: r.checks, risk: r.risk, status: estado });
        await db.send(new PutCommand({ TableName: TABLE, Item: nueva }));
        hechas.push(nueva);
      }
      return res(200, { ok: true, total: hechas.length });
    }
    if (metodo === 'PUT' && ruta === '/aviso') {
      // El negocio pide recibir avisos en su correo. SNS le manda un mensaje para confirmarlo; sin confirmar no recibe nada.
      const correo = String(body.correo || '').trim().toLowerCase();
      if (!/^[^\s@]{1,64}@[^\s@]{1,100}\.[^\s@]{2,}$/.test(correo) || correo.length > 120) return fail(400, 'Escribe un correo válido.');
      if (!TOPIC) return fail(503, 'Los avisos no están disponibles.');
      // Límite para que nadie use el servicio para enviar correos de confirmación a otras personas: 3 intentos por espacio y 30 al día en total.
      const dia = new Date().toISOString().slice(0, 10);
      const g = await db.send(new UpdateCommand({ TableName: TABLE, Key: { lote: '_global', id: 'avisos-' + dia }, UpdateExpression: 'ADD n :u SET expira = :x', ExpressionAttributeValues: { ':u': 1, ':x': vence() }, ReturnValues: 'UPDATED_NEW' }));
      if (g.Attributes.n > 30) return fail(429, 'Hoy se alcanzó el límite de avisos nuevos. Inténtalo mañana.');
      const prev = (await db.send(new GetCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_aviso' } }))).Item;
      const intentos = ((prev && prev.intentos) || 0) + 1;
      if (intentos > 3) return fail(429, 'Ya usaste los intentos para activar avisos en este espacio.');
      await sns.send(new SubscribeCommand({ TopicArn: TOPIC, Protocol: 'email', Endpoint: correo, Attributes: { FilterPolicy: JSON.stringify({ espacio: [LOTE] }) } }));
      await db.send(new PutCommand({ TableName: TABLE, Item: { lote: LOTE, id: '_aviso', correo, intentos } }));
      return res(200, { aviso: { correo } });
    }
    if (metodo === 'DELETE' && ruta === '/aviso') {
      const prev = (await db.send(new GetCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_aviso' } }))).Item;
      if (prev) {
        // Se da de baja solo la suscripción de este correo que tenga el filtro de este espacio.
        let token;
        do {
          const l = await sns.send(new ListSubscriptionsByTopicCommand({ TopicArn: TOPIC, NextToken: token }));
          for (const s of l.Subscriptions || []) {
            if (s.Endpoint !== prev.correo || !String(s.SubscriptionArn).startsWith('arn:')) continue;
            const at = await sns.send(new GetSubscriptionAttributesCommand({ SubscriptionArn: s.SubscriptionArn }));
            if (String((at.Attributes || {}).FilterPolicy || '').includes(LOTE)) await sns.send(new UnsubscribeCommand({ SubscriptionArn: s.SubscriptionArn }));
          }
          token = l.NextToken;
        } while (token);
        await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_aviso' } }));
      }
      return res(200, { aviso: null });
    }
    if (metodo === 'PUT' && ruta === '/salidas') {
      // Lo que el negocio vendió o usó de cada producto (en unidad base). Sirve para sugerir cuánto necesita.
      const src = body.salidas;
      if (!Array.isArray(src) || src.length > 400) return fail(400, 'Las ventas no son válidas.');
      const salidas = [];
      for (const s of src) {
        const qty = Number(s.qty);
        if (typeof s.key !== 'string' || s.key.length > 160 || !/^\d{4}-\d{2}-\d{2}$/.test(String(s.date)) || !Number.isFinite(qty) || qty <= 0 || qty > 1e8) return fail(400, 'Hay una venta con datos no válidos.');
        salidas.push({ id: String(s.id || nuevoId()).slice(0, 20), date: s.date, key: s.key, qty });
      }
      await db.send(new PutCommand({ TableName: TABLE, Item: { lote: LOTE, id: '_salidas', valores: salidas } }));
      return res(200, { salidas });
    }
    if (metodo === 'POST' && ruta === '/reiniciar') {
      const { compras } = await cargar(LOTE);
      for (const p of compras) await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: p.id } }));
      await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_ajustes' } }));
      await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_plan' } }));
      await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_salidas' } }));
      return res(200, { ok: true });
    }
    return fail(404, 'Ruta no encontrada.');
  } catch (e) {
    console.error(e);
    return fail(500, 'Ocurrió un error en el servidor.');
  }
};
