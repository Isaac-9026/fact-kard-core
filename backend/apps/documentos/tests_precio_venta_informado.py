"""
Ventas importadas sin precio de venta.

El Excel «Entradas y salidas» puede traer solo el costo de salida. La línea se graba con precio 0
(el Kardex se valoriza al costo), pero el importe vendido es desconocido: `precio_venta_informado`
lo distingue de un precio 0 informado a propósito, y Comprobantes lo muestra como «Sin precio de
venta» o «Precio incompleto» sin tocar los importes guardados.
"""
import io
import tempfile
from datetime import date
from decimal import Decimal
from pathlib import Path

from django.core.management import call_command
from django.urls import reverse

from apps.documentos.models import Documento, DocumentoDetalle
from apps.documentos.serializers import PRECIO_INCOMPLETO, SIN_PRECIO
from apps.documentos.tests_importacion_completar import CompletarBase
from apps.documentos.tests_importacion_kardex import compra, excel, venta

PRECIO = ('RUC/DNI', 'Precio unitario')


def venta_con(codigo, dia, serie, numero, cant, cu, precio):
    """Venta con columna de precio: `precio` None deja la celda vacía."""
    return venta(codigo, dia, 3, serie, numero, cant, cu, ('', '' if precio is None else precio))


class PrecioVentaInformadoTests(CompletarBase):
    def doc(self, serie, numero):
        return Documento.objects.get(empresa=self.empresa, serie_normalizada=serie, numero_normalizado=str(numero))

    def lista(self):
        r = self.client.get(reverse('documento-list-create'), {'clase': 'VENTA', 'page': 1, 'page_size': 50}, **self.headers)
        self.assertEqual(r.status_code, 200, r.content)
        filas = r.data['results'] if isinstance(r.data, dict) and 'results' in r.data else r.data
        return {f"{f['serie_normalizada']}-{f['numero_normalizado']}": f for f in filas}

    def detalle(self, doc):
        r = self.client.get(reverse('documento-detail', args=[doc.id]), **self.headers)
        self.assertEqual(r.status_code, 200, r.content)
        return r.data

    def test_guarda_si_el_excel_traia_el_precio(self):
        self.importar(excel([
            venta_con('011004', 5, 'BS01', 1, 1, 10, None),        # sin precio
            venta_con('011004', 5, 'BS01', 2, 1, 10, 15),          # precio positivo
            venta_con('011004', 5, 'BS01', 3, 1, 10, 0),           # cero explícito
            venta_con('011004', 6, 'BS01', 4, 1, 10, None),        # mixta: una línea sin precio
            venta_con('011049', 6, 'BS01', 4, 1, 10, 20),          #        y otra con precio
            compra('011004', 4, 'F001', 77, 5, 10) + [''],
        ], PRECIO))
        lineas = lambda d: [l.precio_venta_informado for l in d.detalles.order_by('linea')]
        self.assertEqual(lineas(self.doc('BS01', 1)), [False])
        self.assertEqual(lineas(self.doc('BS01', 2)), [True])
        self.assertEqual(lineas(self.doc('BS01', 3)), [True])
        self.assertEqual(lineas(self.doc('BS01', 4)), [False, True])
        self.assertEqual(lineas(self.doc('F001', 77)), [None])
        # Los importes guardados no cambian: la línea sin precio sigue en 0.
        self.assertEqual(self.doc('BS01', 1).total, Decimal('0'))
        self.assertEqual(self.doc('BS01', 3).total, Decimal('0'))
        self.assertGreater(self.doc('BS01', 2).total, Decimal('0'))

        filas = self.lista()
        self.assertEqual(filas['BS01-1']['estado_precio_venta'], SIN_PRECIO)
        self.assertIsNone(filas['BS01-2']['estado_precio_venta'])
        self.assertIsNone(filas['BS01-3']['estado_precio_venta'])   # 0.00 explícito se muestra como 0.00
        self.assertEqual(filas['BS01-4']['estado_precio_venta'], PRECIO_INCOMPLETO)

        det = self.detalle(self.doc('BS01', 4))
        self.assertEqual(det['estado_precio_venta'], PRECIO_INCOMPLETO)
        self.assertEqual([(l['producto_codigo'], l['precio_venta_informado']) for l in det['detalles']],
                         [('011004', False), ('011049', True)])
        compras = self.client.get(reverse('documento-list-create'), {'clase': 'COMPRA'}, **self.headers).data
        compras = compras['results'] if isinstance(compras, dict) and 'results' in compras else compras
        self.assertTrue(all(c['estado_precio_venta'] is None for c in compras))

    def test_sin_columna_de_precio_todas_las_ventas_quedan_sin_precio(self):
        self.importar(excel([venta('011004', 5, 3, 'BS01', 10, 2, 10)], ('RUC/DNI',)))
        self.assertEqual(self.lista()['BS01-10']['estado_precio_venta'], SIN_PRECIO)

    def test_linea_agregada_al_completar_sin_precio_deja_la_venta_incompleta(self):
        self.importar(self.archivo_a())                                     # 011004 con precio 15
        self.importar(excel([venta_con('011049', 5, 'BS01', 500, 2, 10, None)], PRECIO))
        doc = self.boleta()
        self.assertEqual([l.precio_venta_informado for l in self.lineas_vigentes(doc)], [True, False])
        self.assertEqual(self.detalle(doc)['estado_precio_venta'], PRECIO_INCOMPLETO)

    def test_lineas_manuales_e_importaciones_previas_quedan_sin_verificar(self):
        doc_id = self.documento_confirmado('VENTA', [self.linea('VENTA', '1', '0', producto=self.p1)], fecha='2026-01-08')
        self.assertIsNone(DocumentoDetalle.objects.get(documento_id=doc_id).precio_venta_informado)
        self.assertIsNone(self.lista()[f"{Documento.objects.get(pk=doc_id).serie_normalizada}-"
                                       f"{Documento.objects.get(pk=doc_id).numero_normalizado}"]['estado_precio_venta'])


