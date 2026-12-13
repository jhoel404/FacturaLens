const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../src/core.js');

const mk = (o = {}) => Object.assign({
  id: 'x', type: 'CCF', number: 'A-1', date: '2026-11-01', supplier: 'Lácteos San José', emergency: false, status: 'pendiente', alerts: [],
  items: [{ name: 'Queso Mozzarella (kg)', unit: 'kg', qty: 10, price: 7.5, total: 75 }],
  subtotal: 75, tax: 9.75, total: 84.75
}, o);

test('IVA correcto no genera alertas', () => {
  const r = C.audit(mk(), [], {});
  assert.deepEqual(r.alerts, []);
  assert.equal(r.risk, 0);
});

test('IVA mal calculado y dinero en riesgo', () => {
  const r = C.audit(mk({ tax: 12.35, total: 87.35 }), [], {});
  assert.ok(r.alerts.includes('IVA mal calculado'));
  assert.equal(r.risk, 260);
});

test('línea mal multiplicada', () => {
  const r = C.audit(mk({ items: [{ name: 'Queso', unit: 'kg', qty: 10, price: 7.5, total: 80 }], subtotal: 80, tax: 10.4, total: 90.4 }), [], {});
  assert.ok(r.alerts.includes('Error en línea'));
});

test('duplicada por número y posible duplicado por fecha y total', () => {
  const prev = [mk({ id: 'a' })];
  assert.ok(C.audit(mk({ id: 'b' }), prev, {}).alerts.includes('Duplicada'));
  assert.ok(C.audit(mk({ id: 'b', number: 'A-2' }), prev, {}).alerts.includes('Posible duplicado'));
});

test('alza de precio sobre el promedio y tolerancia configurable', () => {
  const prev = [mk({ id: 'a', number: 'A-1' }), mk({ id: 'b', number: 'A-2', date: '2026-11-08' })];
  const nueva = mk({ id: 'c', number: 'A-3', date: '2026-11-15', items: [{ name: 'Queso Mozzarella (kg)', unit: 'kg', qty: 10, price: 8.7, total: 87 }], subtotal: 87, tax: 11.31, total: 98.31 });
  const r = C.audit(nueva, prev, { alzaPct: 8 });
  assert.ok(r.alerts.includes('Alza de precio'));
  assert.equal(r.risk, 1200);
  assert.ok(!C.audit(nueva, prev, { alzaPct: 20 }).alerts.includes('Alza de precio'));
});

test('una compra con alza no entra al promedio siguiente', () => {
  const alta = mk({ id: 'z', number: 'Z', alerts: ['Alza de precio'], items: [{ name: 'Queso Mozzarella (kg)', unit: 'kg', qty: 1, price: 50, total: 50 }] });
  const prev = [mk({ id: 'a' }), alta];
  const r = C.audit(mk({ id: 'n', number: 'N', date: '2026-11-20' }), prev, {});
  assert.deepEqual(r.alerts, []);
});

test('libras y kilos se comparan en la misma unidad', () => {
  // 1 kg a 7.50 equivale a 3.4019 por lb
  const prev = [mk({ id: 'a' })];
  const lb = mk({ id: 'b', number: 'B', date: '2026-11-05', items: [{ name: 'Queso Mozzarella', unit: 'lb', qty: 10, price: 3.4, total: 34 }], subtotal: 34, tax: 4.42, total: 38.42 });
  assert.ok(!C.audit(lb, prev, {}).alerts.includes('Alza de precio'));
  const cara = mk({ id: 'c', number: 'C', date: '2026-11-06', items: [{ name: 'Queso Mozzarella', unit: 'lb', qty: 10, price: 4.5, total: 45 }], subtotal: 45, tax: 5.85, total: 50.85 });
  assert.ok(C.audit(cara, prev, {}).alerts.includes('Alza de precio'));
});

test('costo real según documento y si el negocio declara IVA', () => {
  const it = { name: 'Harina', unit: 'kg', qty: 1, price: 10, total: 10 };
  assert.equal(C.realUnitCost({ type: 'CCF' }, it, { contribuyenteIVA: true }), 10);
  assert.ok(Math.abs(C.realUnitCost({ type: 'CCF' }, it, { contribuyenteIVA: false }) - 11.3) < 1e-9);
  assert.equal(C.realUnitCost({ type: 'CF' }, it, { contribuyenteIVA: true }), 10);
  assert.equal(C.realUnitCost({ type: 'SE' }, it, { contribuyenteIVA: true }), 10);
});

test('consumidor final no se compara con el precio sin IVA del proveedor', () => {
  const prev = [mk({ id: 'a' })];                                      // 7.50 sin IVA por kg
  const super_ = { id: 's', type: 'CF', number: 'T-1', date: '2026-11-03', supplier: 'Supermercado La Esquina', emergency: true, items: [{ name: 'Queso Mozzarella', unit: 'kg', qty: 2, price: 8.475, total: 16.95 }], subtotal: 16.95, tax: 0, total: 16.95 };
  const r = C.audit(super_, prev, {});
  assert.deepEqual(r.alerts, []);
  assert.ok(Math.abs(r.lines[0].unitCost - 8.475) < 1e-9);
});

test('compra de emergencia no genera alza ni entra al historial', () => {
  assert.equal(C.countsForHistory(mk({ emergency: true })), false);
  assert.equal(C.countsForHistory(mk({ status: 'rechazada' })), false);
  assert.equal(C.countsForHistory(mk()), true);
});

test('validación rechaza datos inválidos', () => {
  assert.equal(C.validate(mk()), null);
  assert.match(C.validate(mk({ type: 'ZZ' })), /tipo/);
  assert.match(C.validate(mk({ supplier: ' ' })), /proveedor/);
  assert.match(C.validate(mk({ date: '11/12/2026' })), /fecha/);
  assert.match(C.validate(mk({ items: [] })), /producto/);
  assert.match(C.validate(mk({ items: [{ name: 'a', qty: -1, price: 1, total: 1 }] })), /Revisa/);
});

test('parseUnit entiende kg, lb, paquetes y galones', () => {
  assert.equal(C.parseUnit('kg').base, 'kg');
  assert.ok(Math.abs(C.parseUnit('lb').f - 0.45359237) < 1e-9);
  assert.ok(Math.abs(C.parseUnit('50 lb').f - 22.6796185) < 1e-6);
  assert.ok(Math.abs(C.parseUnit('gal').f - 3.785411784) < 1e-9);
  assert.equal(C.parseUnit('').base, 'u');
});

test('los DTE de ejemplo se leen y se revisan como se espera', () => {
  const dir = path.join(__dirname, '..', 'ejemplos');
  const iva = C.readDTE(JSON.parse(fs.readFileSync(path.join(dir, 'dte_ejemplo_iva_mal_calculado.json'), 'utf8')));
  const r = C.audit(iva, [], {});
  assert.ok(r.alerts.includes('IVA mal calculado'));
  assert.equal(r.risk, 262);
  assert.throws(() => C.readDTE({}), /DTE/);
});

test('compras óptimas: el envío puede hacer que conviene un solo proveedor', () => {
  const r = C.optimize([{ name: 'Queso', base: 'kg', demand: 10, usual: 'A', offers: [{ supplier: 'A', price: 10, cap: '' }, { supplier: 'B', price: 9.5, cap: '' }] }], { A: 0, B: 20 });
  assert.equal(r.feasible, true);
  assert.deepEqual(r.best.suppliers, ['A']);
  assert.equal(r.best.cost, 10000);
  assert.equal(r.ahorro, 0);
});

test('compras óptimas: el límite de cada proveedor reparte la compra', () => {
  const r = C.optimize([{ name: 'Queso', base: 'kg', demand: 45, usual: 'A', offers: [{ supplier: 'A', price: 7.5, cap: 35 }, { supplier: 'B', price: 7.9, cap: 40 }] }], { A: 0, B: 0 });
  const buy = r.best.lines[0].buy;
  assert.equal(buy.find(b => b.supplier === 'A').qty, 35);
  assert.equal(buy.find(b => b.supplier === 'B').qty, 10);
  assert.equal(r.best.cost, 35 * 750 + 10 * 790);
});

test('compras óptimas: dos productos comparten el mismo envío', () => {
  const prods = [
    { name: 'P1', base: 'kg', demand: 10, usual: 'A', offers: [{ supplier: 'A', price: 5, cap: '' }, { supplier: 'B', price: 4.9, cap: '' }] },
    { name: 'P2', base: 'kg', demand: 10, usual: 'B', offers: [{ supplier: 'A', price: 3.2, cap: '' }, { supplier: 'B', price: 3, cap: '' }] }
  ];
  const r = C.optimize(prods, { A: 5, B: 5 });
  assert.deepEqual(r.best.suppliers, ['B']);
  assert.equal(r.best.cost, 4900 + 3000 + 500);
  assert.equal(r.baseline.cost, 5000 + 3000 + 1000);
  assert.equal(r.ahorro, 600);
});

