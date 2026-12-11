/*
 * FacturaLens: API (AWS Lambda detrás de API Gateway).
 * Guarda las compras en DynamoDB y las revisa con la misma lógica que usa la página.
 */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, QueryCommand, PutCommand, DeleteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');
let Core;
try { Core = require('./core.js'); } catch (e) { Core = require('../src/core.js'); }

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const TABLE = process.env.TABLE;
const TOPIC = process.env.TOPIC_ARN;
const sns = new SNSClient({});
const LOTE = 'demo';            // la demo pública usa un solo conjunto de datos de prueba
const MAX_COMPRAS = 150;
const MAX_BODY = 60000;
const ESTADOS = ['pendiente', 'ok', 'aprobada', 'rechazada'];

// La función contesta también la verificación previa (CORS) del navegador.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' };
const res = (code, body) => ({ statusCode: code, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, CORS), body: JSON.stringify(body) });
const fail = (code, msg) => res(code, { error: msg });

async function cargar() {
  const out = await db.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: 'lote = :l', ExpressionAttributeValues: { ':l': LOTE } }));
  const todo = out.Items || [];
  const ajustes = Object.assign({}, Core.AJUSTES, (todo.find(i => i.id === '_ajustes') || {}).valores);
  const plan = (todo.find(i => i.id === '_plan') || {}).valores || { demand: {}, cap: {}, quotes: {}, ship: {} };
  return { compras: todo.filter(i => !i.id.startsWith('_')), ajustes, plan };
}
const nuevoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function limpiar(b) {
  return {
    type: b.type, number: String(b.number || '').trim(), date: b.date, supplier: String(b.supplier || '').trim(),
    emergency: !!b.emergency, source: String(b.source || 'Manual').slice(0, 30),
    items: (b.items || []).map(i => ({ name: String(i.name).trim(), unit: String(i.unit || '').trim().slice(0, 20), qty: Number(i.qty), price: Number(i.price), total: Number(i.total) })),
    subtotal: Number(b.subtotal), tax: Number(b.tax), total: Number(b.total)
  };
}
// Aviso por correo (Amazon SNS) cuando una compra guardada tiene dinero en riesgo. Si falla, no se interrumpe el guardado.
async function avisar(item) {
  if (!TOPIC || !(item.risk > 0)) return;
  const texto = [`Compra: ${item.supplier} ${item.number ? '(' + item.number + ')' : ''}, ${item.date}`, `Dinero en riesgo: ${Core.money(item.risk)}`, '', ...item.checks.filter(k => !k.ok).map(k => '- ' + k.t), '', 'Revisa la compra antes de pagarla.'].join('\n');
  try { await sns.send(new PublishCommand({ TopicArn: TOPIC, Subject: `FacturaLens: revisa la compra de ${item.supplier}`.slice(0, 95), Message: texto })); }
  catch (e) { console.error('No se pudo enviar el aviso', e.name); }
}
function estadoDe(r) { return r.alerts.length ? 'pendiente' : 'ok'; }

exports.handler = async (event) => {
  try {
    const metodo = event.requestContext.http.method, ruta = event.rawPath.replace(/\/+$/, '') || '/';
    if (metodo === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
    let body = {};
    if (event.body) {
      if (event.body.length > MAX_BODY) return fail(413, 'La solicitud es demasiado grande.');
      try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); }
      catch (e) { return fail(400, 'El contenido no es JSON válido.'); }
    }
    const partes = ruta.split('/').filter(Boolean);

    if (metodo === 'GET' && ruta === '/compras') {
      const { compras, ajustes, plan } = await cargar();
      compras.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
      return res(200, { compras, ajustes, plan });
    }
    if (metodo === 'GET' && ruta === '/precios') {
      const { compras, ajustes } = await cargar();
      return res(200, { precios: Core.priceTable(compras, ajustes), ajustes });
    }
    if (metodo === 'POST' && ruta === '/revisar') {
      const err = Core.validate(body); if (err) return fail(400, err);
      const { compras, ajustes } = await cargar();
      const inv = limpiar(body);
      return res(200, { resultado: Core.audit(inv, compras, ajustes) });
    }
    if (metodo === 'POST' && ruta === '/compras') {
      const err = Core.validate(body); if (err) return fail(400, err);
      const { compras, ajustes } = await cargar();
      if (compras.length >= MAX_COMPRAS) return fail(409, 'La demo está llena. Reinicia los datos de prueba para seguir.');
      const inv = limpiar(body);
      const r = Core.audit(inv, compras, ajustes);
      const item = Object.assign({ lote: LOTE, id: nuevoId(), createdAt: Date.now() }, inv, { alerts: r.alerts, checks: r.checks, risk: r.risk, status: estadoDe(r) });
      await db.send(new PutCommand({ TableName: TABLE, Item: item }));
      await avisar(item);
      return res(201, { compra: item });
    }
    if (partes[0] === 'compras' && partes[1] && partes[1] !== '_ajustes') {
      const id = partes[1];
      if (metodo === 'DELETE') {
        await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id } }));
        return res(200, { ok: true });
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
      const alza = Number(body.alzaPct);
      if (typeof body.contribuyenteIVA !== 'boolean' || !Number.isFinite(alza) || alza < 1 || alza > 50) return fail(400, 'Ajustes no válidos.');
      await db.send(new PutCommand({ TableName: TABLE, Item: { lote: LOTE, id: '_ajustes', valores: { contribuyenteIVA: body.contribuyenteIVA, alzaPct: alza } } }));
      return res(200, { ajustes: { contribuyenteIVA: body.contribuyenteIVA, alzaPct: alza } });
    }
    if (metodo === 'PUT' && ruta === '/plan') {
      // Lo que el negocio necesita, lo que puede vender cada proveedor, precios cotizados y envíos.
      const plan = { demand: {}, cap: {}, quotes: {}, ship: {} };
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
      const { compras, ajustes } = await cargar();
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
    if (metodo === 'POST' && ruta === '/reiniciar') {
      const { compras } = await cargar();
      for (const p of compras) await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: p.id } }));
      await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_ajustes' } }));
      await db.send(new DeleteCommand({ TableName: TABLE, Key: { lote: LOTE, id: '_plan' } }));
      return res(200, { ok: true });
    }
    return fail(404, 'Ruta no encontrada.');
  } catch (e) {
    console.error(e);
    return fail(500, 'Ocurrió un error en el servidor.');
  }
};
