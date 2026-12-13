# FacturaLens Pro

**¿Estoy pagando de más a mis proveedores y a quién me conviene comprarle?**

FacturaLens Pro revisa las compras de un pequeño negocio **antes de pagar**. Lee las facturas (DTE en JSON, PDF o foto), comprueba el IVA y las sumas, detecta duplicados y alzas de precio, y al final calcula **a qué proveedor comprarle cada producto** para gastar lo menos posible, contando los envíos.

Proyecto para el Hackathon AWS desde Cero de Código Facilito. Reto 2: Inteligencia de Datos.

- **Demostración en línea:** https://main.d27fugeh4prqhp.amplifyapp.com
- **Arquitectura:** [docs/arquitectura.svg](docs/arquitectura.svg)
- Usa **solo datos ficticios**. El botón *Cargar compras de prueba*, en Ajustes, llena un negocio de ejemplo completo.

![Inicio](docs/capturas/inicio.png)

## El problema

Un negocio pequeño compra a varios proveedores y casi nunca compara. Las facturas llegan en papel, PDF o fotos; el IVA no siempre está bien calculado; un precio sube un poco cada mes sin que nadie lo note; y a veces se compra "de emergencia" en el súper o en el mercado, a un precio más caro. Nadie suma todo eso para saber **cuánto dinero se está yendo**.

## Qué hace

| Pantalla | Para qué sirve |
| --- | --- |
| **Inicio** | Resumen: dinero en riesgo, compras por revisar, gasto por proveedor y cuánto se ahorraría comprando donde conviene. |
| **Facturas** | Subir un DTE (JSON), una factura en PDF o una foto, o escribirla a mano. Antes de guardar se revisan el IVA, las sumas, los duplicados y las alzas, y se muestra el dinero en riesgo. |
| **Precios** | Compara cada producto entre proveedores, por unidad (kg, litro, libra…). Gráfica del historial por proveedor, alza frente al promedio normal y control aparte de las compras de emergencia. |
| **Dónde comprar** | Dice a quién comprarle cada producto este mes para pagar lo menos posible, con envíos, mínimos de compra, envío gratis y límites de venta de cada proveedor. Muestra cuánto se ahorra frente a comprar como siempre. |
| **Ajustes** | IVA del país, porcentaje de alza para avisar, avisos por correo, enlace de acceso y datos de prueba. |

### Recorrido

Una factura revisada, con su alerta y el dinero en riesgo:

![Facturas](docs/capturas/facturas.png)

Historial de precios por proveedor: una línea por proveedor y el más barato en verde.

![Precios](docs/capturas/precios.png)

Las compras de emergencia llevan su propio control, sin mezclarse con los promedios normales:

![Compras de emergencia](docs/capturas/emergencias.png)

A quién comprarle cada producto este mes y cuánto se ahorra:

![Dónde comprar](docs/capturas/donde-comprar.png)

Ajustes: IVA, avisos, enlace de acceso y datos de prueba:

![Ajustes](docs/capturas/ajustes.png)

### Lo que revisa en cada factura

- **IVA y sumas:** que la suma de los renglones, el IVA (13 % por defecto, configurable) y el total cuadren. Para créditos fiscales descuenta el IVA al comparar precios.
- **Duplicados:** la misma factura registrada dos veces.
- **Alzas de precio:** un precio que sube más del porcentaje elegido (8 % por defecto) frente al promedio normal de ese proveedor.
- **Dinero en riesgo:** lo que costaría pagar una factura con errores.
- **Compras de emergencia:** se marcan a mano y no cuentan para el promedio normal, pero se comparan aparte para llevar su control.

## Cómo calcula a quién comprarle

La parte de optimización está hecha sin librerías externas y es **exacta**, no una aproximación (`src/core.js`):

1. Se prueban **todas las combinaciones de proveedores** (hasta 14): cada uno puede quedar sin comprarle, comprarle pagando envío, o comprarle con envío gratis.
2. Dentro de cada combinación se compra primero lo más barato, respetando el máximo que vende cada proveedor.
3. Si ese reparto no cumple los mínimos de compra de algún proveedor, se resuelve un problema de programación lineal con el **método simplex y la Gran M**, que encuentra el reparto más barato que sí los cumple.
4. Se queda con la combinación de menor costo total. Las cantidades se compran en unidades enteras (o medias si se necesita menos de una).

Los precios salen de las facturas reales del negocio (último precio de cada proveedor); la demanda mensual se sugiere con las ventas registradas, el promedio de compras o lo que el usuario escriba, y se descuenta la existencia.

## Arquitectura en AWS

![Arquitectura](docs/arquitectura.svg)