test('compras óptimas: avisa cuando los límites no alcanzan', () => {
  const r = C.optimize([{ name: 'Queso', base: 'kg', demand: 50, usual: 'A', offers: [{ supplier: 'A', price: 7, cap: 20 }, { supplier: 'B', price: 8, cap: 10 }] }], {});
  assert.equal(r.feasible, false);
  assert.equal(r.short[0].faltan, 20);
});

test('cantidad sugerida suma lo comprado en los últimos 30 días y convierte unidades', () => {
  const compras = [
    mk({ id: '1', date: '2026-10-01' }),
    mk({ id: '2', date: '2026-11-20', items: [{ name: 'Queso Mozzarella (kg)', unit: 'kg', qty: 10, price: 7, total: 70 }] }),
    mk({ id: '3', date: '2026-11-25', items: [{ name: 'Queso Mozzarella', unit: 'lb', qty: 10, price: 3.4, total: 34 }] })
  ];
  const d = C.suggestDemand(compras);
  assert.equal(d[C.productKey('Queso Mozzarella', 'kg')], Math.round((10 + 4.5359237) * 100) / 100);
});

test('compras óptimas: comprar como siempre respeta el máximo del proveedor habitual', () => {
  const r = C.optimize([{ name: 'Queso', base: 'kg', demand: 45, usual: 'A', offers: [{ supplier: 'A', price: 7, cap: 35 }, { supplier: 'B', price: 8, cap: 40 }] }], {});
  assert.equal(r.baseline.cost, 35 * 700 + 10 * 800);
  assert.equal(r.ahorro, 0);
});

test('priceSeries marca el alza y no la mezcla con el promedio normal', () => {
  const mk = (id, date, price, extra) => Object.assign({ id, supplier: 'Lácteos X', number: id, date, type: 'CCF', status: 'ok', alerts: [], items: [{ name: 'Queso (kg)', unit: 'kg', qty: 1, price, total: price }], subtotal: price, tax: 0, total: price }, extra);
  const compras = [mk('a', '2026-11-01', 7), mk('b', '2026-11-10', 7.2), mk('c', '2026-11-20', 8, { alerts: ['Alza de precio'] }), mk('d', '2026-11-25', 9, { emergency: true }), mk('e', '2026-11-26', 6, { status: 'rechazada' })];
  const key = C.productKey('Queso (kg)', 'kg');
  const r = C.priceSeries(compras, { contribuyenteIVA: true, alzaPct: 8 }, key);
  const s = r.series[0];
  assert.strictEqual(s.points.length, 4, 'la rechazada no aparece');
  assert.deepStrictEqual(s.points.map(p => p.alza), [false, false, true, false], 'solo la compra normal con alza se marca; la de emergencia no');
  assert.ok(Math.abs(s.avg - 7.1) < 1e-9, 'el promedio normal solo usa a y b');
  assert.ok(Math.abs(s.limit - 7.668) < 1e-9);
});

test('productKey reconoce el mismo producto escrito distinto', () => {
  const k = (n, u) => C.productKey(n, u || 'kg');
  assert.strictEqual(k('Queso Mozzarella (kg)'), k('QUESO MOZARELA'));
  assert.strictEqual(k('Quesos mozzarella'), k('mozzarella queso'));
  assert.strictEqual(k('Aceite vegetal', 'gal'), k('aceites vegetales', 'galón'));
  assert.strictEqual(k('Harina de trigo'), k('Harina trigo'));
  assert.notStrictEqual(k('Queso mozzarella'), k('Queso crema'), 'productos distintos no se mezclan');
  assert.notStrictEqual(k('Aceite vegetal', 'gal'), k('Aceite de oliva', 'gal'));
  assert.notStrictEqual(k('Queso mozzarella', 'kg'), k('Queso mozzarella', 'lb'.replace('lb', 'u')), 'otra unidad base = otra clave');
});

test('readText lee un crédito fiscal en PDF (texto digital)', () => {
  const txt = ['DOCUMENTO TRIBUTARIO ELECTRÓNICO', 'COMPROBANTE DE CRÉDITO FISCAL', 'Número de control: DTE-03-M001P001-000000000000950', 'Fecha y hora de generación: 11/12/2026 10:15:00', 'EMISOR', 'Nombre o razón social: Lácteos San José, S.A. de C.V.', 'NRC: 123456-7 NIT: 0614-000000-000-0', 'RECEPTOR', 'Nombre o razón social: Pizzería de ejemplo, S.A. de C.V.', 'Cant. Unidad Descripción Precio unit. Ventas gravadas', '12.00 Kilogramo Queso Mozzarella 7.00 84.00', '20.00 Litro Crema fresca 2.92 58.40', 'Suma de ventas gravadas $142.40', 'Sub-Total $142.40', 'IVA 13% $18.51', 'Monto total de la operación $160.91', 'Total a pagar $160.91'].join('\n');
  const r = C.readText(txt, 'PDF');
  assert.equal(r.type, 'CCF'); assert.equal(r.supplier, 'Lácteos San José, S.A. de C.V.'); assert.equal(r.number, 'DTE-03-M001P001-000000000000950'); assert.equal(r.date, '2026-12-11');
  assert.deepEqual(r.items.map(i => [i.name, i.unit, i.qty, i.price, i.total]), [['Queso Mozzarella', 'kg', 12, 7, 84], ['Crema fresca', 'lt', 20, 2.92, 58.4]]);
  assert.deepEqual([r.subtotal, r.tax, r.total], [142.4, 18.51, 160.91]); assert.deepEqual(r.faltan, []);
  assert.equal(C.validate(r), null, 'lo leído se puede revisar tal cual');
  assert.deepEqual(C.audit(r, [], {}).alerts, [], 'una factura bien hecha no tiene alertas');
});

test('readText lee el texto que sale de la foto de un recibo de súper (con errores de lectura)', () => {
  const txt = 'SUPERMERCADO DE EJEMPLO\nFACTURA CONSUMIDOR FINAL\nFactura No. 004581\nFecha: 09/12/2026\nCant Descripción P.Unit Total\n3 Queso mozzarella kg 8.71 26.13\n2 Crema fresca It 3.40 6.80\nTOTAL A PAGAR $32.93\nDocumento de ejemplo con datos ficticios.';
  const r = C.readText(txt, 'Foto');
  assert.equal(r.type, 'CF'); assert.equal(r.supplier, 'SUPERMERCADO DE EJEMPLO'); assert.equal(r.number, '004581'); assert.equal(r.date, '2026-12-09');
  assert.deepEqual(r.items.map(i => [i.name, i.unit, i.qty, i.total]), [['Queso mozzarella', 'kg', 3, 26.13], ['Crema fresca', 'lt', 2, 6.8]]);
  assert.equal(r.total, 32.93); assert.equal(r.emergency, true);
});

test('readText no inventa lo que no encuentra y deja que la auditoría vea los errores', () => {
  const r = C.readText('Tienda\n2 Aceite vegetal gal 9.00 19.50\nTotal 19.50', 'Foto');
  assert.ok(r.faltan.includes('fecha') && r.faltan.includes('número del documento'), 'avisa lo que falta');
  assert.equal(r.items[0].qty, 2); assert.equal(r.items[0].total, 19.5);
  assert.ok(C.audit(Object.assign({}, r, { date: '2026-12-01' }), [], {}).alerts.includes('Error en línea'), '2 × 9.00 no es 19.50 y se marca');
  assert.deepEqual(C.readText('', 'PDF').items, []);
});

test('readText ignora correos, fechas, teléfonos y porcentajes de documentos que no son facturas', () => {
  const txt = ['Hostal Real San José', 'Factura N° F43D4E5F · Emitida: 01/11/2026', 'miguel.alfaro@email.com +503 7412-9080', 'Temporada baja (-15%) 42.5 15 297.5', 'Temporada alta fin de año (+15%) 57.5 15 287.5', '01/11/2026 : Efectivo Confirmado 19 19 146.25', 'Total pagado 585.00'].join('\n');
  const r = C.readText(txt, 'PDF');
  assert.deepEqual(r.items, [], 'no hay productos reales en ese texto');
  assert.ok(r.faltan.includes('productos'));
});

test('nameKey sirve para recordar la unidad de un producto ya comprado', () => {
  assert.equal(C.nameKey('Queso Mozzarella (kg)'), C.nameKey('quesos MOZARELA'));
});

