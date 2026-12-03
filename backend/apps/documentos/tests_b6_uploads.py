"""Bloque 6 — controles y almacenamiento temporal de archivos de captura."""
import io
import os
import tempfile
import time
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.documentos.captura_services import generar_borrador_desde_captura
from apps.documentos.fixtures_bloque2 import Bloque2Fixture, construir_xml_ubl
from apps.documentos.models import CapturaCampo, Documento, DocumentoCaptura, SerieComprobante
from apps.documentos.services import confirmar_documento_validacion
from apps.documentos.uploads import (
    limpiar_capturas_tmp_antiguas,
    nombre_seguro,
    prefijo_captura_tmp_empresa,
)
from apps.empresas.models import Empresa
from apps.kardex.models import Incidencia
from apps.usuarios.models import UsuarioEmpresa


class UploadsTests(Bloque2Fixture, TestCase):
    def setUp(self):
        self.crear_base()
        self.tmp_media = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp_media.cleanup)
        self.override = override_settings(MEDIA_ROOT=self.tmp_media.name)
        self.override.enable()
        self.addCleanup(self.override.disable)

    def subir(self, nombre, contenido, tipo, mime):
        return self.client.post(reverse('documento-captura-subir'),
                                {'archivo': SimpleUploadedFile(nombre, contenido, content_type=mime), 'tipo': tipo},
                                format='multipart', **self.headers)

    def assert_rechazo(self, resp, texto):
        self.assertEqual(resp.status_code, 400, getattr(resp, 'data', None))
        self.assertIn(texto, str(resp.data))
        self.assertFalse(DocumentoCaptura.objects.filter(empresa=self.empresa).exists())

    def test_archivos_validos(self):
        xml = construir_xml_ubl(numero='1').encode()
        r_xml = self.subir('../../etc/fact ura?.xml', xml, 'XML', 'text/xml')
        r_pdf = self.subir('scan.PDF', b'%PDF-1.7 x', 'ESCANER', 'application/octet-stream')
        r_png = self.subir('foto.png', b'\x89PNG\r\n\x1a\n' + b'0' * 10, 'IMAGEN', 'image/png')
        self.assertEqual(r_xml.status_code, 201)
        self.assertEqual(r_pdf.status_code, 201)
        self.assertEqual(r_png.status_code, 201)

        cap_xml = DocumentoCaptura.objects.get(pk=r_xml.data['id'])
        cap_pdf = DocumentoCaptura.objects.get(pk=r_pdf.data['id'])
        cap_png = DocumentoCaptura.objects.get(pk=r_png.data['id'])

        # XML no se persiste en disco; mantiene uploads/xml/...
        self.assertEqual(cap_xml.ruta_archivo, 'uploads/xml/fact_ura.xml')
        # PDF/IMAGEN/ESCANER se guardan en capturas_tmp/empresa_<id>/<hash><ext>
        prefijo = prefijo_captura_tmp_empresa(self.empresa.id)
        self.assertTrue(cap_pdf.ruta_archivo.startswith(prefijo) and cap_pdf.ruta_archivo.endswith('.pdf'))
        self.assertTrue(cap_png.ruta_archivo.startswith(prefijo) and cap_png.ruta_archivo.endswith('.png'))
        self.assertTrue((Path(self.tmp_media.name) / cap_pdf.ruta_archivo).is_file())
        self.assertTrue((Path(self.tmp_media.name) / cap_png.ruta_archivo).is_file())

    @override_settings(CAPTURA_MAX_BYTES=1024)
    def test_tamano_maximo(self):
        self.assert_rechazo(self.subir('grande.pdf', b'%PDF' + b'0' * 2000, 'PDF', 'application/pdf'), 'tamaño máximo')

    def test_archivo_vacio(self):
        self.assert_rechazo(self.subir('vacio.pdf', b'', 'PDF', 'application/pdf'), 'archivo')

    def test_extension_no_permitida(self):
        self.assert_rechazo(self.subir('malo.exe', b'%PDF-1.4', 'PDF', 'application/pdf'), 'no permitida')
        self.assert_rechazo(self.subir('foto.png', b'\x89PNG\r\n\x1a\n', 'XML', 'image/png'), 'no permitida')

    def test_mime_que_no_corresponde(self):
        self.assert_rechazo(self.subir('doc.pdf', b'%PDF-1.4', 'PDF', 'text/html'), 'MIME')

    def test_contenido_que_no_corresponde_a_la_extension(self):
        self.assert_rechazo(self.subir('falso.pdf', b'MZ\x90\x00 ejecutable', 'PDF', 'application/pdf'), 'contenido')

    def test_xml_con_entidades_rechazado(self):
        xml = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><Invoice>&a;</Invoice>'
        self.assert_rechazo(self.subir('bomba.xml', xml, 'XML', 'text/xml'), 'DOCTYPE')

    def test_nombre_seguro(self):
        self.assertEqual(nombre_seguro('C:\\Users\\x\\Factura Enero (1).PDF'), 'Factura_Enero_1.pdf')
        self.assertEqual(nombre_seguro('../../../etc/passwd.xml'), 'passwd.xml')
        self.assertNotIn('/', nombre_seguro('/tmp/../.xml'))
        self.assertLessEqual(len(nombre_seguro('a' * 500 + '.pdf')), 84)