class MarcarPrecioVentaImportadoTests(CompletarBase):
    """Comando para las importaciones hechas antes del campo (sus líneas quedaron en NULL)."""

    def correr(self, *archivos, aplicar=False):
        salida = io.StringIO()
        args = [*archivos, '--empresa', str(self.empresa.id)] + (['--aplicar'] if aplicar else [])
        call_command('marcar_precio_venta_importado', *args, stdout=salida)
        return salida.getvalue()

    def guardar(self, carpeta, nombre, libro):
        ruta = Path(carpeta) / nombre
        ruta.write_bytes(libro.getvalue())
        return str(ruta)

    def test_vista_previa_aplicar_y_repetir(self):
        sin_precio = excel([
            venta('011004', 5, 3, 'BS01', 500, 3, 10),
            venta('011004', 6, 3, 'BS01', 501, 1, 10),
        ], ('RUC/DNI',))
        completa = excel([venta('011049', 5, 3, 'BS01', 500, 2, 10)], ('RUC/DNI',))
        lote_1 = self.importar(sin_precio)['lote']
        lote_2 = self.importar(completa)['lote']                            # completa BS01-500
        # Simula una importación previa al campo: todo en NULL.
        DocumentoDetalle.objects.filter(documento__empresa=self.empresa).update(precio_venta_informado=None)
        sin_precio.seek(0), completa.seek(0)
        with tempfile.TemporaryDirectory() as tmp:
            archivos = [self.guardar(tmp, 'a.xlsx', sin_precio), self.guardar(tmp, 'b.xlsx', completa)]

            previa = self.correr(*archivos)
            self.assertIn(f'Empresa: {self.empresa.id}', previa)
            self.assertIn(f'Lote #{lote_1}: sin precio → 2', previa)
            self.assertIn(f'Lote #{lote_2}: sin precio → 1', previa)       # la línea agregada al completar
            self.assertIn('Líneas que cambiarían: 3', previa)
            self.assertIn('no se grabó nada', previa)
            self.assertFalse(DocumentoDetalle.objects.filter(precio_venta_informado__isnull=False).exists())

            self.assertIn('Listo: 3 líneas marcadas.', self.correr(*archivos, aplicar=True))
            self.assertEqual(
                sorted(DocumentoDetalle.objects.filter(documento__clase='VENTA').values_list('precio_venta_informado', flat=True)),
                [False, False, False],
            )
            # La compra de stock inicial (registro manual) no se toca.
            self.assertFalse(DocumentoDetalle.objects.filter(documento__clase='COMPRA', precio_venta_informado__isnull=False).exists())

            repetido = self.correr(*archivos, aplicar=True)
            self.assertIn('Líneas que cambiarían: 0', repetido)
            self.assertIn('Ya verificadas antes (no se tocan): 3', repetido)

    def test_no_toca_lineas_que_no_estan_en_los_archivos(self):
        self.importar(excel([venta('011004', 5, 3, 'BS01', 600, 1, 10)], ('RUC/DNI',)))
        DocumentoDetalle.objects.update(precio_venta_informado=None)
        with tempfile.TemporaryDirectory() as tmp:
            otro = self.guardar(tmp, 'otro.xlsx', excel([venta('011004', 5, 3, 'BS01', 999, 1, 10)], ('RUC/DNI',)))
            salida = self.correr(otro, aplicar=True)
        self.assertIn('Líneas que cambiarían: 0', salida)
        self.assertIn('filas del Excel sin línea en el sistema: 1', salida)
        self.assertFalse(DocumentoDetalle.objects.filter(precio_venta_informado__isnull=False).exists())