test('readText lee una factura impresa de un negocio pequeño (presentaciones, cantidad ilegible y ruido de OCR)', () => {
  const txt = ['LÁCTEOS EL VALLE DEL SUR', 'RUT. 51 674 550 - 7', 'CEL.: 316 681 7188', 'FECHA | FACTURA', '11/09/2020 | N* 1239',
    '606110938563 — | BARRA DE 5 LIBRAS DE QUESO DOBLE CREMA TAJADO . 3 o 26000 78000', '606110938549 ! BARRA DE 5 LIBRAS DE QUESO DOBLE CREMA ENTERO | 6 25000 150000',
    '606110938525 o LIBRA DE QUESO DOBLE CREMA TAJADO 30 o 5400 162000', '606110938532 | MEDIA LIBRA DE QUESO DOBLE CREMA TAJADO A5 . 2800 126000',
    '606110938501 | LIBRA DE QUESO DOBLE CREMA ENTERO | 30 o 5200 156000', '608110938518 | MEDIA LIBRA DE QUESO DOBLE CREMA ENTERO | 45 o 2700. 121500', 'TOTAL 793500'].join('\n');
  const r = C.readText(txt, 'Foto');
  assert.equal(r.items.length, 6); assert.equal(r.number, '1239'); assert.equal(r.date, '2020-09-11'); assert.equal(r.total, 793500);
  assert.deepEqual(r.items.map(i => i.unit), ['5 lb', '5 lb', 'lb', '0.5 lb', 'lb', '0.5 lb']);
  assert.equal(r.items[3].qty, 45, 'la cantidad ilegible se calcula con importe / precio');
  assert.ok(r.notas.length === 1 && /45/.test(r.notas[0]), 'y se avisa');
  assert.equal(r.items.reduce((s, i) => s + i.total, 0), r.total, 'las líneas suman el total');
  assert.equal(C.productKey(r.items[0].name, r.items[0].unit), C.productKey(r.items[2].name, r.items[2].unit), 'barra de 5 libras y libra suelta son el mismo producto');
  assert.ok(Math.abs(C.parseUnit(r.items[0].unit).f - 5 * 0.45359237) < 1e-9, 'el paquete de 5 libras se convierte a kg');
});

test('readText tolera una letra mal leída en la unidad', () => {
  const r = C.readText('Tienda\nFecha: 01/12/2026\n4 LIERAS de queso fresco 5.00 20.00\nTotal 20.00', 'Foto');
  assert.equal(r.items[0].unit, 'lb'); assert.equal(r.items[0].name, 'queso fresco');
});

test('readTexts reúne lo que cada lectura del OCR alcanzó a ver', () => {
  const cab = ['LÁCTEOS EL VALLE DEL SUR', 'FECHA | FACTURA', '11/09/2020 | N* 1239'];
  const L = [['606110938563 | BARRA DE 5 LIBRAS DE QUESO DOBLE CREMA TAJADO 3 26000 78000'], ['606110938549 | BARRA DE 5 LIBRAS DE QUESO DOBLE CREMA ENTERO 6 25000 150000'], ['606110938525 | LIBRA DE QUESO DOBLE CREMA TAJADO 30 5400 162000'], ['606110938532 | MEDIA LIBRA DE QUESO DOBLE CREMA TAJADO 45 2800 126000'], ['606110938501 | LIBRA DE QUESO DOBLE CREMA ENTERO 30 5200 156000'], ['606110938518 | MEDIA LIBRA DE QUESO DOBLE CREMA ENTERO 45 2700 121500']].map(x => x[0]);
  const mala = [...cab, ...L.slice(1), 'TOTAL 7933500'].join('\n');     // perdió la primera línea y leyó mal el total
  const buena = [...cab, ...L, 'TOTAL 793500'].join('\n');
  assert.equal(C.cuadra(C.readText(mala, 'Foto')), false, 'la lectura mala se nota');
  const r = C.readTexts([mala, buena], 'Foto');
  assert.equal(r.items.length, 6); assert.equal(r.total, 793500); assert.ok(C.cuadra(r));
  // aunque ninguna lectura esté completa, juntas sí
  const a = [...cab, ...L.slice(0, 3), 'TOTAL 793500'].join('\n'), b = [...cab, ...L.slice(2), 'TOTAL 7933500'].join('\n');
  const u = C.readTexts([a, b], 'Foto');
  assert.equal(u.items.length, 6); assert.equal(u.total, 793500); assert.ok(C.cuadra(u));
});

test('el proveedor no es un encabezado de la tabla', () => {
  const r = C.readText('DATOS DEL CLIENT\nNOMBRE: Ana\nPRODUCTOS\nCOMERCIAL LA ESPERANZA\n2 Aceite gal 9.00 18.00\nTotal 18.00', 'Foto');
  assert.equal(r.supplier, 'COMERCIAL LA ESPERANZA');
});

test('el proveedor se limpia de restos del logo en fotos', () => {
  const r = C.readText('e, (d | LUZ MÁRGARITA CENDALES CÓRDOBA\nFecha: 01/12/2026\n2 Aceite gal 9.00 18.00\nTotal 18.00', 'Foto');
  assert.equal(r.supplier, 'LUZ MÁRGARITA CENDALES CÓRDOBA');
});

test('readText no inventa líneas cuando el texto de la foto es basura', () => {
  const txt = ['LUZ MÁRGARITA CENDALES CÓRDOBA', 'sosmoeaeses eARMorouemsorquesooomecReMATAMDO 2600 78000', 'e0er100amedo Bana oe spas queso vos CREva ENTERO 2000 150000', 'eoesmoesasas Mena ema or queso coste cRevaEntERo 2700 221800'].join('\n');
  const r = C.readText(txt, 'Foto');
  assert.deepEqual(r.items, [], 'ni cantidades calculadas ni nombres ilegibles');
  assert.equal(C.nombreSano('QUESO DOBLE CREMA TAJADO'), true); assert.equal(C.nombreSano('sosmoeaeses eARMorouemsorquesooomecReMATAMDO'), false);
});

test('readText entiende miles con punto (21.000) y no los toma como decimales', () => {
  const r = C.readText(['LÁCTEOS EL ROBLE DEL META S.A.S.', 'FACTURA DE VENTA No. 4821', 'Fecha: 2026-12-03', 'QUESO CAMPESINO BLOQUE x 5 LIBRAS 8 21.000 168.000', 'CREMA DE LECHE x 1 LITRO 18 8.200 147.600', 'TOTAL A PAGAR $ 315.600'].join('\n'), 'Foto');
  assert.equal(r.items.length, 2); assert.equal(r.items[0].price, 21000); assert.equal(r.items[1].total, 147600); assert.equal(r.total, 315600);
});

test('readText encuentra el proveedor aunque comparta línea con "FACTURA DE VENTA" en otra columna', () => {
  const r = C.readText(['LÁCTEOS EL ROBLE DEL META S.A.S.     FACTURA DE VENTA', 'Fecha: 2026-12-03       No. 4821', 'QUESO CAMPESINO BLOQUE x 5 LIBRAS   8   21.000   168.000', 'TOTAL A PAGAR $ 168.000'].join('\n'), 'Foto');
  assert.equal(r.supplier, 'LÁCTEOS EL ROBLE DEL META S.A.S.');
});

test('el periodo de estudio limita precios y demanda a las compras de ese rango', () => {
  const mk = (n, d, price) => ({ id: n, type: 'CCF', number: n, date: d, supplier: 'Prov', status: 'ok', alerts: [], items: [{ name: 'Queso', unit: 'kg', qty: 10, price, total: 10 * price }] });
  const compras = [mk('1', '2026-01-10', 5), mk('2', '2026-11-20', 7), mk('3', '2026-12-05', 8)];
  const rg = { desde: '2026-11-01', hasta: '2026-12-10' };
  const t = C.priceTable(compras, {}, rg), k = Object.keys(t)[0];
  assert.equal(t[k].bySup[C.sup('Prov')].points.length, 2, 'la compra de enero queda fuera');
  const d = C.suggestDemand(compras, rg)[k];
  assert.ok(Math.abs(d - 20 / (39 / 30)) < 0.05, 'cantidades del periodo llevadas a un mes: ' + d);
  assert.equal(C.priceTable(compras, {})[k].bySup[C.sup('Prov')].points.length, 3, 'sin periodo cuentan todas');
});

test('parseUnit lee fracciones: "0.5 lb" es media libra, no 5 libras', () => {
  assert.ok(Math.abs(C.parseUnit('0.5 lb').f - 0.5 * 0.45359237) < 1e-9);
  assert.ok(Math.abs(C.parseUnit('5 lb').f - 5 * 0.45359237) < 1e-9);
  assert.equal(C.parseUnit('0.5 lb').label, '0.5 lb');
});

test('lo que se vendió o usó manda sobre lo que se compró al sugerir cuánto se necesita', () => {
  const compras = [{ id: '1', type: 'CCF', number: '1', date: '2026-12-01', supplier: 'P', status: 'ok', alerts: [], items: [{ name: 'Queso', unit: 'kg', qty: 90, price: 5, total: 450 }] }];
  const rg = { desde: '2026-11-11', hasta: '2026-12-11' }, k = C.productKey('Queso', 'kg');
  assert.equal(C.suggestDemand(compras, rg)[k], 90);
  const s = [{ id: 'a', date: '2026-12-03', key: k, qty: 20 }, { id: 'b', date: '2025-01-01', key: k, qty: 999 }];
  assert.equal(C.suggestDemand(compras, rg, s)[k], 20, 'cuenta lo vendido del periodo y no lo de hace un año');
});

