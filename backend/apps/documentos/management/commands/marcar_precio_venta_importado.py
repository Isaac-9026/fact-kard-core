"""
Marca `precio_venta_informado` en ventas ya importadas, a partir de los Excel originales.

Las importaciones anteriores al campo no guardaron si el Excel traía el precio de venta: esas
líneas quedaron con precio 0 y `precio_venta_informado = NULL` (sin verificar). Este comando
vuelve a leer los archivos indicados y, para cada fila de venta (operación 01), busca en la
empresa la línea importada del mismo comprobante, producto y cantidad:

- fila sin precio unitario  → la línea queda en False (sin precio de venta);
- fila con precio informado → la línea queda en True (incluido el precio 0 explícito).

Solo cambia líneas activas con el dato aún en NULL, así que repetirlo no cambia nada. Sin
--aplicar solo muestra la empresa, los lotes y cuántas líneas cambiaría.

    python manage.py marcar_precio_venta_importado --empresa 12 archivo1.xlsx ... archivo8.xlsx
    python manage.py marcar_precio_venta_importado --empresa 12 archivo1.xlsx ... --aplicar
"""
from collections import Counter, defaultdict
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Q

from apps.documentos.importacion_kardex_excel import leer_archivo
from apps.documentos.models import DocumentoDetalle
from apps.empresas.models import Empresa


def _cantidad(valor):
    return valor.normalize() if valor is not None else valor


class Command(BaseCommand):
    help = 'Marca si las ventas importadas traían precio de venta, según los Excel originales (sin --aplicar solo muestra).'

    def add_arguments(self, parser):
        parser.add_argument('archivos', nargs='+', help='Excel de Entradas y salidas que se importaron.')
        parser.add_argument('--empresa', type=int, required=True, help='ID de la empresa.')
        parser.add_argument('--aplicar', action='store_true', help='Graba los cambios (por defecto solo muestra).')

    def handle(self, *args, archivos, empresa, aplicar, **options):
        emp = Empresa.objects.filter(pk=empresa).first()
        if emp is None:
            raise CommandError(f'No existe la empresa {empresa}.')

        # 1. Filas de venta de los Excel: (tipo, serie, número, código, cantidad) → informado (sí/no).
        filas = Counter()
        leidas = sin_precio = con_precio = 0
        for ruta in archivos:
            path = Path(ruta)
            if not path.is_file():
                raise CommandError(f'No se encontró el archivo {ruta}.')
            with path.open('rb') as f:
                for fila in leer_archivo(f, path.name):
                    if fila.operacion != '01' or fila.errores:
                        continue
                    leidas += 1
                    informado = fila.precio_unitario is not None
                    con_precio += informado
                    sin_precio += not informado
                    filas[(fila.tipo, fila.serie, fila.numero, fila.codigo, _cantidad(fila.cantidad), informado)] += 1

        # 2. Líneas de venta importadas de la empresa (creadas con el comprobante o al completarlo).
        lineas = (
            DocumentoDetalle.objects.filter(
                documento__empresa_id=emp.id, documento__clase='VENTA', tipo_operacion__codigo_interno='VENTA',
                revertida_en__isnull=True,
            )
            .filter(Q(documento__origen_captura='IMPORTACION') | Q(importacion_lote__isnull=False))
            .select_related('documento__tipo_comprobante', 'producto')
            .order_by('documento_id', 'linea')
        )
        por_clave = defaultdict(list)
        for d in lineas:
            doc = d.documento
            clave = (doc.tipo_comprobante.codigo_sunat, doc.serie_normalizada, doc.numero_normalizado,
                     d.producto.codigo_interno, _cantidad(d.cantidad_original))
            por_clave[clave].append(d)

        # 3. Emparejar: cada fila del Excel toma una línea del mismo comprobante, producto y cantidad.
        cambios = {False: [], True: []}
        sin_par = ya_verificadas = 0
        for (tipo, serie, numero, codigo, cantidad, informado), veces in sorted(filas.items(), key=str):
            disponibles = por_clave.get((tipo, serie, numero, codigo, cantidad), [])
            for _ in range(veces):
                if not disponibles:
                    sin_par += 1
                    continue
                d = disponibles.pop(0)
                if d.precio_venta_informado is None:
                    cambios[informado].append(d)
                else:
                    ya_verificadas += 1

        # 4. Resumen por lote (lote del comprobante o, si la línea se agregó al completar, el de la línea).
        por_lote = Counter()
        for informado, lista in cambios.items():
            for d in lista:
                lote = d.importacion_lote_id or d.documento.importacion_lote_id
                por_lote[(lote, informado)] += 1

        out = self.stdout.write
        out(f'Empresa: {emp.id} · {emp.razon_social} · RUC {emp.ruc}')
        out(f'Archivos leídos: {len(archivos)} · filas de venta: {leidas} (sin precio {sin_precio}, con precio {con_precio})')
        out('Lotes con líneas por cambiar:')
        if not por_lote:
            out('  (ninguno)')
        for lote in sorted({l for l, _ in por_lote}, key=lambda x: (x is None, x)):
            out(f'  Lote #{lote}: sin precio → {por_lote[(lote, False)]} · con precio → {por_lote[(lote, True)]}')
        total = len(cambios[False]) + len(cambios[True])
        out(f'Líneas que cambiarían: {total} (sin precio {len(cambios[False])}, con precio {len(cambios[True])})')
        out(f'Ya verificadas antes (no se tocan): {ya_verificadas} · filas del Excel sin línea en el sistema: {sin_par}')

        if not aplicar:
            out(self.style.WARNING('Vista previa: no se grabó nada. Agregue --aplicar para marcar las líneas.'))
            return
        with transaction.atomic():
            for informado, lista in cambios.items():
                DocumentoDetalle.objects.filter(
                    pk__in=[d.pk for d in lista], precio_venta_informado__isnull=True,
                ).update(precio_venta_informado=informado)
        out(self.style.SUCCESS(f'Listo: {total} líneas marcadas.'))
