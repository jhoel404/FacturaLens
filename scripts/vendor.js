// Copia al sitio las librerías que leen PDF y fotos, para que la página no dependa de servidores externos.
// Se ejecuta antes de probar en local y al desplegar. Los archivos van a web/vendor (no se suben al repositorio).
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..'), nm = path.join(root, 'node_modules'), out = path.join(root, 'web', 'vendor');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const copy = (from, to) => fs.copyFileSync(path.join(nm, from), path.join(out, to));
// pdf.js se entrega como módulo .mjs; se copia como .js para que cualquier alojamiento lo sirva como JavaScript.
copy('pdfjs-dist/build/pdf.min.mjs', 'pdf.min.js');
copy('pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.min.js');
copy('tesseract.js/dist/tesseract.min.js', 'tesseract.min.js');
copy('tesseract.js/dist/worker.min.js', 'worker.min.js');
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) copy('tesseract.js-core/' + f, f);
copy('@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz', 'spa.traineddata.gz');
for (const f of ['pdfjs-dist/LICENSE', 'tesseract.js/LICENSE']) if (fs.existsSync(path.join(nm, f))) copy(f, path.basename(path.dirname(f)) + '-LICENSE.txt');
console.log('web/vendor listo:', fs.readdirSync(out).map(f => f + ' ' + Math.round(fs.statSync(path.join(out, f)).size / 1024) + ' KB').join(', '));