test('simplexM resuelve el ejemplo clásico de la Gran M: min 4x1 + x2 con =, >= y <=', () => {
  const r = C.simplexM([4, 1], [{ a: [3, 1], sense: '=', b: 3 }, { a: [4, 3], sense: '>=', b: 6 }, { a: [1, 2], sense: '<=', b: 4 }]);
  assert.equal(r.status, 'optimal');
  assert.ok(Math.abs(r.x[0] - 2 / 5) < 1e-9 && Math.abs(r.x[1] - 9 / 5) < 1e-9 && Math.abs(r.z - 17 / 5) < 1e-9, JSON.stringify(r));
});
test('simplexM detecta problemas sin solución y sin límite', () => {
  assert.equal(C.simplexM([1], [{ a: [1], sense: '<=', b: 1 }, { a: [1], sense: '>=', b: 2 }]).status, 'infeasible');
  assert.equal(C.simplexM([-1], [{ a: [1], sense: '>=', b: 1 }]).status, 'unbounded');
});
const prod = (name, demand, ofertas) => ({ name, base: 'kg', demand, usual: ofertas[0][0], offers: ofertas.map(([supplier, price, cap]) => ({ supplier, price, cap })) });
test('pedido mínimo: un proveedor que no llega a su mínimo no se usa', () => {
  const p = [prod('Queso', 100, [['A', 5, 100], ['B', 4, 60]])];
  const sin = C.optimize(p, { A: 10, B: 20 });
  assert.equal(sin.best.cost, 47000, 'sin reglas conviene mezclar: 60 a B, 40 a A, más dos envíos');
  const con = C.optimize(p, { A: 10, B: 20 }, { min: { B: 300 } });
  assert.equal(con.best.cost, 51000, 'B solo puede vender 240 y su mínimo es 300: todo a A');
  assert.deepEqual(con.best.suppliers, ['A']);
});
test('envío gratis: se compra un poco más a un proveedor si así no se paga su envío', () => {
  const p = [prod('Queso', 100, [['A', 5, 100], ['B', 4.5, 100]])];
  const r = C.optimize(p, { A: 0, B: 60 }, { free: { B: 400 } });
  assert.deepEqual(r.best.suppliers, ['B']);
  assert.equal(r.best.ship, 0);
  assert.ok(r.best.freeShip.includes('B'));
  assert.equal(r.best.cost, 45000);
});
test('con reglas, el simplex reparte lo mínimo necesario para cumplir el pedido mínimo (no todo)', () => {
  // P1 y P2 son más baratos en A; B exige 15 de pedido mínimo y A cobra un envío alto, así que conviene usar B.
  const p = [prod('P1', 10, [['A', 1, 10], ['B', 2, 10]]), prod('P2', 10, [['A', 5, 10], ['B', 6, 10]])];
  const r = C.optimize(p, { A: 100, B: 0 }, { min: { B: 15 } });
  assert.deepEqual(r.best.suppliers, ['B']);
  assert.equal(r.best.cost, 8000, 'todo a B: 10×2 + 10×6, sin envío');
  const r2 = C.optimize(p, { A: 0, B: 0 }, { min: { B: 15 } });
  assert.equal(r2.best.cost, 6000, 'sin cargos de envío conviene A solo');
});
test('el optimizador con reglas nunca queda por encima de una búsqueda en malla (3 proveedores, 2 productos)', () => {
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let t = 0; t < 40; t++) {
    const D = [Math.round(5 + rnd() * 10), Math.round(5 + rnd() * 10)];
    const sup = ['A', 'B'], pr = [0, 1].map(() => sup.map(() => Math.round(1 + rnd() * 9))), cap = [0, 1].map(() => sup.map(() => D[0] + D[1]));
    const ship = { A: Math.round(rnd() * 20), B: Math.round(rnd() * 20) }, min = { A: Math.round(rnd() * 30), B: Math.round(rnd() * 30) }, free = { A: rnd() < .5 ? Math.round(20 + rnd() * 60) : 0, B: rnd() < .5 ? Math.round(20 + rnd() * 60) : 0 };
    const prods = [0, 1].map(i => prod('P' + i, D[i], sup.map((s, k) => [s, pr[i][k], cap[i][k]])));
    const r = C.optimize(prods, ship, { min, free });
    // malla: cantidad que se le compra a B de cada producto en pasos de 0.5
    let g = Infinity;
    for (let b0 = 0; b0 <= D[0] + 1e-9; b0 += 0.5) for (let b1 = 0; b1 <= D[1] + 1e-9; b1 += 0.5) {
      const q = { A: [D[0] - b0, D[1] - b1], B: [b0, b1] }; let cost = 0, ok = true;
      sup.forEach((s, k) => { const goods = q[s][0] * pr[0][k] + q[s][1] * pr[1][k]; if (goods > 1e-9) { if (goods + 1e-9 < min[s]) ok = false; cost += goods + (free[s] > 0 && goods + 1e-9 >= free[s] ? 0 : ship[s]); } });
      if (ok && cost < g) g = cost;
    }
    if (g === Infinity) { assert.ok(!r.feasible || r.best, 'caso sin solución en malla'); continue; }
    assert.ok(r.feasible, 'debe tener solución si la malla la tiene');
    const o = r.best.cost / 100;
    assert.ok(o <= g + 1e-6, `óptimo ${o} > malla ${g}`);
    assert.ok(o >= g - 6, `óptimo ${o} demasiado por debajo de la malla ${g}`);
  }
});

// ---------- Existencia como saldo corrido ----------
const compraQ = (id, date, qty, o = {}) => Object.assign({ id, type: 'CCF', number: id, date, supplier: 'P', status: 'ok', alerts: [], items: [{ name: 'Queso', unit: 'kg', qty, price: 5, total: 5 * qty }] }, o);
const kQ = C.productKey('Queso', 'kg');
const ventaQ = (id, date, qty) => ({ id, date, key: kQ, qty });

test('existencia: lo que sobra de un mes se arrastra al siguiente (compré 35, vendí 10, luego compré 20 y vendí 15)', () => {
  const compras = [compraQ('1', '2026-09-05', 35), compraQ('2', '2026-10-05', 20)];
  const ex = C.existencias(compras, [ventaQ('a', '2026-09-20', 10)], {}, '2026-10-01')[kQ];
  assert.equal(ex.stock, 25, 'tras septiembre quedan 25');
  const ex2 = C.existencias(compras, [ventaQ('a', '2026-09-20', 10), ventaQ('b', '2026-10-25', 15)], {}, '2026-11-01')[kQ];
  assert.equal(ex2.stock, 30, '35 + 20 - 10 - 15');
  assert.equal(ex2.modo, 'calculo');
});

test('existencia: sin ventas registradas no se inventa nada (queda en 0)', () => {
  const ex = C.existencias([compraQ('1', '2026-09-05', 35)], [], {}, '2026-10-01')[kQ];
  assert.equal(ex.stock, 0); assert.equal(ex.modo, 'sin-ventas');
});

test('existencia: arranca en la última compra anterior a la primera venta, no en compras viejas sin ventas', () => {
  const compras = [compraQ('0', '2026-01-10', 500), compraQ('1', '2026-09-05', 35)];
  const ex = C.existencias(compras, [ventaQ('a', '2026-09-20', 10)], {}, '2026-10-01')[kQ];
  assert.equal(ex.stock, 25, 'la compra de enero no suma');
  assert.equal(ex.desde, '2026-09-05');
});

test('existencia: la compra del mismo día de la primera venta sí cuenta; una venta anterior a toda compra registrada no se resta de las compras posteriores', () => {
  assert.equal(C.existencias([compraQ('1', '2026-09-20', 30)], [ventaQ('a', '2026-09-20', 10)], {}, '2026-10-01')[kQ].stock, 20);
  assert.equal(C.existencias([compraQ('1', '2026-09-25', 30)], [ventaQ('a', '2026-09-20', 10)], {}, '2026-10-01')[kQ].stock, 30, 'lo vendido antes de la primera compra registrada no salió de ella');
});

test('existencia: un conteo del negocio reinicia el saldo y solo cuenta lo posterior a su fecha', () => {
  const compras = [compraQ('1', '2026-09-05', 35), compraQ('2', '2026-10-10', 20)];
  const ventas = [ventaQ('a', '2026-09-20', 10), ventaQ('b', '2026-10-05', 4), ventaQ('c', '2026-10-15', 6)];
  const ex = C.existencias(compras, ventas, { [kQ]: { qty: 8, date: '2026-10-05' } }, '2026-10-31')[kQ];
  assert.equal(ex.modo, 'conteo');
  assert.equal(ex.stock, 8 + 20 - 6, 'el conteo + lo comprado y vendido después de su fecha');
  const hoy = C.existencias(compras, ventas, { [kQ]: { qty: 8, date: '2026-10-31' } }, '2026-10-31')[kQ];
  assert.equal(hoy.stock, 8, 'un conteo de hoy se muestra tal cual');
  assert.equal(C.existencias(compras, ventas, { [kQ]: { qty: 0, date: '2026-10-31' } }, '2026-10-31')[kQ].stock, 0, 'contar cero es válido');
});

