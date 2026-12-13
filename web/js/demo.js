/* Compras ficticias de una pizzería de ejemplo. No son datos reales de nadie. */
(function () {
  const L = (name, unit, qty, price) => ({ name, unit, qty, price, total: Math.round(qty * price * 100) / 100 });
  function doc(type, number, date, supplier, items, extra) {
    const sub = Math.round(items.reduce((s, i) => s + i.total * 100, 0)) / 100;
    const tax = type === 'CCF' ? Math.round(sub * 13) / 100 : 0;
    return Object.assign({ type, number, date, supplier, items, subtotal: sub, tax, total: Math.round((sub + tax) * 100) / 100, source: 'Datos de prueba' }, extra || {});
  }
  window.DEMO = [
    doc('CCF', 'LSJ-0101', '2026-11-03', 'Lácteos San José', [L('Queso Mozzarella (kg)', 'kg', 10, 6.95), L('Crema fresca (lt)', 'lt', 5, 2.90)]),
    doc('CCF', 'MP-2201', '2026-11-05', 'Molinos del Pacífico', [L('Harina panadera (50 lb)', '50 lb', 4, 24.00)]),
    doc('CCF', 'LSJ-0118', '2026-11-17', 'Lácteos San José', [L('Queso Mozzarella (kg)', 'kg', 10, 7.00), L('Crema fresca (lt)', 'lt', 5, 2.95)]),
    doc('CCF', 'MP-2230', '2026-11-19', 'Molinos del Pacífico', [L('Harina panadera (50 lb)', '50 lb', 4, 24.30)]),
    doc('CF', 'T-88321', '2026-11-21', 'Supermercado de ejemplo', [L('Queso mozzarella', 'lb', 4, 3.95)], { emergency: true }),
    doc('SE', 'MM-001', '2026-11-22', 'Mercado municipal (sin comprobante)', [L('Tomate', 'lb', 20, 0.60)], { emergency: true }),
    doc('CCF', 'LSJ-0131', '2026-11-24', 'Lácteos San José', [L('Queso Mozzarella (kg)', 'kg', 10, 7.05), L('Crema fresca (lt)', 'lt', 5, 2.925)]),
    doc('CCF', 'DC-0330', '2026-11-26', 'Distribuidora Cuscatlán', [L('Queso Mozzarella (kg)', 'kg', 8, 7.80), L('Aceite vegetal (gal)', 'gal', 6, 9.20)]),
    // Dos proveedores ficticios de queso doble crema, con precios parecidos entre sí para ver la comparación entre proveedores.
    doc('CF', '1239', '2026-11-12', 'Lácteos El Roble del Meta', [L('BARRA DE QUESO DOBLE CREMA ENTERO', '5 lb', 6, 22.5), L('QUESO DOBLE CREMA TAJADO', 'lb', 30, 4.9), L('QUESO DOBLE CREMA TAJADO', '0.5 lb', 45, 2.55), L('QUESO DOBLE CREMA ENTERO', 'lb', 30, 4.7), L('QUESO DOBLE CREMA ENTERO', '0.5 lb', 45, 2.45)]),
    doc('CF', '1526', '2026-12-02', 'Lácteos El Roble del Meta', [L('BARRA DE QUESO DOBLE CREMA ENTERO', '5 lb', 6, 23.5), L('QUESO DOBLE CREMA TAJADO', 'lb', 30, 5.1), L('QUESO DOBLE CREMA TAJADO', '0.5 lb', 45, 2.65), L('QUESO DOBLE CREMA ENTERO', 'lb', 30, 4.9), L('QUESO DOBLE CREMA ENTERO', '0.5 lb', 45, 2.55)]),
    doc('CF', '5261', '2026-12-08', 'Quesera La Pradera', [L('BARRA DE QUESO DOBLE CREMA ENTERO', '5 lb', 6, 24.5), L('QUESO DOBLE CREMA TAJADO', 'lb', 30, 5.3), L('QUESO DOBLE CREMA TAJADO', '0.5 lb', 45, 2.75), L('QUESO DOBLE CREMA ENTERO', 'lb', 30, 5), L('QUESO DOBLE CREMA ENTERO', '0.5 lb', 45, 2.6)])
  ];
  // Más compras ficticias de queso doble crema: cuatro proveedores con tres compras cada uno (con las tres de arriba suman 12).
  // Cada proveedor tiene sus precios base y se mueven un poco de una compra a otra.
  const PRECIOS = { 'Lácteos El Roble del Meta': [22500, 4900, 2550, 4700, 2450], 'Quesera La Pradera': [24500, 5300, 2750, 5000, 2600], 'Distribuidora Santa Clara': [23000, 5050, 2600, 4800, 2500], 'Lácteos El Cerrito': [23500, 5150, 2650, 4900, 2550] };
  const queso = (number, date, supplier, f) => { const p = PRECIOS[supplier].map(v => Math.round(v * f / 10) / 100);
    return doc('CF', number, date, supplier, [L('BARRA DE QUESO DOBLE CREMA ENTERO', '5 lb', 6, p[0]), L('QUESO DOBLE CREMA TAJADO', 'lb', 30, p[1]), L('QUESO DOBLE CREMA TAJADO', '0.5 lb', 45, p[2]), L('QUESO DOBLE CREMA ENTERO', 'lb', 30, p[3]), L('QUESO DOBLE CREMA ENTERO', '0.5 lb', 45, p[4])]); };
  window.DEMO.push(
    queso('1288', '2026-11-22', 'Lácteos El Roble del Meta', 1.01),
    queso('5198', '2026-11-10', 'Quesera La Pradera', 0.98),
    queso('5230', '2026-11-24', 'Quesera La Pradera', 1.0),
    queso('3011', '2026-11-08', 'Distribuidora Santa Clara', 1.0),
    queso('3027', '2026-11-20', 'Distribuidora Santa Clara', 1.02),
    queso('3040', '2026-12-04', 'Distribuidora Santa Clara', 1.03),
    queso('0771', '2026-11-14', 'Lácteos El Cerrito', 1.0),
    queso('0783', '2026-11-27', 'Lácteos El Cerrito', 0.99),
    queso('0795', '2026-12-06', 'Lácteos El Cerrito', 1.03)
  );
  // Necesidades, máximos y envíos de ejemplo para la pantalla de compras óptimas (en unidad base: kg, litros).
  window.DEMO_PLAN = {
    demand: { 'mozarel ques|kg': 45 },
    cap: { 'mozarel ques|kg||lacteos san jose': 35, 'mozarel ques|kg||distribuidora cuscatlan': 40 },
    quotes: {},
    ship: { 'lacteos san jose': 6, 'distribuidora cuscatlan': 8, 'molinos del pacifico': 12 }
  };
})();