class CapturaArchivoTmpLifecycleTests(Bloque2Fixture, TestCase):
    def setUp(self):
        self.crear_base()
        self.tmp_media = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp_media.cleanup)
        self.override = override_settings(MEDIA_ROOT=self.tmp_media.name)
        self.override.enable()
        self.addCleanup(self.override.disable)

    def _crear_captura_con_campos(self, *, tipo='IMAGEN', nombre='factura.png', contenido=None, mime='image/png'):
        if contenido is None:
            contenido = b'\x89PNG\r\n\x1a\n' + b'0' * 16
        resp = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile(nombre, contenido, content_type=mime), 'tipo': tipo},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp.status_code, 201, getattr(resp, 'data', None))
        captura = DocumentoCaptura.objects.get(pk=resp.data['id'])
        # Poblar campos mínimos para poder generar borrador
        campos_cab = {
            'ruc_emisor': '20555000111',
            'razon_social_emisor': 'PROVEEDOR TMP S.A.C.',
            'ruc_cliente': self.empresa.ruc,
            'tipo_comprobante': '01',
            'serie': 'F001',
            'numero': '901',
            'fecha_emision': '2026-01-10',
            'moneda': 'PEN',
            'subtotal': '100.00',
            'igv': '18.00',
            'total': '118.00',
        }
        for k, v in campos_cab.items():
            CapturaCampo.objects.update_or_create(
                documento_captura=captura, seccion='CABECERA', numero_linea=None, nombre_campo=k,
                defaults={'valor_extraido': v, 'confianza': Decimal('95.0000')},
            )
        campos_det = {
            'codigo_externo': 'SKU-TMP-1',
            'descripcion': 'INSUMO TMP',
            'unidad_medida': 'NIU',
            'cantidad': '10',
            'precio_unitario': '10.00',
            'valor_total': '100.00',
            'igv': '18.00',
            'afectacion_igv': 'GRAVADO',
        }
        for k, v in campos_det.items():
            CapturaCampo.objects.update_or_create(
                documento_captura=captura, seccion='DETALLE', numero_linea=1, nombre_campo=k,
                defaults={'valor_extraido': v, 'confianza': Decimal('95.0000')},
            )
        return captura

    def test_descarga_autenticada_aislamiento_y_cabeceras(self):
        pdf_bytes = b'%PDF-1.7\n%contenido de prueba\n'
        captura = self._crear_captura_con_campos(tipo='PDF', nombre='boleta.pdf', contenido=pdf_bytes, mime='application/pdf')

        url = reverse('documento-captura-archivo', args=[captura.id])
        resp = self.client.get(url, **self.headers)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(b''.join(resp.streaming_content), pdf_bytes)
        self.assertEqual(resp['Content-Type'], 'application/pdf')
        self.assertIn('inline', resp['Content-Disposition'])
        self.assertEqual(resp['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(resp['Cache-Control'], 'private, no-store')

        # Aislamiento multiempresa: otra empresa recibe 404
        UsuarioEmpresa.objects.create(usuario=self.usuario, empresa=self.otra_empresa, rol='ADMIN', activo=True)
        resp_ajeno = self.client.get(url, HTTP_X_EMPRESA_ID=str(self.otra_empresa.id))
        self.assertEqual(resp_ajeno.status_code, 404)

        # XML devuelve 404 porque no persiste en disco
        xml_bytes = construir_xml_ubl(numero='77').encode()
        r_xml = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('fact.xml', xml_bytes, content_type='text/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(self.client.get(reverse('documento-captura-archivo', args=[r_xml.data['id']]), **self.headers).status_code, 404)

        # Anti path-traversal
        captura.ruta_archivo = '../otro_archivo.pdf'
        captura.save(update_fields=['ruta_archivo'])
        self.assertEqual(self.client.get(url, **self.headers).status_code, 404)

    def test_conversion_tiff_modos_no_rgb(self):
        for modo, color in (('CMYK', (0, 100, 100, 0)), ('L', 180), ('1', 1), ('RGBA', (20, 40, 200, 128))):
            buf = io.BytesIO()
            Image.new(modo, (12, 12), color=color).save(buf, format='TIFF')
            resp = self.client.post(
                reverse('documento-captura-subir'),
                {'archivo': SimpleUploadedFile(f'escaner_{modo}.tif', buf.getvalue(), content_type='image/tiff'), 'tipo': 'ESCANER'},
                format='multipart',
                **self.headers,
            )
            self.assertEqual(resp.status_code, 201, (modo, getattr(resp, 'data', None)))
            captura = DocumentoCaptura.objects.get(pk=resp.data['id'])
            self.assertTrue(captura.ruta_archivo.endswith('.webp'))

            r_dl = self.client.get(reverse('documento-captura-archivo', args=[captura.id]), **self.headers)
            self.assertEqual(r_dl.status_code, 200)
            self.assertEqual(r_dl['Content-Type'], 'image/webp')
            with Image.open(io.BytesIO(b''.join(r_dl.streaming_content))) as out:
                self.assertEqual(out.format, 'WEBP')

    def test_rollback_limpia_archivo_si_falla_transaccion(self):
        pdf_bytes = b'%PDF-1.7\n%rollback test\n'
        with patch('apps.documentos.captura_services.extraer_ocr_basico', side_effect=RuntimeError('OCR caido')):
            with self.assertRaises(RuntimeError):
                self.client.post(
                    reverse('documento-captura-subir'),
                    {'archivo': SimpleUploadedFile('fallo.pdf', pdf_bytes, content_type='application/pdf'), 'tipo': 'PDF'},
                    format='multipart',
                    **self.headers,
                )
        carpeta = Path(self.tmp_media.name) / 'capturas_tmp' / f'empresa_{self.empresa.id}'
        archivos = list(carpeta.glob('*')) if carpeta.exists() else []
        self.assertEqual(archivos, [])

    def test_eliminar_captura_y_borrador_en_bloque_con_on_commit(self):
        captura = self._crear_captura_con_campos(tipo='IMAGEN', nombre='borrador_img.png')
        ruta_fisica = Path(self.tmp_media.name) / captura.ruta_archivo
        self.assertTrue(ruta_fisica.is_file())

        res_b = generar_borrador_desde_captura(
            captura_id=captura.id, empresa_id=self.empresa.id, usuario=self.usuario, almacen_id=self.almacen.id,
        )
        doc_id = res_b['documento_id']
        self.assertTrue(Documento.objects.filter(pk=doc_id, estado='BORRADOR').exists())
        self.assertTrue(Incidencia.objects.filter(documento_id=doc_id, tipo='PRODUCTO_SIN_HOMOLOGAR').exists())

        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.delete(reverse('documento-captura-detail', args=[captura.id]), **self.headers)
        self.assertEqual(resp.status_code, 204, getattr(resp, 'data', None))
        self.assertFalse(DocumentoCaptura.objects.filter(pk=captura.id).exists())
        self.assertFalse(Documento.objects.filter(pk=doc_id).exists())
        self.assertFalse(Incidencia.objects.filter(tipo='PRODUCTO_SIN_HOMOLOGAR').exists())
        self.assertFalse(ruta_fisica.exists())

    def test_rechaza_descartar_captura_con_confirmado_o_borrador_con_serie(self):
        captura = self._crear_captura_con_campos(tipo='PDF', nombre='con_serie.pdf', contenido=b'%PDF-1.7\n1\n', mime='application/pdf')
        res_b = generar_borrador_desde_captura(
            captura_id=captura.id, empresa_id=self.empresa.id, usuario=self.usuario, almacen_id=self.almacen.id,
        )
        doc = Documento.objects.get(pk=res_b['documento_id'])
        serie = SerieComprobante.objects.create(
            empresa=self.empresa, establecimiento=self.establecimiento,
            tipo_comprobante=self.factura, serie='F001', ultimo_correlativo=1, activo=True,
        )
        doc.serie_comprobante = serie
        doc.save(update_fields=['serie_comprobante'])

        r_serie = self.client.delete(reverse('documento-captura-detail', args=[captura.id]), **self.headers)
        self.assertEqual(r_serie.status_code, 400)
        self.assertTrue(DocumentoCaptura.objects.filter(pk=captura.id).exists())

        doc.serie_comprobante = None
        doc.estado = 'CONFIRMADO'
        doc.save(update_fields=['serie_comprobante', 'estado'])
        r_conf = self.client.delete(reverse('documento-captura-detail', args=[captura.id]), **self.headers)
        self.assertEqual(r_conf.status_code, 400)
        self.assertTrue(DocumentoCaptura.objects.filter(pk=captura.id).exists())

    def test_no_borra_archivo_si_otra_captura_activa_lo_referencia(self):
        cap1 = self._crear_captura_con_campos(tipo='IMAGEN', nombre='compartida.png')
        cap2 = DocumentoCaptura.objects.create(
            empresa=self.empresa, tipo='IMAGEN', ruta_archivo=cap1.ruta_archivo,
            hash_sha256='f' * 64, estado_proceso='PROCESADO', subido_por=self.usuario,
        )
        ruta_fisica = Path(self.tmp_media.name) / cap1.ruta_archivo

        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.delete(reverse('documento-captura-detail', args=[cap1.id]), **self.headers).status_code, 204)
        self.assertTrue(ruta_fisica.is_file())  # cap2 sigue activa

        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.delete(reverse('documento-captura-detail', args=[cap2.id]), **self.headers).status_code, 204)
        self.assertFalse(ruta_fisica.exists())

    def test_confirmar_documento_elimina_archivo_tmp_on_commit(self):
        captura = self._crear_captura_con_campos(tipo='PDF', nombre='para_confirmar.pdf', contenido=b'%PDF-1.7\nconfirm\n', mime='application/pdf')
        ruta_fisica = Path(self.tmp_media.name) / captura.ruta_archivo

        # Crear equivalencia para homologar la línea antes de generar borrador
        from apps.inventario.models import ProductoEquivalencia
        ProductoEquivalencia.objects.create(
            empresa=self.empresa, tercero=self.proveedor, codigo_externo='SKU-TMP-1',
            unidad_externa_codigo=self.und, producto_unidad=self.pu,
            factor_conversion=Decimal('1.00000000'), confirmado_por=self.usuario,
        )

        res_b = generar_borrador_desde_captura(
            captura_id=captura.id, empresa_id=self.empresa.id, usuario=self.usuario, almacen_id=self.almacen.id,
        )
        doc = Documento.objects.get(pk=res_b['documento_id'])
        doc.estado_revision = 'REVISADO'
        doc.save(update_fields=['estado_revision'])

        with self.captureOnCommitCallbacks(execute=True):
            confirmado = confirmar_documento_validacion(doc.id, self.empresa.id, self.usuario.id)
        self.assertEqual(confirmado.estado, 'CONFIRMADO')
        self.assertFalse(ruta_fisica.exists())
        self.assertTrue(DocumentoCaptura.objects.filter(pk=captura.id).exists())
        self.assertEqual(self.client.get(reverse('documento-captura-archivo', args=[captura.id]), **self.headers).status_code, 404)

    def test_eliminar_borrador_desde_comprobantes_resetea_estado_captura(self):
        captura = self._crear_captura_con_campos(tipo='IMAGEN', nombre='reset_estado.png')
        ruta_fisica = Path(self.tmp_media.name) / captura.ruta_archivo
        res_b = generar_borrador_desde_captura(
            captura_id=captura.id, empresa_id=self.empresa.id, usuario=self.usuario, almacen_id=self.almacen.id,
        )
        doc_id = res_b['documento_id']

        resp = self.client.delete(reverse('documento-detail', args=[doc_id]), **self.headers)
        self.assertEqual(resp.status_code, 204)
        captura.refresh_from_db()
        self.assertIsNone(captura.documento_id)
        self.assertEqual(captura.estado_proceso, 'PROCESADO')
        self.assertTrue(ruta_fisica.is_file())

    def test_limpiar_capturas_tmp_antiguas_solo_huerfanos(self):
        cap_activa = self._crear_captura_con_campos(tipo='PDF', nombre='vieja_activa.pdf', contenido=b'%PDF-1.7\nactiva\n', mime='application/pdf')
        ruta_activa = Path(self.tmp_media.name) / cap_activa.ruta_archivo
        ruta_huerfana = ruta_activa.with_name(f'{"a" * 64}.pdf')
        ruta_huerfana.write_bytes(b'%PDF-1.7\nhuerfana\n')

        hace_35_dias = time.time() - (35 * 86400)
        os.utime(ruta_activa, (hace_35_dias, hace_35_dias))
        os.utime(ruta_huerfana, (hace_35_dias, hace_35_dias))

        eliminados = limpiar_capturas_tmp_antiguas(dias=30)
        self.assertEqual(eliminados, 1)
        self.assertFalse(ruta_huerfana.exists())
        self.assertTrue(ruta_activa.is_file())
