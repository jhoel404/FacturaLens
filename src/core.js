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
  const AJUSTES = { contribuyenteIVA: true, alzaPct: 8, ivaPct: 13 };  // ivaPct: el IVA de tu país (El Salvador: 13 %)
  const pctDe = (a, inv) => { const x = inv && inv.ivaPct != null && inv.ivaPct !== '' ? Number(inv.ivaPct) : NaN; return Number.isFinite(x) && x >= 0 ? x : (Number.isFinite(Number(a && a.ivaPct)) && Number(a.ivaPct) >= 0 ? Number(a.ivaPct) : IVA * 100); };
  const fp = n => String(Math.round(n * 100) / 100);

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
    // norm() quita los puntos; se usa el texto original para que "0.5 lb" no se lea como "5 lb".
    const pack = String(txt).toLowerCase().replace(/(\d),(\d)/g, '$1.$2').normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/(\d+(?:\.\d+)?)\s*([a-z]+)/);
    if (pack && unitName(pack[2])) { const [f, base] = U[unitName(pack[2])]; return { f: Number(pack[1]) * f, base, label: Number(pack[1]) + ' ' + unitName(pack[2]) }; }
    const w = t.split(' ').map(unitName).find(Boolean);
    if (w) { const [f, base] = U[w]; return { f, base, label: w }; }
    return { f: 1, base: 'u', label: 'u' };
  }
  /**
   * Clave para reconocer el mismo producto aunque se escriba distinto: sin mayúsculas ni tildes, sin plural,
   * con letras dobles unificadas ("mozzarella" = "mozarela") y sin importar el orden de las palabras.
   */
  const PALABRAS_VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'para', 'con', 'y', 'en', 'un', 'una', 'media', 'medio', 'barra', 'paquete', 'bolsa']);
  const raiz = w => { let r = w.replace(/(.)\1+/g, '$1'); if (r.length > 3) r = r.replace(/s$/, ''); if (r.length > 3) r = r.replace(/[aeo]$/, ''); return r; };
  const nameKey = name => norm(String(name).replace(/\([^)]*\)/g, ' ')).split(' ').filter(w => w && !unitName(w) && !/^\d+$/.test(w) && !PALABRAS_VACIAS.has(w)).map(raiz).sort().join(' ');
  function productKey(name, unitTxt) { return nameKey(name) + '|' + parseUnit(unitTxt).base; }

  // ---------- Costo real ----------
  /** Precio por unidad base que de verdad paga el negocio, según el documento y si declara IVA. */
  function realUnitCost(inv, it, ajustes) {
    const a = Object.assign({}, AJUSTES, ajustes);
    let p = Number(it.price);
    if (inv.type === 'CCF' && !a.contribuyenteIVA) p = p * (1 + pctDe(a, inv) / 100);  // el IVA no se puede descontar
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
    if (inv.ivaPct != null && inv.ivaPct !== '' && !(Number(inv.ivaPct) >= 0 && Number(inv.ivaPct) <= 100)) return 'El porcentaje de IVA no es válido.';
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
    for (const it of inv.items) if (Number(it.desc) > 0 && Number(it.lista) > 0 && Number(it.qty) > 0) ok(`${it.name}: precio de lista ${money(c(it.lista))} con descuento de ${money(c(it.desc))}; se registró lo que pagaste (${money(c(it.total / it.qty))} por unidad).`);
    const sub = c(inv.subtotal), tax = c(inv.tax), tot = c(inv.total);
    // El IVA que imprime la factura se compara con el de tu país (Ajustes). Si es otro, solo se avisa: no hay dinero en riesgo por eso,
    // y la cuenta se verifica con el porcentaje que trae la propia factura.
    const cfg = pctDe(a, null), imp = inv.ivaPct != null && inv.ivaPct !== '' && Number.isFinite(Number(inv.ivaPct)) ? Number(inv.ivaPct) : null;
    const pct = imp != null && Math.abs(imp - cfg) > 0.05 ? imp : cfg;
    if (pct !== cfg) bad('IVA distinto al configurado', `La factura cobra IVA de ${fp(imp)} %, pero tu IVA configurado es ${fp(cfg)} %. Si compras en otro país, cambia el porcentaje en Ajustes. Mientras no coincida, solo se comprueba que la factura cuadre consigo misma.`);
    if (inv.type === 'CCF') {
      if (Math.abs(sum - sub) > TOL) bad('Subtotal no cuadra', `Las líneas suman ${money(sum)} y el subtotal dice ${money(sub)}.`);
      const exp = Math.round(sub * pct / 100);
      if (Math.abs(tax - exp) > TOL) { bad('IVA mal calculado', `IVA esperado ${money(exp)} (${fp(pct)} % de ${money(sub)}), facturado ${money(tax)}.`); if (tax > exp) risk += tax - exp; }
      else ok(`IVA de ${fp(pct)} % correcto: ${money(exp)}.`);
      if (Math.abs(sub + tax - tot) > TOL) bad('Total no cuadra', `Subtotal + IVA = ${money(sub + tax)}, pero el total dice ${money(tot)}.`);
      else ok('Subtotal + IVA coincide con el total.');
    } else {
      if (Math.abs(sum - tot) > TOL) bad('Total no cuadra', `Las líneas suman ${money(sum)} y el total dice ${money(tot)}.`);
      else ok('El total coincide con la suma de las líneas.');
      if (inv.type === 'CF') { const base = Math.round(tot / (1 + pct / 100)); ok(`Este documento ya incluye IVA: base ${money(base)} e IVA ${money(tot - base)}. No se puede descontar.`); }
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
  /** Una compra cae en el periodo si su fecha está entre desde y hasta (ambos opcionales, formato AAAA-MM-DD). */
  const enRango = (p, r) => !r || ((!r.desde || p.date >= r.desde) && (!r.hasta || p.date <= r.hasta));
  function priceTable(compras, ajustes, rango) {
    const out = {};
    for (const p of compras.filter(x => countsForHistory(x) && enRango(x, rango)).sort((x, y) => x.date.localeCompare(y.date))) {
      for (const it of p.items) {
        const key = productKey(it.name, it.unit), base = parseUnit(it.unit).base;
        const nm = it.name.replace(/\s*\([^)]*\)/g, '').trim();
        const o = out[key] = out[key] || { name: nm, base, bySup: {}, nombres: {} };
        o.nombres[nm] = (o.nombres[nm] || 0) + 1;
        const s = o.bySup[sup(p.supplier)] = o.bySup[sup(p.supplier)] || { supplier: p.supplier, points: [] };
        s.points.push({ date: p.date, unitCost: realUnitCost(p, it, ajustes), type: p.type, number: p.number, unit: it.unit });
      }
    }
    // Un mismo producto puede escribirse distinto en cada factura: se muestra el nombre que más se repite (a igualdad, el más corto).
    for (const o of Object.values(out)) { o.name = Object.entries(o.nombres).sort((x, y) => y[1] - x[1] || x[0].length - y[0].length)[0][0]; delete o.nombres; }
    return out;
  }


  /**
   * Lo comprado en emergencia, producto por producto, para llevar su control aparte (no entra a los promedios).
   * Cada fila trae su costo real por unidad y, si ese producto tiene precio normal, cuánto más (o menos) se pagó frente a ese promedio:
   * primero el del mismo proveedor y, si no tiene, el de todos los demás.
   */
  function emergencias(compras, ajustes) {
    const t = priceTable(compras, ajustes), a = Object.assign({}, AJUSTES, ajustes), filas = [];
    const media = pts => pts.length ? pts.reduce((x, q) => x + q.unitCost, 0) / pts.length : null;
    for (const p of compras.filter(x => x.emergency && x.status !== 'rechazada').sort((x, y) => y.date.localeCompare(x.date))) {
      for (const it of p.items) {
        const key = productKey(it.name, it.unit), e = t[key], costo = realUnitCost(p, it, a);
        let ref = null, deOtros = false;
        if (e) { ref = media((e.bySup[sup(p.supplier)] || { points: [] }).points); if (ref == null) { ref = media(Object.values(e.bySup).flatMap(x => x.points)); deOtros = ref != null; } }
        filas.push({ key: key + '||' + sup(p.supplier), date: p.date, supplier: p.supplier, number: p.number, name: it.name.replace(/\s*\([^)]*\)/g, '').trim(), qty: it.qty, base: parseUnit(it.unit).base, unitCost: costo, ref, deOtros, pct: ref ? (costo / ref - 1) * 100 : null, total: it.total });
      }
    }
    return filas;
  }

  /** Junta lo comprado de emergencia por producto y proveedor: recorrido de precios (del más antiguo al más nuevo) y cambio entre la primera y la última compra. */
  function emergenciasPorProducto(filas) {
    const m = new Map();
    for (const f of filas.slice().sort((x, y) => x.date.localeCompare(y.date))) {
      if (!m.has(f.key)) m.set(f.key, { key: f.key, name: f.name, supplier: f.supplier, base: f.base, compras: [] });
      m.get(f.key).compras.push(f);
    }
    return [...m.values()].map(g => {
      const ult = g.compras[g.compras.length - 1], pri = g.compras[0];
      const ant = g.compras.length > 1 ? g.compras[g.compras.length - 2] : null;
      return Object.assign(g, { n: g.compras.length, ult, pri, ant, cambio: g.compras.length > 1 && pri.unitCost > 0 ? (ult.unitCost / pri.unitCost - 1) * 100 : null, cambioAnt: ant && ant.unitCost > 0 ? (ult.unitCost / ant.unitCost - 1) * 100 : null });
    }).sort((x, y) => y.ult.date.localeCompare(x.ult.date) || x.name.localeCompare(y.name));
  }

  /**
   * Historial de un producto para la gráfica: cada compra no rechazada, por proveedor, con su costo real por unidad.
   * Un punto es "alza" si supera el promedio de las compras normales anteriores del mismo proveedor en más del % de alerta.
   * Esa misma cuenta da la línea de alerta: promedio normal más el % configurado.
   */
  function priceSeries(compras, ajustes, key) {
    const a = Object.assign({}, AJUSTES, ajustes), by = {};
    let name = '', base = '';
    for (const p of compras.filter(x => x.status !== 'rechazada').sort((x, y) => x.date.localeCompare(y.date))) {
      for (const it of p.items) {
        if (productKey(it.name, it.unit) !== key) continue;
        name = name || it.name.replace(/\s*\([^)]*\)/g, '').trim(); base = parseUnit(it.unit).base;
        const s = by[sup(p.supplier)] = by[sup(p.supplier)] || { supplier: p.supplier, points: [], normal: [] };
        const unitCost = realUnitCost(p, it, a), prom = s.normal.length ? s.normal.reduce((t, x) => t + x, 0) / s.normal.length : null;
        const alza = !p.emergency && prom != null && (unitCost / prom - 1) * 100 > a.alzaPct;
        s.points.push({ date: p.date, unitCost, number: p.number, type: p.type, emergency: !!p.emergency, alza });
        if (countsForHistory(p)) s.normal.push(unitCost);
      }
    }
    const series = Object.values(by).map(s => {
      const avg = s.normal.length ? s.normal.reduce((t, x) => t + x, 0) / s.normal.length : null;
      return { supplier: s.supplier, points: s.points, avg, limit: avg == null ? null : avg * (1 + a.alzaPct / 100) };
    });
    return { name, base, series, alzaPct: a.alzaPct };
  }

  // ---------- Compras óptimas ----------
  /**
   * Decide a quién comprarle y cuánto, con el costo total más bajo posible.
   * products: [{name, base, demand, usual, offers:[{supplier, price, cap}]}]  (precio por unidad base; cap vacío = sin límite)
   * shipping: {proveedor: costo de envío por pedido}
   * Se prueba cada combinación de proveedores (hasta 14) y dentro de cada una se compra primero lo más barato:
   * así el resultado es exacto, no una aproximación.
   */
  /**
   * Simplex con el método de la Gran M. Minimiza cost·x con x >= 0 y filas {a, sense: '<=' | '>=' | '=', b}.
   * Las variables de holgura entran con costo 0 y las artificiales con costo M (muy grande), así que si el problema tiene
   * solución factible, ninguna artificial queda en la base. Devuelve { status: 'optimal' | 'infeasible' | 'unbounded', x, z }.
   */
  function simplexM(cost, rows) {
    const n = cost.length, EPS = 1e-9;
    const filas = rows.map(r => {
      let a = r.a.slice(), b = r.b, s = r.sense;
      if (b < 0) { a = a.map(v => -v); b = -b; s = s === '<=' ? '>=' : s === '>=' ? '<=' : '='; }
      return { a, b, s };
    });
    const nh = filas.filter(f => f.s !== '=').length, na = filas.filter(f => f.s !== '<=').length, N = n + nh + na;
    const M = 1e4 * (1 + Math.max(0, ...cost.map(Math.abs)));
    const cj = new Array(N).fill(0); cost.forEach((v, j) => { cj[j] = v; });
    const T = [], base = []; let h = n, ar = n + nh;
    for (const f of filas) {
      const row = new Array(N + 1).fill(0); f.a.forEach((v, j) => { row[j] = v; }); row[N] = f.b;
      if (f.s === '<=') { row[h] = 1; base.push(h++); }
      else if (f.s === '>=') { row[h++] = -1; row[ar] = 1; cj[ar] = M; base.push(ar++); }
      else { row[ar] = 1; cj[ar] = M; base.push(ar++); }
      T.push(row);
    }
    const r = new Array(N + 1).fill(0);               // fila de costos reducidos: c_j - z_j
    for (let j = 0; j < N; j++) { let z = 0; for (let i = 0; i < T.length; i++) z += cj[base[i]] * T[i][j]; r[j] = cj[j] - z; }
    for (let it = 0; it < 20000; it++) {
      let e = -1; for (let j = 0; j < N; j++) if (r[j] < -EPS) { e = j; break; }   // regla de Bland: evita ciclos
      if (e < 0) break;
      let l = -1, mejor = Infinity;
      for (let i = 0; i < T.length; i++) if (T[i][e] > EPS) { const q = T[i][N] / T[i][e]; if (q < mejor - 1e-12 || (Math.abs(q - mejor) <= 1e-12 && base[i] < base[l])) { mejor = q; l = i; } }
      if (l < 0) return { status: 'unbounded' };
      const p = T[l][e]; for (let j = 0; j <= N; j++) T[l][j] /= p;
      for (let i = 0; i < T.length; i++) if (i !== l && Math.abs(T[i][e]) > 0) { const f = T[i][e]; for (let j = 0; j <= N; j++) T[i][j] -= f * T[l][j]; }
      const f = r[e]; for (let j = 0; j <= N; j++) r[j] -= f * T[l][j];
      base[l] = e;
    }
    const x = new Array(n).fill(0);
    for (let i = 0; i < T.length; i++) {
      if (base[i] >= n + nh && T[i][N] > 1e-7) return { status: 'infeasible' };   // una artificial sigue "viva": no hay solución
      if (base[i] < n) x[base[i]] = Math.max(0, T[i][N]);
    }
    return { status: 'optimal', x, z: cost.reduce((a, v, j) => a + v * x[j], 0) };
  }

  /**
   * Elige a quién comprarle cada producto para pagar lo menos posible, contando el envío de cada proveedor.
   * reglas (opcional): { min: { proveedor: monto mínimo de pedido }, free: { proveedor: monto desde el que el envío es gratis } }.
   * Se prueba cada combinación de proveedores y, dentro de cada una, se reparte la compra: lo más barato primero hasta el máximo de
   * cada proveedor. Si una combinación no cumple un pedido mínimo (o el monto del envío gratis que busca), el reparto se resuelve
   * con simplex (Gran M), que encuentra el reparto más barato que sí lo cumple.
   */
  /** Cantidad que se pide en la práctica: entero siguiente; si se necesita menos de una unidad, la media siguiente (0.3 → 0.5). */
  const compraArriba = n => n < 1 - 1e-6 ? Math.ceil(n * 2 - 1e-6) / 2 : Math.ceil(n - 1e-6);
  const compraAbajo = n => n < 1 - 1e-6 ? Math.floor(n * 2 + 1e-6) / 2 : Math.floor(n + 1e-6);
  function optimize(products, shipping, reglas) {
    shipping = shipping || {}; reglas = reglas || {};
    const mini = s => Math.max(0, Number((reglas.min || {})[s]) || 0), gratis = s => Math.max(0, Number((reglas.free || {})[s]) || 0);
    // Se compra en unidades enteras de la unidad que se muestra (litro, kg, paquete…); si se necesita menos de una, en medias. La necesidad sube y los máximos bajan.
    const arriba = (p, v) => p.entero && Number(p.f) > 0 ? compraArriba(v / p.f) * p.f : v, abajo = (p, v) => p.entero && Number(p.f) > 0 ? compraAbajo(v / p.f) * p.f : v;
    const list = products.filter(p => Number(p.demand) > 0).map(p => { const dem = arriba(p, Number(p.demand)); return {
      name: p.name, base: p.base, demand: dem, usual: p.usual,
      offers: p.offers.filter(o => Number.isFinite(Number(o.price)) && Number(o.price) >= 0)
        .map(o => ({ supplier: o.supplier, price: Number(o.price), cap: o.cap === '' || o.cap == null ? dem : abajo(p, Math.max(0, Number(o.cap))) }))
    }; });
    if (!list.length) return { empty: true };
    const sups = [...new Set(list.flatMap(p => p.offers.map(o => o.supplier)))];
    if (sups.length > 14) throw new Error('Hay demasiados proveedores para comparar (máximo 14).');
    const opciones = sups.map(s => gratis(s) > 0 ? 3 : 2).reduce((a, b) => a * b, 1);
    if (opciones > 30000) throw new Error('Hay demasiados proveedores con envío gratis para comparar. Quita algunas reglas.');
    const short = list.map(p => ({ name: p.name, base: p.base, faltan: p.demand - p.offers.reduce((a, o) => a + Math.min(o.cap, p.demand), 0) })).filter(x => x.faltan > 1e-9);
    if (short.length) return { feasible: false, short };
    const ship = s => c(shipping[s] || 0);
    const idx = Object.fromEntries(sups.map((s, i) => [s, i]));
    let best = null;
    // estado de cada proveedor: 0 = no se le compra, 1 = se le compra y paga envío, 2 = se le compra y el envío es gratis
    const estado = new Array(sups.length).fill(0);
    const evaluar = () => {
      const on = new Set(sups.filter((_, i) => estado[i] > 0));
      if (!on.size) return;
      const lower = s => estado[idx[s]] === 2 ? Math.max(mini(s), gratis(s)) : mini(s);
      // 1) reparto directo: lo más barato primero
      const compra = list.map(() => ({}));
      let ok = true;
      list.forEach((p, pi) => {
        let rem = p.demand;
        for (const o of p.offers.filter(o => on.has(o.supplier)).sort((a, b) => a.price - b.price || a.supplier.localeCompare(b.supplier))) {
          const q = Math.min(rem, o.cap); if (q > 1e-9) { compra[pi][o.supplier] = q; rem -= q; }
        }
        if (rem > 1e-9) ok = false;
      });
      if (!ok) return;
      const bienes = s => list.reduce((a, p, pi) => a + (compra[pi][s] || 0) * (p.offers.find(o => o.supplier === s) || { price: 0 }).price, 0);
      const cumple = () => [...on].every(s => { const g = bienes(s); return g > 1e-9 && g + 1e-6 >= lower(s); });
      if (!cumple()) {
        // 2) el reparto directo no cumple los mínimos: simplex (Gran M) busca el más barato que sí
        const vars = []; list.forEach((p, pi) => p.offers.forEach(o => { if (on.has(o.supplier)) vars.push({ pi, o }); }));
        const rows = [];
        list.forEach((p, pi) => rows.push({ a: vars.map(v => v.pi === pi ? 1 : 0), sense: '=', b: p.demand }));
        vars.forEach((v, j) => { if (v.o.cap < list[v.pi].demand) rows.push({ a: vars.map((_, k) => k === j ? 1 : 0), sense: '<=', b: v.o.cap }); });
        for (const s of on) { const lo = Math.max(lower(s), 1e-6); rows.push({ a: vars.map(v => v.o.supplier === s ? v.o.price : 0), sense: '>=', b: lo }); }
        const sol = simplexM(vars.map(v => v.o.price), rows);
        if (sol.status !== 'optimal') return;
        compra.forEach((m, pi) => { for (const k of Object.keys(m)) delete m[k]; });
        vars.forEach((v, j) => { if (sol.x[j] > 1e-9) compra[v.pi][v.o.supplier] = sol.x[j]; });
        if (!cumple()) return;
      }
      const lines = []; let cost = 0; const used = new Set();
      list.forEach((p, pi) => {
        const line = { name: p.name, base: p.base, buy: [], cost: 0 };
        for (const o of p.offers.filter(o => compra[pi][o.supplier]).sort((a, b) => a.price - b.price || a.supplier.localeCompare(b.supplier))) {
          const q = compra[pi][o.supplier], k = c(q * o.price); line.buy.push({ supplier: o.supplier, qty: q, price: o.price, cost: k }); line.cost += k; used.add(o.supplier);
        }
        cost += line.cost; lines.push(line);
      });
      const gratisEn = [...used].filter(s => gratis(s) > 0 && bienes(s) + 1e-6 >= gratis(s));
      const envio = [...used].reduce((a, s) => a + (gratisEn.includes(s) ? 0 : ship(s)), 0);
      const plan = { cost: cost + envio, goods: cost, ship: envio, lines, n: used.size, suppliers: [...used], freeShip: gratisEn };
      if (!best || plan.cost < best.cost - 1e-9 || (Math.abs(plan.cost - best.cost) <= 1e-9 && plan.n < best.n)) best = plan;
    };
    (function recorrer(i) {
      if (i === sups.length) return evaluar();
      for (let e = 0; e <= (gratis(sups[i]) > 0 ? 2 : 1); e++) { estado[i] = e; recorrer(i + 1); }
      estado[i] = 0;
    })(0);
    if (!best) return { feasible: false, short: [], reglas: true };
    // Comparación: comprar como siempre = primero donde compraste por última vez, hasta lo que ese proveedor pueda vender,
    // y el resto al más barato de los demás. Así la comparación también respeta los máximos.
    let base = 0; const bu = {};
    for (const p of list) {
      let rem = p.demand;
      const orden = p.offers.slice().sort((a, b) => (a.supplier === p.usual ? -1 : 0) - (b.supplier === p.usual ? -1 : 0) || a.price - b.price);
      for (const o of orden) {
        const q = Math.min(rem, o.cap);
        if (q > 1e-9) { const k = c(q * o.price); base += k; bu[o.supplier] = (bu[o.supplier] || 0) + k; rem -= q; }
      }
    }
    const baseShip = Object.keys(bu).reduce((a, s) => a + (gratis(s) > 0 && bu[s] + 1e-6 >= gratis(s) ? 0 : ship(s)), 0);
    return { feasible: true, best, baseline: { goods: base, ship: baseShip, cost: base + baseShip }, ahorro: base + baseShip - best.cost };
  }

  // Desde cuándo hay ventas registradas dentro del periodo. Si el negocio empezó a registrar después del inicio del periodo,
  // el promedio mensual se calcula solo con los días que sí se registraron (mínimo 14), no con todo el periodo.
  function ventanaVentas(salidas, rango) {
    const hoy = new Date().toISOString().slice(0, 10), hasta = (rango && rango.hasta) || hoy;
    const primera = (salidas || []).map(s => s.date).filter(Boolean).sort()[0];
    if (!primera || !rango || !rango.desde || primera <= rango.desde) return { completa: true, desde: rango && rango.desde, hasta };
    const dias = (Date.parse(hasta) - Date.parse(primera)) / 864e5;
    return { completa: false, desde: primera, hasta, meses: Math.max(14, dias) / 30 };
  }

  // ---------- Cantidad sugerida: lo comprado en los últimos 30 días ----------
  function suggestDemand(compras, rango, salidas) {
    const act = compras.filter(p => p.status !== 'rechazada');
    if (!act.length) return {};
    let lista, meses;
    if (rango && (rango.desde || rango.hasta)) {
      // Con periodo elegido: lo comprado en ese periodo, llevado a lo que se compraría en un mes (30 días).
      lista = act.filter(p => enRango(p, rango));
      const fin = Date.parse(rango.hasta || new Date().toISOString().slice(0, 10)), ini = rango.desde ? Date.parse(rango.desde) : Math.min(...lista.map(p => Date.parse(p.date)), fin);
      meses = Math.max(1, (fin - ini) / 864e5 / 30);
    } else {
      const last = act.map(p => p.date).sort().pop(), lim = new Date(Date.parse(last) - 30 * 864e5).toISOString().slice(0, 10);
      lista = act.filter(x => x.date > lim); meses = 1;
    }
    const out = {};
    for (const p of lista) for (const it of p.items) {
      const k = productKey(it.name, it.unit), u = parseUnit(it.unit);
      out[k] = (out[k] || 0) + Number(it.qty) * u.f / meses;
    }
    // Si el negocio registró lo que vendió o usó de un producto en el periodo, eso manda sobre lo que compró.
    if (salidas && salidas.length && rango && (rango.desde || rango.hasta)) {
      const vend = {}, ven = ventanaVentas(salidas, rango), m = ven.completa ? meses : ven.meses;
      for (const s of salidas.filter(x => enRango(x, rango))) vend[s.key] = (vend[s.key] || 0) + Number(s.qty) / m;
      for (const k of Object.keys(vend)) out[k] = vend[k];
    }
    for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 100) / 100;
    return out;
  }


  // ---------- Existencia: lo comprado menos lo vendido, acumulado ----------
  // Es un saldo corrido: lo que sobra de un mes se arrastra al siguiente. Empieza en el último conteo que escribió el negocio
  // (conteos = { clave: { qty, date } }; cuenta lo comprado y vendido DESPUÉS de esa fecha) o, sin conteo, en la última compra
  // hecha hasta el día de la primera venta registrada. Sin ventas registradas no se puede calcular y la existencia queda en 0.
  function existencias(compras, salidas, conteos, hasta) {
    const lim = hasta || new Date().toISOString().slice(0, 10), conteo = conteos || {};
    const entra = {}, sale = {};
    for (const p of compras || []) {
      if (p.status === 'rechazada' || (p.alerts || []).some(a => /^(Duplicad|Posible duplicado)/.test(a)) || p.date > lim) continue;
      for (const it of p.items || []) { const k = productKey(it.name, it.unit); (entra[k] = entra[k] || []).push({ date: p.date, qty: Number(it.qty) * parseUnit(it.unit).f }); }
    }
    for (const s of salidas || []) if (s.date <= lim) (sale[s.key] = sale[s.key] || []).push({ date: s.date, qty: Number(s.qty) });
    const suma = (l, desde, estricto) => l.filter(x => estricto ? x.date > desde : x.date >= desde).reduce((a, x) => a + x.qty, 0);
    const out = {};
    for (const k of new Set([...Object.keys(entra), ...Object.keys(sale), ...Object.keys(conteo)])) {
      const ent = (entra[k] || []).sort((a, b) => a.date.localeCompare(b.date)), ven = (sale[k] || []).sort((a, b) => a.date.localeCompare(b.date)), c = conteo[k];
      let r;
      if (c && Number.isFinite(Number(c.qty))) {
        const comprado = suma(ent, c.date, true), vendido = suma(ven, c.date, true);
        r = { modo: 'conteo', desde: c.date, base: Number(c.qty), comprado, vendido, crudo: Number(c.qty) + comprado - vendido };
      } else if (ven.length) {
        const primera = ven[0].date, previas = ent.filter(x => x.date <= primera), inicio = previas.length ? previas[previas.length - 1].date : (ent[0] ? ent[0].date : primera);
        const comprado = suma(ent, inicio, false), vendido = suma(ven, inicio, false);
        r = { modo: 'calculo', desde: inicio, base: 0, comprado, vendido, crudo: comprado - vendido };
      } else r = { modo: 'sin-ventas', desde: null, base: 0, comprado: 0, vendido: 0, crudo: 0 };
      r.stock = Math.max(0, Math.round(r.crudo * 1e4) / 1e4);
      r.negativo = r.crudo < -1e-6;
      out[k] = r;
    }
    return out;
  }

  // ---------- Lectura de texto (PDF y fotos) ----------
  /**
   * Convierte el texto de una factura (sacado de un PDF o leído de una foto) en una compra para revisar.
   * No adivina en silencio: lo que no encuentra queda vacío y se avisa en `faltan`, y la persona confirma todo antes de guardar.
   */
  const UNIDADES_TEXTO = [
    [/^(kilogramos?|kilos?|kgs?)$/, 'kg'], [/^(libras?|lbs?)$/, 'lb'], [/^(litros?|lts?|lt|ltr|lit|it|lts)$/, 'lt'], [/^(gal[oó]n(es)?|gals?)$/, 'gal'],
    [/^(unidad(es)?|und|unid|uds?|pieza|piezas)$/, 'u'], [/^(quintal(es)?|qq)$/, 'qq'], [/^(docenas?|doc)$/, 'docena'], [/^(onzas?|oz)$/, 'oz'],
    [/^(gramos?|grs?|g)$/, 'g'], [/^(mililitros?|ml)$/, 'ml']
  ];
  // Palabras completas de unidad; una letra mal leída por el OCR ("lieras" por "libras") se tolera.
  const UNIDADES_LARGAS = [['kilogramo', 'kg'], ['kilogramos', 'kg'], ['libra', 'lb'], ['libras', 'lb'], ['litro', 'lt'], ['litros', 'lt'], ['galon', 'gal'], ['galones', 'gal'], ['unidad', 'u'], ['unidades', 'u'], ['quintal', 'qq'], ['quintales', 'qq'], ['docena', 'docena'], ['docenas', 'docena'], ['onza', 'oz'], ['onzas', 'oz'], ['gramos', 'g'], ['mililitros', 'ml']];
  const distancia = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
  const unidadDe = w => {
    const t = norm(w);
    for (const [re, u] of UNIDADES_TEXTO) if (re.test(t)) return u;
    if (t.length >= 5) for (const [p, u] of UNIDADES_LARGAS) if (Math.abs(p.length - t.length) <= 1 && distancia(t, p) <= 1) return u;
    return null;
  };
  const numeros = linea => {
    const out = []; const re = /(?<![\w.])\$?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+(?![\d,])|\d+(?:\.\d+)?)(?![\w])/g; let m;
    // Se aceptan miles con coma (1,250.50) o con punto (21.000, usual en Colombia y otros países); "21.000" nunca es un precio con tres decimales.
    while ((m = re.exec(linea))) out.push({ v: Number(/^\d{1,3}(\.\d{3})+$/.test(m[1]) ? m[1].replace(/\./g, '') : m[1].replace(/,/g, '')), i: m.index, fin: m.index + m[0].length, raw: m[0] });
    return out;
  };
  const FECHA = /(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})|(\d{4})-(\d{2})-(\d{2})/;
  const aISO = m => {
    let d, mo, y;
    if (m[4]) { y = +m[4]; mo = +m[5]; d = +m[6]; } else { d = +m[1]; mo = +m[2]; y = +m[3]; }
    if (!(y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  /** Un nombre de producto leído de una foto con basura (letras pegadas, mayúsculas y minúsculas mezcladas, sin vocales) no es confiable. */
  function nombreSano(nombre) {
    const ps = String(nombre).split(/\s+/).filter(w => /[A-Za-zÁÉÍÓÚáéíóúñÑ]{2}/.test(w));
    if (!ps.length) return false;
    if (ps.some(w => w.replace(/[^A-Za-zÁÉÍÓÚáéíóúñÑ]/g, '').length > 18)) return false;
    if (ps.some(w => (w.match(/[a-záéíóúñ][A-ZÁÉÍÓÚÑ]/g) || []).length >= 2)) return false;
    // Letras y números revueltos ("e0er100amedo") o varios fragmentos sueltos de una o dos letras también delatan una lectura mala.
    if (ps.some(w => /[A-Za-zÁÉÍÓÚáéíóúñÑ]/.test(w) && /\d/.test(w) && ((w.match(/\d+/g) || []).length >= 2 || w.length > 10))) return false;
    if (ps.filter(w => w.replace(/[^A-Za-zÁÉÍÓÚáéíóúñÑ]/g, '').length <= 2 && !PALABRAS_VACIAS.has(norm(w)) && !unidadDe(w)).length >= 2) return false;
    const largas = ps.filter(w => w.replace(/[^A-Za-zÁÉÍÓÚáéíóúñÑ]/g, '').length >= 3);
    return !largas.length || largas.filter(w => /[aeiouáéíóú]/i.test(w)).length / largas.length >= 0.6;
  }
  function readText(texto, origen, ivaCfg) {
    const crudas = String(texto || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean); // conservan los huecos entre columnas
    const lineas = crudas.map(l => l.replace(/\s+/g, ' '));
    const plano = lineas.join('\n'), n = norm(plano), faltan = [];
    const codDTE = (plano.match(/DTE-([0-9O]{2})-/i) || [])[1], tipoDTE = codDTE ? { '03': 'CCF', '01': 'CF', '14': 'SE' }[codDTE.toUpperCase().replace(/O/g, '0')] : null;
    let type = tipoDTE || /sujeto excluido/.test(n) ? tipoDTE || 'SE' : /credito fiscal/.test(n) || /\bccf\b/.test(n) || /dte 03/.test(n) ? 'CCF' : /consumidor final|\bfactura\b/.test(n) ? 'CF' : (/\bnrc\b/.test(n) ? 'CCF' : 'CF');

    // Número del documento
    let number = '';
    const dte = plano.match(/DTE-[0-9O]{2}-[A-Z0-9]+-\d+(?: \d+)?/i);
    if (dte) {
      // El número de control tiene 15 dígitos al final; el OCR a veces mete un espacio en medio ("…00001 2069") o lee la S como 5 ("5097P012").
      let nm = dte[0].toUpperCase().replace(/^DTE-([0-9O]{2})/, (m, c) => 'DTE-' + c.replace(/O/g, '0'));
      const sp = nm.match(/^(.*-)(\d+) (\d+)$/); if (sp) nm = sp[2].length + sp[3].length === 15 ? sp[1] + sp[2] + sp[3] : sp[1] + sp[2];
      number = nm.replace(/^(DTE-\d{2}-)5(\d{3}[A-Z0-9]\d{3}-)/, '$1S$2');
    }
    else {
      const re = /(?<![A-Za-zÁÉÍÓÚáéíóúñÑ])(?:n[uú]mero(?: de (?:factura|control|documento))?|transacci[oó]n|n[°º*o]\.?|no\.?|factura|ccf)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,})/gi; let m;
      while ((m = re.exec(plano))) if (/\d/.test(m[1])) { number = m[1]; break; }
    }
    if (!number) faltan.push('número del documento');

    // Fecha: la que está junto a la palabra "fecha"; si no, la primera
    // Las fechas se leen siempre como día/mes/año (6/7/2024 es el 6 de julio), igual que se muestran en toda la aplicación.
    let date = '';
    for (const l of lineas) if (/fecha/i.test(l)) { const m = l.match(FECHA); if (m && aISO(m)) { date = aISO(m); break; } }
    if (!date) { const m = plano.match(FECHA); if (m) date = aISO(m); }
    if (!date) faltan.push('fecha');

    // Proveedor
    let supplier = '';
    // En los documentos de dos columnas (Emisor | Receptor) la primera "razón social" de cada línea es la del emisor; lo que sigue después de un hueco grande es la otra columna.
    const etiq = /(?:nombre o raz[oó]n social|raz[oó]n social|nombre comercial)\s*[:\-]\s*/i;
    for (const l of crudas) { const m = l.match(etiq); if (m) { const v = l.slice(m.index + m[0].length).split(/\s{3,}|\t|\|/)[0].replace(/\s+(?:nombre o raz[oó]n social|raz[oó]n social|nombre comercial)\b.*$/i, '').trim(); if (v) { supplier = v; break; } } }
    if (!supplier) {
      // Sin la etiqueta "razón social": se toma, entre las primeras líneas, la que más parece el nombre de un negocio (letras mayúsculas, sin números).
      const mayus = l => { const L = l.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, ''); return L ? L.replace(/[^A-ZÁÉÍÓÚÑ]/g, '').length / L.length : 0; };
      // Un nombre que termina como una empresa (Inc., S.A., Ltda., LLC…) gana a uno solo en mayúsculas; los encabezados de tabla y las etiquetas ("Enviar a", "Fecha") nunca cuentan.
      const EMPRESA = /\b(?:inc|llc|ltda|corp|gmbh|s\.\s?a\.(?:\s?s\.)?(?:\s?de\s?c\.\s?v\.)?|s\.\s?l\.|c\.\s?v\.|sas|cia|cía)(?=[\s.,]|$)\.?/i;
      const cand = crudas.slice(0, 10).flatMap(l => l.split(/\s{3,}|\t/).map(s => s.trim())).map((l, i) => ({ l, i })).filter(({ l }) => l.length >= 8 && !/\d/.test(l) && !/documento|comprobante|factura|cr[eé]dito fiscal|tributario|electr[oó]nic|ticket|recibo|client|datos|nombre|productos|direcci[oó]n|contacto|invima|\brut\b|\bcel\b|\btel\b|enviar a|facturar a|bill to|ship to|\bcant\b|descripci|\bprecio|unitario|importe|fecha|vencimiento|pedido|subtotal|\btotal\b|\biva\b/i.test(l) && /[A-Za-zÁÉÍÓÚáéíóúñÑ]{3}/.test(l));
      const mejor = cand.sort((a, b) => (EMPRESA.test(b.l) - EMPRESA.test(a.l)) || (mayus(b.l) - mayus(a.l)) || a.i - b.i)[0];
      supplier = mejor ? mejor.l : '';
      const suf = supplier.match(EMPRESA);
      if (suf) supplier = supplier.slice(0, suf.index + suf[0].length).trim();   // se quita lo que el logo deja pegado detrás ("Rojo Polo Paella Inc. Loco")
    }
    supplier = supplier.replace(/\s+(nrc|nit|dui|giro|direcci[oó]n)\b.*$/i, '').trim();
    // En fotos, el nombre suele venir pegado a restos del logo ("e, (d | LUZ MÁRGARITA ..."): se queda la parte más larga y se quitan los fragmentos sueltos.
    if (/[|]/.test(supplier)) supplier = supplier.split('|').sort((a, b) => b.trim().length - a.trim().length)[0];
    { const ws = supplier.split(/\s+/); while (ws.length > 1 && !/[A-Za-zÁÉÍÓÚáéíóúñÑ]{3}/.test(ws[0])) ws.shift(); supplier = ws.join(' ').replace(/^[^A-Za-zÁÉÍÓÚÑ0-9]+/, '').trim(); }
    { const L = supplier.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, ''); if (L.length >= 8 && L.replace(/[^A-ZÁÉÍÓÚÑ]/g, '').length / L.length >= 0.8) supplier = supplier.toUpperCase(); }
    if (!supplier) faltan.push('proveedor');

    // Totales
    const ultimo = (re, excluir) => { let v = null; for (const l of lineas) if (re.test(norm(l)) && !(excluir && excluir.test(norm(l)))) { const ns = numeros(l.replace(/\(?[+-]?\d+(?:[.,]\d+)?\s?%\)?/g, ' ')); if (ns.length) v = ns[ns.length - 1].v; } return v; };
    let subtotal = ultimo(/sub ?tota/), tax = ultimo(/\b(iva|impue\w*)\b|valor agregado/, /retenci|retenid|percepci|percibid/), total = ultimo(/total a pagar/) ;
    if (subtotal == null) subtotal = ultimo(/suma total de o/);   // en un DTE "Suma total de operaciones" es el subtotal antes del IVA
    if (total == null) total = ultimo(/\btotal\b/, /sub ?total|suma|descuento|gravad|exent/);
    if (total == null) total = ultimo(/monto total/);

    // El porcentaje de IVA que imprime el documento ("IVA 21.0%"), si lo trae.
    let ivaPct = null;
    for (const l of lineas) if (/\b(iva|impue\w*)\b|valor agregado/.test(norm(l)) && !/retenci|retenid|percepci|percibid/.test(norm(l))) { const m = l.match(/(\d+(?:[.,]\d+)?)\s?%/); if (m) { const v = Number(m[1].replace(',', '.')); if (v > 0 && v <= 100) { ivaPct = v; break; } } }

    // Líneas de productos: terminan en números y el último es el importe
    let dudosas = 0; const items = [], notas = [], SALTAR = /sub ?total|\btotal\b|\biva\b|\bsuma\b|descuento|retenci|percepci|pagar|efectivo|cambio|monto|gravad|exent|\bnrc\b|\bnit\b|fecha|n[uú]mero|c[oó]digo|cant\.? |descripci/i;
    // Se tapan correos, direcciones web, fechas, teléfonos, porcentajes y NIT/NRC para que no se confundan con cantidades o precios.
    const tapar = l => l.replace(/_/g, ' ').replace(/\S+@\S+|(?:https?:\/\/|www\.)\S+|\d{4}-\d{6}-\d{3}-\d|\d{6}-\d|\d{9,}|\+\d{3}[ -]\d{4}[ -]\d{4}|(?<!\d)\d{4}-\d{4}(?!\d)|\(?[+-]?\d+(?:\.\d+)?\s?%\)?/g, m => ' '.repeat(m.length)).replace(new RegExp(FECHA.source, 'g'), m => ' '.repeat(m.length));
    // Si el documento trae el encabezado de la tabla (Cant., Descripción, Precio, Importe), los productos se buscan solo debajo de él:
    // así una dirección o un número de pedido nunca se confunde con un producto. Sin encabezado, se revisa todo el texto.
    const iEnc = lineas.findIndex(l => /cant|descrip|detalle|producto|art[ií]culo/i.test(l) && /precio|unit|importe|valor|total/i.test(l) && !/\d{2,}/.test(l));
    const prepara = l0 => {
      const l = tapar(l0);
      // En una fila de DTE (varias cifras con siete decimales) el OCR a veces pierde el punto: 04850000 es 0.4850000.
      return (l.match(/\d\.\d{7}(?!\d)/g) || []).length >= 4 ? l.replace(/(?<![\d.])(\d)(\d{7})(?![\d.])/g, '$1.$2') : l;
    };
    const esFilaDTE = ns => ns.length >= 7 && /\.\d{5,}$/.test(ns[0].raw) && ns.slice(-6).every(x => /\.\d{5,}$/.test(x.raw));
    // Si el documento trae filas con la tabla de un DTE, solo esas filas son productos: ni el encabezado ni los códigos se confunden con uno.
    const hayDTE = lineas.some(l0 => !/@|https?:|www\.|%/.test(l0) && esFilaDTE(numeros(prepara(l0))));
    const analizar = desde => { items.length = 0; notas.length = 0; dudosas = 0;
    for (let li = desde; li < lineas.length; li++) {
      const l0 = lineas[li];
      if (/@|https?:|www\.|%/.test(l0)) continue;
      const l = prepara(l0);
      if (SALTAR.test(l) && !/^\d/.test(l)) continue;
      if (/sub ?total|\btotal\b|\biva\b|\bsuma\b|pagar|monto|descuento/i.test(l)) continue;
      const ns = numeros(l);
      if (hayDTE && !esFilaDTE(ns)) continue;
      if (ns.length < 2) continue;
      // Fila de un DTE: cantidad, unidad, descripción y seis columnas con siete decimales (precio, descuento, otros montos, no sujetas, exentas, gravadas).
      // El importe es la suma de las tres últimas; el descuento se resta del precio por cantidad.
      const dte = esFilaDTE(ns);
      const N = ns.length;
      const tot = dte ? { v: Math.round((ns[N - 3].v + ns[N - 2].v + ns[N - 1].v) * 100) / 100, i: ns[N - 3].i, fin: ns[N - 1].fin, raw: ns[N - 1].raw } : ns[N - 1];
      let pr = dte ? ns[N - 6] : ns[N - 2];
      if (dte && ns[N - 5].v === 0 && ns[0].v > 0 && Math.abs(ns[0].v * pr.v - tot.v) > 0.0006 && Math.abs(ns[0].v * pr.v - tot.v) <= 0.0205) pr = Object.assign({}, pr, { v: Math.round(tot.v / ns[0].v * 1e7) / 1e7 });
      let qty = null, qi = -1;
      if (dte) { qty = ns[0]; qi = 0; }
      else for (let k = ns.length - 3; k >= 0; k--) if (Math.abs(ns[k].v * pr.v - tot.v) <= 0.02) { qty = ns[k]; qi = k; break; }
      let exacto = dte ? Math.abs(qty.v * pr.v - ns[N - 5].v - tot.v) <= 0.02 : !!qty, inferida = false;
      if (!qty && ns.length >= 3) { qty = ns[ns.length - 3]; qi = ns.length - 3; }
      // Si la cantidad no se leyó bien (por ejemplo "A5" en vez de 45) pero el importe es un múltiplo exacto del precio, se calcula y se avisa.
      if (!dte && !exacto && pr.v > 0 && Math.round(tot.v / pr.v) >= 1 && Math.round(tot.v / pr.v) <= 10000 && Math.abs(Math.round(tot.v / pr.v) * pr.v - tot.v) <= 0.02) {
        const q = Math.round(tot.v / pr.v);
        if (!ns.slice(0, -2).some(x => x.v === q)) { qty = { v: q, i: pr.i, fin: pr.i }; inferida = true; exacto = true; }
      }
      if (!qty || qty.v <= 0 || pr.v < 0 || qty.v > 100000 || pr.v > 100000) continue;
      // Si la cuenta no cuadra, solo se acepta cuando parece una línea de factura (precio e importe con centavos): así se marca el error en lugar de perderlo.
      if (!exacto && !(/\./.test(pr.raw) && /\./.test(tot.raw))) continue;
      // La descripción es el texto que queda sin la cantidad, el precio y el importe.
      let resto = '', pos = 0;
      let unidadCol = '';
      if (dte) {
        // Entre la cantidad y el precio van la columna Unidad y la descripción. El OCR deforma la unidad ("Undad", "Urmndad") y a veces deja una letra suelta delante ("N Unidad"): se quitan.
        const ts = l.slice(qty.fin, pr.i).split(/[\s|]+/).filter(Boolean);
        const comoUnidad = w => !!unidadDe(w) || (norm(w).length >= 4 && norm(w)[0] === 'u' && distancia(norm(w), 'unidad') <= 3);
        if (ts.length > 1 && comoUnidad(ts[0])) { unidadCol = unidadDe(ts[0]) || 'u'; ts.shift(); }
        else if (ts.length > 2 && ts[0].length <= 2 && comoUnidad(ts[1])) { unidadCol = unidadDe(ts[1]) || 'u'; ts.splice(0, 2); }
        resto = ' ' + ts.join(' ');
      }
      else {
        const quitar = [qty, pr, tot].filter(x => !inferida || x !== qty).sort((a, b) => a.i - b.i);
        for (const x of quitar) { resto += l.slice(pos, x.i) + ' '; pos = x.fin; }
        resto += l.slice(pos);
      }
      resto = resto.replace(/[|$]/g, ' ').replace(/\s+/g, ' ').trim();
      // Presentaciones: "barra de 5 libras" o "media libra" son paquetes de ese tamaño; el precio es por paquete.
      let unit = unidadCol, pack = resto.match(/(\d+(?:[.,]\d+)?)\s*([A-Za-záéíóúñ]+)/), media = resto.match(/\bmedi[ao]\s+([A-Za-záéíóúñ]+)/i);
      if (pack && unidadDe(pack[2])) { unit = pack[1].replace(',', '.') + ' ' + unidadDe(pack[2]); resto = resto.replace(pack[0], ' '); }
      else if (media && unidadDe(media[1])) { unit = '0.5 ' + unidadDe(media[1]); resto = resto.replace(media[0], ' '); }
      const nombre = [];
      for (const w of resto.split(/\s+/).filter(Boolean)) {
        const u = unit ? null : unidadDe(w.replace(/[().,]/g, ''));
        if (u) unit = u; else if (dte || !/^\d+$/.test(w)) nombre.push(w);
      }
      // Se quitan los símbolos sueltos que deja la lectura de una foto (|, !, —, una "o" aislada) y los "de" repetidos o al borde.
      const limpias = nombre.filter(w => /[A-Za-zÁÉÍÓÚáéíóúñÑ]{2}/.test(w) || (dte && /^\d+(?:[.,]\d+)?$/.test(w))).map(w => /^\d/.test(w) ? w : w.replace(/^[^A-Za-zÁÉÍÓÚáéíóúñÑ(]+|[^A-Za-zÁÉÍÓÚáéíóúñÑ)]+$/g, ''));
      while (limpias.length && /^(de|del|la|el)$/i.test(limpias[0])) limpias.shift();
      while (limpias.length && /^(de|del|la|el)$/i.test(limpias[limpias.length - 1])) limpias.pop();
      const name = limpias.filter((w, i) => !(i && /^de$/i.test(w) && /^de$/i.test(limpias[i - 1]))).join(' ').replace(/\(\s*\)/g, '').trim();
      if (!name || !/[A-Za-zÁÉÍÓÚáéíóúñÑ]{2}/.test(name)) continue;
      // Una línea con el nombre ilegible solo se acepta si la cuenta cuadra con los números leídos, y nunca con cantidad calculada.
      const sano = nombreSano(name);
      if (!sano && (inferida || !(Math.abs(qty.v * pr.v - tot.v) <= 0.02))) continue;
      if (!sano) dudosas++;
      if (inferida) notas.push(`${name}: la cantidad no se leyó bien; se calculó como ${qty.v} dividiendo el importe entre el precio.`);
      items.push({ name, unit, qty: qty.v, price: pr.v, total: tot.v });
    }
    };
    analizar(iEnc >= 0 ? iEnc + 1 : 0);
    if (!items.length && iEnc >= 0) analizar(0);
    if (dudosas) notas.push('Hay líneas con el nombre mal leído: revísalas con cuidado.');
    if (!items.length) faltan.push('productos');
    const suma = Math.round(items.reduce((s, i) => s + i.total, 0) * 100) / 100;
    // Si las líneas suman el subtotal y subtotal + IVA da el total, el IVA viene separado: es un documento de proveedor (crédito fiscal), no un ticket con IVA incluido.
    // Si el documento no trae la línea del IVA pero el total supera al subtotal exactamente por el porcentaje de IVA, también es IVA separado (una propina u otro cargo no coincide con ese porcentaje).
    if (type !== 'CCF' && subtotal != null && total != null && suma > 0 && Math.abs(suma - subtotal) <= 0.02) {
      const tasa = ivaPct != null ? ivaPct / 100 : (Number.isFinite(Number(ivaCfg)) ? Number(ivaCfg) / 100 : IVA), leido = tax != null && tax > 0;
      const impuesto = leido ? tax : Math.round((total - subtotal) * 100) / 100;
      if (impuesto > 0 && Math.abs(subtotal + impuesto - total) <= 0.02 && (leido || Math.abs(impuesto - subtotal * tasa) <= 0.02)) {
        type = 'CCF'; if (!leido) tax = impuesto;
        notas.push('Esta factura trae el IVA separado del subtotal; se registró como crédito fiscal.');
      }
    }
    let deducido = false;   // el subtotal o el total no se leyeron: salieron de sumar las líneas, así que no prueban nada
    if (subtotal == null && type === 'CCF') { subtotal = suma; deducido = true; }
    if (total == null) { total = type === 'CCF' ? Math.round(((subtotal || 0) + (tax || 0)) * 100) / 100 : suma; faltan.push('total'); deducido = true; }
    // Un porcentaje mal leído (13 % leído como 3 %) nunca debe convertirse en un cobro de más: solo vale si coincide con el subtotal y el IVA del mismo documento.
    if (ivaPct != null && !(subtotal != null && tax != null && Math.abs(subtotal * ivaPct / 100 - tax) <= 0.02)) ivaPct = null;
    if (type === 'CCF' && tax == null) { tax = Math.round(subtotal * (Number.isFinite(Number(ivaCfg)) ? Number(ivaCfg) / 100 : IVA) * 100) / 100; if (deducido || Math.abs(subtotal + tax - total) > 0.02) faltan.push('IVA'); }   // si el IVA calculado cuadra con el total leído, no hay nada que avisar
    if (type !== 'CCF') { subtotal = total; tax = 0; }
    return { type, supplier, number, date, emergency: type !== 'CCF', source: origen || 'Documento', items, subtotal: subtotal == null ? 0 : subtotal, tax: tax == null ? 0 : tax, total, ivaPct, faltan, notas, deducido, filasDTE: hayDTE };
  }

  /** ¿Las líneas leídas suman lo que dice el documento? Es la mejor señal de que la lectura salió completa. */
  function cuadra(r) {
    if (!r || !r.items || !r.items.length || r.deducido) return false;
    const suma = Math.round(r.items.reduce((s, i) => s + i.total, 0) * 100) / 100, ref = r.type === 'CCF' ? r.subtotal : r.total;
    return !!ref && Math.abs(suma - ref) <= 0.02;
  }
  /**
   * Une varias lecturas del mismo documento (por ejemplo con distintos ajustes del OCR): una línea que una lectura se perdió
   * puede estar en otra. Se escoge el total que coincide con la suma de las líneas reunidas.
   */
  /** Dos nombres de producto leídos con ruido del OCR, ¿son el mismo producto? Se comparan sus palabras, tolerando una letra mal leída. */
  function similitud(a, b) {
    const ta = norm(a).split(' ').filter(w => w.length >= 3), tb = norm(b).split(' ').filter(w => w.length >= 3);
    if (!ta.length || !tb.length) return 0;
    let comunes = 0; for (const x of ta) if (tb.some(y => x === y || (x.length >= 5 && y.length >= 5 && distancia(x, y) <= 1))) comunes++;
    return comunes / Math.max(ta.length, tb.length);
  }
  /**
   * Une varias lecturas de un DTE. Cada pasada del OCR se equivoca en cosas distintas, así que cada producto se alinea entre las lecturas por su nombre
   * y la cantidad, el precio y el importe se votan (con más peso a las lecturas cuyas cuentas cuadran). Después el subtotal, el IVA y el total se escogen
   * entre los leídos de modo que sumen entre sí y con las líneas.
   */
  function unirDTE(lecturas, todas, ivaCfg) {
    const cents = x => Math.round(x * 100), exacta = it => Math.abs(it.qty * it.price - it.total) <= 0.006;
    const peso = r => 1 + (r.items.length ? r.items.filter(exacta).length / r.items.length : 0);
    const puntos = r => (cuadra(r) ? 100 : 0) + r.items.length * 10 + (r.total ? 2 : 0) + (r.date ? 1 : 0) + (r.number ? 1 : 0) + (r.supplier ? 1 : 0);
    const ord = lecturas.slice().sort((x, y) => y.items.length - x.items.length || peso(y) - peso(x));
    const grupos = [];
    ord.forEach((r, ri) => {
      const w = peso(r);
      for (const it of r.items) {
        let mejor = null, sim = 0;
        for (const g of grupos) { if (g.lect.has(ri)) continue; const v = similitud(g.filas[0].it.name, it.name); if (v >= 0.5 && v > sim) { mejor = g; sim = v; } }
        if (mejor) { mejor.filas.push({ it, w }); mejor.lect.add(ri); } else grupos.push({ filas: [{ it, w }], lect: new Set([ri]) });
      }
    });
    // Candidatos de cada producto: cada combinación distinta de cantidad e importe, con su puntaje (cuenta exacta + votos).
    for (const g of grupos) {
      const dist = new Map();
      for (const f of g.filas) { const k = f.it.qty + '|' + cents(f.it.total); if (!dist.has(k)) dist.set(k, { it: f.it, votos: 0 }); dist.get(k).votos += f.w; }
      g.cands = [...dist.values()].map(c => { const mejorPrecio = g.filas.filter(f => f.it.qty === c.it.qty && cents(f.it.total) === cents(c.it.total)).map(f => f.it).sort((x, y) => (exacta(y) - exacta(x)))[0]; return { it: mejorPrecio, puntaje: c.votos + (exacta(mejorPrecio) ? 4 : 0) }; }).sort((x, y) => y.puntaje - x.puntaje);
      const nombres = new Map(); for (const f of g.filas) { const k = norm(f.it.name); const e = nombres.get(k) || { w: 0, n: f.it.name }; e.w += f.w; nombres.set(k, e); }
      g.nombre = [...nombres.values()].sort((x, y) => y.w - x.w)[0].n;
    }
    const minApoyo = lecturas.length >= 3 ? 2 : 1;
    const base = grupos.filter(g => g.lect.size >= minApoyo), sueltos = grupos.filter(g => g.lect.size < minApoyo);
    // Totales leídos (no deducidos) y votados por valor.
    const votar = campo => { const m = new Map(); for (const r of todas) { const v = r[campo]; if (r.deducido && campo !== 'tax' || v == null || !(v > 0)) continue; const k = cents(v); m.set(k, (m.get(k) || 0) + peso(r)); } return [...m.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k / 100); };
    const subs = votar('subtotal'), taxes = votar('tax'), tots = votar('total');
    let elegidos = base.map(g => g.cands[0]);
    let sumaC = () => elegidos.reduce((a, c) => a + cents(c.it.total), 0);
    // El subtotal que coincide con las líneas elegidas; si ninguno coincide, se prueba otra combinación de candidatos (y de líneas sueltas) que sí lo logre.
    let objetivo = subs.find(v => Math.abs(cents(v) - sumaC()) <= 2);
    if (objetivo == null && subs.length) {
      let hallado = null, intentos = 0;
      const pool = base.concat(sueltos);
      const dfs = (i, acc, sel) => {
        if (hallado || intentos++ > 40000) return;
        if (i === pool.length) { const v = subs.find(x => Math.abs(cents(x) - acc) <= 2); if (v != null && sel.some(Boolean)) hallado = { v, sel: sel.slice() }; return; }
        const g = pool[i], esBase = base.includes(g);
        for (const c of g.cands.slice(0, 3)) { sel.push(c); dfs(i + 1, acc + cents(c.it.total), sel); sel.pop(); if (hallado) return; }
        if (!esBase) { sel.push(null); dfs(i + 1, acc, sel); sel.pop(); }
      };
      dfs(0, 0, []);
      if (hallado) { objetivo = hallado.v; elegidos = hallado.sel.filter(Boolean); }
    }
    const items = elegidos.map((c, i) => Object.assign({}, c.it, { name: (base.find(g => g.cands[0] === c) || grupos.find(g => g.cands.includes(c)) || {}).nombre || c.it.name }));
    const suma = Math.round(items.reduce((a, i) => a + i.total, 0) * 100) / 100;
    const mejor = lecturas.slice().sort((x, y) => puntos(y) - puntos(x))[0];
    const out = Object.assign({}, mejor, { items });
    const S = objetivo != null ? objetivo : (subs[0] != null ? subs[0] : suma);
    // IVA y total: la pareja que suma con el subtotal.
    const tasa = (mejor.ivaPct != null ? mejor.ivaPct : (Number.isFinite(Number(ivaCfg)) ? Number(ivaCfg) : IVA * 100)) / 100;
    let T = null, X = null;
    for (const t of tots) { const x = taxes.find(v => Math.abs(cents(S) + cents(v) - cents(t)) <= 2); if (x != null) { T = t; X = x; break; } }
    if (T == null && tots.length) { T = tots[0]; const d = Math.round((T - S) * 100) / 100; if (d > 0 && Math.abs(d - S * tasa) <= 0.02) X = d; }
    if (T == null) { X = taxes[0] != null ? taxes[0] : Math.round(S * tasa * 100) / 100; T = Math.round((S + X) * 100) / 100; }
    if (X == null) X = taxes[0] != null ? taxes[0] : Math.round(S * tasa * 100) / 100;
    out.subtotal = S; out.tax = X; out.total = T;
    out.deducido = !subs.length || !tots.length;
    for (const campo of ['supplier', 'number', 'date', 'ivaPct']) if (!out[campo]) out[campo] = (lecturas.slice().sort((x, y) => puntos(y) - puntos(x)).concat(todas).find(r => r[campo]) || {})[campo] || '';
    if (out.ivaPct != null && !(Math.abs(S * out.ivaPct / 100 - X) <= 0.02)) out.ivaPct = null;
    out.faltan = (mejor.faltan || []).filter(f => !(f === 'total' && tots.length) && !(f === 'productos' && items.length) && !(f === 'IVA' && Math.abs(cents(S) + cents(X) - cents(T)) <= 2));
    out.notas = [];
    return out;
  }
  function readTexts(textos, origen, ivaCfg) {
    const todas = textos.map(t => readText(t, origen, ivaCfg));
    if (todas.length === 1) return todas[0];
    // Si alguna lectura reconoció la tabla de un DTE, solo esas lecturas aportan productos: las demás (columnas desordenadas) inventarían líneas.
    const lecturas = todas.some(r => r.filasDTE) ? todas.filter(r => r.filasDTE) : todas;
    if (lecturas.length >= 2 && lecturas.every(r => r.filasDTE)) return unirDTE(lecturas, todas, ivaCfg);
    const puntos = r => (cuadra(r) ? 100 : 0) + r.items.length * 10 + (r.total ? 2 : 0) + (r.date ? 1 : 0) + (r.number ? 1 : 0) + (r.supplier ? 1 : 0);
    const orden = lecturas.slice().sort((a, b) => puntos(b) - puntos(a)), mejor = orden[0];
    if (cuadra(mejor)) return mejor;
    // Las líneas de las distintas lecturas se emparejan por importe y cantidad (el precio es lo que más se lee mal); de cada pareja gana la que cumple cantidad × precio.
    const hayLimpias = orden.some(o => o.items.some(x => nombreSano(x.name)));
    const exacta = it => Math.abs(it.qty * it.price - it.total) <= 0.006;
    const porClave = new Map();
    for (const r of orden) {
      const local = new Map();
      for (const it of r.items) { if (hayLimpias && !nombreSano(it.name)) continue; const k = Math.round(it.total * 100) + '|' + it.qty; if (!local.has(k)) local.set(k, []); local.get(k).push(it); }
      for (const [k, arr] of local) { const prev = porClave.get(k); if (!prev || arr.length > prev.length || (arr.length === prev.length && arr.filter(exacta).length > prev.filter(exacta).length)) porClave.set(k, arr); }
    }
    const items = [...porClave.values()].flat(), suma = Math.round(items.reduce((s, i) => s + i.total, 0) * 100) / 100;
    const unidos = Object.assign({}, mejor, { items });
    const totales = todas.filter(r => !r.deducido).map(r => mejor.type === 'CCF' ? r.subtotal : r.total).filter(Boolean);   // los totales salen de las etiquetas, no de las filas: valen en todas las lecturas
    const justo = totales.find(t => Math.abs(t - suma) <= 0.02);
    if (justo != null) { if (mejor.type === 'CCF') unidos.subtotal = justo; else { unidos.total = justo; unidos.subtotal = justo; } }
    // Si con el subtotal corregido el IVA ya no cuadra con el total, se toma el IVA de la lectura que sí cuadra.
    if (unidos.type === 'CCF' && unidos.subtotal != null && unidos.total && Math.abs(unidos.subtotal + (unidos.tax || 0) - unidos.total) > 0.02) {
      const t = todas.map(r => r.tax).find(v => v != null && v > 0 && Math.abs(unidos.subtotal + v - unidos.total) <= 0.02);
      if (t != null) unidos.tax = t;
    }
    for (const campo of ['supplier', 'number', 'date', 'ivaPct']) if (!unidos[campo]) unidos[campo] = (orden.concat(todas).find(r => r[campo]) || {})[campo] || '';
    if (unidos.ivaPct != null && !(unidos.subtotal != null && unidos.tax != null && Math.abs(unidos.subtotal * unidos.ivaPct / 100 - unidos.tax) <= 0.02)) unidos.ivaPct = null;
    unidos.faltan = (mejor.faltan || []).filter(f => !(f === 'total' && unidos.total) && !(f === 'productos' && items.length) && !(f === 'IVA' && unidos.total && Math.abs(unidos.subtotal + (unidos.tax || 0) - unidos.total) <= 0.02));
    unidos.notas = [...new Set(orden.flatMap(r => r.notas || []))].filter(n => items.some(i => n.startsWith(i.name + ':')));
    return unidos;
  }

  // ---------- Lectura del DTE (JSON del Ministerio de Hacienda) ----------
  function readDTE(j) {
    const id = j && j.identificacion, em = j && j.emisor, body = j && j.cuerpoDocumento, r = j && j.resumen;
    if (!id || !em || !Array.isArray(body) || !r) throw new Error('El archivo no tiene la estructura de un DTE.');
    if (!['01', '03'].includes(id.tipoDte)) throw new Error('Por ahora solo se leen facturas (01) y créditos fiscales (03).');
    const ccf = id.tipoDte === '03';
    return {
      type: ccf ? 'CCF' : 'CF', number: String(id.numeroControl || ''), date: id.fecEmi, supplier: em.nombre, source: 'JSON DTE',
      // El importe de la línea ya trae el descuento restado; el precio por unidad debe ser lo que se pagó, no el de lista, para que la cuenta cuadre y el costo sea el real.
      items: body.map(l => {
        const neto = Math.round(((+l.ventaNoSuj || 0) + (+l.ventaExenta || 0) + (+l.ventaGravada || 0)) * 100) / 100, desc = +l.montoDescu || 0;
        const it = { name: l.descripcion, unit: (String(l.descripcion).match(/\(([^)]*)\)/) || [])[1] || '', qty: l.cantidad, price: desc > 0 && l.cantidad > 0 ? Math.round(neto / l.cantidad * 10000) / 10000 : l.precioUni, total: neto };
        if (desc > 0 && l.precioUni > 0) { it.lista = l.precioUni; it.desc = desc; }
        return it;
      }),
      subtotal: ccf ? r.totalGravada : r.totalPagar,
      tax: ccf ? ((r.tributos || []).find(t => t.codigo === '20') || {}).valor || 0 : 0,
      total: r.totalPagar
    };
  }

  return { IVA, TOL, TIPOS, AJUSTES, c, money, norm, sup, parseUnit, productKey, nameKey, realUnitCost, validate, countsForHistory, audit, compraArriba, priceTable, emergencias, emergenciasPorProducto, enRango, priceSeries, readDTE, readText, readTexts, cuadra, nombreSano, optimize, simplexM, suggestDemand, ventanaVentas, existencias };
});
