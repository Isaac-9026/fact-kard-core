# Fact-Kard Core

Sistema web interno de gestión de inventarios y **Kardex valorizado multiempresa** con el método del **Costo Promedio Ponderado** y el **Formato 13.1 SUNAT** (Registro de Inventario Permanente Valorizado).

Fact-Kard Core se desarrolló para el estudio contable **ASESCON** como Proyecto de Innovación y Mejora (SENATI). Reemplaza la elaboración manual del Kardex en Excel. Permite registrar y capturar comprobantes, valorizar existencias, recalcular movimientos atrasados y cerrar períodos con trazabilidad completa, bajo la normativa peruana (Resolución de Superintendencia N.° 234-2006/SUNAT y normas conexas).

> **Alcance:** es un sistema **interno**. No emite comprobantes electrónicos a SUNAT; la facturación electrónica está en el repositorio `fact-kard`.

---

## Funcionalidades principales

| Módulo | Qué hace |
|---|---|
| **Multiempresa** | Varias empresas clientes con datos aislados; cada usuario solo ve las empresas que tiene asignadas. |
| **Períodos y cierres** | Apertura y cierre mensual con sello **SHA-256**; reapertura con motivo y contraseña, que marca como *desactualizados* los meses posteriores ya cerrados. |
| **Comprobantes** | Compras, ventas, notas de crédito y débito, con su ciclo Borrador → Confirmado → Anulado (la anulación se hace con extorno). |
| **Captura masiva** | Subida en lote de XML UBL 2.1, PDF, imágenes y ZIP (hasta 100 archivos). Semáforo por comprobante (listo, pendiente de homologación, requiere corrección), confirmación directa a Kardex, cancelación de lotes de IA y descarte masivo. |
| **OCR con IA (opcional)** | Lectura de PDF e imágenes con Gemini; cada campo trae su nivel de confianza y pasa por validaciones (RUC módulo 11, cuadre de totales, período, duplicados). El XML se lee sin IA. |
| **Homologación** | Equivalencias entre el código y la unidad del proveedor y el producto interno, con factor de conversión. |
| **Importación desde Excel** | Productos, saldos iniciales y Kardex histórico (hasta 50,000 filas por archivo), procesados en segundo plano. |
| **Motor del Kardex (CPP)** | Promedio ponderado permanente, 8 decimales en valores y 6 en el CPP (`ROUND_HALF_UP`), recálculo cronológico automático ante documentos atrasados y ajuste automático de residuos dentro de la tolerancia configurada. |
| **Reportes** | Kardex valorizado paginado, Formato 13.1 en Excel, stock actual y costo de ventas mensual y anual. |
| **Finanzas** | Cuentas por cobrar y por pagar, pagos parciales y vencimientos. Las ventas importadas sin precio se marcan como «Importe pendiente de determinar». |
| **Consulta RUC** | Búsqueda en una copia local del **padrón reducido de SUNAT** (sin enviar datos a terceros). |
| **Seguridad y auditoría** | Token revocable con vigencia de 8 horas, bloqueo por intentos fallidos, roles por empresa y auditoría inmutable (usuario, IP, acción, valor anterior y nuevo). |
| **Respaldos** | Comando para crear, verificar (con SHA-256), retener y restaurar copias de la base de datos. |

---

## Principios de diseño

1. **Aislamiento multiempresa:** cada petición indica la empresa activa (`X-Empresa-Id`), y las consultas, exportaciones y tareas en segundo plano filtran por `empresa_id`.
2. **Cero `float`:** todos los cálculos usan `Decimal` con `ROUND_HALF_UP`.
3. **Inmutabilidad:** `movimiento` y `auditoria` son de solo inserción (disparadores en PostgreSQL impiden `UPDATE` y `DELETE`). Anular un documento registra un extorno.
4. **Transacciones atómicas:** confirmar, anular o recalcular se hace en una sola transacción, con bloqueo de filas (`select_for_update`) en el orden documento → período → saldo del producto.
5. **Trazabilidad de recálculos:** cada recálculo guarda el CPP, el valor y el saldo anterior y nuevo en `recalculo_detalle`.

---

## Flujo de confirmación de un documento

```
[ Comprobante (manual, Excel, XML u OCR) ]
                 │
                 ▼
[ Validaciones: período abierto, duplicados, IGV, homologación ]
                 │
                 ▼
[ transaction.atomic ]
   ├── Bloqueo: documento → período → saldo y stock del producto
   ├── Cálculo del CPP e inserción en 'movimiento' (solo inserción)
   ├── Valorización del movimiento
   ├── Recálculo de los movimientos posteriores (si el documento es atrasado)
   └── Registro en 'auditoria'
                 │
                 ▼
[ Kardex valorizado y Formato 13.1 ]
```

---

## Estructura del proyecto

