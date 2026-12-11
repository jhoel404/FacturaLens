/*
 * FacturaLens: lógica de revisión de compras.
 * Un solo archivo que usan tanto la página web como la función Lambda,
 * así el cálculo que ves en pantalla es el mismo que se guarda en AWS.
 * Todo el dinero se maneja en centavos enteros para evitar errores de redondeo.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const IVA = 0.13;      // Ley del IVA, art. 54
  const TOL = 2;         // tolerancia de redondeo: $0.02 (criterio propio)
  const TIPOS = { CCF: 'Crédito fiscal', CF: 'Consumidor final', SE: 'Sin comprobante o sujeto excluido' };
  const AJUSTES = { contribuyenteIVA: true, alzaPct: 8 };

  const c = n => Math.round((Number(n) + Number.EPSILON) * 100);
  const money = v => (v < 0 ? '-' : '') + '$' + (Math.abs(v) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const sup = s => norm(s).replace(/\b(s a de c v|s a|s de r l)\b/g, '').trim();

  // ---------- Unidades ----------
  // f = cuántas unidades base trae una unidad (1 lb = 0.4536 kg). Familias: kg, l, u.
  const U = {
    kg: [1, 'kg'], g: [0.001, 'kg'], lb: [0.45359237, 'kg'], oz: [0.028349523125, 'kg'], qq: [45.359237, 'kg'],
    l: [1, 'l'], ml: [0.001, 'l'], gal: [3.785411784, 'l'],
    u: [1, 'u'], docena: [12, 'u']
  };
  const SIN = {
    kilo: 'kg', kilos: 'kg', kilogramo: 'kg', kilogramos: 'kg', kg: 'kg', kgs: 'kg',
    gramo: 'g', gramos: 'g', g: 'g', gr: 'g',
    libra: 'lb', libras: 'lb', lb: 'lb', lbs: 'lb', onza: 'oz', onzas: 'oz', oz: 'oz',
    quintal: 'qq', quintales: 'qq', qq: 'qq',
    litro: 'l', litros: 'l', l: 'l', lt: 'l', lts: 'l', ml: 'ml', galon: 'gal', galones: 'gal', gal: 'gal',
    u: 'u', un: 'u', und: 'u', unidad: 'u', unidades: 'u', pieza: 'u', piezas: 'u', docena: 'docena', docenas: 'docena'
  };
  const unitName = s => SIN[norm(s)] || null;
  /** Interpreta "kg", "lb", "50 lb" o "saco 50 lb". Devuelve {f, base, label}. */
  function parseUnit(txt) {
    const t = norm(txt);
    if (!t) return { f: 1, base: 'u', label: 'u' };
    const pack = t.match(/(\d+(?:\.\d+)?)\s*([a-z]+)/);
    if (pack && unitName(pack[2])) { const [f, base] = U[unitName(pack[2])]; return { f: Number(pack[1]) * f, base, label: Number(pack[1]) + ' ' + unitName(pack[2]) }; }
    const w = t.split(' ').map(unitName).find(Boolean);
    if (w) { const [f, base] = U[w]; return { f, base, label: w }; }
    return { f: 1, base: 'u', label: 'u' };
  }
  /** Clave para reconocer el mismo producto aunque se escriba distinto. */
  function productKey(name, unitTxt) {
    const u = parseUnit(unitTxt);
    const words = norm(String(name).replace(/\([^)]*\)/g, ' ')).split(' ').filter(w => w && !unitName(w) && !/^\d+$/.test(w));
    return words.join(' ') + '|' + u.base;
  }

  // ---------- Costo real ----------
  /** Precio por unidad base que de verdad paga el negocio, según el documento y si declara IVA. */
  function realUnitCost(inv, it, ajustes) {
    const a = Object.assign({}, AJUSTES, ajustes);
    let p = Number(it.price);
    if (inv.type === 'CCF' && !a.contribuyenteIVA) p = p * (1 + IVA);  // el IVA no se puede descontar
    return p / parseUnit(it.unit).f;
    // CF y SE: el precio ya es lo que se pagó. CCF con IVA acreditable: precio sin IVA.
  }

  // ---------- Validación ----------
  function validate(inv) {
    if (!inv || typeof inv !== 'object') return 'Falta la compra.';
    if (!TIPOS[inv.type]) return 'El tipo de compra no es válido.';
    if (!String(inv.supplier || '').trim()) return 'Escribe el nombre del proveedor o lugar de compra.';
    if (String(inv.supplier).length > 80 || String(inv.number || '').length > 80) return 'Hay textos demasiado largos.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(inv.date || '')) || isNaN(Date.parse(inv.date))) return 'La fecha debe tener formato año-mes-día.';
    if (!Array.isArray(inv.items) || !inv.items.length) return 'Agrega al menos un producto.';
    if (inv.items.length > 40) return 'Máximo 40 productos por compra.';
    for (const it of inv.items) {
      if (!String(it.name || '').trim() || String(it.name).length > 80) return 'Cada producto necesita un nombre corto.';
      const q = Number(it.qty), p = Number(it.price), t = Number(it.total);
      if (![q, p, t].every(Number.isFinite) || q <= 0 || p < 0 || t < 0 || q > 1e6 || p > 1e6 || t > 1e8) return `Revisa las cantidades y precios de "${it.name}".`;
    }
    for (const k of ['subtotal', 'tax', 'total']) if (!Number.isFinite(Number(inv[k])) || Number(inv[k]) < 0 || Number(inv[k]) > 1e8) return 'Revisa los totales.';
    return null;
  }

  // ---------- Historial ----------
  /** Una compra entra al promedio solo si es normal: no rechazada, no de emergencia y sin alerta de alza o duplicado. */
  const countsForHistory = p => p.status !== 'rechazada' && !p.emergency && !(p.alerts || []).some(a => /^(Alza|Duplicad|Posible duplicado)/.test(a));

  // ---------- Revisión ----------
  function audit(inv, prev, ajustes) {
    const a = Object.assign({}, AJUSTES, ajustes);
    const alerts = [], checks = [], lines = [];
    let risk = 0, sum = 0;
    const ok = t => checks.push({ ok: true, t });
    const bad = (k, t) => { alerts.push(k); checks.push({ ok: false, t }); };

    for (const it of inv.items) {
      const exp = c(it.qty * it.price), got = c(it.total); sum += got;
      if (Math.abs(exp - got) > TOL) {
        bad('Error en línea', `${it.name}: ${it.qty} × $${Number(it.price).toFixed(2)} = ${money(exp)}, pero dice ${money(got)}.`);
        if (got > exp) risk += got - exp;
      }
    }
    const sub = c(inv.subtotal), tax = c(inv.tax), tot = c(inv.total);
    if (inv.type === 'CCF') {
      if (Math.abs(sum - sub) > TOL) bad('Subtotal no cuadra', `Las líneas suman ${money(sum)} y el subtotal dice ${money(sub)}.`);
      const exp = Math.round(sub * IVA);
      if (Math.abs(tax - exp) > TOL) { bad('IVA mal calculado', `IVA esperado ${money(exp)} (13 % de ${money(sub)}), facturado ${money(tax)}.`); if (tax > exp) risk += tax - exp; }
      else ok(`IVA de 13 % correcto: ${money(exp)}.`);
      if (Math.abs(sub + tax - tot) > TOL) bad('Total no cuadra', `Subtotal + IVA = ${money(sub + tax)}, pero el total dice ${money(tot)}.`);
      else ok('Subtotal + IVA coincide con el total.');
    } else {
      if (Math.abs(sum - tot) > TOL) bad('Total no cuadra', `Las líneas suman ${money(sum)} y el total dice ${money(tot)}.`);
      else ok('El total coincide con la suma de las líneas.');
      if (inv.type === 'CF') { const base = Math.round(tot / (1 + IVA)); ok(`Este documento ya incluye IVA: base ${money(base)} e IVA ${money(tot - base)}. No se puede descontar.`); }
      else ok('Sin comprobante de IVA: se toma como costo lo que pagaste.');
    }

    const others = (prev || []).filter(p => p.id !== inv.id);
    const same = others.find(p => sup(p.supplier) === sup(inv.supplier) && inv.number && norm(p.number) === norm(inv.number));
    const like = others.find(p => sup(p.supplier) === sup(inv.supplier) && p.date === inv.date && c(p.total) === tot);
    if (same) { bad('Duplicada', `Ya registraste el documento ${same.number} de este proveedor.`); risk = tot; }
    else if (like) { bad('Posible duplicado', `Misma fecha y mismo total que ${like.number || 'otra compra'}. Revísala antes de pagar.`); risk = tot; }
    else ok('No hay otra compra igual registrada.');

    for (const it of inv.items) {
      const key = productKey(it.name, it.unit), pu = parseUnit(it.unit);
      const unit = realUnitCost(inv, it, a);
      lines.push({ key, name: it.name, unitCost: unit, base: pu.base });
      if (same || like) continue;
      if (inv.emergency) continue;
      const hist = others.filter(p => countsForHistory(p) && p.date <= inv.date && sup(p.supplier) === sup(inv.supplier))
        .flatMap(p => p.items.filter(x => productKey(x.name, x.unit) === key).map(x => realUnitCost(p, x, a)));
      if (!hist.length) { if (!inv.emergency) ok(`${it.name}: primera compra a este proveedor, aún no hay con qué comparar.`); continue; }
      const avg = hist.reduce((s, x) => s + x, 0) / hist.length, pct = (unit / avg - 1) * 100;
      if (pct > a.alzaPct) {
        const extra = c((unit - avg) * it.qty * pu.f);
        risk += extra;
        bad('Alza de precio', `${it.name}: +${pct.toFixed(1)} % sobre el promedio anterior ($${avg.toFixed(2)} → $${unit.toFixed(2)} por ${pu.base}). Sobrecosto ${money(extra)}.`);
      }
    }
    if (inv.emergency) ok('Compra de emergencia: no se compara con el precio habitual ni lo modifica.');
    return { alerts: [...new Set(alerts)], checks, risk, lines };
  }

  // ---------- Precios por producto y proveedor (para la pantalla de precios) ----------
  function priceTable(compras, ajustes) {
    const out = {};
    for (const p of compras.filter(countsForHistory).sort((x, y) => x.date.localeCompare(y.date))) {
      for (const it of p.items) {
        const key = productKey(it.name, it.unit), base = parseUnit(it.unit).base;
        const o = out[key] = out[key] || { name: it.name.replace(/\s*\([^)]*\)/g, '').trim(), base, bySup: {} };
        const s = o.bySup[sup(p.supplier)] = o.bySup[sup(p.supplier)] || { supplier: p.supplier, points: [] };
        s.points.push({ date: p.date, unitCost: realUnitCost(p, it, ajustes), type: p.type, number: p.number, unit: it.unit });
      }
    }
    return out;
  }

  // ---------- Compras óptimas ----------
  /**
   * Decide a quién comprarle y cuánto, con el costo total más bajo posible.
   * products: [{name, base, demand, usual, offers:[{supplier, price, cap}]}]  (precio por unidad base; cap vacío = sin límite)
   * shipping: {proveedor: costo de envío por pedido}
   * Se prueba cada combinación de proveedores (hasta 14) y dentro de cada una se compra primero lo más barato:
   * así el resultado es exacto, no una aproximación.
   */
  function optimize(products, shipping) {
    shipping = shipping || {};
    const list = products.filter(p => Number(p.demand) > 0).map(p => ({
      name: p.name, base: p.base, demand: Number(p.demand), usual: p.usual,
      offers: p.offers.filter(o => Number.isFinite(Number(o.price)) && Number(o.price) >= 0)
        .map(o => ({ supplier: o.supplier, price: Number(o.price), cap: o.cap === '' || o.cap == null ? Number(p.demand) : Math.max(0, Number(o.cap)) }))
    }));
    if (!list.length) return { empty: true };
    const sups = [...new Set(list.flatMap(p => p.offers.map(o => o.supplier)))];
    if (sups.length > 14) throw new Error('Hay demasiados proveedores para comparar (máximo 14).');
    const short = list.map(p => ({ name: p.name, base: p.base, faltan: p.demand - p.offers.reduce((a, o) => a + Math.min(o.cap, p.demand), 0) })).filter(x => x.faltan > 1e-9);
    if (short.length) return { feasible: false, short };
    const ship = s => c(shipping[s] || 0);
    let best = null;
    for (let m = 1; m < (1 << sups.length); m++) {
      const set = new Set(sups.filter((_, i) => m & (1 << i)));
      const used = new Set(), lines = [];
      let cost = 0, good = true;
      for (const p of list) {
        let rem = p.demand; const line = { name: p.name, base: p.base, buy: [], cost: 0 };
        for (const o of p.offers.filter(o => set.has(o.supplier)).sort((a, b) => a.price - b.price || a.supplier.localeCompare(b.supplier))) {
          const q = Math.min(rem, o.cap);
          if (q > 1e-9) { const k = c(q * o.price); line.buy.push({ supplier: o.supplier, qty: q, price: o.price, cost: k }); line.cost += k; used.add(o.supplier); rem -= q; }
        }
        if (rem > 1e-9) { good = false; break; }
        cost += line.cost; lines.push(line);
      }
      if (!good) continue;
      const envio = [...used].reduce((a, x) => a + ship(x), 0);
      const plan = { cost: cost + envio, goods: cost, ship: envio, lines, n: used.size, suppliers: [...used] };
      if (!best || plan.cost < best.cost || (plan.cost === best.cost && plan.n < best.n)) best = plan;
    }
    // Comparación: comprar como siempre = primero donde compraste por última vez, hasta lo que ese proveedor pueda vender,
    // y el resto al más barato de los demás. Así la comparación también respeta los máximos.
    let base = 0; const bu = new Set();
    for (const p of list) {
      let rem = p.demand;
      const orden = p.offers.slice().sort((a, b) => (a.supplier === p.usual ? -1 : 0) - (b.supplier === p.usual ? -1 : 0) || a.price - b.price);
      for (const o of orden) {
        const q = Math.min(rem, o.cap);
        if (q > 1e-9) { base += c(q * o.price); bu.add(o.supplier); rem -= q; }
      }
    }
    const baseShip = [...bu].reduce((a, x) => a + ship(x), 0);
    return { feasible: true, best, baseline: { goods: base, ship: baseShip, cost: base + baseShip }, ahorro: base + baseShip - best.cost };
  }

  // ---------- Cantidad sugerida: lo comprado en los últimos 30 días ----------
  function suggestDemand(compras) {
    const act = compras.filter(p => p.status !== 'rechazada');
    if (!act.length) return {};
    const last = act.map(p => p.date).sort().pop(), lim = new Date(Date.parse(last) - 30 * 864e5).toISOString().slice(0, 10);
    const out = {};
    for (const p of act.filter(x => x.date > lim)) for (const it of p.items) {
      const k = productKey(it.name, it.unit), u = parseUnit(it.unit);
      out[k] = (out[k] || 0) + Number(it.qty) * u.f;
    }
    for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 100) / 100;
    return out;
  }

  // ---------- Lectura del DTE (JSON del Ministerio de Hacienda) ----------
  function readDTE(j) {
    const id = j && j.identificacion, em = j && j.emisor, body = j && j.cuerpoDocumento, r = j && j.resumen;
    if (!id || !em || !Array.isArray(body) || !r) throw new Error('El archivo no tiene la estructura de un DTE.');
    if (!['01', '03'].includes(id.tipoDte)) throw new Error('Por ahora solo se leen facturas (01) y créditos fiscales (03).');
    const ccf = id.tipoDte === '03';
    return {
      type: ccf ? 'CCF' : 'CF', number: String(id.numeroControl || ''), date: id.fecEmi, supplier: em.nombre, source: 'JSON DTE',
      items: body.map(l => ({ name: l.descripcion, unit: (String(l.descripcion).match(/\(([^)]*)\)/) || [])[1] || '', qty: l.cantidad, price: l.precioUni, total: l.ventaGravada })),
      subtotal: ccf ? r.totalGravada : r.totalPagar,
      tax: ccf ? ((r.tributos || []).find(t => t.codigo === '20') || {}).valor || 0 : 0,
      total: r.totalPagar
    };
  }

  return { IVA, TOL, TIPOS, AJUSTES, c, money, norm, sup, parseUnit, productKey, realUnitCost, validate, countsForHistory, audit, priceTable, readDTE, optimize, suggestDemand };
});
