/*
 * Servidor local para probar sin AWS: usa la misma función Lambda, con DynamoDB simulado en memoria.
 * Uso: node tests/servidor-local.js  y abre http://localhost:8080
 */
const http = require('http'), fs = require('fs'), path = require('path'), Module = require('module');

const tabla = new Map();                       // "lote|id" -> item
const clase = n => class { constructor(input) { this.input = input; this.n = n; } };
const fake = {
  '@aws-sdk/client-sns': { SNSClient: class { async send(cmd) { console.log('[SNS simulado]', cmd.n, cmd.input.Subject || cmd.input.Endpoint || ''); return {}; } }, PublishCommand: clase('Publish'), SubscribeCommand: clase('Subscribe'), ListSubscriptionsByTopicCommand: clase('List'), UnsubscribeCommand: clase('Unsubscribe'), GetSubscriptionAttributesCommand: clase('GetAttr') },
  '@aws-sdk/client-dynamodb': { DynamoDBClient: class {} },
  '@aws-sdk/lib-dynamodb': {
    DynamoDBDocumentClient: { from: () => ({ send: async cmd => {
      const i = cmd.input;
      switch (cmd.n) {
        case 'Query': return { Items: [...tabla.values()].filter(x => x.lote === i.ExpressionAttributeValues[':l']).map(x => JSON.parse(JSON.stringify(x))) };
        case 'Put': tabla.set(i.Item.lote + '|' + i.Item.id, JSON.parse(JSON.stringify(i.Item))); return {};
        case 'Delete': tabla.delete(i.Key.lote + '|' + i.Key.id); return {};
        case 'Get': return { Item: tabla.has(i.Key.lote + '|' + i.Key.id) ? JSON.parse(JSON.stringify(tabla.get(i.Key.lote + '|' + i.Key.id))) : undefined };
        case 'Update': {
          if (i.UpdateExpression && i.UpdateExpression.startsWith('ADD')) { const k = i.Key.lote + '|' + i.Key.id, it = tabla.get(k) || { lote: i.Key.lote, id: i.Key.id, n: 0 }; it.n += i.ExpressionAttributeValues[':u']; tabla.set(k, it); return { Attributes: { n: it.n } }; }
          const k = i.Key.lote + '|' + i.Key.id;
          if (i.UpdateExpression === 'SET expira = :x') { if (tabla.has(k)) tabla.get(k).expira = i.ExpressionAttributeValues[':x']; return {}; }
          if (!tabla.has(k)) { const e = new Error('x'); e.name = 'ConditionalCheckFailedException'; throw e; }
          const it = tabla.get(k); it.status = i.ExpressionAttributeValues[':s']; return { Attributes: it };
        }
      }
    } }) },
    QueryCommand: clase('Query'), PutCommand: clase('Put'), DeleteCommand: clase('Delete'), UpdateCommand: clase('Update'), GetCommand: clase('Get')
  }
};
const orig = Module._load;
Module._load = function (req, ...a) { return fake[req] || orig.call(this, req, ...a); };
process.env.TABLE = 'local';
const { handler } = require('../backend/handler.js');

const raiz = path.join(__dirname, '..');
const tipos = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const puerto = Number(process.env.PORT || 8080);

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-espacio', 'access-control-allow-methods': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (['/compras', '/precios', '/revisar', '/ajustes', '/plan', '/salidas', '/aviso', '/recalcular', '/reiniciar'].some(p => url.pathname.startsWith(p))) {
    let body = ''; for await (const ch of req) body += ch;
    const r = await handler({ requestContext: { http: { method: req.method } }, rawPath: url.pathname, headers: { 'x-espacio': req.headers['x-espacio'] }, body: body || undefined });
    res.writeHead(r.statusCode, Object.assign({}, r.headers, cors)); return res.end(r.body);
  }
  let f = url.pathname === '/' ? '/index.html' : url.pathname;
  let p = path.join(raiz, 'web', f);
  if (f === '/js/core.js') p = path.join(raiz, 'src', 'core.js');
  if (f.startsWith('/ejemplos/')) p = path.join(raiz, f);
  if (f === '/config.js') { res.writeHead(200, { 'content-type': tipos['.js'] }); return res.end(`window.CONFIG={api:'http://localhost:${puerto}'};`); }
  if (!p.startsWith(raiz) || !fs.existsSync(p)) { res.writeHead(404); return res.end('no encontrado'); }
  res.writeHead(200, { 'content-type': tipos[path.extname(p)] || 'application/octet-stream' }); res.end(fs.readFileSync(p));
}).listen(puerto, () => console.log('FacturaLens local en http://localhost:' + puerto));