```
fact-kard-core/
├── backend/
│   ├── apps/
│   │   ├── auditoria/      # Registro inmutable de eventos
│   │   ├── catalogos/      # Catálogos SUNAT (tablas 5, 6, 10 y 12) y tipo de cambio
│   │   ├── consulta_ruc/   # Padrón reducido SUNAT local
│   │   ├── documentos/     # Comprobantes, captura masiva, OCR, importación Excel y finanzas
│   │   ├── empresas/       # Multiempresa, establecimientos, períodos y cierres
│   │   ├── inventario/     # Productos, unidades, almacenes, terceros y homologación
│   │   ├── kardex/         # Motor CPP, movimientos, recálculos e incidencias
│   │   ├── reportes/       # Kardex, Formato 13.1, stock y costo de ventas
│   │   ├── respaldo/       # Copias de seguridad y restauración
│   │   └── usuarios/       # Autenticación, roles y asignaciones
│   ├── config/             # Configuración de Django
│   ├── manage.py
│   └── requirements.txt
├── deploy/docker/          # Despliegue en el VPS (Nginx, Gunicorn, PostgreSQL, Redis)
├── docs/                   # Esquema SQL, índices, precisión decimal y despliegue
├── frontend/               # React 19 + TypeScript + Vite
├── docker-compose.yml      # Entorno de desarrollo local
└── README.md
```

---

## Requisitos

- **Backend:** Python 3.12 o superior (la imagen Docker usa 3.13) y Django 6.
- **Base de datos:** PostgreSQL 16 o superior.
- **Frontend:** Node.js 22 LTS o superior.
- **Opcional:** clave de Gemini (`GEMINI_API_KEY`) para el OCR y el padrón reducido de SUNAT para la consulta RUC.

---

## Instalación rápida con Docker (recomendada)

```bash
git clone https://github.com/Isaac-9026/fact-kard-core.git
cd fact-kard-core
cp .env.example .env        # en Windows: copy .env.example .env
# completar DEV_DB_PASSWORD y DEMO_PASSWORD (mínimo 12 caracteres)
docker compose up -d --build
```

- Frontend: `http://localhost:5173`
- API: `http://localhost:8000/api`
- Con `FK_DEMO=1` se crea la empresa demo y el usuario `DEMO_USERNAME`.
- Las migraciones se aplican solas al arrancar el backend.
- Este entorno es **solo para desarrollo**. Para el servidor se usa `deploy/docker/` (ver `docs/DESPLIEGUE_DOCKER.md`).

### Activar la consulta RUC (opcional)

1. Descargar el ZIP del padrón reducido desde la página de SUNAT.
2. Copiarlo al contenedor e importarlo:
   ```bash
   docker compose cp padron_reducido_ruc.zip backend:/tmp/padron_reducido_ruc.zip
   docker compose exec backend python manage.py importar_padron_ruc /tmp/padron_reducido_ruc.zip
   ```
3. Crear un `docker-compose.override.yml` local con `CONSULTA_RUC_PROVEEDOR: padron_reducido` en el servicio `backend` y ejecutar `docker compose up -d backend`.
4. Verificar con `docker compose exec backend python manage.py estado_padron_ruc`.

---

## Instalación manual (sin Docker)

### Backend

```bash
cd backend
python -m venv .venv
# Linux / macOS: source .venv/bin/activate
# Windows:       .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env        # completar DB_NAME, DB_USER, DB_PASSWORD, DB_HOST y DB_PORT
python manage.py migrate
python manage.py seed_catalogos_sunat
python manage.py runserver 8000
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

---

## Comandos útiles

| Comando | Para qué sirve |
|---|---|
| `python manage.py seed_catalogos_sunat` | Carga los catálogos oficiales de SUNAT. |
| `python manage.py procesar_trabajos_importacion` | Procesa importaciones y lotes de captura en segundo plano. |
| `python manage.py importar_padron_ruc <zip>` | Importa el padrón reducido de SUNAT. |
| `python manage.py estado_padron_ruc` | Muestra el padrón activo y su cantidad de registros. |
| `python manage.py respaldo crear` | Crea una copia de seguridad (`verificar`, `retener` y `restaurar` también están disponibles). |
| `python manage.py marcar_precio_venta_importado` | Marca las ventas importadas sin precio de venta (simula por defecto; aplica con `--aplicar`). |

---

## Documentación de la API

Con el backend en ejecución:

- **Swagger UI:** `http://localhost:8000/api/docs/`
- **Esquema OpenAPI 3.0:** `http://localhost:8000/api/schema/`

---

## Pruebas automatizadas

```bash
# Backend (Django, sobre PostgreSQL)
cd backend
python manage.py test --parallel 2

# Frontend
cd frontend
npm test
npm run lint
npm run build
```

La integración continua (GitHub Actions) ejecuta las pruebas del backend y del frontend en cada push y pull request hacia `main` y `develop`. A diciembre de 2026, el proyecto cuenta con más de 1,100 pruebas en el backend y más de 250 en el frontend.

---

## Autores

- **Paucar Chuquispuma, Isai Isaac**
- **Romero de la Cruz, Cristhian**

Proyecto de Innovación y Mejora — Carrera de Ingeniería de Software con Inteligencia Artificial, SENATI (CFP Chincha), 2026.
