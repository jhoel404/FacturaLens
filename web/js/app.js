/* FacturaLens: pantalla. La revisión corre en AWS (Lambda); aquí solo se muestra y se captura. */
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const { money, c, TIPOS } = Core;
  const API = String((window.CONFIG && window.CONFIG.api) || '').replace(/\/$/, '');
  const S = { compras: [], ajustes: Object.assign({}, Core.AJUSTES), plan: { demand: {}, cap: {}, quotes: {}, ship: {}, stock: {}, stockDate: {}, min: {}, free: {} }, sel: null, nuevo: null, ocupado: false, dias: 90, salidas: [], aviso: null };
  let lastFocus;

  // Espacio privado de este negocio: una llave al azar guardada en el navegador. Con "#e=llave" en el enlace se abre el mismo espacio en otro aparato.
  const LLAVE_OK = /^[a-f0-9]{32}$/;
  let espacioMem = null;
  const nuevaLlave = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
  function espacio() {
    if (espacioMem) return espacioMem;
    const m = /[#&]e=([a-f0-9]{32})/.exec(location.hash);
    let k = null;
    try { k = localStorage.getItem('fl_espacio'); } catch (e) { /* sin almacenamiento */ }
    if (m) { k = m[1]; history.replaceState(null, '', location.pathname + location.search); }
    if (!LLAVE_OK.test(k || '')) k = nuevaLlave();
    try { localStorage.setItem('fl_espacio', k); } catch (e) { /* se usa solo en esta pestaña */ }
    return (espacioMem = k);
  }
  async function api(path, opt) {
    opt = opt || {};
    let r;
    try {
      r = await fetch(API + path, { method: opt.method || 'GET', headers: { 'content-type': 'application/json', 'x-espacio': espacio() }, body: opt.body ? JSON.stringify(opt.body) : undefined });
    } catch (e) { throw new Error('No se pudo conectar con el servidor. Revisa tu internet e inténtalo otra vez.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'El servidor respondió con un error.');
    return j;
  }
  // Los avisos se quitan solos (4 s los de confirmación, 8 s los de error) o al tocarlos. Los de "trabajando…" (fijo) se quedan hasta que termina la tarea.
  let avisoT = 0;
  function aviso(t, err, fijo) {
    const s = $('status'); clearTimeout(avisoT);
    s.textContent = t || ''; s.className = err ? 'err' : '';
    if (t && !fijo) avisoT = setTimeout(() => { if (s.textContent === t) aviso(''); }, err ? 8000 : 4000);
  }
  async function tarea(msg, fn) {
    if (S.ocupado) return;
    S.ocupado = true; aviso(msg, false, true);
    try { await fn(); aviso(''); } catch (e) { aviso(e.message, true); } finally { S.ocupado = false; }
  }

  // ---------- pantallas ----------
  function ir(tab) {
    document.querySelectorAll('.tab').forEach(x => x.setAttribute('aria-selected', x.dataset.tab === tab));
    document.querySelectorAll('.panel').forEach(p => p.hidden = p.id !== 'p-' + tab);
    cerrarDetalle(); window.scrollTo({ top: 0 });
  }
  // Una compra leída o editada que aún no se guardó no se pierde al abrir otra: queda como borrador al inicio de la lista.
  function aparta() { if (S.nuevo) S.borrador = S.nuevo; S.nuevo = null; }
  function abrirDetalle() { $('detalle').classList.add('abierto'); $('detalle').scrollTop = 0; window.scrollTo({ top: 0 }); }
  function cerrarDetalle() { $('detalle').classList.remove('abierto'); }

  // ---------- datos ----------
  const firmaDe = j => JSON.stringify([j.compras, j.salidas, j.ajustes, j.plan, j.aviso]);
  let firma = '';
  async function cargar() { aplicar(await api('/compras')); }
  function aplicar(j) {
    firma = firmaDe(j);
    S.compras = j.compras; S.salidas = j.salidas || []; S.aviso = j.aviso || null; S.ajustes = j.ajustes; S.plan = Object.assign({ demand: {}, cap: {}, quotes: {}, ship: {}, stock: {}, stockDate: {}, min: {}, free: {} }, j.plan);
    if (S.sel && !S.compras.find(x => x.id === S.sel)) S.sel = null;
    if (!S.sel && !S.nuevo && S.compras.length) S.sel = S.compras[0].id;
    pintar();
  }

  // ---------- paginación (15 filas por página) ----------
  const POR_PAG = 15;
  S.pag = {};
  const cortar = (clave, lista, POR_PAG = 15) => {
    const n = lista.length, pags = Math.max(1, Math.ceil(n / POR_PAG));
    const pg = Math.min(Math.max(0, S.pag[clave] || 0), pags - 1); S.pag[clave] = pg;
    return { items: lista.slice(pg * POR_PAG, (pg + 1) * POR_PAG), html: n <= POR_PAG ? '' : `<nav class="pag" aria-label="Páginas"><button type="button" class="btn" data-pag="${clave}" data-dir="-1" ${pg === 0 ? 'disabled' : ''}>Anterior</button><span>Página ${pg + 1} de ${pags} · ${pg * POR_PAG + 1} a ${Math.min(n, (pg + 1) * POR_PAG)} de ${n}</span><button type="button" class="btn" data-pag="${clave}" data-dir="1" ${pg === pags - 1 ? 'disabled' : ''}>Siguiente</button></nav>` };
  };
  const repintarPag = { emg: () => precios(), fac: () => filas(), prec: () => precios(), vent: () => optEntradas(), prods: () => optEntradas(), env: () => optEntradas(), ped: () => optResultado() };

  // ---------- pintar ----------
  function pintar() { resumen(); hoja(); filas(); precios(); optEntradas(); pintarAviso(); $('a-iva').checked = !!S.ajustes.contribuyenteIVA; $('a-alza').value = S.ajustes.alzaPct; $('a-ivapct').value = S.ajustes.ivaPct != null ? S.ajustes.ivaPct : 13; }

  function resumen() {
    const pend = S.compras.filter(p => p.status === 'pendiente');
    const riesgo = pend.reduce((s, p) => s + (p.risk || 0), 0);
    const gasto = S.compras.filter(p => p.status !== 'rechazada').reduce((s, p) => s + c(p.total), 0);
    $('titular').textContent = riesgo > 0 ? `Tienes ${money(riesgo)} en riesgo en ${pend.length} ${pend.length === 1 ? 'compra' : 'compras'}.` : 'Antes de pagar, revisa lo que te cobran.';
    const kpi = (t, v, cls) => `<div class="kpi${cls ? ' ' + cls : ''}"><span>${t}</span><b>${v}</b></div>`;
    $('cuentas').innerHTML = kpi('Dinero en riesgo', money(riesgo), riesgo > 0 ? 'mal' : '') + kpi('Por revisar', pend.length) + kpi('Compras registradas', S.compras.length) + kpi('Total comprado (sin rechazadas)', money(gasto));
    inicioPanel(pend);
  }

  // Panel de Inicio: lo que hay que revisar y lo que se puede ahorrar, con los mismos datos y cálculos de las otras pantallas.
  function inicioPanel(pend) {
    const con = pend.filter(p => p.alerts.length).sort((x, y) => (y.risk || 0) - (x.risk || 0));
    const lista = con.length ? con : pend;
    $('atencion').innerHTML = lista.length
      ? '<ul class="aten">' + lista.slice(0, 5).map(p => `<li><button type="button" data-ver="${esc(p.id)}"><span><b>${esc(p.supplier)}</b><small>${esc(p.number || 'Sin número')} · ${fecha(p.date)}${p.alerts.length ? ' · ' + esc(p.alerts.join(', ')) : ' · Sin problemas'}</small></span><span class="monto-r">${p.risk > 0 ? money(p.risk) : ''}</span></button></li>`).join('') + '</ul>' + (lista.length > 5 ? `<button class="link" type="button" data-go="inv">Ver las ${lista.length} compras</button>` : '')
      : S.compras.length ? '<p class="vacio"><b>Todo al día.</b>No hay compras por revisar.</p>' : '<p class="vacio"><b>Aún no hay compras.</b>Sube una factura, escribe una compra o usa los datos de prueba de Ajustes.</p>';
    let ahorro = null;
    try { const prods = productos(); if (prods.some(p => p.demand > 0)) { const r = Core.optimize(prods, envios(), reglas()); if (r.feasible) ahorro = r.ahorro; } } catch (e) { ahorro = null; }
    $('ahorro-card').innerHTML = ahorro > 0
      ? `<div class="ahorro">Pagarías ${money(ahorro)} menos</div><p class="hint">Si compras donde conviene este mes, contando los envíos.</p><button class="btn main" type="button" data-go="opt">Ver a quién comprarle</button>`
      : ahorro === 0
        ? '<div class="ahorro">Ya compras al mejor precio</div><p class="hint">Con tus precios y envíos actuales, no hay un proveedor más barato.</p><button class="btn" type="button" data-go="opt">Ver el detalle</button>'
        : '<p class="hint">Dinos cuánto necesitas este mes y calculamos a qué proveedor conviene comprarle cada producto.</p><button class="btn main" type="button" data-go="opt">Calcular mi compra</button>';
    const vig = S.compras.filter(p => p.status !== 'rechazada'), fechas = vig.map(p => p.date).sort();
    $('r-gp').textContent = fechas.length ? `Todas las facturas guardadas (${vig.length}, sin las rechazadas), del ${fecha(fechas[0])} al ${fecha(fechas[fechas.length - 1])}.` : 'Sin facturas todavía.';
    const rg = rango();
    $('r-aho').textContent = `Con las compras del periodo que se estudia: ${S.dias ? 'últimos ' + S.dias + ' días' : 'todo el historial'} (del ${fecha(rg.desde)} al ${fecha(rg.hasta)}). Se cambia en Dónde comprar.`;
    const por = {}; S.compras.filter(p => p.status !== 'rechazada').forEach(p => { por[p.supplier] = (por[p.supplier] || 0) + c(p.total); });
    const top = Object.entries(por).sort((x, y) => y[1] - x[1]).slice(0, 6), tot = Object.values(por).reduce((s, v) => s + v, 0), mx = top.length ? top[0][1] : 1;
    $('gasto-prov').innerHTML = top.length ? '<ul class="gp">' + top.map(([n, v]) => `<li><span class="gp-n">${esc(n)}</span><span class="gp-v">${money(v)} <small>${(v / tot * 100).toFixed(0)} %</small></span><i style="width:${(v / mx * 100).toFixed(1)}%"></i></li>`).join('') + '</ul>' : '<p class="vacio">Cuando registres compras verás aquí a quién le compras más.</p>';
    const ult = [...S.compras].sort((x, y) => y.date.localeCompare(x.date)).slice(0, 5);
    $('ultimas').innerHTML = ult.length ? '<ul class="aten">' + ult.map(p => `<li><button type="button" data-ver="${esc(p.id)}"><span><b>${esc(p.supplier)}</b><small>${esc(p.number || 'Sin número')} · ${fecha(p.date)}</small></span><span class="monto-n">${money(c(p.total))}</span></button></li>`).join('') + '</ul>' : '<p class="vacio">Todavía no hay facturas.</p>';
    document.querySelectorAll('#p-inicio [data-go]').forEach(b => b.onclick = () => ir(b.dataset.go));
    document.querySelectorAll('#atencion [data-ver],#ultimas [data-ver]').forEach(b => b.onclick = () => { aparta(); S.sel = b.dataset.ver; pintar(); ir('inv'); abrirDetalle(); });
  }

  // "6 × 5 lb" cuando la unidad es un paquete (empieza con número) y "30 lb" cuando es una unidad suelta, para que no se lean como dos cantidades.
  const cantidadTxt = i => { const u = String(i.unit || '').trim(), q = fmt(i.qty); return !u ? esc(q) : /^[\d.,]+\s/.test(u) ? `${esc(q)} × ${esc(u)}` : `${esc(q)} ${esc(u)}`; };

  function hoja() {
    const el = $('hoja');
    const reg = S.nuevo ? S.nuevo.inv : S.compras.find(x => x.id === S.sel);
    if (!reg) { el.innerHTML = '<div class="vacio"><b>Todavía no hay compras.</b>Sube un DTE, escribe una compra o carga las compras de prueba para ver la revisión aquí.</div>'; return; }
    const res = S.nuevo ? S.nuevo.res : { alerts: reg.alerts, checks: reg.checks, risk: reg.risk };
    const malos = res.checks.filter(k => !k.ok).map(k => k.t);
    const marcada = n => malos.some(t => t.startsWith(n + ':'));
    const filasItems = reg.items.map(i => `<tr><td>${marcada(i.name) ? `<mark>${esc(i.name)}</mark>` : esc(i.name)}</td><td class="r nw">${cantidadTxt(i)}</td><td class="r nw">${money(c(i.price))}</td><td class="r">${money(c(i.total))}</td></tr>`).join('');
    const circ = (k, t) => res.alerts.includes(k) ? `<span class="circ">${t}</span>` : t;
    const sumas = reg.type === 'CCF'
      ? `<div><span>Subtotal</span><span>${circ('Subtotal no cuadra', money(c(reg.subtotal)))}</span></div><div><span>IVA ${reg.ivaPct != null ? String(Math.round(reg.ivaPct * 100) / 100) : String(Math.round(Number(S.ajustes.ivaPct != null ? S.ajustes.ivaPct : 13) * 100) / 100)} %</span><span>${circ(res.alerts.includes('IVA mal calculado') ? 'IVA mal calculado' : 'IVA distinto al configurado', money(c(reg.tax)))}</span></div><div class="tot"><span>Total</span><span>${circ('Total no cuadra', money(c(reg.total)))}</span></div>`
      : `<div class="tot"><span>Total pagado</span><span>${circ('Total no cuadra', money(c(reg.total)))}</span></div>`;
    const buenas = res.checks.filter(k => k.ok), malas = res.checks.filter(k => !k.ok);
    const notas = malas.map(k => `<li class="mal">${esc(k.t)}</li>`).join('') + (buenas.length ? `<li class="oks"><details><summary>${malas.length ? '' : 'Todo en orden: '}${buenas.length} ${buenas.length === 1 ? 'revisión correcta' : 'revisiones correctas'}</summary><ul>${buenas.map(k => `<li>${esc(k.t)}</li>`).join('')}</ul></details></li>` : '');
    const sello = res.alerts.length ? '<span class="sello">Revisar</span>' : '<span class="sello ok">Sin problemas</span>';
    const riesgo = res.risk > 0 ? `<p style="margin-top:12px">Dinero en riesgo: <mark><b>${money(res.risk)}</b></mark></p>` : '';
    const nota = { aprobada: 'Aprobada: ya la revisaste y está bien para pagar.', rechazada: 'Rechazada: no cuenta en el gasto ni en los promedios de precios.' }[reg.status];
    const estado = !S.nuevo && nota ? `<p class="hint" style="margin:8px 0 0"><b>${esc(nota)}</b></p>` : '';
    const st = reg.status, b = (acc, txt, main) => `<button class="btn${main ? ' main' : ''}" data-acc="${acc}">${txt}</button>`;
    const botones = S.nuevo
      ? `<button class="btn main" id="h-guardar">${S.nuevo.editId ? 'Guardar cambios' : 'Guardar compra'}</button><button class="btn" id="h-descartar">${S.nuevo.editId ? 'Cancelar cambios' : 'Descartar'}</button>`
      : [st === 'aprobada' ? '' : b('aprobada', 'Aprobar', st !== 'rechazada'), st === 'rechazada' ? '' : b('rechazada', 'Rechazar'), st === 'aprobada' || st === 'rechazada' ? b('revisar', 'Volver a revisar') : '', b('editar', 'Editar'), b('borrar', 'Eliminar')].join('');
    const emerg = reg.emergency ? ' · compra de emergencia' : '';
    el.innerHTML = `<div class="h-top"><div><h2>${esc(reg.supplier)}</h2><small>${esc(TIPOS[reg.type])}${emerg} · ${fecha(reg.date)}${S.nuevo ? ' · sin guardar' : ''}</small></div><div class="num">${esc(reg.number || 'Sin número')}</div></div>
      <div class="scroll"><table><thead><tr><th>Producto</th><th class="r">Cantidad</th><th class="r">Precio</th><th class="r">Importe</th></tr></thead><tbody>${filasItems}</tbody></table></div>
      <div class="sumas">${sumas}</div>${riesgo}${estado}<ul class="notas">${notas}</ul>
      <div class="pie"><div class="btns">${botones}</div>${sello}</div>`;
    if (S.nuevo) { $('h-guardar').onclick = guardarNuevo; $('h-descartar').onclick = () => { S.nuevo = null; S.borrador = null; pintar(); }; }
    else el.querySelectorAll('[data-acc]').forEach(b => b.onclick = () => accion(reg.id, b.dataset.acc));
  }

  function filas() {
    const q = Core.norm($('q').value), est = $('f-est').value, prov = $('f-prov').value, desde = $('f-desde').value, hasta = $('f-hasta').value;
    // El selector de proveedores se rehace con los proveedores que hay, conservando lo elegido.
    const provs = [...new Map(S.compras.map(p => [Core.sup(p.supplier), p.supplier])).entries()].sort((x, y) => x[1].localeCompare(y[1]));
    $('f-prov').innerHTML = '<option value="">Todos</option>' + provs.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('');
    if (provs.some(([k]) => k === prov)) $('f-prov').value = prov;
    const lista = S.compras.filter(p => (!q || Core.norm([p.supplier, p.number, ...p.items.map(i => i.name)].join(' ')).includes(q))
      && (!est || (est === 'alerta' ? p.status === 'pendiente' && p.alerts.length : est === 'emergencia' ? p.emergency && p.status !== 'rechazada' : p.status === est))
      && (!$('f-prov').value || Core.sup(p.supplier) === $('f-prov').value)
      && Core.enRango(p, { desde, hasta }));
    const hay = q || est || $('f-prov').value || desde || hasta;
    $('f-resumen').textContent = hay ? `Mostrando ${lista.length} de ${S.compras.length} compras · suma ${money(lista.filter(p => p.status !== 'rechazada').reduce((s, p) => s + c(p.total), 0))} (sin contar las rechazadas).` : '';
    $('f-limpiar').hidden = !hay;
    const firmaF = [q, est, prov, desde, hasta].join('|'); if (firmaF !== S.firmaF) { S.firmaF = firmaF; S.pag.fac = 0; }
    const pgF = cortar('fac', lista); $('pag-fac').innerHTML = pgF.html;
    const bor = S.nuevo || S.borrador;
    const filaBor = bor && S.pag.fac === 0 ? `<tr data-borrador="1" data-id="borrador" class="borrador${S.nuevo ? ' sel' : ''}"><td><button class="link" style="color:inherit;font-weight:700" type="button">${esc(bor.inv.number || 'Sin número')}</button><span class="tipo">${bor.inv.type}</span></td><td>${esc(bor.inv.supplier)}</td><td>${fecha(bor.inv.date)}</td><td class="r">${money(c(bor.inv.total))}</td><td><span class="etq nota2">${bor.editId ? 'Cambios sin guardar' : 'Sin guardar'}</span></td></tr>` : '';
    $('rows').innerHTML = filaBor + pgF.items.map(p => {
      const et = p.status === 'aprobada' ? '<span class="etq ok">Aprobada</span>' : p.status === 'rechazada' ? '<span class="etq nota2">Rechazada</span>' : p.alerts.length ? `<span class="etq">${esc(p.alerts.join(', '))}</span>` : '<span class="etq ok">Sin problemas</span>';
      return `<tr data-id="${esc(p.id)}" class="${!S.nuevo && p.id === S.sel ? 'sel' : ''}"><td><button class="link" style="color:inherit;font-weight:700" data-ver="${esc(p.id)}">${esc(p.number || 'Sin número')}</button><span class="tipo">${p.type}</span></td><td>${esc(p.supplier)}</td><td>${fecha(p.date)}</td><td class="r">${money(c(p.total))}</td><td>${et}</td></tr>`;
    }).join('') || (filaBor ? '' : '<tr><td colspan="5" class="vacio">No hay compras que mostrar.</td></tr>');
    $('rows').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => { if (tr.dataset.borrador) { if (!S.nuevo) { S.nuevo = S.borrador; S.borrador = null; } } else { aparta(); S.sel = tr.dataset.id; } pintar(); abrirDetalle(); });
  }

  function precios() {
    const t = Core.priceTable(S.compras, S.ajustes), keys = Object.keys(t).sort((a, b) => t[a].name.localeCompare(t[b].name));
    // El producto que se ve abajo es el que se toca en la tabla; si no hay uno elegido (o ya no existe), el primero.
    const sel = { value: keys.includes(S.prodSel) ? S.prodSel : (keys[0] || '') }; S.prodSel = sel.value;
    const pgP = cortar('prec', keys);
    const lastBy = k => Object.values(t[k].bySup).map(sp => ({ s: sp.supplier, v: sp.points[sp.points.length - 1].unitCost })).sort((x, y) => x.v - y.v);
    $('prec-res').innerHTML = keys.length ? `<div class="scroll"><table class="tprec"><thead><tr><th>Producto</th><th>Más barato</th><th class="r">Más caro</th><th class="r">Diferencia</th></tr></thead><tbody>${pgP.items.map(k => { const l = lastBy(k), a = l[0], z = l[l.length - 1]; const dif = l.length > 1 ? `<span class="dif${z.v / a.v - 1 > 0.1 ? ' alto' : ''}">+${((z.v / a.v - 1) * 100).toFixed(0)} %</span>` : '<span class="nota2">Un solo proveedor</span>';
      return `<tr data-k="${esc(k)}" class="${k === sel.value ? 'sel' : ''}" tabindex="0"><td data-l="Producto"><b>${esc(t[k].name)}</b><small>por ${esc(t[k].base)}</small></td><td data-l="Más barato">${esc(a.s)}<small>$${a.v.toFixed(2)}</small></td><td class="r" data-l="Más caro">${l.length > 1 ? esc(z.s) + '<small>$' + z.v.toFixed(2) + '</small>' : '—'}</td><td class="r" data-l="Diferencia">${dif}</td></tr>`; }).join('')}</tbody></table></div>${pgP.html}` : '<p class="vacio">Aún no hay precios para comparar.</p>';
    $('prec-res').querySelectorAll('tr[data-k]').forEach(tr => { const go = () => { S.prodSel = tr.dataset.k; precios(); $('hist').scrollIntoView({ behavior: 'smooth', block: 'start' }); }; tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); }; });
    const em = Core.emergenciasPorProducto(Core.emergencias(S.compras, S.ajustes)), pgE = cortar('emg', em, 6);
    const vsNormal = r => r.pct == null ? 'sin precio normal para comparar' : `${r.pct > 0 ? '+' : ''}${r.pct.toFixed(0)} % ${r.deOtros ? 'vs otros proveedores' : 'vs su promedio normal'} ($${r.ref.toFixed(2)})`;
    const pct = v => `${v > 0 ? '+' : ''}${v.toFixed(0)} %`;
    // Gráfica de líneas con ejes: precios en dólares a la izquierda (con líneas guía), fechas abajo (a su distancia real) y el valor escrito en los puntos.
    const grafica = g => {
      const W = 560, H = 190, L = 48, R = 34, T = 22, B = 30, v = g.compras.map(x => x.unitCost), t = g.compras.map(x => Date.parse(x.date + 'T00:00:00Z'));
      let lo = Math.min(...v), hi = Math.max(...v); if (hi - lo < 0.005) { lo = lo * 0.9; hi = hi * 1.1 + 0.01; }
      const rawStep = (hi - lo) / 3, mag = Math.pow(10, Math.floor(Math.log10(rawStep))), paso = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= rawStep) || rawStep;
      const y0 = Math.floor(lo / paso) * paso, y1 = Math.ceil(hi / paso) * paso, ticks = []; for (let q = y0; q <= y1 + paso / 2; q += paso) ticks.push(Math.round(q * 1e6) / 1e6);
      const dec = paso < 0.1 ? 3 : 2, t0 = t[0], t1 = t[t.length - 1];
      const X = i => t1 === t0 ? (L + W - R) / 2 : L + (t[i] - t0) / (t1 - t0) * (W - L - R), Y = q => T + (1 - (q - y0) / (y1 - y0)) * (H - T - B);
      const corto = d => { const q = d.split('-'); return new Date(t0).getUTCFullYear() === new Date(t1).getUTCFullYear() ? q[2] + '/' + q[1] : q[2] + '/' + q[1] + '/' + q[0].slice(2); };
      // Fechas del eje: las compras, saltando las que quedarían encimadas.
      const ejeX = []; g.compras.forEach((c2, i) => { if (!ejeX.length || X(i) - X(ejeX[ejeX.length - 1]) >= 54) ejeX.push(i); }); if (ejeX[ejeX.length - 1] !== v.length - 1) { if (X(v.length - 1) - X(ejeX[ejeX.length - 1]) < 54) ejeX.pop(); ejeX.push(v.length - 1); }
      // Valores escritos: todos si son pocos; si no, primero, último, mínimo y máximo. Nunca dos textos encimados.
      const quiere = new Set(v.length <= 12 ? v.map((q, i) => i) : [0, v.length - 1, v.indexOf(Math.min(...v)), v.indexOf(Math.max(...v))]), pon = [];
      [...quiere].sort((a, b2) => a - b2).forEach(i => { if (pon.length && X(i) - X(pon[pon.length - 1]) < 38) { if (i === v.length - 1) pon.pop(); else return; } pon.push(i); });
      const linea = v.map((q, i) => X(i).toFixed(1) + ',' + Y(q).toFixed(1)).join(' ');
      return `<svg class="graf" viewBox="0 0 ${W} ${H}" role="img" aria-label="Costo por ${esc(g.base)} de ${esc(g.name)} en ${esc(g.supplier)}: ${v.length} compras, de $${v[0].toFixed(2)} a $${v[v.length - 1].toFixed(2)}">
        ${ticks.map(q => `<line class="gl" x1="${L}" x2="${W - R}" y1="${Y(q).toFixed(1)}" y2="${Y(q).toFixed(1)}"/><text class="ge" x="${L - 6}" y="${(Y(q) + 3.5).toFixed(1)}" text-anchor="end">$${q.toFixed(dec)}</text>`).join('')}
        <line class="gx" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>
        ${ejeX.map(i => `<line class="gl" x1="${X(i).toFixed(1)}" x2="${X(i).toFixed(1)}" y1="${H - B}" y2="${H - B + 4}"/><text class="ge" x="${Math.min(Math.max(X(i), L + 12), W - 22).toFixed(1)}" y="${H - B + 16}" text-anchor="middle">${corto(g.compras[i].date)}</text>`).join('')}
        ${v.length > 1 ? `<polyline class="gp" points="${linea}"/>` : ''}
        ${v.map((q, i) => `<circle class="gc${i === v.length - 1 ? ' ult' : ''}" cx="${X(i).toFixed(1)}" cy="${Y(q).toFixed(1)}" r="${i === v.length - 1 ? 4 : 3}"><title>${fecha(g.compras[i].date)}: $${q.toFixed(2)}</title></circle>`).join('')}
        ${pon.map(i => `<text class="gv${i === v.length - 1 ? ' ult' : ''}" x="${Math.min(Math.max(X(i), L + 14), W - R - 14).toFixed(1)}" y="${(Y(v[i]) - 8).toFixed(1)}" text-anchor="middle">$${v[i].toFixed(2)}</text>`).join('')}
      </svg>`;
    };
    const subieron = em.filter(g => g.cambioAnt != null && g.cambioAnt > 10).length;
    $('emg-res').textContent = em.length ? `${em.length} ${em.length === 1 ? 'producto' : 'productos'}${subieron ? ` · ${subieron} ${subieron === 1 ? 'subió' : 'subieron'} más de 10 % frente a la compra anterior` : ''}` : 'Ninguna marcada';
    $('emg-sec').hidden = !em.length;
    $('emerg').innerHTML = em.length ? '<div class="emgl">' + pgE.items.map(g => g.n === 1 ? `<div class="emg-uno"><span class="emg-n"><b>${esc(g.name)}</b><small>${esc(g.supplier)} · 1 compra · por ${esc(g.base)} · ${esc(g.ult.number || 'Sin número')}</small></span><span class="emg-c"><b class="emg-u">$${g.ult.unitCost.toFixed(2)}</b><small>${fecha(g.ult.date)} · ${vsNormal(g.ult)}</small></span></div>` : `<details class="emg"><summary><span class="emg-n"><b>${esc(g.name)}</b><small>${esc(g.supplier)} · ${g.n} ${g.n === 1 ? 'compra' : 'compras'} · por ${esc(g.base)}</small></span><span class="emg-g">${grafica(g)}</span><span class="emg-c"><b class="emg-u">$${g.ult.unitCost.toFixed(2)}</b><small>última compra, ${fecha(g.ult.date)}</small>${g.cambioAnt == null ? '<small>Una sola compra</small>' : `<span class="dif${g.cambioAnt > 10 ? ' alto' : ''}">${pct(g.cambioAnt)} vs $${g.ant.unitCost.toFixed(2)}</span><small>${pct(g.cambio)} desde la primera (${fecha(g.pri.date)})</small>`}</span></summary><div class="emg-lista"><table class="tprec"><thead><tr><th>Fecha</th><th>Factura</th><th class="r">Cantidad</th><th class="r">Costo por unidad</th><th class="r">Frente a lo normal</th></tr></thead><tbody>${g.compras.slice().reverse().map(r => `<tr><td data-l="Fecha">${fecha(r.date)}</td><td data-l="Factura">${esc(r.number || 'Sin número')}</td><td class="r" data-l="Cantidad">${fmt(r.qty)}</td><td class="r" data-l="Costo por unidad">$${r.unitCost.toFixed(2)}</td><td class="r" data-l="Frente a lo normal"><small>${vsNormal(r)}</small></td></tr>`).join('')}</tbody></table></div></details>`).join('') + '</div>' + pgE.html : '<p class="vacio">No has marcado compras de emergencia.</p>';
    const p = t[sel.value];
    if (!p) { $('hist').innerHTML = '<p class="vacio">Aún no hay precios para comparar.</p>'; return; }
    const d = Core.priceSeries(S.compras, S.ajustes, sel.value);
    const rows = d.series.map(s => {
      const ult = s.points[s.points.length - 1], pct = s.avg ? (ult.unitCost / s.avg - 1) * 100 : null;
      const sola = s.points.length < 2;
      return { supplier: s.supplier, ult, avg: sola ? null : s.avg, limit: sola ? null : s.limit, pct: sola ? null : pct, hist: s.points.map(x => x.unitCost), n: new Set(s.points.map(x => x.date)).size };
    }).sort((x, y) => x.ult.unitCost - y.ult.unitCost);
    const COL = ['#1a2744', '#6b7fa3', '#b7791f', '#7b5ea7', '#2a8aa8', '#8a5a44'];
    const min = Math.min(...rows.filter(r => !r.ult.emergency).map(r => r.ult.unitCost));
    const baratoR = rows.find(r => !r.ult.emergency && r.ult.unitCost === min), colDe = new Map();
    let ci = 0; rows.forEach(r => colDe.set(r.supplier, r === baratoR ? '#1f9d6b' : COL[ci++ % COL.length]));
    const etiqueta = r => r.ult.alza ? `<span class="tag alza">Alza +${r.pct.toFixed(1)} %</span>` : r.ult.emergency ? '<span class="tag emerg">Emergencia</span>' : r.avg == null ? '<span class="tag">Una sola compra</span>' : '<span class="tag ok">Precio normal</span>';
    // Una línea por proveedor sobre los mismos ejes: así se ve quién es más barato y cuándo subió cada uno.
    const graficaProv = () => {
      const W = Math.max(300, Math.min(640, ($('hist').clientWidth || 640) - 44)), H = W < 480 ? 210 : 230, L = 50, R = 14, T = 14, B = 30;
      // Un punto por proveedor y día: si en la misma fecha compraste varias presentaciones, se promedia.
      const pts = d.series.flatMap(s => { const dia = {}; s.points.forEach(q => { (dia[q.date] = dia[q.date] || []).push(q); }); return Object.keys(dia).sort().map(f => { const g = dia[f]; return { s: s.supplier, v: g.reduce((a, q) => a + q.unitCost, 0) / g.length, t: Date.parse(f + 'T00:00:00Z'), date: f, alza: g.some(q => q.alza), em: g.every(q => q.emergency) }; }); });
      const vs = pts.map(q => q.v), ts = pts.map(q => q.t), t0 = Math.min(...ts), t1 = Math.max(...ts);
      let lo = Math.min(...vs), hi = Math.max(...vs); if (hi - lo < 0.005) { lo = lo * 0.9; hi = hi * 1.1 + 0.01; }
      const rawStep = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(rawStep))), paso = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= rawStep) || rawStep;
      const y0 = Math.floor(lo / paso) * paso, y1 = Math.ceil(hi / paso) * paso, ticks = []; for (let q = y0; q <= y1 + paso / 2; q += paso) ticks.push(Math.round(q * 1e6) / 1e6);
      const dec = paso < 0.1 ? 3 : 2;
      const X = t => t1 === t0 ? (L + W - R) / 2 : L + (t - t0) / (t1 - t0) * (W - L - R), Y = q => T + (1 - (q - y0) / (y1 - y0)) * (H - T - B);
      const mismoAnio = new Date(t0).getUTCFullYear() === new Date(t1).getUTCFullYear();
      const corto = date => { const q = date.split('-'); return mismoAnio ? q[2] + '/' + q[1] : q[2] + '/' + q[1] + '/' + q[0].slice(2); };
      const fechas = [...new Set(pts.map(q => q.date))].sort(), ejeX = [];
      fechas.forEach(f => { const x = X(Date.parse(f + 'T00:00:00Z')); if (!ejeX.length || x - ejeX[ejeX.length - 1].x >= 54) ejeX.push({ f, x }); });
      const resumen = rows.map(r => `${r.supplier} $${r.ult.unitCost.toFixed(2)}`).join(', ');
      return `<svg class="graf grafprov" viewBox="0 0 ${W} ${H}" role="img" aria-label="Costo por ${esc(p.base)} de ${esc(p.name)} en el tiempo, una línea por proveedor. Último precio: ${esc(resumen)}">
        ${ticks.map(q => `<line class="gl" x1="${L}" x2="${W - R}" y1="${Y(q).toFixed(1)}" y2="${Y(q).toFixed(1)}"/><text class="ge" x="${L - 6}" y="${(Y(q) + 3.5).toFixed(1)}" text-anchor="end">$${q.toFixed(dec)}</text>`).join('')}
        <line class="gx" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>
        ${ejeX.map(e => `<line class="gl" x1="${e.x.toFixed(1)}" x2="${e.x.toFixed(1)}" y1="${H - B}" y2="${H - B + 4}"/><text class="ge" x="${Math.min(Math.max(e.x, L + 12), W - R - 10).toFixed(1)}" y="${H - B + 16}" text-anchor="middle">${corto(e.f)}</text>`).join('')}
        ${rows.map(r => { const c = colDe.get(r.supplier), ps = pts.filter(q => q.s === r.supplier); return `<g style="--c:${c}">${ps.length > 1 ? `<polyline class="gpl" points="${ps.map(q => X(q.t).toFixed(1) + ',' + Y(q.v).toFixed(1)).join(' ')}"/>` : ''}${ps.map(q => `<circle class="gcp${q.alza ? ' alza' : ''}${q.em ? ' em' : ''}" cx="${X(q.t).toFixed(1)}" cy="${Y(q.v).toFixed(1)}" r="${q.alza ? 4.5 : 3.2}"><title>${esc(r.supplier)}, ${fecha(q.date)}: $${q.v.toFixed(2)}${q.alza ? ' (alza)' : q.em ? ' (emergencia)' : ''}</title></circle>`).join('')}</g>`; }).join('')}
      </svg>`;
    };
    $('hist').innerHTML = `<div class="hojaprecios"><h3>${esc(p.name)}: lo que pagaste en cada lugar, por ${esc(p.base)}</h3>
      ${d.series.some(s => s.points.length > 1) ? graficaProv() : ''}
      <div class="scroll"><table class="tprec tprov"><thead><tr><th>Proveedor</th><th class="r">Último precio</th><th class="r">Promedio normal</th><th class="r">Estado</th></tr></thead><tbody>${rows.map(r => `<tr><td data-l="Proveedor"><span class="pt" style="background:${colDe.get(r.supplier)}"></span><b>${esc(r.supplier)}</b>${r === baratoR && rows.length > 1 ? ' <span class="tag ok">El más barato</span>' : ''}<small>${r.n} ${r.n === 1 ? 'compra' : 'compras'}, última ${fecha(r.ult.date)}</small></td><td class="r" data-l="Último precio"><b>$${r.ult.unitCost.toFixed(2)}</b></td><td class="r" data-l="Promedio normal">${r.avg ? '$' + r.avg.toFixed(2) : '<span class="nota2">Aún sin promedio</span>'}</td><td class="r" data-l="Estado">${etiqueta(r)}</td></tr>`).join('')}</tbody></table></div>
      <p class="hint">El punto rojo es una compra con alza de precio (desde ${fmt(d.alzaPct)} % sobre tu promedio normal).</p></div>`;
  }


  // ---------- compras óptimas ----------
  const ETQ = { kg: ['kg', 'kg'], g: ['g', 'g'], l: ['litro', 'litros'], ml: ['ml', 'ml'], gal: ['galón', 'galones'], lb: ['libra', 'libras'], oz: ['onza', 'onzas'], qq: ['quintal', 'quintales'], u: ['unidad', 'unidades'], docena: ['docena', 'docenas'] };
  const uni = (label, n) => { const one = Math.abs(n - 1) < 0.006; if (/^\d/.test(label)) return (one ? 'paquete de ' : 'paquetes de ') + label; return (ETQ[label] || ['unidad', 'unidades'])[one ? 0 : 1]; };
  const fmt = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  function fecha(d) { const p = String(d || '').split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(d || ''); }
  const _fechaVieja = d => { const p = String(d || '').split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(d || ''); };
  const ck = (k, s) => k + '||' + Core.sup(s);
  let guardaPlan;

  const r2 = n => Math.round(n * 100) / 100, r4 = n => Math.round(n * 10000) / 10000;

  // Periodo que estudia "Compras óptimas": se cuenta hacia atrás desde hoy; "Todo el historial" no pone límite de inicio.
  const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  function rango() {
    const hasta = hoyISO();
    if (!S.dias) return { hasta, desde: S.compras.map(p => p.date).sort()[0] || hasta };
    const d = new Date(); d.setDate(d.getDate() - S.dias);
    return { hasta, desde: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` };
  }
  function notaPeriodo() {
    const rg = rango(), validas = S.compras.filter(p => Core.countsForHistory(p)), dentro = validas.filter(p => Core.enRango(p, rg)).length, fuera = validas.length - dentro;
    $('periodo-nota').textContent = `Se usan las ${dentro} ${dentro === 1 ? 'compra' : 'compras'} entre el ${fecha(rg.desde)} y el ${fecha(rg.hasta)}${fuera ? `; ${fuera} más antiguas no cuentan para el precio ni para lo que necesitas` : ''}. La cantidad sugerida es el promedio mensual de ese periodo.`;
  }
  // El conteo que escribe el negocio se guarda con su fecha (como número AAAAMMDD, porque el plan solo guarda números).
  const fechaNum = iso => Number(String(iso).replace(/-/g, ''));
  const numFecha = n => String(n).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  function conteos() {
    const out = {}, st = S.plan.stock || {}, fe = S.plan.stockDate || {};
    for (const k of Object.keys(st)) out[k] = { qty: st[k], date: fe[k] ? numFecha(fe[k]) : hoyISO() };
    return out;
  }
  function productos() {
    const rg = rango(), tabla = Core.priceTable(S.compras, S.ajustes, rg), sug = Core.suggestDemand(S.compras, rg, S.salidas), ex = Core.existencias(S.compras, S.salidas, conteos()), out = [];
    for (const k of Object.keys(tabla)) {
      const t = tabla[k];
      const pu0 = Core.parseUnit(Object.values(t.bySup).map(sp => sp.points[sp.points.length - 1]).sort((x, y) => y.date.localeCompare(x.date))[0].unit), redondo = v => Math.round(Core.compraArriba(v / pu0.f) * pu0.f * 1e6) / 1e6, sugR = sug[k] ? redondo(sug[k]) : 0;
      // Lo que necesitas y lo sugerido siempre van en unidades enteras (0.5 si es menos de una), también si quedó guardado un decimal de antes.
      const necesita = S.plan.demand[k] != null ? redondo(S.plan.demand[k]) : sugR, e = ex[k] || { modo: 'sin-ventas', stock: 0 }, existencia = e.stock, demanda = Math.max(0, necesita - existencia);
      const ofertas = Object.values(t.bySup).map(sp => {
        const ult = sp.points[sp.points.length - 1], q = S.plan.quotes[ck(k, sp.supplier)];
        return { supplier: sp.supplier, price: q != null ? q : ult.unitCost, cotizado: q != null, fuente: ult, cap: S.plan.cap[ck(k, sp.supplier)] };
      });
      const reciente = Object.values(t.bySup).map(sp => ({ s: sp.supplier, p: sp.points[sp.points.length - 1] })).sort((x, y) => y.p.date.localeCompare(x.p.date))[0];
      const pu = Core.parseUnit(reciente.p.unit);
      out.push({ key: k, name: t.name, base: t.base, f: pu.f, label: pu.label, entero: true, demand: demanda, need: necesita, stock: existencia, ex: e, deVentas: S.salidas.some(s => s.key === k && Core.enRango(s, rg)), sugerida: sugR, usual: reciente.s, offers: ofertas });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  const reglas = () => { const r = { min: {}, free: {} }; S.compras.forEach(p => { const k = Core.sup(p.supplier); r.min[p.supplier] = (S.plan.min || {})[k] || 0; r.free[p.supplier] = (S.plan.free || {})[k] || 0; }); return r; };
  const envios = () => { const e = {}; S.compras.forEach(p => { e[p.supplier] = S.plan.ship[Core.sup(p.supplier)] || 0; }); return e; };

  // Un botón con el valor actual que se vuelve una caja solo cuando quieres cambiarlo.
  const chip = (attr, clave, f, txt, valor, ayuda) => `<button type="button" class="chip" data-edit="${attr}" data-k="${esc(clave)}" data-f="${f}" data-v="${valor == null ? '' : valor}" ${ayuda ? `aria-label="${esc(ayuda)}"` : ''}>${txt}</button>`;
  const dinero = n => money(c(n));

  // ---------- ventas o uso ----------
  function ventas(prods) {
    const sel = $('v-prod'), prev = sel.value;
    sel.innerHTML = prods.map(p => `<option value="${esc(p.key)}">${esc(p.name)}</option>`).join('');
    if (prods.some(p => p.key === prev)) sel.value = prev;
    const act = prods.find(p => p.key === sel.value);
    $('v-uni').textContent = act ? '(en ' + uni(act.label, 2) + ')' : '';
    if (!$('v-fecha').value) $('v-fecha').value = hoyISO();
    const por = Object.fromEntries(prods.map(p => [p.key, p]));
    const pgV = cortar('vent', [...S.salidas].sort((x, y) => y.date.localeCompare(x.date))); $('pag-vent').innerHTML = pgV.html;
    const lista = pgV.items;
    $('v-lista').innerHTML = lista.map(s => { const p = por[s.key]; return `<li><span class="prov">${esc(p ? p.name : s.key)}</span><span>${p ? fmt(s.qty / p.f) + ' ' + uni(p.label, s.qty / p.f) : fmt(s.qty)}</span><small>${fecha(s.date)} · <button type="button" class="chip" data-vquitar="${esc(s.id)}">quitar</button></small></li>`; }).join('') || '<li><small>Aún no registras ventas. Se usa lo que compraste.</small></li>';
  }
  function guardarSalidas() { return api('/salidas', { method: 'PUT', body: { salidas: S.salidas } }).then(j => { S.salidas = j.salidas; }).catch(e => aviso(e.message, true)); }
  function agregarSalida() {
    const prods = productos(), p = prods.find(x => x.key === $('v-prod').value), v = Number(String($('v-qty').value).trim().replace(',', '.')), d = $('v-fecha').value;
    if (!p || !(v > 0) || !d) { aviso('Elige el producto, escribe una cantidad mayor que cero y la fecha.', true); return false; }
    const msg = `Se agregó ${fmt(v)} ${uni(p.label, v)} de ${p.name} a lo que vendiste.`;
    aviso(msg);
    S.salidas.push({ id: Date.now().toString(36), date: d, key: p.key, qty: r4(v * p.f) });
    $('v-qty').value = ''; guardarSalidas().then(() => { optEntradas(); optResultado(); resumen(); }); optEntradas(); optResultado(); resumen();
    return true;
  }

  // Una línea que explica de dónde sale la existencia, para que el número no parezca magia.
  const vasA = p => Core.compraArriba(p.demand / p.f);
  function explicaExistencia(p) {
    const e = p.ex, en = q => `${fmt(q / p.f)} ${uni(p.label, q / p.f)}`;
    if (e.modo === 'conteo') return `Tu conteo del ${fecha(e.desde)}: ${en(e.base)}${e.comprado ? ' + compraste ' + en(e.comprado) : ''}${e.vendido ? ' − vendiste ' + en(e.vendido) : ''}${e.comprado || e.vendido ? ' = <b>' + en(e.stock) + '</b>' : ''}. Borra el número para volver al cálculo automático.`;
    if (e.modo === 'calculo') return `Calculado: compraste ${en(e.comprado)} y vendiste ${en(e.vendido)} desde el ${fecha(e.desde)} = <b>${en(e.stock)}</b>.${e.negativo ? ' Vendiste más de lo que consta como comprado: puede faltar registrar una compra.' : ''} Escribe tu conteo real para corregirlo.`;
    return 'Sin ventas registradas no se puede calcular. Registra tus ventas arriba o escribe lo que tienes.';
  }

  function optEntradas() {
    notaPeriodo();
    const prods = productos(), cont = $('opt-in'), vv = Core.ventanaVentas(S.salidas, rango());
    if (!prods.length) { cont.innerHTML = '<p class="vacio"><b>Aún no hay precios.</b>Registra compras o carga las de prueba para empezar.</p>'; $('opt-ship').innerHTML = ''; $('opt-res').innerHTML = ''; return; }
    ventas(prods);
    // Lo único que siempre se escribe es cuánto necesitas. Los precios salen de tus facturas.
    const pgPr = cortar('prods', prods); $('pag-prods').innerHTML = pgPr.html;
    cont.innerHTML = pgPr.items.map(p => `<div class="prodopt"><h4>${esc(p.name)}</h4>
      <div class="necesito"><label for="d-${esc(p.key)}">Necesitas este mes</label>
        <span class="campo"><input id="d-${esc(p.key)}" class="inp mini" type="text" inputmode="decimal" autocomplete="off" data-d="${esc(p.key)}" data-f="${p.f}" value="${p.need ? r2(p.need / p.f) : ''}" placeholder="0"><span>${uni(p.label, 2)}</span></span></div>
      <div class="necesito"><label for="e-${esc(p.key)}">Ya tienes en existencia</label>
        <span class="campo"><input id="e-${esc(p.key)}" class="inp mini" type="text" inputmode="decimal" autocomplete="off" data-st="${esc(p.key)}" data-f="${p.f}" value="${p.stock ? r2(p.stock / p.f) : ''}" placeholder="0"><span>${uni(p.label, 2)}</span></span></div>
      ${p.sugerida ? `<div class="sugiere"><span>Sugerido: <b>${fmt(p.sugerida / p.f)} ${uni(p.label, p.sugerida / p.f)}</b> al mes</span>${Math.abs((p.need || 0) - p.sugerida) / p.f > 0.006 ? `<button type="button" class="chip" data-usar="${esc(p.key)}" data-v="${r2(p.sugerida / p.f)}">Usar</button>` : '<small>(el que estás usando)</small>'}</div>` : '<small>Sin compras recientes para sugerir.</small>'}${p.stock ? `<p class="vas"><b>Vas a comprar ${fmt(vasA(p))} ${uni(p.label, vasA(p))}.</b></p>` : ''}
      <details class="como"><summary>¿Cómo se calculó?</summary><small class="exp">${explicaExistencia(p)}</small>${p.sugerida ? `<small>El sugerido es el promedio de lo que ${p.deVentas ? 'vendiste o usaste' : 'compraste'} ${p.deVentas && !vv.completa ? 'desde el ' + fecha(vv.desde) + ', cuando empezaste a registrar ventas' : 'en ' + (S.dias ? 'los últimos ' + S.dias + ' días' : 'todo el historial')}.${p.deVentas ? '' : ' Es lo que compraste, no lo que vendiste: cámbialo si esperas vender distinto o registra tus ventas arriba.'}</small>` : ''}</details>
      <ul class="ofertas">${p.offers.map(o => {
        const k = ck(p.key, o.supplier);
        const precio = `<b>${dinero(o.price * p.f)}</b> por ${uni(p.label, 1)}`;
        const fuente = o.cotizado ? `Tu cotización · <button type="button" class="chip" data-quitar="${esc(k)}">usar la factura</button>` : `Factura ${esc(o.fuente.number || 'sin número')}, ${fecha(o.fuente.date)} · ${chip('q', k, p.f, 'cambiar precio', r2(o.price * p.f), 'Cambiar el precio de ' + o.supplier)}`;
        const lim = o.cap != null ? `Máximo ${fmt(o.cap / p.f)} ${uni(p.label, o.cap / p.f)} al mes · ${chip('c', k, p.f, 'cambiar límite', r2(o.cap / p.f), 'Cambiar el máximo de ' + o.supplier)}` : `Sin límite de venta · ${chip('c', k, p.f, 'poner límite', '', 'Poner un máximo para ' + o.supplier)}`;
        return `<li><span class="prov">${esc(o.supplier)}</span><span>${precio}</span><small>${fuente}</small><small>${lim}</small></li>`;
      }).join('')}</ul></div>`).join('');
    const sups = [...new Set(S.compras.map(p => p.supplier))].filter(s => prods.some(p => p.offers.some(o => o.supplier === s)));
    const pgE = cortar('env', sups); $('pag-env').innerHTML = pgE.html;
    $('opt-ship').innerHTML = `<div class="envios">${pgE.items.map(s => { const k = Core.sup(s), v = S.plan.ship[k], mn = (S.plan.min || {})[k], gr = (S.plan.free || {})[k];
      const fila = (t, val, vacio, ch) => `<div class="env-f"><span class="env-t">${t}</span><span class="env-v${val ? '' : ' nada'}">${val || vacio}</span>${ch}</div>`;
      return `<section class="env"><h4>${esc(s)}</h4>
        ${fila('Envío por pedido', v ? dinero(v) : '', 'Sin cargo', chip('s', k, 1, v ? 'cambiar' : 'agregar', v || '', 'Envío de ' + s))}
        ${fila('Pedido mínimo', mn ? dinero(mn) : '', 'Sin mínimo', chip('m', k, 1, mn ? 'cambiar' : 'poner', mn || '', 'Pedido mínimo de ' + s))}
        ${fila('Envío gratis desde', gr ? dinero(gr) : '', 'No tiene', chip('g', k, 1, gr ? 'cambiar' : 'poner', gr || '', 'Envío gratis de ' + s))}</section>`; }).join('')}</div>`;
    optResultado();
  }

  // Al pulsar un botón de cambio aparece una sola caja; Enter o salir de la caja guarda, Escape cancela.
  function editar(btn) {
    const attr = { q: 'data-q', c: 'data-c', s: 's', m: 'm', g: 'g' }[btn.dataset.edit];
    const inp = document.createElement('input');
    inp.className = 'inp mini'; inp.type = 'text'; inp.inputMode = 'decimal'; inp.autocomplete = 'off';
    inp.value = btn.dataset.v; inp.placeholder = btn.dataset.edit === 'c' ? 'sin límite' : '0.00';
    inp.setAttribute('aria-label', btn.getAttribute('aria-label') || 'Valor');
    if (['s', 'm', 'g'].includes(btn.dataset.edit)) inp.dataset[btn.dataset.edit] = btn.dataset.k; else inp.setAttribute(attr, btn.dataset.k);
    inp.dataset.f = btn.dataset.f;
    let hecho = false;
    const fin = ok => { if (hecho) return; hecho = true; if (ok) { entradaPlan({ target: inp }); } optEntradas(); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') fin(true); else if (e.key === 'Escape') fin(false); });
    inp.addEventListener('blur', () => fin(true));
    btn.replaceWith(inp); inp.focus(); inp.select();
  }

  function optResultado() {
    const prods = productos(), el = $('opt-res');
    if (!prods.some(p => p.demand > 0)) { el.innerHTML = '<div class="res"><b>Escribe cuánto necesitas este mes.</b><span>Con eso calculamos a quién conviene comprarle.</span><button class="btn main" type="button" data-ov="need">Escribir lo que necesito</button></div>'; return; }
    let r;
    try { r = Core.optimize(prods, envios(), reglas()); } catch (e) { el.innerHTML = `<div class="res mal">${esc(e.message)}</div>`; return; }
    const por = Object.fromEntries(prods.map(p => [p.name, p]));
    const cant = (nombre, q) => { const p = por[nombre]; return `${fmt(q / p.f)} ${uni(p.label, q / p.f)}`; };
    if (!r.feasible && r.reglas) { el.innerHTML = '<div class="res mal"><b>Con esos pedidos mínimos no se puede completar la compra.</b><span>Baja algún pedido mínimo o sube lo que necesitas o el máximo de algún proveedor.</span></div>'; return; }
    if (!r.feasible) {
      el.innerHTML = `<div class="res mal"><b>Con esos máximos no alcanza.</b><ul>${r.short.map(x => `<li>${esc(x.name)}: faltan ${cant(x.name, x.faltan)}.</li>`).join('')}</ul><span>Sube el máximo de algún proveedor o baja lo que necesitas.</span></div>`; return;
    }
    const b = r.best;
    const frases = b.lines.map(l => `<li><b>${esc(l.name)}:</b> ${l.buy.map(x => `${cant(l.name, x.qty)} a ${esc(x.supplier)} (${money(c(x.price * por[l.name].f))} por ${uni(por[l.name].label, 1)})`).join(' y ')}.</li>`).join('');
    const pgPed = cortar('ped', b.suppliers);
    const porSup = pgPed.items.map(s => {
      const compra = b.lines.flatMap(l => l.buy.filter(x => x.supplier === s).map(x => ({ n: l.name, q: x.qty, k: x.cost })));
      const sub = compra.reduce((a, x) => a + x.k, 0), env = (b.freeShip || []).includes(s) ? 0 : c(envios()[s] || 0), grat = (b.freeShip || []).includes(s) && c(envios()[s] || 0) > 0;
      return `<tr><td>${esc(s)}</td><td>${compra.map(x => `${esc(x.n)}: ${cant(x.n, x.q)}`).join('<br>')}</td><td class="r" data-l="Productos">${money(sub)}</td><td class="r" data-l="Envío">${grat ? '<span class="gratis">gratis</span>' : money(env)}</td><td class="r" data-l="Total"><b>${money(sub + env)}</b></td></tr>`;
    }).join('');
    const titulo = r.ahorro > 0 ? `<div class="ahorro">Pagarías ${money(r.ahorro)} menos</div><span>que comprando como siempre (donde compraste por última vez, hasta lo que pueda vender), contando los envíos.</span>` : '<div class="ahorro">Ya compras al mejor precio</div><span>Con estos precios, máximos y envíos, comprar como siempre sale igual de barato.</span>';
    el.innerHTML = `<div class="res">${titulo}<details class="porprod"><summary>Ver el precio de cada producto</summary><ul>${frases}</ul></details>
      <div class="scroll"><table class="pedido"><thead><tr><th>Tu pedido sugerido, por proveedor</th><th>Qué pedirle</th><th class="r">Productos</th><th class="r">Envío</th><th class="r">Total</th></tr></thead><tbody>${porSup}</tbody></table></div>${pgPed.html}
      <p class="cmp">Plan sugerido: ${money(b.cost)}. Comprando como siempre: ${money(r.baseline.cost)} (${money(r.baseline.goods)} en productos y ${money(r.baseline.ship)} de envío).</p></div>`;
  }

  function guardarPlan() {
    clearTimeout(guardaPlan);
    S.planPend = true;
    guardaPlan = setTimeout(() => api('/plan', { method: 'PUT', body: S.plan }).then(j => { S.plan = j.plan; }).catch(e => aviso(e.message, true)).finally(() => { S.planPend = false; }), 800);
  }
  function entradaPlan(e) {
    const t = e.target, txt = String(t.value).trim().replace(',', '.'), v = txt === '' ? null : Number(txt), f = Number(t.dataset.f) || 1;
    const poner = (campo, k, val) => { if (val == null || !(val >= 0)) delete S.plan[campo][k]; else S.plan[campo][k] = val; };
    // Lo que escribes está en tu unidad de compra; se guarda en unidad base (kg, litros, unidades).
    if (t.dataset.d) S.plan.demand[t.dataset.d] = v == null || !(v >= 0) ? 0 : r4(v * f);
    else if (t.dataset.st) { S.plan.stock = S.plan.stock || {}; S.plan.stockDate = S.plan.stockDate || {}; poner('stock', t.dataset.st, v == null ? null : r4(v * f)); poner('stockDate', t.dataset.st, v == null ? null : fechaNum(hoyISO())); optEntradas(); }
    else if (t.dataset.q) poner('quotes', t.dataset.q, v == null ? null : r4(v / f));
    else if (t.dataset.c) poner('cap', t.dataset.c, v == null ? null : r4(v * f));
    else if (t.dataset.s) poner('ship', t.dataset.s, v);
    else if (t.dataset.m) { S.plan.min = S.plan.min || {}; poner('min', t.dataset.m, v); }
    else if (t.dataset.g) { S.plan.free = S.plan.free || {}; poner('free', t.dataset.g, v); }
    else return;
    optResultado(); resumen(); guardarPlan();
  }

  // ---------- acciones ----------
  async function revisarYMostrar(inv, editId) {
    await tarea('Revisando la compra en AWS…', async () => {
      const j = await api('/revisar', { method: 'POST', body: editId ? Object.assign({ id: editId }, inv) : inv });
      S.borrador = null; S.nuevo = { inv, res: j.resultado, editId }; pintar();
      ir('inv'); abrirDetalle();
    });
  }
  async function guardarNuevo() {
    const inv = S.nuevo.inv, editId = S.nuevo.editId;
    await tarea('Guardando…', async () => {
      const j = editId ? await api('/compras/' + editId, { method: 'PUT', body: inv }) : await api('/compras', { method: 'POST', body: inv });
      // Al corregir una compra cambian los promedios, así que se vuelven a revisar las demás.
      if (editId) await api('/recalcular', { method: 'POST' });
      S.nuevo = null; S.borrador = null; S.sel = j.compra.id; await cargar();
    });
  }
  async function accion(id, acc) {
    const reg = S.compras.find(x => x.id === id);
    if (acc === 'editar') return formulario(reg);
    if (acc === 'borrar' && !confirm('¿Eliminar esta compra? No se puede deshacer.')) return;
    await tarea('Actualizando…', async () => {
      if (acc === 'borrar') { await api('/compras/' + id, { method: 'DELETE' }); S.sel = null; await api('/recalcular', { method: 'POST' }); }
      else await api('/compras/' + id, { method: 'PATCH', body: { status: acc === 'revisar' ? (reg.alerts.length ? 'pendiente' : 'ok') : acc } });
      await cargar();
      if (acc === 'borrar') cerrarDetalle();
    });
  }
  async function leerArchivo(file) {
    if (!file) return;
    if (file.size > 200000) return aviso('El archivo es demasiado grande para la demo.', true);
    try { await revisarYMostrar(Core.readDTE(JSON.parse(await file.text()))); }
    catch (e) { aviso(e instanceof SyntaxError ? 'El archivo no es un JSON válido.' : e.message, true); }
  }
  async function leerFactura(file) {
    if (!file) return;
    try {
      aviso('Leyendo la factura en tu navegador…', false, true);
      // La foto se guarda en el navegador solo para mostrarla junto al formulario; no se sube a ningún lado.
      if (S.foto) { URL.revokeObjectURL(S.foto); S.foto = null; }
      if (/^image\//.test(file.type)) S.foto = URL.createObjectURL(file);
      const { textos, origen, calidad } = await Lector.leer(file, t => aviso(t, false, true));
      aviso('');
      const borrador = Core.readTexts(textos, origen, S.ajustes.ivaPct);
      if (calidad && !calidad.buena) {
        // Con una imagen de poca calidad solo se conservan las líneas si suman el total del documento (los números cuadran); los nombres se pueden corregir a mano. Si no cuadran, es mejor no mostrar datos inventados.
        if (!(borrador.items.length >= 2 && Core.cuadra(borrador))) {
          borrador.items = []; borrador.total = 0; borrador.subtotal = 0; borrador.tax = 0; borrador.notas = [];
          borrador.faltan = [...new Set([...(borrador.faltan || []), 'productos', 'total'])];
        }
        borrador.notas = ['La imagen es pequeña o borrosa y los datos pueden estar mal: sube una de mayor tamaño o el PDF si lo tienes.'].concat(borrador.notas || []);
      }
      if (!borrador.items.length && !borrador.supplier && !(calidad && !calidad.buena)) return aviso('No pudimos leer datos de este archivo. Prueba con una foto más clara o escribe la compra a mano.', true);
      formulario(borrador, true);
    } catch (e) { aviso(e.message || 'No se pudo leer el archivo.', true); }
  }
  async function ejemploDoc(nombre, tipo) {
    try { const r = await fetch('ejemplos/' + nombre); await leerFactura(new File([await r.blob()], nombre, { type: tipo })); }
    catch (e) { aviso('No se pudo cargar el ejemplo.', true); }
  }
  async function ejemplo(nombre) {
    try { const r = await fetch('ejemplos/' + nombre); await revisarYMostrar(Core.readDTE(await r.json())); }
    catch (e) { aviso('No se pudo cargar el ejemplo.', true); }
  }
  async function cargarDemo() {
    await tarea('Cargando compras de prueba…', async () => {
      await api('/reiniciar', { method: 'POST' });
      for (const d of window.DEMO) { aviso(`Cargando compras de prueba… ${d.number}`, false, true); await api('/compras', { method: 'POST', body: d }); }
      await api('/plan', { method: 'PUT', body: window.DEMO_PLAN });
      S.nuevo = null; S.borrador = null; S.sel = null; await cargar(); ir('inicio');
    });
  }
  async function borrarTodo() {
    if (!confirm('¿Borrar todas las compras de prueba?')) return;
    await tarea('Borrando…', async () => { await api('/reiniciar', { method: 'POST' }); S.nuevo = null; S.borrador = null; S.sel = null; await cargar(); ir('inicio'); });
  }
  async function guardarAjustes() {
    const alza = Number($('a-alza').value);
    const iva = Number(String($('a-ivapct').value).trim().replace(',', '.'));
    if (!(alza >= 1 && alza <= 50)) return aviso('El porcentaje debe estar entre 1 y 50.', true);
    if (!(iva >= 1 && iva <= 30)) return aviso('El IVA debe estar entre 1 y 30 %.', true);
    await tarea('Guardando ajustes y revisando otra vez las compras…', async () => {
      await api('/ajustes', { method: 'PUT', body: { contribuyenteIVA: $('a-iva').checked, alzaPct: alza, ivaPct: iva } });
      await api('/recalcular', { method: 'POST' }); await cargar();
    });
  }

  // ---------- ventana para escribir una compra ----------
  function abrir(titulo, html) { lastFocus = document.activeElement; $('m-title').textContent = titulo; $('m-body').innerHTML = html; $('modal').hidden = false; $('modal').querySelector('.caja').classList.toggle('con-foto', !!$('m-body').querySelector('.foto')); const foto = $('m-body').querySelector('.foto'); if (foto) { const col = document.createElement('div'); col.className = 'col-form'; [...$('m-body').children].filter(x => x !== foto).forEach(x => col.appendChild(x)); $('m-body').appendChild(col); } const f = $('m-body').querySelector('input,select'); if (f) f.focus(); }
  function cerrar() { $('modal').hidden = true; lastFocus && lastFocus.focus(); }
  // Unidades que el sistema entiende. Una lista cerrada evita que una unidad mal escrita se cuente como "unidad" sin avisar.
  const UNIDADES = [['Peso', [['kg', 'Kilogramo (kg)'], ['lb', 'Libra (lb)'], ['qq', 'Quintal (qq)'], ['g', 'Gramo (g)'], ['oz', 'Onza (oz)']]], ['Volumen', [['lt', 'Litro (lt)'], ['gal', 'Galón (gal)'], ['ml', 'Mililitro (ml)']]], ['Conteo', [['u', 'Unidad (u)'], ['docena', 'Docena']]], ['Paquete', [['50 lb', 'Paquete de 50 lb'], ['25 lb', 'Paquete de 25 lb'], ['100 lb', 'Paquete de 100 lb'], ['__otra', 'Otro tamaño…']]]];
  const opcionesUnidad = '<option value="">Unidad</option>' + UNIDADES.map(([g, l]) => `<optgroup label="${g}">${l.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</optgroup>`).join('');
  function lineaHtml(i) { return `<div class="line" data-l="${i}"><input class="inp" data-f="name" aria-label="Producto" placeholder="Producto" maxlength="80"><select class="inp" data-f="unit" aria-label="Unidad">${opcionesUnidad}</select><input class="inp" data-f="qty" aria-label="Cantidad" type="number" step="any" min="0" placeholder="0"><input class="inp" data-f="price" aria-label="Precio" type="number" step="any" min="0" placeholder="0.00"><input class="inp" data-f="total" aria-label="Importe" type="number" step="any" min="0" placeholder="0.00"><button type="button" class="quitar" aria-label="Quitar esta línea" title="Quitar esta línea">×</button></div>`; }
  // Pone la unidad en una línea: si no está en la lista, la agrega para no perderla.
  function ponerUnidad(sel, valor) {
    if (!valor) { sel.value = ''; return; }
    if (![...sel.options].some(o => o.value === valor)) sel.insertAdjacentHTML('afterbegin', `<option value="${esc(valor)}">${esc(valor)}</option>`);
    sel.value = valor;
  }
  function formulario(previa, leido) {
    const edita = previa && previa.id;
    const hoy = new Date().toISOString().slice(0, 10);
    const sup = [...new Set(S.compras.map(p => p.supplier))];
    abrir(edita ? 'Editar la compra' : leido ? 'Revisa lo que leímos' : 'Escribir una compra', `${leido && S.foto ? `<details class="foto" open><summary>Tu foto (para comparar mientras corriges)</summary><img src="${S.foto}" alt="Foto de la factura que subiste"></details>` : ''}${leido ? `<p class="leido"><b>Leímos esta factura automáticamente.</b> Confirma cada dato antes de seguir.${previa.faltan && previa.faltan.length ? ' No pudimos leer: ' + esc(previa.faltan.join(', ')) + '.' : ''}${previa.notas && previa.notas.length ? ' ' + esc(previa.notas.join(' ')) : ''}</p><details class="textoleido"><summary>Ver el texto que se leyó</summary><pre>${esc(window.__ultimoTexto || '')}</pre></details>` : ''}<div class="g3">
      <label class="lbl">Tipo de documento<select id="f-type" class="inp"><option value="CCF">Crédito fiscal (proveedor)</option><option value="CF">Consumidor final (súper, tienda)</option><option value="SE">Sin comprobante (mercado)</option></select></label>
      <label class="lbl combo">Proveedor o lugar<input id="f-sup" class="inp" maxlength="80" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="sups-lista"><ul id="sups-lista" class="sugs" role="listbox" hidden></ul></label>
      <label class="lbl">Número del documento<input id="f-num" class="inp" maxlength="80"></label>
      <label class="lbl">Fecha<input id="f-date" class="inp" type="date" value="${hoy}"></label></div>
      <label class="check"><input type="checkbox" id="f-emer"> Fue una compra de emergencia (no se compara con tus precios habituales)</label>
      <p class="hint" id="f-ayuda" style="margin:0"></p>
      <div class="line line-cab"><span>Producto</span><span>Unidad</span><span>Cantidad</span><span>Precio</span><span>Importe</span><span></span></div>
      <div id="f-lines">${(previa && previa.items.length ? previa.items : [0, 1]).map((_, i) => lineaHtml(i)).join('')}</div>
      <button class="link" id="f-mas" type="button">Agregar otra línea</button>
      <div class="g3" id="f-tot"></div><p id="err" role="alert"></p>
      <div><button class="btn main" id="f-ok" type="button">${edita ? 'Revisar los cambios' : 'Revisar compra'}</button></div>`);
    const root = $('m-body');
    const tipoUI = () => {
      const t = $('f-type').value;
      $('f-ayuda').textContent = t === 'CCF' ? 'En el crédito fiscal los precios van sin IVA.' : t === 'CF' ? 'En consumidor final los precios ya incluyen el IVA.' : 'Escribe lo que pagaste en total.';
      $('f-emer').checked = t !== 'CCF' ? true : $('f-emer').checked;
      $('f-tot').innerHTML = t === 'CCF'
        ? '<label class="lbl">Subtotal<input id="t-sub" class="inp" type="number" step="any" min="0"></label><label class="lbl">IVA<input id="t-tax" class="inp" type="number" step="any" min="0"></label><label class="lbl">Total<input id="t-tot" class="inp" type="number" step="any" min="0"></label>'
        : '<label class="lbl">Total pagado<input id="t-tot" class="inp" type="number" step="any" min="0"></label>';
      sumar();
    };
    const num = v => v === '' ? NaN : Number(v);
    function sumar() {
      let s = 0; root.querySelectorAll('.line[data-l]').forEach(l => { const t = num(l.querySelector('[data-f=total]').value); if (t === t) s += t; });
      const sub = Math.round(s * 100) / 100;
      const set = (id, v) => { const e = $(id); if (e && !e.dataset.tocado) e.value = v.toFixed(2); };
      if ($('t-sub')) { set('t-sub', sub); const tx = $('t-tax').dataset.tocado ? Number($('t-tax').value) : Math.round(sub * 13) / 100; set('t-tax', tx); const st = $('t-sub').dataset.tocado ? Number($('t-sub').value) : sub; set('t-tot', Math.round((st + (Number($('t-tax').value) || 0)) * 100) / 100); }
      else set('t-tot', sub);
    }
    root.oninput = e => {
      const l = e.target.closest('.line[data-l]');
      if (l && ['qty', 'price'].includes(e.target.dataset.f)) {
        const q = num(l.querySelector('[data-f=qty]').value), p = num(l.querySelector('[data-f=price]').value), t = l.querySelector('[data-f=total]');
        if (q === q && p === p && !t.dataset.tocado) t.value = (Math.round(q * p * 100) / 100).toFixed(2);
      }
      // Al corregir una compra, si cambias una línea los totales se recalculan con ella.
      if (previa && e.target.dataset.f) for (const id of ['t-sub', 't-tax', 't-tot']) if ($(id)) delete $(id).dataset.tocado;
      if (e.target.dataset.f === 'total') e.target.dataset.tocado = '1';
      if (e.target.id && e.target.id.startsWith('t-')) e.target.dataset.tocado = '1';
      sumar();
    };
    const lineas = () => root.querySelectorAll('.line[data-l]');
    const botonesQuitar = () => { const solo = lineas().length <= 1; root.querySelectorAll('.quitar').forEach(b => { b.disabled = solo; }); };
    root.addEventListener('click', e => {
      const q = e.target.closest('.quitar'); if (!q || lineas().length <= 1) return;
      q.closest('.line').remove();
      // Al quitar una línea los totales se vuelven a calcular con las que quedan.
      for (const id of ['t-sub', 't-tax', 't-tot']) if ($(id)) delete $(id).dataset.tocado;
      sumar(); botonesQuitar();
    });
    root.addEventListener('change', e => {
      const f = e.target.dataset.f;
      if (f === 'unit' && e.target.value === '__otra') {
        const t = document.createElement('input'); t.className = 'inp'; t.dataset.f = 'unit'; t.placeholder = 'ej. 25 kg'; t.maxLength = 20; t.setAttribute('aria-label', 'Unidad');
        e.target.replaceWith(t); t.focus();
      }
      // Si ya compraste ese producto antes, se recuerda su unidad.
      if (f === 'name') {
        const fila = e.target.closest('.line'), sel = fila.querySelector('[data-f=unit]'), k = Core.nameKey(e.target.value);
        if (k && sel && !sel.value) {
          const previa = S.compras.filter(p => p.status !== 'rechazada').sort((x, y) => y.date.localeCompare(x.date)).flatMap(p => p.items).find(it => it.unit && Core.nameKey(it.name) === k);
          if (previa) ponerUnidad(sel, previa.unit);
        }
      }
    });
    $('f-type').onchange = tipoUI;
    $('f-mas').onclick = () => { const n = lineas().length; if (n >= 40) return; $('f-lines').insertAdjacentHTML('beforeend', lineaHtml(Date.now() % 1e6 + n)); botonesQuitar(); };
    $('f-ok').onclick = () => {
      const inv = {
        type: $('f-type').value, supplier: $('f-sup').value, number: $('f-num').value, date: $('f-date').value, emergency: $('f-emer').checked, ivaPct: previa && previa.ivaPct != null ? previa.ivaPct : undefined, source: (previa && previa.source) || 'Manual',
        items: [...root.querySelectorAll('.line[data-l]')].map(l => ({ name: l.querySelector('[data-f=name]').value, unit: l.querySelector('[data-f=unit]').value, qty: num(l.querySelector('[data-f=qty]').value), price: num(l.querySelector('[data-f=price]').value), total: num(l.querySelector('[data-f=total]').value) })).filter(i => i.name.trim() || i.qty === i.qty || i.price === i.price),
        subtotal: $('t-sub') ? num($('t-sub').value) : num($('t-tot').value), tax: $('t-tax') ? (num($('t-tax').value) || 0) : 0, total: num($('t-tot').value)
      };
      const err = Core.validate(inv);
      if (err) { $('err').textContent = err; return; }
      cerrar(); revisarYMostrar(inv, edita);
    };
    // Lista propia de proveedores ya usados (en vez de la lista del navegador): se filtra al escribir y se elige con clic o toque.
    { const inp = $('f-sup'), ul = $('sups-lista');
      const mostrar = () => { const q = Core.norm(inp.value), op = sup.filter(s => !q || Core.norm(s).includes(q)).filter(s => s !== inp.value).slice(0, 8);
        ul.innerHTML = op.map(s => `<li role="option" tabindex="-1" data-v="${esc(s)}">${esc(s)}</li>`).join(''); ul.hidden = !op.length; inp.setAttribute('aria-expanded', String(!ul.hidden)); };
      inp.addEventListener('input', mostrar); inp.addEventListener('focus', mostrar);
      inp.addEventListener('keydown', e => { if (e.key === 'Escape') ul.hidden = true; });
      inp.addEventListener('blur', () => setTimeout(() => { ul.hidden = true; inp.setAttribute('aria-expanded', 'false'); }, 150));
      ul.addEventListener('mousedown', e => { const li = e.target.closest('li'); if (!li) return; e.preventDefault(); inp.value = li.dataset.v; ul.hidden = true; }); }
    tipoUI();
    if (previa) {
      // Se rellenan los datos guardados; los importes ya escritos no se recalculan solos.
      $('f-type').value = previa.type; tipoUI();
      $('f-sup').value = previa.supplier; $('f-num').value = previa.number || ''; $('f-date').value = previa.date || hoy; $('f-emer').checked = !!previa.emergency;
      root.querySelectorAll('.line[data-l]').forEach((l, i) => { const it = previa.items[i]; if (!it) return; for (const f of ['name', 'unit', 'qty', 'price', 'total']) { const e = l.querySelector('[data-f=' + f + ']'); if (f === 'unit') ponerUnidad(e, it.unit); else e.value = it[f]; if (f === 'total') e.dataset.tocado = '1'; } });
      for (const [id, v] of [['t-sub', previa.subtotal], ['t-tax', previa.tax], ['t-tot', previa.total]]) { const e = $(id); if (e) { e.value = Number(v).toFixed(2); e.dataset.tocado = '1'; } }
    }
    botonesQuitar();
  }

  // ---------- arranque ----------
  $('b-file').onclick = () => $('file').click();
  $('file').onchange = e => { leerArchivo(e.target.files[0]); e.target.value = ''; };
  $('b-manual').onclick = () => formulario();
  $('b-doc').onclick = () => $('doc').click();
  $('doc').onchange = e => { leerFactura(e.target.files[0]); e.target.value = ''; };
  $('b-sample3').onclick = () => ejemploDoc('factura_pdf_con_alza.pdf', 'application/pdf');
  $('b-sample4').onclick = () => ejemploDoc('foto_recibo_supermercado.jpg', 'image/jpeg');
  $('b-sample1').onclick = () => ejemplo('dte_ejemplo_alza_de_precio.json');
  $('b-sample2').onclick = () => ejemplo('dte_ejemplo_iva_mal_calculado.json');
  $('b-demo').onclick = cargarDemo;
  $('b-reset').onclick = borrarTodo;
  $('a-guardar').onclick = guardarAjustes;
  $('q').oninput = filas;
  ['f-est', 'f-prov', 'f-desde', 'f-hasta'].forEach(id => { $(id).onchange = filas; });
  $('f-limpiar').onclick = () => { $('q').value = ''; $('f-est').value = ''; $('f-prov').value = ''; $('f-desde').value = ''; $('f-hasta').value = ''; filas(); };
  $('v-add').onclick = agregarSalida;
  $('v-qty').addEventListener('keydown', e => { if (e.key === 'Enter') agregarSalida(); });
  $('v-prod').onchange = () => ventas(productos());
  $('v-lista').addEventListener('click', e => { const id = e.target.dataset && e.target.dataset.vquitar; if (!id) return; S.salidas = S.salidas.filter(s => s.id !== id); optEntradas(); optResultado(); resumen(); guardarSalidas(); });
  function pintarAviso() {
    const av = S.aviso;
    $('av-estado').textContent = av ? `Avisos activados para ${av.correo}. Si aún no confirmaste la suscripción, abre el correo de Amazon (AWS Notifications) y pulsa «Confirm subscription».` : 'Los avisos están apagados. Escribe tu correo y recibirás un mensaje para confirmarlo.';
    $('av-quitar').hidden = !av; $('av-ok').textContent = av ? 'Cambiar correo' : 'Activar avisos';
  }
  $('av-ok').onclick = async () => {
    const correo = $('av-correo').value.trim();
    if (!correo) return;
    try { const j = await api('/aviso', { method: 'PUT', body: { correo } }); S.aviso = j.aviso; $('av-correo').value = ''; pintarAviso(); }
    catch (e) { $('av-estado').textContent = e.message; }
  };
  $('av-quitar').onclick = async () => {
    try { await api('/aviso', { method: 'DELETE' }); S.aviso = null; pintarAviso(); } catch (e) { $('av-estado').textContent = e.message; }
  };
  $('e-copiar').onclick = async () => {
    const url = location.origin + location.pathname + '#e=' + espacio();
    try { await navigator.clipboard.writeText(url); $('e-msg').textContent = 'Enlace copiado. Ábrelo en tu celular para ver los mismos datos.'; }
    catch (e) { $('e-msg').textContent = url; }
  };
  $('e-nuevo').onclick = () => {
    if (!confirm('Se abrirá un espacio vacío. Tus datos actuales solo se podrán ver con el enlace de acceso: cópialo antes si lo necesitas. ¿Continuar?')) return;
    espacioMem = nuevaLlave(); try { localStorage.setItem('fl_espacio', espacioMem); } catch (e) { /* ... */ }
    S.sel = null; S.nuevo = null; S.borrador = null; cargar();
  };
  $('periodo').onchange = () => { S.dias = Number($('periodo').value); optEntradas(); optResultado(); resumen(); };
  $('p-opt').addEventListener('input', e => { if (e.target.dataset.d) entradaPlan(e); });
  $('p-opt').addEventListener('click', e => { const b = e.target.closest('[data-usar]'); if (!b) return; const inp = document.getElementById('d-' + b.dataset.usar); if (!inp) return; inp.value = b.dataset.v; inp.dispatchEvent(new Event('input', { bubbles: true })); });
  $('p-opt').addEventListener('change', e => { if (e.target.dataset.st) entradaPlan(e); });
  $('p-opt').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.edit) editar(b);
    else if (b.dataset.quitar) { delete S.plan.quotes[b.dataset.quitar]; optEntradas(); guardarPlan(); }
  });
  const cerrarOv = () => document.querySelectorAll('.ov').forEach(o => o.hidden = true);
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-ov]');
    if (b) { const o = $('ov-' + b.dataset.ov); if (o) { o.hidden = false; o.scrollTop = 0; } return; }
    // "Listo" en lo vendido: si quedó una cantidad escrita sin agregar, se agrega; si no es válida, la ventana sigue abierta para no perderla.
    if (e.target.closest('#ov-sold [data-cerrar]') && $('v-qty').value.trim() !== '' && !agregarSalida()) return;
    if (e.target.closest('[data-cerrar]') || e.target.classList.contains('ov')) { cerrarOv(); optResultado(); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && [...document.querySelectorAll('.ov')].some(o => !o.hidden)) { cerrarOv(); optResultado(); } });
  document.addEventListener('click', e => { const b = e.target.closest('[data-pag]'); if (!b || b.disabled) return; S.pag[b.dataset.pag] = (S.pag[b.dataset.pag] || 0) + Number(b.dataset.dir); repintarPag[b.dataset.pag](); });
  // Campos de números: solo dígitos y un separador decimal (punto o coma). Lo que se pega se limpia; "1,200.50" queda en 1200.50.
  const esNum = el => !!(el && el.matches && el.matches('input[inputmode="decimal"], input[type="number"]'));
  const limpiaNum = v => {
    let t = String(v).replace(/[^\d.,]/g, '');
    const pts = (t.match(/\./g) || []).length, cms = (t.match(/,/g) || []).length;
    if (pts && cms) t = t.replace(/,/g, '');
    else if (cms > 1) t = t.replace(/,/g, '');
    else if (pts > 1) t = t.replace(/\./g, '');
    return t;
  };
  document.addEventListener('beforeinput', e => {
    const el = e.target;
    if (!esNum(el) || e.inputType !== 'insertText' || e.data == null) return;
    if (/[^\d.,]/.test(e.data)) return e.preventDefault();
    if (/[.,]/.test(e.data) && el.type !== 'number' && /[.,]/.test(el.value.slice(0, el.selectionStart) + el.value.slice(el.selectionEnd))) e.preventDefault();
  }, true);
  document.addEventListener('input', e => {
    const el = e.target;
    if (!esNum(el) || el.type === 'number') return;
    const limpio = limpiaNum(el.value);
    if (limpio !== el.value) { const pos = Math.max(0, el.selectionStart - (el.value.length - limpio.length)); el.value = limpio; el.setSelectionRange(pos, pos); }
  }, true);
  $('status').onclick = () => aviso('');
  $('m-close').onclick = cerrar;
  $('modal').onclick = e => { if (e.target.id === 'modal') cerrar(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('modal').hidden) cerrar(); });
  document.querySelectorAll('.tab').forEach(b => b.onclick = () => ir(b.dataset.tab));
  $('d-volver').onclick = cerrarDetalle;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('modal').hidden && ![...document.querySelectorAll('.ov')].some(o => !o.hidden)) cerrarDetalle(); });
  // Actualización automática: si cambian los datos desde otro dispositivo, se ven solos (sin recargar).
  // No se repinta mientras la persona escribe, tiene una ventana abierta o hay algo guardándose.
  let sincronizando = false;
  const ocupadoAhora = () => document.hidden || S.ocupado || S.planPend || S.nuevo || !$('modal').hidden || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
  async function sincronizar() {
    if (!API || sincronizando || ocupadoAhora()) return;
    sincronizando = true;
    try {
      const j = await api('/compras');
      if (!ocupadoAhora() && firmaDe(j) !== firma) aplicar(j);
    } catch (e) { /* sin conexión: se intenta en la próxima vuelta */ } finally { sincronizando = false; }
  }
  setInterval(sincronizar, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sincronizar(); });
  window.addEventListener('focus', sincronizar);
  ir('inicio');
  if (!API) aviso('Falta la dirección del servidor (config.js).', true, true);
  else tarea('Cargando…', cargar);
})();