test('existencia: nunca sale negativa, avisa, y no cuenta rechazadas, duplicadas ni fechas futuras', () => {
  const ex = C.existencias([compraQ('1', '2026-09-05', 10)], [ventaQ('a', '2026-09-20', 15)], {}, '2026-10-01')[kQ];
  assert.equal(ex.stock, 0); assert.equal(ex.negativo, true);
  const compras = [compraQ('1', '2026-09-05', 10), compraQ('2', '2026-09-06', 50, { status: 'rechazada' }), compraQ('3', '2026-09-07', 50, { alerts: ['Posible duplicado de la factura 1'] }), compraQ('4', '2027-01-01', 50)];
  assert.equal(C.existencias(compras, [ventaQ('a', '2026-09-20', 4)], {}, '2026-10-01')[kQ].stock, 6);
  assert.equal(C.existencias([compraQ('1', '2026-09-05', 10, { emergency: true })], [ventaQ('a', '2026-09-20', 4)], {}, '2026-10-01')[kQ].stock, 6, 'una compra de emergencia también llegó a la bodega');
});

test('existencia: respeta las presentaciones (5 lb x 6 = 30 lb) igual que el sugerido', () => {
  const kk = C.productKey('Queso', '5 lb');
  const compras = [compraQ('1', '2026-09-05', 6, { items: [{ name: 'Queso', unit: '5 lb', qty: 6, price: 20, total: 120 }] })];
  const base = 6 * C.parseUnit('5 lb').f;
  const ex = C.existencias(compras, [{ id: 'a', date: '2026-09-10', key: kk, qty: C.parseUnit('5 lb').f * 2 }], {}, '2026-10-01')[kk];
  assert.ok(Math.abs(ex.stock - (base - 2 * C.parseUnit('5 lb').f)) < 1e-3);
});

test('sugerido: si se empezó a registrar ventas tarde, el promedio usa solo los días registrados (mínimo 14)', () => {
  const compras = [compraQ('1', '2026-09-01', 90)];
  const rg = { desde: '2026-09-12', hasta: '2026-12-11' };
  // se empezó a registrar el 2026-11-11: 30 días de ventas dentro de un periodo de 90
  const s = [ventaQ('a', '2026-11-11', 12), ventaQ('b', '2026-12-01', 18)];
  assert.equal(C.suggestDemand(compras, rg, s)[kQ], 30, '30 vendidos en 30 días = 30 al mes, no 10');
  const v = C.ventanaVentas(s, rg);
  assert.equal(v.completa, false); assert.equal(v.desde, '2026-11-11');
  // muy pocos días: se toma un mínimo de 14 para que 3 días de ventas no disparen la cifra
  const poco = [ventaQ('a', '2026-12-08', 10)];
  assert.equal(C.suggestDemand(compras, rg, poco)[kQ], Math.round(10 / (14 / 30) * 100) / 100);
  // si el registro cubre todo el periodo, se comporta como antes
  assert.equal(C.ventanaVentas([ventaQ('a', '2026-09-01', 1)], rg).completa, true);
});

// ---------- Lector: factura con dirección de envío, IVA separado y otro porcentaje ----------
const OCR_FACTURA = ['Rojo Polo Paella Inc. Loco', 'Carretera Muelle 38', '37531 Ávila, Ávila', 'FACTURAR A ENVIAR A N" DE FACTURA ES-001', 'Leda Villareal Leda Villareal FECHA 29/01/2019', 'vi Blanca 63 Cercas Bajas 68 o', 'pc pases N\' DE PEDIDO 1730/2019', 'FECHA VENCIMIENTO 29/01/2019', 'CANT. DESCRIPCIÓN PRECIO UNITARIO IMPORTE', '1 Talla pequeña traje de luces en rojo 100.00 100.00', '2 Mui grande churrolito 25.00 50.00', '3 Equipaje de Fútbol 5.00 15.00', 'Subtotal 165.00', 'IVA 21.0% 34.65', 'TOTAL 199.65 €'].join('\n');

test('lector: la dirección de envío y el número de pedido no se leen como productos', () => {
  const r = C.readText(OCR_FACTURA, 'Foto');
  assert.deepEqual(r.items.map(i => [i.name, i.qty, i.price, i.total]), [['Talla pequeña traje de luces en rojo', 1, 100, 100], ['Mui grande churrolito', 2, 25, 50], ['Equipaje de Fútbol', 3, 5, 15]]);
  assert.ok(C.cuadra(r));
});

test('lector: el proveedor es el nombre con forma de empresa, no el encabezado de la tabla ni una etiqueta', () => {
  assert.equal(C.readText(OCR_FACTURA, 'Foto').supplier, 'Rojo Polo Paella Inc.');
  const sin = ['CANT. DESCRIPCIÓN PRECIO UNITARIO IMPORTE', 'ENVIAR A', 'LÁCTEOS EL ROBLE DEL META S.A.S.', 'Fecha: 2026-12-03', 'No. 4821', 'QUESO CAMPESINO 8 21.00 168.00', 'TOTAL 168.00'].join('\n');
  assert.equal(C.readText(sin, 'Foto').supplier, 'LÁCTEOS EL ROBLE DEL META S.A.S.');
});

test('lector: una cantidad solo se calcula si precio × cantidad da el importe exacto', () => {
  const t = ['SUPER EJEMPLO S.A.', 'Fecha: 2026-12-03', 'No. 100', 'CANT. DESCRIPCIÓN PRECIO IMPORTE', 'Calle 63 Avenida 68', 'ARROZ 40.00 120.00', 'TOTAL 120.00'].join('\n');
  const r = C.readText(t, 'Foto');
  assert.deepEqual(r.items.map(i => [i.name, i.qty]), [['ARROZ', 3]], 'la dirección no entra; el arroz sí, 120 / 40 = 3 exacto');
});

test('lector: si las líneas suman el subtotal y subtotal + IVA da el total, es IVA separado (crédito fiscal) y lleva su porcentaje', () => {
  const r = C.readText(OCR_FACTURA, 'Foto');
  assert.equal(r.type, 'CCF'); assert.equal(r.emergency, false);
  assert.equal(r.subtotal, 165); assert.equal(r.tax, 34.65); assert.equal(r.total, 199.65); assert.equal(r.ivaPct, 21);
  // un ticket de consumidor final con IVA incluido sigue siendo consumidor final
  const tk = ['TIENDA LA ESQUINA', 'Fecha: 2026-12-03', 'ARROZ 2 1.50 3.00', 'FRIJOL 1 2.00 2.00', 'TOTAL 5.00'].join('\n');
  assert.equal(C.readText(tk, 'Foto').type, 'CF');
});

test('IVA: con 13 % configurado una factura que cobra 21 % avisa, sin dinero en riesgo; con 21 % configurado no avisa', () => {
  const inv = Object.assign({ id: 'z' }, C.readText(OCR_FACTURA, 'Foto'));
  const a13 = C.audit(inv, [], { ivaPct: 13 });
  assert.deepEqual(a13.alerts, ['IVA distinto al configurado']); assert.equal(a13.risk, 0);
  assert.ok(a13.checks.some(k => k.ok && /IVA de 21 % correcto/.test(k.t)), 'la cuenta se verifica con el porcentaje de la factura');
  assert.deepEqual(C.audit(inv, [], { ivaPct: 21 }).alerts, []);
  // si la factura dice 21 % pero cobró de más, sigue siendo un cobro de más
  const mal = Object.assign({}, inv, { tax: 40, total: 205 });
  const am = C.audit(mal, [], { ivaPct: 13 });
  assert.ok(am.alerts.includes('IVA mal calculado') && am.risk > 0);
});

test('IVA: el porcentaje configurado manda en la revisión y en el costo real; sin él, 13 %', () => {
  const inv = mk({ type: 'CCF', subtotal: 100, tax: 16, total: 116, items: [{ name: 'Arroz', unit: 'kg', qty: 10, price: 10, total: 100 }] });
  assert.deepEqual(C.audit(inv, [], { ivaPct: 16 }).alerts, []);
  assert.ok(C.audit(inv, [], {}).alerts.includes('IVA mal calculado'), 'por defecto 13 %: 16 sobre 100 es un cobro de más');
  const it = inv.items[0];
  assert.ok(Math.abs(C.realUnitCost(inv, it, { contribuyenteIVA: false, ivaPct: 16 }) - 11.6) < 1e-9);
  assert.ok(Math.abs(C.realUnitCost(inv, it, { contribuyenteIVA: false }) - 11.3) < 1e-9);
  assert.equal(C.validate(Object.assign({}, inv, { ivaPct: 150 })), 'El porcentaje de IVA no es válido.');
});

// Documento tributario electrónico (DTE) en dos columnas Emisor | Receptor, con tabla de siete decimales. Todos los datos son ficticios.
const DTE_ENCABEZADO = ['DOCUMENTO TRIBUTARIO ELECTRÓNICO', 'COMPROBANTE CREDITO FISCAL', 'Código de generación:                              Modelo de facturación:',
  '0A1B2C3D-0000-4000-8000-000000000001                       Modelo de facturación previa', 'Número de control:                                 Tipo de transmisión:',
  'DTE-03-S001P001-000000000000042                          Transmisión normal', 'Sello de recepción:                                 Fecha y hora de generación:',
  '2024AAAA0000BBBB1111CCCC2222DDDD3333EEEE                   6/7/2024 2:00:35 PM'];
