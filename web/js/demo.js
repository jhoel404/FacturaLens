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
    doc('CCF', 'DC-0330', '2026-11-26', 'Distribuidora Cuscatlán', [L('Queso Mozzarella (kg)', 'kg', 8, 7.80), L('Aceite vegetal (gal)', 'gal', 6, 9.20)])
  ];
  // Necesidades, máximos y envíos de ejemplo para la pantalla de compras óptimas (en unidad base: kg, litros).
  window.DEMO_PLAN = {
    demand: { 'queso mozzarella|kg': 45 },
    cap: { 'queso mozzarella|kg||lacteos san jose': 35, 'queso mozzarella|kg||distribuidora cuscatlan': 40 },
    quotes: {},
    ship: { 'lacteos san jose': 6, 'distribuidora cuscatlan': 8, 'molinos del pacifico': 12 }
  };
})();
