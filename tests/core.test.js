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
  const super_ = { id: 's', type: 'CF', number: 'T-1', date: '2026-11-03', supplier: 'Súper Selectos', emergency: true, items: [{ name: 'Queso Mozzarella', unit: 'kg', qty: 2, price: 8.475, total: 16.95 }], subtotal: 16.95, tax: 0, total: 16.95 };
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