const DTE_CUERPO = ['Emisor                                                      |   Receptor',
  'Nombre o razón social:        COMERCIAL EJEMPLO, S.A. DE C.V.            |   Nombre o razón social:        NEGOCIO DE PRUEBA, S.A. DE C.V.',
  'NIT:                       00000000000000             NRC: 1234              CAPITAL VARIABLE 1 CALLE FICTICIA',
  'Número de teléfono:            22220000                                      Correo electrónico:     prueba@ejemplo.test',
  'Nombre comercial:           Súper Ejemplo                                    Departamento:      San Salvador',
  'Transacción:                     1000001',
  'Cant      Unidad Descripción                                  unitario        Desc.   montos.      sujetas   |   exentas     Gravadas',
  '1.0000000 Unidad DESINFECTANTE LIMA LIMON                       2.0000000 0.0000000 0.0000000 0.0000000 0.0000000 2.0000000',
  '2.0000000 Unidad SERVILLETAS CUADRADA                           0.6650000 0.0000000 0.0000000 0.0000000 0.0000000 1.3300000',
  '1.0000000 Unidad DETERGENTE EN POLVO 90                         2.2800000 0.0000000 0.0000000 0.0000000 0.0000000 2.2800000',
  '1.0000000 Unidad SACHE AZUCAR MORENA 150 SOBRES                 1.1900000 0.0000000 0.0000000 0.0000000 0.0000000 1.1900000',
  '2.0000000 Unidad LEJIA 200 ML LLEVE 7 P                           _0.4850000 0.0000000 0.0000000 0.0000000 0.0000000 0.9700000',
  'Suma de ventas (USD):         0.00_          0.00            7.77 |',
  'Suma total de operaciones:        7.77 |',
  'Impuesto al Valor Agregado 13%:    1.01 |',
  'Sub-total:           7.77 |', 'IVA percibido:        0.00 |', 'IVA retenido:         0.00;', 'Retención renta:       0.00 |',
  'Monto total de la operación:             8.78 |', 'Total otros montos no afectos:         0.00 |', 'Total a pagar (USD):          8.78'];

test('lector DTE: toma el proveedor del Emisor (no del Receptor), el número de control, el tipo y las cinco líneas con sus totales', () => {
  const r = C.readText(DTE_ENCABEZADO.concat(DTE_CUERPO).join('\n'), 'Foto', 13);
  assert.equal(r.supplier, 'COMERCIAL EJEMPLO, S.A. DE C.V.');
  assert.equal(r.number, 'DTE-03-S001P001-000000000000042');
  assert.equal(r.type, 'CCF'); assert.equal(r.emergency, false);
  assert.equal(r.items.length, 5);
  assert.deepEqual(r.items.map(i => [i.qty, i.price, i.total]), [[1, 2, 2], [2, 0.665, 1.33], [1, 2.28, 2.28], [1, 1.19, 1.19], [2, 0.485, 0.97]]);
  assert.equal(r.items[2].name, 'DETERGENTE EN POLVO 90', 'el 90 es parte del nombre y distingue el producto');
  assert.ok(!/Unidad/i.test(r.items[4].name));
  assert.equal(r.subtotal, 7.77); assert.equal(r.tax, 1.01); assert.equal(r.total, 8.78);   // el IVA percibido/retenido (0.00) no es el IVA del documento
  assert.equal(r.ivaPct, 13); assert.ok(C.cuadra(r)); assert.deepEqual(r.faltan, []);
});

test('lector: las fechas se leen siempre como día/mes/año, también con hora AM/PM', () => {
  const r = C.readText(DTE_ENCABEZADO.concat(DTE_CUERPO).join('\n'), 'Foto', 13);
  assert.equal(r.date, '2024-07-06', '6/7/2024 es el 6 de julio');
  assert.ok(!r.notas.some(n => /fecha/i.test(n)));
  assert.equal(C.readText(DTE_ENCABEZADO.concat(DTE_CUERPO).join('\n').replace('6/7/2024', '25/7/2024'), 'Foto', 13).date, '2024-07-25');
  assert.equal(C.readText('Fecha: 6/7/2024\nARROZ 2 1.50 3.00\nTOTAL 3.00', 'Foto').date, '2024-07-06');
  assert.equal(C.readText('Fecha: 2026-12-03\nARROZ 2 1.50 3.00\nTOTAL 3.00', 'Foto').date, '2026-12-03');
});

test('lector DTE: si falta el encabezado, el número sale de "Transacción" y nunca del teléfono', () => {
  const r = C.readText(DTE_CUERPO.join('\n'), 'Foto', 13);
  assert.equal(r.number, '1000001');
  assert.ok(r.faltan.includes('fecha'));
  assert.equal(r.items.length, 5);
});

test('lector DTE: el descuento de la fila se resta y las columnas de importes se suman', () => {
  const t = ['Emisor', 'Nombre o razón social:   PROVEEDOR UNO, S.A.', 'Cant Unidad Descripción Precio Desc. Otros No sujetas Exentas Gravadas',
    '2.0000000 Unidad ACEITE 1 LITRO     5.0000000 1.0000000 0.0000000 0.0000000 0.0000000 9.0000000', 'Sub-total: 9.00', 'Total a pagar (USD): 9.00'].join('\n');
  const r = C.readText(t, 'PDF', 13);
  assert.equal(r.items.length, 1);
  assert.deepEqual([r.items[0].qty, r.items[0].price, r.items[0].total], [2, 5, 9]);
});

test('lector: un subtotal calculado a partir de las mismas líneas no cuenta como "cuadra"', () => {
  const sinTotales = C.readText(DTE_CUERPO.filter(l => !/Suma|Sub-total|Total|Monto|Impuesto|IVA|Retenci/.test(l)).join('\n'), 'Foto', 13);
  assert.equal(sinTotales.items.length, 5); assert.equal(sinTotales.deducido, true); assert.equal(C.cuadra(sinTotales), false);
  assert.equal(C.cuadra(C.readText(DTE_CUERPO.join('\n'), 'Foto', 13)), true);
});

test('lector DTE: con tres lecturas imperfectas se reúnen las cinco líneas correctas y gana la que cumple cantidad × precio', () => {
  const cab = DTE_CUERPO.slice(0, 7), pie = ['Suma total de operaciones: 7.77', 'Sub-total: 7.77', 'Total a pagar (USD): 8.78'];
  const fila = (q, d, p, t) => `${q} Unidad ${d}   ${p} 0.0000000 0.0000000 0.0000000 0.0000000 ${t}`;
  const L1 = cab.concat([fila('1.0000000', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), fila('2.0000000', 'SERVILLETAS CUADRADA', '0.6650000', '1.3300000'), fila('1.0000000', 'DETERGENTE EN POLVO 90', '2.2800000', '2.2800000'), fila('1.0000000', 'SACHE AZUCAR MORENA 150 SOBRES', '1.1900000', '1.1900000')], pie);
  const L2 = cab.concat([fila('1.0000000', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), fila('2.0000000', 'SERVILLETAS CUADRADA', '0.6865000', '1.3300000'), fila('2.0000000', 'LEJIA 200 ML LLEVE 7 P', '04850000', '0.9700000')], pie);
  const L3 = cab.concat([fila('2.0000000', 'LEJIA 200 ML LLEVE 7 P', '0.4850000', '0.9700000')]);
  const r = C.readTexts([L1, L2, L3].map(x => x.join('\n')), 'Foto', 13);
  assert.equal(r.items.length, 5);
  assert.deepEqual(r.items.map(i => i.total).sort((a, b) => a - b), [0.97, 1.19, 1.33, 2, 2.28]);
  assert.equal(r.items.find(i => i.total === 1.33).price, 0.665, 'el precio mal leído (0.6865) pierde frente al que cuadra');
  assert.equal(r.subtotal, 7.77); assert.equal(r.total, 8.78); assert.ok(C.cuadra(r));
});

test('lector: un proveedor en mayúsculas con una letra suelta mal leída se normaliza', () => {
  assert.equal(C.readText('Nombre o razón social:   COMERCIAL EJEMPLO, S.A. DE C.v.\nARROZ 2 1.50 3.00\nTOTAL 3.00', 'Foto').supplier, 'COMERCIAL EJEMPLO, S.A. DE C.V.');
});

// DTE en JSON de un consumidor final con descuento en la línea. Datos ficticios.
const DTE_JSON_DESC = { identificacion: { tipoDte: '01', numeroControl: 'DTE-01-S001P001-000000000000007', fecEmi: '2026-11-28' }, emisor: { nombre: 'CALZADO EJEMPLO, S.A. DE C.V.' },
  cuerpoDocumento: [{ numItem: 1, descripcion: 'ZAPATO MODELO 1', cantidad: 1, precioUni: 44.95, montoDescu: 11.24, ventaNoSuj: 0, ventaExenta: 0, ventaGravada: 33.71 },
                    { numItem: 2, descripcion: 'CORDONES', cantidad: 3, precioUni: 1.5, montoDescu: 0, ventaNoSuj: 0, ventaExenta: 0, ventaGravada: 4.5 }],
  resumen: { totalGravada: 38.21, totalPagar: 38.21, tributos: [] } };

