# FacturaLens Pro

Revisa las compras de un pequeño negocio **antes de pagar**: comprueba el IVA y las sumas, detecta duplicados y alzas de precio, y calcula cuánto dinero está en riesgo.

Proyecto para el Hackathon AWS desde Cero (reto: Inteligencia de Datos). Pregunta de negocio que responde: **¿estoy pagando de más a mis proveedores?**

> Trabajo en progreso. Este README se completa al final del hackathon.

## Probar en local

```bash
npm test          # pruebas de la lógica
npm run local     # abre http://localhost:8080 (DynamoDB simulado en memoria)
```

## Estructura

| Carpeta | Contenido |
| --- | --- |
| `src/core.js` | Lógica de revisión (IVA, duplicados, alzas, unidades). La usan la web y la API |
| `backend/handler.js` | API en AWS Lambda |
| `web/` | Página web |
| `infra/template.yaml` | Infraestructura de AWS (CloudFormation) |
| `buildspec.yml` | Despliegue automático con AWS CodeBuild |
| `ejemplos/` | DTE ficticios para probar |

Todos los datos de ejemplo son ficticios.