| Servicio de AWS | Para qué se usa |
| --- | --- |
| **AWS Amplify** | Aloja el sitio estático con URL pública y HTTPS. |
| **Amazon API Gateway** (API HTTP) | Entrada de la API. |
| **AWS Lambda** (Node.js 24) | Toda la lógica de la API: revisa facturas, calcula precios y compras óptimas. Es el mismo `core.js` que usa la página. |
| **Amazon DynamoDB** | Guarda las compras, ajustes, plan y ventas. Un espacio por negocio, con borrado automático a los 30 días sin uso. |
| **Amazon SNS** | Aviso por correo cuando una compra guardada tiene dinero en riesgo (opcional, el negocio pone su correo). |
| **AWS CloudFormation** | Define toda la infraestructura como código (`infra/template.yaml`). |
| **AWS CodeBuild** | Cada cambio en GitHub se prueba y se despliega solo (`buildspec.yml`): ejecuta las pruebas, empaqueta la función y publica el sitio. |
| **Amazon S3** | Guarda el paquete de la función y los archivos del sitio durante el despliegue. |

Todo es **sin servidores y de pago por uso**, así que un negocio pequeño queda dentro de la capa gratuita o a centavos al mes.

### Decisiones de diseño

- **La lectura de PDF y fotos se hace en el navegador**, con [pdf.js](https://mozilla.github.io/pdf.js/) para PDF con texto y [Tesseract.js](https://github.com/naptha/tesseract.js) (OCR en español) para fotos o PDF escaneados. Así es gratis, la **imagen nunca se sube ni se guarda** (solo los campos extraídos) y no depende de servicios de pago. No lee texto manuscrito.
- **Lector específico para el DTE de El Salvador.** Cada foto se lee en varias pasadas y se **votan** los resultados: se alinean los productos por parecido de nombre y se elige cada cantidad, precio y total por mayoría y por si cuadran entre sí. El DTE en JSON se importa directo, sin OCR.
- **Pensado para El Salvador:** tipos de comprobante DTE (Crédito fiscal, Consumidor final, Sujeto excluido) y dólares. El porcentaje de IVA es configurable (13 % por defecto), pero no es una herramienta multipaís.
- **La existencia es un saldo corrido** con el conteo propio del negocio; el consumo sugerido promedia solo desde que se empezaron a registrar ventas.

## Datos y privacidad

- **Solo datos ficticios.** La página lo recuerda en todo momento; en este repositorio no hay facturas, nombres ni datos reales.
- **Cada negocio tiene su espacio separado**, y los datos de prueba se borran solos a los 30 días sin uso.

## Probar en local

Requiere Node.js 20 o superior.

```bash
npm install
npm test          # 77 pruebas de la lógica (IVA, lectura de facturas, optimizador…)
npm run local     # abre http://localhost:8080 (API local con DynamoDB simulado en memoria)
```

## Desplegar en AWS

1. Crear un bucket de S3 y subir `backend.zip` (la función con `core.js`).
2. Crear la pila de CloudFormation con `infra/template.yaml` (parámetros: `CodeBucket`, y opcionalmente `AlertEmail`).
3. Crear un proyecto de CodeBuild que ejecute `buildspec.yml` desde este repositorio; a partir de ahí cada push despliega la función y el sitio.

## Estructura

| Carpeta | Contenido |
| --- | --- |
| `src/core.js` | Lógica: IVA, duplicados, alzas, unidades, lectura de DTE y texto, optimizador. La usan la página y la API. |
| `backend/handler.js` | API en AWS Lambda. |
| `web/` | Página web (HTML, CSS y JavaScript sin frameworks). |
| `infra/template.yaml` | Infraestructura de AWS (CloudFormation). |
| `buildspec.yml` | Despliegue automático con AWS CodeBuild. |
| `tests/` | Pruebas de la lógica y servidor local. |
| `ejemplos/` | DTE, PDF y fotos ficticios para probar. |
| `docs/` | Diagrama de arquitectura y capturas. |

## Licencias y créditos

El código de FacturaLens Pro es de licencia **MIT** (ver [LICENSE](LICENSE)). Usa, sin modificarlos:

- [Tesseract.js](https://github.com/naptha/tesseract.js) y sus datos de idioma español, licencia Apache-2.0.
- [pdf.js](https://github.com/mozilla/pdf.js) de Mozilla, licencia Apache-2.0.
- Iconos de [Lucide](https://lucide.dev), licencia ISC.
- Tipografía [Archivo](https://github.com/Omnibus-Type/Archivo), licencia SIL Open Font License.

Todos los datos de ejemplo son ficticios.