test('DTE JSON: con descuento en la línea el precio es lo pagado, la cuenta cuadra y el costo real no se infla', () => {
  const r = C.readDTE(DTE_JSON_DESC);
  assert.deepEqual([r.items[0].qty, r.items[0].price, r.items[0].total, r.items[0].lista, r.items[0].desc], [1, 33.71, 33.71, 44.95, 11.24]);
  assert.deepEqual([r.items[1].qty, r.items[1].price, r.items[1].total], [3, 1.5, 4.5], 'sin descuento se conserva el precio del documento');
  const inv = Object.assign({ id: 'd', status: 'pendiente', alerts: [], emergency: true }, r);
  const a = C.audit(inv, [], { ivaPct: 13 });
  assert.deepEqual(a.alerts, []); assert.equal(a.risk, 0);
  assert.ok(a.checks.some(k => k.ok && /precio de lista \$44\.95 con descuento de \$11\.24/.test(k.t)));
  assert.ok(Math.abs(C.realUnitCost(inv, inv.items[0], { contribuyenteIVA: true, ivaPct: 13 }) - 33.71) < 1e-9);
  // un descuento repartido en varias unidades: 3 × 10 con $6 de descuento = $24 pagados → $8 por unidad
  const d3 = C.readDTE({ identificacion: DTE_JSON_DESC.identificacion, emisor: DTE_JSON_DESC.emisor, resumen: { totalGravada: 24, totalPagar: 24 }, cuerpoDocumento: [{ descripcion: 'ALGO', cantidad: 3, precioUni: 10, montoDescu: 6, ventaGravada: 24 }] });
  assert.equal(d3.items[0].price, 8); assert.deepEqual(C.audit(Object.assign({ id: 'e', alerts: [], emergency: true }, d3), [], {}).alerts, []);
});

test('lector DTE con ruido (IVA 13 % leído como 3 %, números en el encabezado, tipo ilegible): no inventa productos, ni tipo, ni dinero en riesgo', () => {
  const ruido = DTE_ENCABEZADO.map(l => l.replace('COMPROBANTE CREDITO FISCAL', 'COMPROBANTE CRED7O FISC4L').replace('DTE-03-', 'DTE-O3-').replace('Modelo de facturación previa', '9895 1 Modelo de facturación previa'))
    .concat(DTE_CUERPO.map(l => l.replace('Valor Agregado 13%', 'Valor Agregado 3%'))).join('\n');
  const r = C.readText(ruido, 'Foto', 13);
  assert.equal(r.type, 'CCF'); assert.equal(r.number, 'DTE-03-S001P001-000000000000042', 'una O en el código se corrige a 0');
  assert.equal(r.items.length, 5, 'ninguna línea del encabezado se confunde con un producto');
  assert.ok(!r.items.some(i => /Modelo|facturaci/i.test(i.name)));
  assert.equal(r.ivaPct, null, 'un 3 % que no cuadra con el subtotal y el IVA del documento se descarta');
  const a = C.audit(Object.assign({ id: 'r', status: 'pendiente', alerts: [] }, r), [], { ivaPct: 13 });
  assert.deepEqual(a.alerts, []); assert.equal(a.risk, 0);
});

test('lector: el código del número de control decide el tipo, y "facturación" no cuenta como "factura"', () => {
  assert.equal(C.readText('Modelo de facturación previa\nDTE-01-S001P001-000000000000009\nARROZ 2 1.50 3.00\nTOTAL 3.00', 'Foto').type, 'CF');
  assert.equal(C.readText('Modelo de facturación previa\nDTE-03-S001P001-000000000000009\nARROZ 2 1.50 3.00\nSub-total 3.00\nIVA 0.39\nTOTAL 3.39', 'Foto').type, 'CCF');
});

test('lector: sin línea de IVA ni palabras del tipo, si el total supera al subtotal por el IVA, es crédito fiscal; una propina no lo es', () => {
  const sinTipo = DTE_CUERPO.filter(l => !/Impuesto|NRC/.test(l) || /Nombre/.test(l)).filter(l => !/^Impuesto/.test(l)).map(l => l.replace(/NRC: \d+/, '')).join('\n');
  const r = C.readText(sinTipo, 'Foto', 13);
  assert.equal(r.type, 'CCF'); assert.equal(r.tax, 1.01); assert.equal(r.emergency, false);
  const propina = ['RESTAURANTE LA MESA', 'Fecha: 2026-12-03', 'PUPUSAS 4 1.00 4.00', 'REFRESCO 2 3.00 6.00', 'Subtotal 10.00', 'Propina 1.00', 'TOTAL 11.00'].join('\n');
  assert.equal(C.readText(propina, 'Foto', 13).type, 'CF');
});

test('lector DTE: la columna Unidad deformada ("Umdad") no se pega al nombre y un dígito mal leído del precio se corrige con el importe exacto', () => {
  const t = ['Nombre o razón social:   PROVEEDOR UNO, S.A. DE C.V.', 'Cant Unidad Descripción Precio Desc. Otros No sujetas Exentas Gravadas',
    '2.0000000 Umdad LEJIA MAXISOL 0.6550000 0.0000000 0.0000000 0.0000000 0.0000000 1.3300000', 'Sub-total: 1.33', 'Total a pagar (USD): 1.33'].join('\n');
  const r = C.readText(t, 'Foto', 13);
  assert.equal(r.items[0].name, 'LEJIA MAXISOL'); assert.equal(r.items[0].price, 0.665); assert.equal(r.items[0].total, 1.33);
});

test('lector DTE: una lectura con las columnas desordenadas no agrega productos inventados a las lecturas buenas', () => {
  const cab = DTE_CUERPO.slice(0, 7), pie = ['Sub-total: 7.77', 'Total a pagar (USD): 8.78'];
  const fila = (q, d, p, t) => `${q} Unidad ${d}   ${p} 0.0000000 0.0000000 0.0000000 0.0000000 ${t}`;
  const buena = cab.concat([fila('1.0000000', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), fila('2.0000000', 'SERVILLETAS CUADRADA', '0.6650000', '1.3300000'), fila('1.0000000', 'DETERGENTE EN POLVO 90', '2.2800000', '2.2800000'),
    fila('1.0000000', 'SACHE AZUCAR MORENA 150 SOBRES', '1.1900000', '1.1900000'), fila('2.0000000', 'LEJIA 200 ML', '0.4850000', '0.9700000')], pie).join('\n');
  const desordenada = cab.concat(['1 Unidad DETERGENTE EN POLVO 90   1', '1 Unidad SACHE AZUCAR MORENA 150 SOBRES   1.19', 'DESINFECTANTE LIMA LIMON 2.00 2.00', 'SERVILLETAS CUADRADA 2 0.665 1.33'], pie).join('\n');
  const r = C.readTexts([desordenada, buena], 'Foto', 13);
  assert.equal(r.items.length, 5); assert.equal(r.subtotal, 7.77); assert.ok(C.cuadra(r));
  assert.deepEqual(C.audit(Object.assign({ id: 'q', status: 'pendiente', alerts: [] }, r), [], { ivaPct: 13 }).alerts, []);
});

test('lector DTE: el número de control se repara cuando el OCR le mete un espacio o lee la S como 5', () => {
  const num = t => C.readText(t + '\nARROZ 2 1.50 3.00\nTOTAL 3.00', 'Foto').number;
  assert.equal(num('DTE-03-5097P012-00000000001 2069   Transmisión normal'), 'DTE-03-S097P012-000000000012069');
  assert.equal(num('DTE-03-S097P012-000000000012069 2024'), 'DTE-03-S097P012-000000000012069', 'un número que sigue después no se pega');
  assert.equal(num('DTE-01-S046P001-000000000007274'), 'DTE-01-S046P001-000000000007274');
});

test('lector DTE: los totales se toman de cualquier lectura, aunque sus filas hayan salido desordenadas, y las etiquetas mal leídas ("Sub-tota", "Impuedo") se entienden', () => {
  const cab = DTE_CUERPO.slice(0, 7);
  const fila = (q, d, p, t) => `${q} Unidad ${d}   ${p} 0.0000000 0.0000000 0.0000000 0.0000000 ${t}`;
  const filas = [fila('1.0000000', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), fila('2.0000000', 'SERVILLETAS CUADRADA', '0.6650000', '1.3300000'), fila('1.0000000', 'DETERGENTE EN POLVO 90', '2.2800000', '2.2800000'),
    fila('1.0000000', 'SACHE AZUCAR MORENA 150 SOBRES', '1.1900000', '1.1900000'), fila('2.0000000', 'LEJIA 200 ML', '0.4850000', '0.9700000')];
  const L1 = cab.concat(filas, ['Sub-total: 77', 'Monto total de la operación: 878', 'Total a pagar (USD): 8.78']).join('\n');   // subtotal con el punto perdido
  const L2 = cab.concat(['2 Unidad SERVILLETAS CUADRADA 1.33', 'Unidad LEJIA 200 ML 0.97'], ['Suma total de oparacones: 7.77', 'Impuedo alVabr Agregado 13: 1.01', 'Sub-tota: 7.77', 'Total a pagar (USD): 8.78']).join('\n');
  const r = C.readTexts([L1, L2], 'Foto', 13);
  assert.equal(r.items.length, 5); assert.equal(r.subtotal, 7.77); assert.equal(r.tax, 1.01); assert.equal(r.total, 8.78); assert.ok(C.cuadra(r));
  assert.deepEqual(C.audit(Object.assign({ id: 'u', status: 'pendiente', alerts: [] }, r), [], { ivaPct: 13 }).alerts, []);
});

