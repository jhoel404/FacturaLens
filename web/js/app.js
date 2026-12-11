/* FacturaLens: pantalla. La revisión corre en AWS (Lambda); aquí solo se muestra y se captura. */
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const { money, c, TIPOS } = Core;
  const API = String((window.CONFIG && window.CONFIG.api) || '').replace(/\/$/, '');
  const S = { compras: [], ajustes: Object.assign({}, Core.AJUSTES), sel: null, nuevo: null, ocupado: false };
  let lastFocus;

  async function api(path, opt) {
    opt = opt || {};
    let r;
    try {
      r = await fetch(API + path, { method: opt.method || 'GET', headers: { 'content-type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });
    } catch (e) { throw new Error('No se pudo conectar con el servidor. Revisa tu internet e inténtalo otra vez.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'El servidor respondió con un error.');
    return j;
  }
  function aviso(t, err) { const s = $('status'); s.textContent = t || ''; s.className = err ? 'err' : ''; }
  async function tarea(msg, fn) {
    if (S.ocupado) return;
    S.ocupado = true; aviso(msg);
    try { await fn(); aviso(''); } catch (e) { aviso(e.message, true); } finally { S.ocupado = false; }
  }

  // ---------- datos ----------
  async function cargar() {
    const j = await api('/compras');
    S.compras = j.compras; S.ajustes = j.ajustes;
    if (S.sel && !S.compras.find(x => x.id === S.sel)) S.sel = null;
    if (!S.sel && !S.nuevo && S.compras.length) S.sel = S.compras[0].id;
    pintar();
  }

  // ---------- pintar ----------
  function pintar() { resumen(); hoja(); filas(); precios(); $('a-iva').checked = !!S.ajustes.contribuyenteIVA; $('a-alza').value = S.ajustes.alzaPct; }

  function resumen() {
    const pend = S.compras.filter(p => p.status === 'pendiente');
    const riesgo = pend.reduce((s, p) => s + (p.risk || 0), 0);
    const gasto = S.compras.filter(p => p.status !== 'rechazada').reduce((s, p) => s + c(p.total), 0);
    $('titular').textContent = riesgo > 0 ? `Tienes ${money(riesgo)} en riesgo en ${pend.length} ${pend.length === 1 ? 'compra' : 'compras'}.` : 'Antes de pagar, revisa lo que te cobran.';
    $('cuentas').innerHTML = `<div><span>Compras registradas</span><b>${S.compras.length}</b></div><div><span>Por revisar</span><b>${pend.length}</b></div><div><span>Dinero en riesgo</span><b>${money(riesgo)}</b></div><div><span>Total comprado (sin rechazadas)</span><b>${money(gasto)}</b></div>`;
  }

  function hoja() {
    const el = $('hoja');
    const reg = S.nuevo ? S.nuevo.inv : S.compras.find(x => x.id === S.sel);
    if (!reg) { el.innerHTML = '<div class="vacio"><b>Todavía no hay compras.</b>Sube un DTE, escribe una compra o carga las compras de prueba para ver la revisión aquí.</div>'; return; }
    const res = S.nuevo ? S.nuevo.res : { alerts: reg.alerts, checks: reg.checks, risk: reg.risk };
    const malos = res.checks.filter(k => !k.ok).map(k => k.t);
    const marcada = n => malos.some(t => t.startsWith(n + ':'));
    const filasItems = reg.items.map(i => `<tr><td>${marcada(i.name) ? `<mark>${esc(i.name)}</mark>` : esc(i.name)}</td><td class="r">${esc(i.qty)} ${esc(i.unit)}</td><td class="r">$${Number(i.price).toFixed(2)}</td><td class="r">${money(c(i.total))}</td></tr>`).join('');
    const circ = (k, t) => res.alerts.includes(k) ? `<span class="circ">${t}</span>` : t;
    const sumas = reg.type === 'CCF'
      ? `<div><span>Subtotal</span><span>${circ('Subtotal no cuadra', money(c(reg.subtotal)))}</span></div><div><span>IVA 13 %</span><span>${circ('IVA mal calculado', money(c(reg.tax)))}</span></div><div class="tot"><span>Total</span><span>${circ('Total no cuadra', money(c(reg.total)))}</span></div>`
      : `<div class="tot"><span>Total pagado</span><span>${circ('Total no cuadra', money(c(reg.total)))}</span></div>`;
    const notas = res.checks.map(k => `<li class="${k.ok ? '' : 'mal'}">${esc(k.t)}</li>`).join('');
    const sello = res.alerts.length ? '<span class="sello">Revisar</span>' : '<span class="sello ok">Sin problemas</span>';
    const riesgo = res.risk > 0 ? `<p style="margin-top:12px">Dinero en riesgo: <mark><b>${money(res.risk)}</b></mark></p>` : '';
    const estado = !S.nuevo && reg.status && reg.status !== 'pendiente' && reg.status !== 'ok' ? `<p class="hint" style="margin:8px 0 0">Estado: <b>${reg.status === 'aprobada' ? 'aprobada' : 'rechazada'}</b></p>` : '';
    const botones = S.nuevo
      ? '<button class="btn main" id="h-guardar">Guardar compra</button><button class="btn" id="h-descartar">Descartar</button>'
      : `<button class="btn" data-acc="aprobada">Aprobar</button><button class="btn" data-acc="rechazada">Rechazar</button><button class="btn" data-acc="borrar">Eliminar</button>`;
    const emerg = reg.emergency ? ' · compra de emergencia' : '';
    el.innerHTML = `<div class="h-top"><div><h2>${esc(reg.supplier)}</h2><small>${esc(TIPOS[reg.type])}${emerg} · ${esc(reg.date)}${S.nuevo ? ' · sin guardar' : ''}</small></div><div class="num">${esc(reg.number || 'Sin número')}</div></div>
      <div class="scroll"><table><thead><tr><th>Producto</th><th class="r">Cantidad</th><th class="r">Precio</th><th class="r">Importe</th></tr></thead><tbody>${filasItems}</tbody></table></div>
      <div class="sumas">${sumas}</div>${riesgo}${estado}<ul class="notas">${notas}</ul>
      <div class="pie"><div class="btns">${botones}</div>${sello}</div>`;
    if (S.nuevo) { $('h-guardar').onclick = guardarNuevo; $('h-descartar').onclick = () => { S.nuevo = null; pintar(); }; }
    else el.querySelectorAll('[data-acc]').forEach(b => b.onclick = () => accion(reg.id, b.dataset.acc));
  }

  function filas() {
    const q = Core.norm($('q').value);
    const lista = S.compras.filter(p => !q || Core.norm([p.supplier, p.number, ...p.items.map(i => i.name)].join(' ')).includes(q));
    $('rows').innerHTML = lista.map(p => {
      const et = p.status === 'aprobada' ? '<span class="etq ok">Aprobada</span>' : p.status === 'rechazada' ? '<span class="etq nota2">Rechazada</span>' : p.alerts.length ? `<span class="etq">${esc(p.alerts.join(', '))}</span>` : '<span class="etq ok">Sin problemas</span>';
      return `<tr data-id="${esc(p.id)}" class="${!S.nuevo && p.id === S.sel ? 'sel' : ''}"><td><button class="link" style="color:inherit;font-weight:700" data-ver="${esc(p.id)}">${esc(p.number || 'Sin número')}</button><span class="tipo">${p.type}</span></td><td>${esc(p.supplier)}</td><td>${esc(p.date)}</td><td class="r">${money(c(p.total))}</td><td>${et}</td></tr>`;
    }).join('') || '<tr><td colspan="5" class="vacio">No hay compras que mostrar.</td></tr>';
    $('rows').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => { S.nuevo = null; S.sel = tr.dataset.id; pintar(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  }

  function precios() {
    const t = Core.priceTable(S.compras, S.ajustes), keys = Object.keys(t).sort((a, b) => t[a].name.localeCompare(t[b].name));
    const sel = $('prod'), prev = sel.value;
    sel.innerHTML = keys.map(k => `<option value="${esc(k)}">${esc(t[k].name)} (por ${t[k].base})</option>`).join('');
    if (keys.includes(prev)) sel.value = prev;
    const p = t[sel.value];
    if (!p) { $('hist').innerHTML = '<p class="vacio">Aún no hay precios para comparar.</p>'; return; }
    const rows = Object.values(p.bySup).map(s => {
      const last = s.points[s.points.length - 1].unitCost, avg = s.points.reduce((a, x) => a + x.unitCost, 0) / s.points.length;
      return { supplier: s.supplier, last, avg, n: s.points.length };
    }).sort((a, b) => a.last - b.last);
    const max = Math.max(...rows.map(r => r.last)), min = rows[0].last;
    $('hist').innerHTML = `<div><h3>Última compra por lugar, por ${esc(p.base)}</h3>${rows.map(r => `<div class="barra"><span>${esc(r.supplier)}</span><i class="${r.last === min ? 'min' : ''}" style="width:${Math.max(6, r.last / max * 100)}%"></i><b>$${r.last.toFixed(2)}</b></div>`).join('')}<p class="hint">La barra verde es el lugar más barato. Promedio y compras: ${rows.map(r => `${esc(r.supplier)} $${r.avg.toFixed(2)} (${r.n})`).join('; ')}.</p></div>`;
  }

  // ---------- acciones ----------
  async function revisarYMostrar(inv) {
    await tarea('Revisando la compra en AWS…', async () => {
      const j = await api('/revisar', { method: 'POST', body: inv });
      S.nuevo = { inv, res: j.resultado }; pintar();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
  async function guardarNuevo() {
    const inv = S.nuevo.inv;
    await tarea('Guardando…', async () => {
      const j = await api('/compras', { method: 'POST', body: inv });
      S.nuevo = null; S.sel = j.compra.id; await cargar();
    });
  }
  async function accion(id, acc) {
    await tarea('Actualizando…', async () => {
      if (acc === 'borrar') { await api('/compras/' + id, { method: 'DELETE' }); S.sel = null; }
      else await api('/compras/' + id, { method: 'PATCH', body: { status: acc } });
      await cargar();
    });
  }
  async function leerArchivo(file) {
    if (!file) return;
    if (file.size > 200000) return aviso('El archivo es demasiado grande para la demo.', true);
    try { await revisarYMostrar(Core.readDTE(JSON.parse(await file.text()))); }
    catch (e) { aviso(e instanceof SyntaxError ? 'El archivo no es un JSON válido.' : e.message, true); }
  }
  async function ejemplo(nombre) {
    try { const r = await fetch('ejemplos/' + nombre); await revisarYMostrar(Core.readDTE(await r.json())); }
    catch (e) { aviso('No se pudo cargar el ejemplo.', true); }
  }
  async function cargarDemo() {
    await tarea('Cargando compras de prueba…', async () => {
      await api('/reiniciar', { method: 'POST' });
      for (const d of window.DEMO) { aviso(`Cargando compras de prueba… ${d.number}`); await api('/compras', { method: 'POST', body: d }); }
      S.nuevo = null; S.sel = null; await cargar();
    });
  }
  async function borrarTodo() {
    if (!confirm('¿Borrar todas las compras de prueba?')) return;
    await tarea('Borrando…', async () => { await api('/reiniciar', { method: 'POST' }); S.nuevo = null; S.sel = null; await cargar(); });
  }
  async function guardarAjustes() {
    const alza = Number($('a-alza').value);
    if (!(alza >= 1 && alza <= 50)) return aviso('El porcentaje debe estar entre 1 y 50.', true);
    await tarea('Guardando ajustes y revisando otra vez las compras…', async () => {
      await api('/ajustes', { method: 'PUT', body: { contribuyenteIVA: $('a-iva').checked, alzaPct: alza } });
      await api('/recalcular', { method: 'POST' }); await cargar();
    });
  }

  // ---------- ventana para escribir una compra ----------
  function abrir(titulo, html) { lastFocus = document.activeElement; $('m-title').textContent = titulo; $('m-body').innerHTML = html; $('modal').hidden = false; const f = $('m-body').querySelector('input,select'); if (f) f.focus(); }
  function cerrar() { $('modal').hidden = true; lastFocus && lastFocus.focus(); }
  function lineaHtml(i) { return `<div class="line" data-l="${i}"><input class="inp" data-f="name" aria-label="Producto" placeholder="Producto"><input class="inp" data-f="unit" aria-label="Unidad" placeholder="kg, lb, gal" list="unidades"><input class="inp" data-f="qty" aria-label="Cantidad" type="number" step="any" min="0" placeholder="0"><input class="inp" data-f="price" aria-label="Precio" type="number" step="any" min="0" placeholder="0.00"><input class="inp" data-f="total" aria-label="Importe" type="number" step="any" min="0" placeholder="0.00"></div>`; }
  function formulario() {
    const hoy = new Date().toISOString().slice(0, 10);
    const sup = [...new Set(S.compras.map(p => p.supplier))];
    abrir('Escribir una compra', `<div class="g3">
      <label class="lbl">Tipo de documento<select id="f-type" class="inp"><option value="CCF">Crédito fiscal (proveedor)</option><option value="CF">Consumidor final (súper, tienda)</option><option value="SE">Sin comprobante (mercado)</option></select></label>
      <label class="lbl">Proveedor o lugar<input id="f-sup" class="inp" list="sups" maxlength="80"></label>
      <label class="lbl">Número del documento<input id="f-num" class="inp" maxlength="80"></label>
      <label class="lbl">Fecha<input id="f-date" class="inp" type="date" value="${hoy}"></label></div>
      <label class="check"><input type="checkbox" id="f-emer"> Fue una compra de emergencia (no se compara con tus precios habituales)</label>
      <p class="hint" id="f-ayuda" style="margin:0"></p>
      <div class="line line-cab"><span>Producto</span><span>Unidad</span><span>Cantidad</span><span>Precio</span><span>Importe</span></div>
      <div id="f-lines">${lineaHtml(0)}${lineaHtml(1)}</div>
      <button class="link" id="f-mas" type="button">Agregar otra línea</button>
      <div class="g3" id="f-tot"></div><p id="err" role="alert"></p>
      <div><button class="btn main" id="f-ok" type="button">Revisar compra</button></div>
      <datalist id="sups">${sup.map(s => `<option value="${esc(s)}">`).join('')}</datalist>
      <datalist id="unidades"><option value="kg"><option value="lb"><option value="gal"><option value="lt"><option value="u"><option value="50 lb"></datalist>`);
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
      if (e.target.dataset.f === 'total') e.target.dataset.tocado = '1';
      if (e.target.id && e.target.id.startsWith('t-')) e.target.dataset.tocado = '1';
      sumar();
    };
    $('f-type').onchange = tipoUI;
    $('f-mas').onclick = () => { const n = root.querySelectorAll('.line[data-l]').length; if (n >= 40) return; $('f-lines').insertAdjacentHTML('beforeend', lineaHtml(n)); };
    $('f-ok').onclick = () => {
      const inv = {
        type: $('f-type').value, supplier: $('f-sup').value, number: $('f-num').value, date: $('f-date').value, emergency: $('f-emer').checked, source: 'Manual',
        items: [...root.querySelectorAll('.line[data-l]')].map(l => ({ name: l.querySelector('[data-f=name]').value, unit: l.querySelector('[data-f=unit]').value, qty: num(l.querySelector('[data-f=qty]').value), price: num(l.querySelector('[data-f=price]').value), total: num(l.querySelector('[data-f=total]').value) })).filter(i => i.name.trim() || i.qty === i.qty || i.price === i.price),
        subtotal: $('t-sub') ? num($('t-sub').value) : num($('t-tot').value), tax: $('t-tax') ? (num($('t-tax').value) || 0) : 0, total: num($('t-tot').value)
      };
      const err = Core.validate(inv);
      if (err) { $('err').textContent = err; return; }
      cerrar(); revisarYMostrar(inv);
    };
    tipoUI();
  }

  // ---------- arranque ----------
  $('b-file').onclick = () => $('file').click();
  $('file').onchange = e => { leerArchivo(e.target.files[0]); e.target.value = ''; };
  $('b-manual').onclick = formulario;
  $('b-sample1').onclick = () => ejemplo('dte_ejemplo_alza_de_precio.json');
  $('b-sample2').onclick = () => ejemplo('dte_ejemplo_iva_mal_calculado.json');
  $('b-demo').onclick = cargarDemo;
  $('b-reset').onclick = borrarTodo;
  $('a-guardar').onclick = guardarAjustes;
  $('q').oninput = filas;
  $('prod').onchange = precios;
  $('m-close').onclick = cerrar;
  $('modal').onclick = e => { if (e.target.id === 'modal') cerrar(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('modal').hidden) cerrar(); });
  document.querySelectorAll('.tab').forEach(b => b.onclick = () => { document.querySelectorAll('.tab').forEach(x => x.setAttribute('aria-selected', x === b)); document.querySelectorAll('.panel').forEach(p => p.hidden = p.id !== 'p-' + b.dataset.tab); });
  document.querySelector('.tab').setAttribute('aria-selected', 'true');
  if (!API) aviso('Falta la dirección del servidor (config.js).', true);
  else tarea('Cargando…', cargar);
})();
