// Lee el texto de una factura en PDF o en foto, todo dentro del navegador: el archivo no sale de tu computadora.
// PDF con texto: pdf.js saca el texto exacto. Foto o PDF escaneado: Tesseract (OCR) lo lee de la imagen.
(function () {
  const base = new URL('vendor/', document.baseURI).href;
  const MAX_BYTES = 8 * 1024 * 1024, MAX_PAGINAS = 4;
  const cargarScript = src => new Promise((ok, mal) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => mal(new Error('No se pudo cargar el lector de documentos.')); document.head.appendChild(s); });
  let pdfjs = null, ocr = null;

  async function pdf() {
    if (!pdfjs) {
      pdfjs = await import(base + 'pdf.min.js');
      pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
    }
    return pdfjs;
  }
  async function lectorOCR(progreso) {
    if (!window.Tesseract) await cargarScript(base + 'tesseract.min.js');
    if (!ocr) {
      ocr = window.Tesseract.createWorker('spa', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base, logger: m => { if (ocr.progreso && m.status === 'recognizing text') ocr.progreso(Math.round(m.progress * 100)); } });
    }
    const w = await ocr;
    await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
    w.progreso = progreso; ocr.progreso = progreso;
    return w;
  }

  // Une los trozos de texto del PDF en renglones, según su altura en la página.
  function renglones(items) {
    const filas = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const y = it.transform[5], x = it.transform[4];
      let f = filas.find(r => Math.abs(r.y - y) < 3);
      if (!f) { f = { y, partes: [] }; filas.push(f); }
      f.partes.push({ x, fin: x + (it.width || 0), s: it.str });
    }
    return filas.sort((a, b) => b.y - a.y).map(f => f.partes.sort((a, b) => a.x - b.x).reduce((t, p, i, l) => t + (i && p.x - l[i - 1].fin > 1 ? ' ' : '') + p.s, '')).join('\n');
  }

  async function textoDePDF(file, progreso) {
    const lib = await pdf();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    let texto = '';
    const n = Math.min(doc.numPages, MAX_PAGINAS);
    for (let i = 1; i <= n; i++) {
      const pagina = await doc.getPage(i);
      const t = renglones((await pagina.getTextContent()).items);
      if (t.replace(/\s/g, '').length > 40) { texto += t + '\n'; continue; }
      // Sin texto digital (PDF escaneado): se pasa la página a imagen y se lee con OCR.
      progreso && progreso('Leyendo la página ' + i + ' como imagen…');
      const vista = pagina.getViewport({ scale: 2 }), lienzo = document.createElement('canvas');
      lienzo.width = vista.width; lienzo.height = vista.height;
      await pagina.render({ canvasContext: lienzo.getContext('2d'), viewport: vista }).promise;
      texto += (await textoDeImagen(lienzo, progreso, 'PDF')).join('\n') + '\n';
    }
    return texto;
  }

  // Prepara la imagen para el OCR: la agranda, la pasa a blanco y negro y borra las líneas largas de las tablas,
  // que se confunden con letras. Sirve mucho con facturas impresas o en captura de pantalla.
  function aLienzo(fuente) {
    const ancho = fuente.naturalWidth || fuente.videoWidth || fuente.width, alto = fuente.naturalHeight || fuente.videoHeight || fuente.height;
    let k = Math.max(1, Math.min(3, 2400 / ancho));
    if (ancho * alto * k * k > 9e6) k = Math.sqrt(9e6 / (ancho * alto));
    const c = document.createElement('canvas'); c.width = Math.round(ancho * k); c.height = Math.round(alto * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(fuente, 0, 0, c.width, c.height);
    return c;
  }
  function limpiarImagen(lienzo) {
    const x = lienzo.getContext('2d'), w = lienzo.width, h = lienzo.height, d = x.getImageData(0, 0, w, h), px = d.data;
    const g = new Uint8Array(w * h), hist = new Array(256).fill(0);
    for (let i = 0; i < g.length; i++) { const v = (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000 | 0; g[i] = v; hist[v]++; }
    // Umbral de Otsu: separa tinta y papel.
    let suma = 0; for (let t = 0; t < 256; t++) suma += t * hist[t];
    let sB = 0, wB = 0, mejor = 0, umbral = 128;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = g.length - wB; if (!wF) break; sB += t * hist[t]; const v = wB * wF * ((sB / wB) - ((suma - sB) / wF)) ** 2; if (v > mejor) { mejor = v; umbral = t; } }
    const tinta = new Uint8Array(w * h); for (let i = 0; i < g.length; i++) tinta[i] = g[i] < umbral ? 1 : 0;
    const L = Math.max(40, Math.round(w * 0.04)), salida = tinta.slice();
    for (let y = 0; y < h; y++) { let a = 0; for (let xx = 0; xx <= w; xx++) { if (xx < w && tinta[y * w + xx]) continue; if (xx - a >= L) for (let q = a; q < xx; q++) salida[y * w + q] = 0; a = xx + 1; } }
    for (let xx = 0; xx < w; xx++) { let a = 0; for (let y = 0; y <= h; y++) { if (y < h && tinta[y * w + xx]) continue; if (y - a >= L) for (let q = a; q < y; q++) salida[q * w + xx] = 0; a = y + 1; } }
    for (let i = 0; i < g.length; i++) { const v = salida[i] ? 0 : 255; px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v; px[i * 4 + 3] = 255; }
    x.putImageData(d, 0, 0); return lienzo;
  }
  const cargarImagen = file => new Promise((ok, mal) => { const u = URL.createObjectURL(file), im = new Image(); im.onload = () => { ok(im); }; im.onerror = () => mal(new Error('No se pudo abrir la imagen.')); im.src = u; });

  let confianzas = [];
  async function ocr1(fuente, progreso, psm) {
    const w = await lectorOCR(p => progreso && progreso('Leyendo la imagen… ' + p + ' %'));
    await w.setParameters({ tessedit_pageseg_mode: String(psm || 6) });
    const r = (await w.recognize(fuente)).data;
    confianzas.push(Number(r.confidence) || 0);
    return r.text || '';
  }
  // Se hacen hasta tres lecturas con ajustes distintos y se paran en cuanto las líneas suman el total del documento.
  // Si ninguna sale completa, se reúne lo que cada una alcanzó a ver. Devuelve todas las lecturas hechas.
  async function textoDeImagen(fuente, progreso, origen) {
    const cuadra = t => window.Core && window.Core.cuadra(window.Core.readText(t, origen));
    const limpia = limpiarImagen(aLienzo(fuente)), textos = [];
    const pasos = [() => ocr1(limpia, progreso, 6), () => ocr1(limpia, progreso, 4), () => ocr1(fuente instanceof HTMLCanvasElement ? fuente : aLienzo(fuente), progreso, 6)];
    for (const paso of pasos) {
      textos.push(await paso());
      if (cuadra(textos[textos.length - 1])) break;
    }
    return textos;
  }

  async function leer(file, progreso) {
    if (file.size > MAX_BYTES) throw new Error('El archivo es demasiado grande (máximo 8 MB).');
    const esPDF = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const esImagen = /^image\/(png|jpe?g|webp)$/.test(file.type);
    if (!esPDF && !esImagen) throw new Error('Sube un PDF o una foto (JPG, PNG o WebP).');
    progreso && progreso('Leyendo la factura en tu navegador…');
    confianzas = [];
    const img = esPDF ? null : await cargarImagen(file);
    const textos = esPDF ? [await textoDePDF(file, progreso)] : await textoDeImagen(img, progreso, 'Foto');
    window.__ultimoTexto = textos.join('\n--------\n');
    // Calidad de la lectura: confianza del OCR (la mejor de las lecturas) y tamaño de la imagen.
    const calidad = esPDF && !confianzas.length ? { buena: true } : { conf: Math.max(...confianzas), ancho: img ? img.naturalWidth : 0, buena: Math.max(...confianzas) >= 70 && (!img || img.naturalWidth >= 700) };
    return { textos, origen: esPDF ? 'PDF' : 'Foto', calidad };
  }
  window.Lector = { leer };
})();