test('lector DTE: tres lecturas con errores distintos (importe 0.27, subtotal 777, "Urmndad", "N Unidad", una fila perdida) se votan hasta dar las cinco líneas correctas', () => {
  const cab = DTE_CUERPO.slice(0, 7), ceros = '0.0000000 0.0000000 0.0000000 0.0000000';
  const f = (q, mid, d, p, t) => `${q} ${mid} ${d}   ${p} ${ceros} ${t}`;
  const L1 = cab.concat([f('1.0000000', 'Unidad', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), f('2.0000000', 'Undad', 'SERVILLETAS CUADRADA', '0.8650000', '1.3300000'), f('1.0000000', 'Undad', 'DETERGENTE EN POLVO 90', '2.2800000', '2.2800000'),
    f('1.0000000', 'Urmndad', 'SACHE AZUCAR MORENA 150 SOBRES', '1.1900000', '1.1900000'), f('-2.0000000', 'N Unidad', 'LEJIA 200 ML LLEVE 7 P', '_0.4850000', '0.2700000'), 'Sub-totar: 777', 'IVA percibido: 0.00', 'Monto total de la operación: 878', 'Total a pagar (USD): 8.78',
    'Impuedo al Vabr Agregado 17: 1.01']).join('\n');
  const L2 = cab.concat([f('1.0000000', 'Unidad', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), f('2.0000000', 'Undad', 'SERVILLETAS CUADRADA', '0.8650000', '1.3300000'), f('1.0000000', 'Undad', 'DETERGENTE EN POLVO 90', '2.2800000', '2.2800000'),
    f('1.0000000', 'Urmndad', 'SACHE AZUCAR MORENA 150 SOBRES', '1.1900000', '1.1900000'), 'Sub-total: 7.77', 'Monto total de la operación: 8.78', 'Total a pagar (USD): 8.78', 'Impuesto al Vabr Agregado 13: 1.01']).join('\n');
  const L3 = cab.concat([f('1.0000000', '|', 'DESINFECTANTE LIMA LIMON', '2.0000000', '2.0000000'), f('2.0000000', '|', 'SERVILLETAS CUADRADA', '0.6650000', '1.3300000'), f('1.0000000', '|', 'DETERGENTE EN POLVO 90', '2.2800000', '22800000'),
    f('1.0000000', '|', 'SACHE AZUCAR MORENA 150 SOBRES', '1.1900000', '1.1900000'), f('2.0000000', '|', 'LEJIA 200 ML LLEVE 7 P', '0.4850000', '0.9700000'), 'Sub-total: 7.77', 'Total a pagar (USD): 8.77', 'Impuesto 1']).join('\n');
  const r = C.readTexts([L1, L2, L3], 'Foto', 13);
  assert.equal(r.items.length, 5, 'ninguna línea repetida ni inventada');
  assert.deepEqual(r.items.map(i => [i.qty, i.price, i.total]), [[1, 2, 2], [2, 0.665, 1.33], [1, 2.28, 2.28], [1, 1.19, 1.19], [2, 0.485, 0.97]]);
  assert.ok(r.items.every(i => !/Urmndad|Unidad|Undad/i.test(i.name)), 'la columna Unidad no se pega al nombre');
  assert.equal(r.subtotal, 7.77); assert.equal(r.tax, 1.01); assert.equal(r.total, 8.78); assert.ok(C.cuadra(r));
  assert.deepEqual(C.audit(Object.assign({ id: 'v', status: 'pendiente', alerts: [] }, r), [], { ivaPct: 13 }).alerts, []);
});

test('emergencias: lista lo comprado de urgencia, compara con el precio normal y no altera los promedios', () => {
  const mk = (id, date, sup, price, emergency) => ({ id, type: 'CCF', supplier: sup, number: id, date, status: 'ok', alerts: [], emergency, subtotal: price * 2, tax: 0, total: price * 2, items: [{ name: 'Harina', qty: 2, unit: 'kg', price, total: price * 2 }] });
  const cs = [mk('a', '2026-11-01', 'Molino A', 1, false), mk('b', '2026-11-10', 'Molino A', 1.2, false), mk('c', '2026-11-20', 'Molino A', 2, true), mk('d', '2026-11-22', 'Tienda Z', 3, true), Object.assign(mk('e', '2026-11-23', 'Molino A', 9, true), { status: 'rechazada' })];
  const e = C.emergencias(cs, {});
  assert.equal(e.length, 2, 'la rechazada no cuenta');
  assert.equal(e[0].supplier, 'Tienda Z'); assert.equal(e[0].deOtros, true);
  assert.equal(e[1].supplier, 'Molino A'); assert.equal(Math.round(e[1].ref * 100) / 100, 1.1); assert.ok(e[1].pct > 80 && e[1].pct < 83);
  const t = C.priceTable(cs, {}); assert.equal(Object.values(t)[0].bySup[C.sup('Molino A')].points.length, 2, 'los promedios siguen sin emergencias');
});

test('emergenciasPorProducto: una fila por producto y proveedor con el recorrido de precios y el cambio', () => {
  const mk = (id, date, price) => ({ id, type: 'CCF', supplier: 'Mayorista El Centro', number: id, date, status: 'ok', alerts: [], emergency: true, subtotal: price, tax: 0, total: price, items: [{ name: 'Lejía', qty: 1, unit: 'l', price, total: price }] });
  const g = C.emergenciasPorProducto(C.emergencias([mk('c', '2026-11-30', 2.65), mk('a', '2026-10-30', 2), mk('b', '2026-11-16', 2.5)], {}));
  assert.equal(g.length, 1); assert.equal(g[0].n, 3);
  assert.deepEqual(g[0].compras.map(x => x.unitCost), [2, 2.5, 2.65]);
  assert.ok(Math.abs(g[0].cambio - 32.5) < 0.01);
  assert.ok(Math.abs(g[0].cambioAnt - 6) < 0.01); assert.equal(g[0].ant.unitCost, 2.5); assert.equal(g[0].pri.unitCost, 2);
});

test('optimize: se compra en enteros de la unidad que se muestra (necesidad hacia arriba, máximos hacia abajo)', () => {
  const prod = { name: 'Harina', base: 'kg', f: 22.68, entero: true, demand: 2.29 * 22.68, usual: 'A', offers: [{ supplier: 'A', price: 1, cap: 1.5 * 22.68 }, { supplier: 'B', price: 1.2, cap: '' }] };
  const r = C.optimize([prod], {}, {});
  const q = r.best.lines[0].buy;
  assert.equal(q.length, 2);
  assert.ok(q.every(x => Math.abs(x.qty / 22.68 - Math.round(x.qty / 22.68)) < 1e-6), 'cada línea en paquetes enteros');
  assert.equal(Math.round(q.reduce((a, x) => a + x.qty, 0) / 22.68), 3, 'la necesidad 2.29 sube a 3 paquetes');
  assert.equal(Math.round(q.find(x => x.supplier === 'A').qty / 22.68), 1, 'el máximo 1.5 baja a 1 paquete');
  const peso = C.optimize([Object.assign({}, prod, { entero: false })], {}, {});
  assert.ok(Math.abs(peso.best.lines[0].buy.reduce((a, x) => a + x.qty, 0) - 2.29 * 22.68) < 1e-6, 'por peso o volumen no se redondea');
});

test('compraArriba: entero siguiente y, si se necesita menos de una unidad, la media siguiente', () => {
  assert.equal(C.compraArriba(6.67), 7); assert.equal(C.compraArriba(2), 2); assert.equal(C.compraArriba(10.4), 11);
  assert.equal(C.compraArriba(0.3), 0.5); assert.equal(C.compraArriba(0.5), 0.5); assert.equal(C.compraArriba(0.51), 1); assert.equal(C.compraArriba(1.0000001), 1);
  const r = C.optimize([{ name: 'Crema', base: 'l', f: 1, entero: true, demand: 6.67, usual: 'A', offers: [{ supplier: 'A', price: 3, cap: '' }] }], {}, {});
  assert.equal(r.best.lines[0].buy[0].qty, 7);
  const poco = C.optimize([{ name: 'Sal', base: 'kg', f: 1, entero: true, demand: 0.3, usual: 'A', offers: [{ supplier: 'A', price: 2, cap: '' }] }], {}, {});
  assert.equal(poco.best.lines[0].buy[0].qty, 0.5);
});
