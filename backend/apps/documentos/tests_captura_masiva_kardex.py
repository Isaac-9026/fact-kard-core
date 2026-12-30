"""
Pruebas de integración para Fases 2 y 3 de Captura Masiva y Confirmación Directa a Kardex:
- Subida masiva unificada (XML, PDF, Imagen, ZIP) en modo síncrono y en cola asíncrona (202).
- Semáforo operativo en listado y detalle de capturas.
- Aprobación y confirmación directa a Kardex (individual y lote), re-homologación de borradores,
  rollback atómico ante líneas sin homologar, aislamiento multiempresa y permisos.
"""
import io
import json
import tempfile
import zipfile
from decimal import Decimal
from pathlib import Path
from unittest.mock import MagicMock, patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.auditoria.models import Auditoria
from apps.documentos.fixtures_bloque2 import Bloque2Fixture, construir_xml_ubl
from apps.documentos.importacion_worker import procesar_siguiente_trabajo
from apps.documentos.models import Documento, DocumentoCaptura, ImportacionTrabajo
from apps.kardex.models import Incidencia, Movimiento, SaldoCppActual, StockAlmacen
from apps.usuarios.models import Usuario, UsuarioEmpresa

RUC_PROV_A = '20888000101'


def _mock_gemini_response(ruc_emisor: str, ruc_cliente: str, serie: str, numero: str):
    payload = {
        'ruc_emisor': ruc_emisor,
        'razon_social_emisor': 'PROVEEDOR IA SAC',
        'ruc_cliente': ruc_cliente,
        'razon_social_cliente': 'EMPRESA PRUEBA SAC',
        'tipo_comprobante': '01',
        'serie': serie,
        'numero': numero,
        'fecha_emision': '2026-01-15',
        'moneda': 'PEN',
        'subtotal': '100.00',
        'igv': '18.00',
        'total': '118.00',
        'afectacion_igv': 'GRAVADO',
        'items': [
            {
                'codigo': 'ABC-01',
                'descripcion': 'PRODUCTO IA',
                'unidad_medida': 'NIU',
                'cantidad': '5.00',
                'valor_unitario': '20.00',
                'valor_total': '100.00',
            }
        ],
        'confianza': 97,
    }
    body = json.dumps({'candidates': [{'content': {'parts': [{'text': json.dumps(payload)}]}}]}).encode('utf-8')
    resp = MagicMock()
    resp.read.return_value = body
    resp.__enter__.return_value = resp
    resp.__exit__.return_value = None
    return resp


class CapturaMasivaYConfirmacionKardexTests(Bloque2Fixture, TestCase):
    def setUp(self):
        self.crear_base()
        UsuarioEmpresa.objects.create(usuario=self.usuario, empresa=self.otra_empresa, rol='ADMIN')
        self.headers_otra = {'HTTP_X_EMPRESA_ID': str(self.otra_empresa.id)}
        # Establecer fecha dentro del periodo abierto (enero 2026 en Bloque2Fixture)
        self.fecha_ok = '2026-01-10'

    def _crear_xml(self, *, serie='F301', numero='0001', codigo='ABC-01', cantidad='4', precio='10.00', fecha=None):
        return construir_xml_ubl(
            serie=serie,
            numero=numero,
            emisor=RUC_PROV_A,
            emisor_nombre='PROVEEDOR MASIVO SAC',
            receptor=self.empresa.ruc,
            receptor_nombre=self.empresa.razon_social,
            fecha=fecha or self.fecha_ok,
            lineas=[{'codigo': codigo, 'descripcion': 'PRODUCTO PRUEBA', 'cantidad': cantidad, 'precio': precio}],
        )

    def _homologar(self, captura_id, codigo='ABC-01'):
        resp = self.client.post(
            reverse('producto-equivalencia-list-create'),
            {
                'captura': captura_id,
                'codigo_externo': codigo,
                'descripcion_externa': 'PRODUCTO PRUEBA',
                'unidad_externa_codigo': 'NIU',
                'producto_unidad': self.pu.id,
                'factor_conversion': '1',
                'activa': True,
            },
            format='json',
            **self.headers,
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        return resp.data

    @override_settings(GEMINI_API_KEY='test-key')
    @patch('urllib.request.urlopen')
    def test_lote_mixto_sincrono_xml_pdf_png_zip_y_tolerancia_errores(self, mock_urlopen):
        mock_urlopen.side_effect = [
            _mock_gemini_response(RUC_PROV_A, self.empresa.ruc, 'F001', '101'),
            _mock_gemini_response(RUC_PROV_A, self.empresa.ruc, 'F001', '102'),
        ]
        xml_1 = self._crear_xml(serie='F301', numero='0001')
        pdf_bytes = b'%PDF-1.4\n%simulacion\n%%EOF'
        png_bytes = b'\x89PNG\r\n\x1a\n' + b'\x00' * 32
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, 'w') as zf:
            zf.writestr('docs/F301-0002.xml', self._crear_xml(serie='F301', numero='0002'))
            zf.writestr('docs/foto.png', png_bytes)

        archivos = [
            SimpleUploadedFile('F301-0001.xml', xml_1.encode(), content_type='application/xml'),
            SimpleUploadedFile('factura.pdf', pdf_bytes, content_type='application/pdf'),
            SimpleUploadedFile('paquete.zip', zip_buf.getvalue(), content_type='application/zip'),
            SimpleUploadedFile('invalido.exe', b'MZ...', content_type='application/octet-stream'),
        ]

        resp = self.client.post(
            reverse('documento-captura-subir-lote'),
            {'archivos': archivos},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(resp.data['modo'], 'SINCRONO')
        self.assertEqual(resp.data['nuevos'], 4)
        self.assertEqual(resp.data['errores'], 1)
        tipos = {r['nombre_archivo']: r['tipo'] for r in resp.data['resultados']}
        self.assertEqual(tipos['F301-0001.xml'], 'XML')
        self.assertEqual(tipos['factura.pdf'], 'PDF')
        self.assertEqual(tipos['foto.png'], 'IMAGEN')

    @override_settings(GEMINI_API_KEY='test-key')
    @patch('urllib.request.urlopen')
    def test_lote_mixto_asincrono_202_worker_y_aislamiento_multiempresa(self, mock_urlopen):
        mock_urlopen.side_effect = [
            _mock_gemini_response(RUC_PROV_A, self.empresa.ruc, 'F002', str(200 + i))
            for i in range(4)
        ]
        # 4 PDFs supera UMBRAL_OCR_ASINCRONO (3) -> devuelve 202 Accepted
        archivos = [
            SimpleUploadedFile(f'doc_{i}.pdf', f'%PDF-1.4\n%doc {i}\n%%EOF'.encode(), content_type='application/pdf')
            for i in range(4)
        ]

        with tempfile.TemporaryDirectory() as tmp:
            with override_settings(IMPORTACION_STAGING_DIR=Path(tmp) / 'staging'):
                resp = self.client.post(
                    reverse('documento-captura-subir-lote'),
                    {'archivos': archivos},
                    format='multipart',
                    **self.headers,
                )
                self.assertEqual(resp.status_code, 202, resp.data)
                self.assertEqual(resp.data['modo'], 'ASINCRONO')
                trabajo_id = resp.data['trabajo_id']

                trabajo_hecho = procesar_siguiente_trabajo()
                self.assertIsNotNone(trabajo_hecho)
                self.assertEqual(trabajo_hecho.id, trabajo_id)
                self.assertEqual(trabajo_hecho.estado, 'COMPLETADO')
                self.assertEqual(trabajo_hecho.resumen_json['nuevos'], 4)

                # Consulta de estado por la misma empresa
                resp_det = self.client.get(reverse('documento-captura-trabajo-detail', args=[trabajo_id]), **self.headers)
                self.assertEqual(resp_det.status_code, 200)
                self.assertEqual(resp_det.data['estado'], 'COMPLETADO')
                self.assertEqual(resp_det.data['progreso']['porcentaje'], 100)

                # Aislamiento multiempresa: otra empresa recibe 404
                resp_otra = self.client.get(reverse('documento-captura-trabajo-detail', args=[trabajo_id]), **self.headers_otra)
                self.assertEqual(resp_otra.status_code, 404)

    def test_semaforo_y_aprobacion_directa_a_kardex_individual_y_lote(self):
        # Subir 2 XMLs del mismo proveedor sin homologar aún
        f1 = SimpleUploadedFile('F301-0010.xml', self._crear_xml(serie='F301', numero='0010', cantidad='4', precio='10.00').encode(), content_type='application/xml')
        f2 = SimpleUploadedFile('F301-0011.xml', self._crear_xml(serie='F301', numero='0011', cantidad='6', precio='20.00').encode(), content_type='application/xml')

        c1 = self.client.post(reverse('documento-captura-subir'), {'archivo': f1, 'tipo': 'XML'}, format='multipart', **self.headers).data
        c2 = self.client.post(reverse('documento-captura-subir'), {'archivo': f2, 'tipo': 'XML'}, format='multipart', **self.headers).data

        # Antes de homologar -> PENDIENTE_HOMOLOGACION
        self.assertEqual(c1['estado_operativo']['semaforo'], 'PENDIENTE_HOMOLOGACION')
        self.assertFalse(c1['estado_operativo']['puede_confirmar'])

        # Intentar confirmar sin homologar debe fallar atómicamente (0 documentos, 0 movimientos, 0 incidencias)
        resp_fail = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_ids': [c1['id']], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(resp_fail.status_code, 200)
        self.assertEqual(resp_fail.data['confirmados'], 0)
        self.assertEqual(resp_fail.data['errores'], 1)
        self.assertEqual(Documento.objects.filter(empresa=self.empresa).count(), 0)
        self.assertEqual(Movimiento.objects.filter(empresa=self.empresa).count(), 0)
        self.assertEqual(Incidencia.objects.filter(empresa=self.empresa).count(), 0)

        # Homologar una sola vez en c1: automáticamente c1 Y c2 pasan a LISTO_PARA_CONFIRMAR
        self._homologar(c1['id'])
        det1 = self.client.get(reverse('documento-captura-detail', args=[c1['id']]), **self.headers).data
        det2 = self.client.get(reverse('documento-captura-detail', args=[c2['id']]), **self.headers).data
        self.assertEqual(det1['estado_operativo']['semaforo'], 'LISTO_PARA_CONFIRMAR')
        self.assertEqual(det2['estado_operativo']['semaforo'], 'LISTO_PARA_CONFIRMAR')
        self.assertTrue(det2['estado_operativo']['puede_confirmar'])

        # Aprobar y confirmar ambos en lote (1 clic)
        resp_ok = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_ids': [c1['id'], c2['id']], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(resp_ok.status_code, 200, resp_ok.data)
        self.assertEqual(resp_ok.data['confirmados'], 2)
        self.assertEqual(resp_ok.data['errores'], 0)

        # Verificar impacto real en Documento, Kardex (Movimiento, SaldoCppActual, StockAlmacen) y Auditoria
        self.assertEqual(Documento.objects.filter(empresa=self.empresa, estado='CONFIRMADO', estado_revision='REVISADO').count(), 2)
        self.assertEqual(Movimiento.objects.filter(empresa=self.empresa, producto=self.producto).count(), 2)
        stock = StockAlmacen.objects.get(empresa=self.empresa, almacen=self.almacen, producto=self.producto)
        saldo = SaldoCppActual.objects.get(empresa=self.empresa, producto=self.producto)
        self.assertEqual(stock.cantidad_actual, Decimal('10.00000000'))
        self.assertEqual(saldo.cantidad_total, Decimal('10.00000000'))
        # 4 * 10 + 6 * 20 = 160 / 10 = CPP 16.00
        self.assertEqual(saldo.cpp_pen, Decimal('16.00000000'))
        self.assertTrue(Auditoria.objects.filter(empresa_id=self.empresa.id, accion='CONFIRMAR').exists())

        det1_post = self.client.get(reverse('documento-captura-detail', args=[c1['id']]), **self.headers).data
        self.assertEqual(det1_post['estado_operativo']['semaforo'], 'CONFIRMADO')

    def test_rehomologar_borrador_previo_y_confirmar_resuelve_incidencia(self):
        xml = self._crear_xml(serie='F301', numero='0020', cantidad='3', precio='15.00')
        archivo = SimpleUploadedFile('F301-0020.xml', xml.encode(), content_type='application/xml')
        c = self.client.post(reverse('documento-captura-subir'), {'archivo': archivo, 'tipo': 'XML'}, format='multipart', **self.headers).data

        # Generar borrador antes de homologar -> crea Incidencia PRODUCTO_SIN_HOMOLOGAR
        borrador = self.generar_borrador(c['id'])
        self.assertEqual(borrador.status_code, 201)
        self.assertEqual(borrador.data['lineas_sin_homologar'], 1)

        # Homologar después del borrador -> semáforo pasa a LISTO_PARA_CONFIRMAR
        self._homologar(c['id'])
        det = self.client.get(reverse('documento-captura-detail', args=[c['id']]), **self.headers).data
        self.assertEqual(det['estado_operativo']['semaforo'], 'LISTO_PARA_CONFIRMAR')

        # Confirmar directamente -> vincula producto al DocumentoDetalle y marca incidencia RESUELTA
        resp = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_id': c['id'], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data['confirmados'], 1)
        inc = Incidencia.objects.get(empresa=self.empresa, tipo='PRODUCTO_SIN_HOMOLOGAR')
        self.assertEqual(inc.estado, 'RESUELTA')
        self.assertEqual(Movimiento.objects.filter(empresa=self.empresa, producto=self.producto).count(), 1)

    def test_semaforo_requiere_correccion_si_periodo_cerrado_y_seguridad_permisos_multiempresa(self):
        # Fecha fuera de período abierto -> REQUIERE_CORRECCION
        xml_cerrado = self._crear_xml(serie='F301', numero='0099', fecha='2020-01-15')
        f = SimpleUploadedFile('F301-0099.xml', xml_cerrado.encode(), content_type='application/xml')
        c = self.client.post(reverse('documento-captura-subir'), {'archivo': f, 'tipo': 'XML'}, format='multipart', **self.headers).data
        self.assertEqual(c['estado_operativo']['semaforo'], 'REQUIERE_CORRECCION')
        self.assertFalse(c['estado_operativo']['puede_confirmar'])

        # Empresa B no puede aprobar captura de Empresa A
        resp_b = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_id': c['id']},
            format='json',
            **self.headers_otra,
        )
        self.assertEqual(resp_b.status_code, 200)
        self.assertEqual(resp_b.data['confirmados'], 0)
        self.assertEqual(resp_b.data['errores'], 1)

        # Usuario CONSULTA (no-ADMIN) recibe 403 Forbidden
        lector = Usuario.objects.create(username='lector_cap', email='lector_cap@test.pe', password_hash='x')
        lector.set_password('Password123!')
        lector.save(update_fields=['password_hash'])
        UsuarioEmpresa.objects.create(usuario=lector, empresa=self.empresa, rol='CONSULTA', activo=True)
        self.client.force_authenticate(user=lector)
        resp_lector = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_id': c['id']},
            format='json',
            HTTP_X_EMPRESA_ID=str(self.empresa.id),
        )
        self.assertEqual(resp_lector.status_code, 403)

    @override_settings(GEMINI_API_KEY='test-key')
    @patch('urllib.request.urlopen')
    def test_cancelar_trabajo_captura_en_cola_evita_consumo_ia(self, mock_urlopen):
        archivos = [
            SimpleUploadedFile(f'cola_{i}.pdf', f'%PDF-1.4\n%cola {i}\n%%EOF'.encode(), content_type='application/pdf')
            for i in range(4)
        ]

        with tempfile.TemporaryDirectory() as tmp:
            with override_settings(IMPORTACION_STAGING_DIR=Path(tmp) / 'staging'):
                resp = self.client.post(
                    reverse('documento-captura-subir-lote'),
                    {'archivos': archivos},
                    format='multipart',
                    **self.headers,
                )
                self.assertEqual(resp.status_code, 202, resp.data)
                trabajo_id = resp.data['trabajo_id']

                # Otra empresa no puede cancelar este trabajo
                resp_otro = self.client.post(
                    reverse('documento-captura-trabajo-cancelar', args=[trabajo_id]),
                    {},
                    format='json',
                    **self.headers_otra,
                )
                self.assertEqual(resp_otro.status_code, 404)

                # Empresa propietaria cancela antes de que el worker lo tome
                resp_cancel = self.client.post(
                    reverse('documento-captura-trabajo-cancelar', args=[trabajo_id]),
                    {},
                    format='json',
                    **self.headers,
                )
                self.assertEqual(resp_cancel.status_code, 200, resp_cancel.data)
                self.assertEqual(resp_cancel.data['estado'], 'CANCELADO')
                self.assertEqual(resp_cancel.data['resumen']['omitidos'], 4)
                self.assertTrue(resp_cancel.data['resumen']['cancelado'])

                # El worker no reclama un trabajo ya CANCELADO ni invoca a Gemini
                self.assertIsNone(procesar_siguiente_trabajo())
                mock_urlopen.assert_not_called()
                self.assertEqual(DocumentoCaptura.objects.filter(empresa=self.empresa).count(), 0)

    @override_settings(GEMINI_API_KEY='test-key')
    @patch('urllib.request.urlopen')
    def test_cancelacion_cooperativa_a_mitad_de_lote_detiene_gemini(self, mock_urlopen):
        archivos = [
            SimpleUploadedFile(f'mid_{i}.pdf', f'%PDF-1.4\n%mid {i}\n%%EOF'.encode(), content_type='application/pdf')
            for i in range(4)
        ]

        with tempfile.TemporaryDirectory() as tmp:
            with override_settings(IMPORTACION_STAGING_DIR=Path(tmp) / 'staging'):
                resp = self.client.post(
                    reverse('documento-captura-subir-lote'),
                    {'archivos': archivos},
                    format='multipart',
                    **self.headers,
                )
                self.assertEqual(resp.status_code, 202)
                trabajo_id = resp.data['trabajo_id']

                def _gemini_y_cancelar(*args, **kwargs):
                    # Tras procesar la 1ra llamada a Gemini, el usuario solicita cancelación
                    self.client.post(
                        reverse('documento-captura-trabajo-cancelar', args=[trabajo_id]),
                        {},
                        format='json',
                        **self.headers,
                    )
                    return _mock_gemini_response(RUC_PROV_A, self.empresa.ruc, 'F005', '501')

                mock_urlopen.side_effect = _gemini_y_cancelar

                trabajo_hecho = procesar_siguiente_trabajo()
                self.assertIsNotNone(trabajo_hecho)
                self.assertEqual(trabajo_hecho.estado, 'CANCELADO')
                self.assertEqual(mock_urlopen.call_count, 1)
                self.assertEqual(trabajo_hecho.resumen_json['nuevos'], 1)
                self.assertEqual(trabajo_hecho.resumen_json['omitidos'], 3)
                self.assertTrue(trabajo_hecho.resumen_json['cancelado'])
                self.assertEqual(DocumentoCaptura.objects.filter(empresa=self.empresa).count(), 1)

    def test_descartar_lote_capturas_elimina_pendientes_y_borradores_pero_protege_confirmados(self):
        # 1) Captura pendiente (sin documento)
        xml1 = self._crear_xml(serie='F401', numero='0001')
        c1 = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('F401-0001.xml', xml1.encode(), content_type='application/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        ).data

        # 2) Captura con borrador sin serie
        xml2 = self._crear_xml(serie='F401', numero='0002')
        c2 = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('F401-0002.xml', xml2.encode(), content_type='application/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        ).data
        self._homologar(c2['id'])
        self.assertEqual(self.generar_borrador(c2['id']).status_code, 201)

        # 3) Captura confirmada en Kardex (debe omitirse; reutiliza equivalencia ya registrada)
        xml3 = self._crear_xml(serie='F401', numero='0003')
        c3 = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('F401-0003.xml', xml3.encode(), content_type='application/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        ).data
        resp_conf = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_id': c3['id'], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(resp_conf.status_code, 200)

        # Aislamiento multiempresa: Empresa B no puede descartar capturas de Empresa A
        resp_b = self.client.post(
            reverse('documento-captura-descartar-lote'),
            {'captura_ids': [c1['id'], c2['id']]},
            format='json',
            **self.headers_otra,
        )
        self.assertEqual(resp_b.status_code, 200)
        self.assertEqual(resp_b.data['eliminados'], 0)
        self.assertEqual(resp_b.data['errores'], 2)

        # Empresa A ejecuta descarte masivo mixto
        resp_del = self.client.post(
            reverse('documento-captura-descartar-lote'),
            {'captura_ids': [c1['id'], c2['id'], c3['id']]},
            format='json',
            **self.headers,
        )
        self.assertEqual(resp_del.status_code, 200, resp_del.data)
        self.assertEqual(resp_del.data['eliminados'], 2)
        self.assertEqual(resp_del.data['omitidos'], 1)
        self.assertEqual(resp_del.data['errores'], 0)
        self.assertFalse(DocumentoCaptura.objects.filter(pk__in=[c1['id'], c2['id']]).exists())
        self.assertTrue(DocumentoCaptura.objects.filter(pk=c3['id']).exists())
        self.assertTrue(Auditoria.objects.filter(empresa_id=self.empresa.id, accion='DESCARTAR_LOTE_CAPTURAS').exists())

        # Rol CONSULTA recibe 403 Forbidden
        lector = Usuario.objects.create(username='lector_del', email='lector_del@test.pe', password_hash='x')
        lector.set_password('Password123!')
        lector.save(update_fields=['password_hash'])
        UsuarioEmpresa.objects.create(usuario=lector, empresa=self.empresa, rol='CONSULTA', activo=True)
        self.client.force_authenticate(user=lector)
        resp_lector = self.client.post(
            reverse('documento-captura-descartar-lote'),
            {'captura_ids': [c3['id']]},
            format='json',
            HTTP_X_EMPRESA_ID=str(self.empresa.id),
        )
        self.assertEqual(resp_lector.status_code, 403)

    def test_xml_ubl_prioriza_valor_unitario_sin_igv_sobre_pricing_reference(self):
        from apps.documentos.captura_services import parsear_xml_ubl

        xml_con_ambos = b"""<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>F001-00000101</cbc:ID>
  <cbc:IssueDate>2026-11-02</cbc:IssueDate>
  <cbc:InvoiceTypeCode>01</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>PEN</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty><cac:Party>
    <cac:PartyIdentification><cbc:ID>20512345671</cbc:ID></cac:PartyIdentification>
    <cac:PartyLegalEntity><cbc:RegistrationName>PROVEEDOR SAC</cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party>
    <cac:PartyIdentification><cbc:ID>20601234565</cbc:ID></cac:PartyIdentification>
    <cac:PartyLegalEntity><cbc:RegistrationName>CLIENTE SAC</cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingCustomerParty>
  <cac:TaxTotal><cbc:TaxAmount currencyID="PEN">129.60</cbc:TaxAmount></cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="PEN">720.00</cbc:LineExtensionAmount>
    <cbc:PayableAmount currencyID="PEN">849.60</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="BX">5</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="PEN">720.00</cbc:LineExtensionAmount>
    <cac:PricingReference>
      <cac:AlternativeConditionPrice>
        <cbc:PriceAmount currencyID="PEN">169.92</cbc:PriceAmount>
        <cbc:PriceTypeCode>01</cbc:PriceTypeCode>
      </cac:AlternativeConditionPrice>
    </cac:PricingReference>
    <cac:Item>
      <cbc:Description>ACEITE VEGETAL CAJA X 12 UND</cbc:Description>
      <cac:SellersItemIdentification><cbc:ID>ACE-CAJA12</cbc:ID></cac:SellersItemIdentification>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="PEN">144.00</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>
</Invoice>"""
        parsed = parsear_xml_ubl(xml_con_ambos)
        self.assertEqual(parsed['detalles'][0]['precio_unitario'], Decimal('144.00000000'))
        self.assertEqual(parsed['detalles'][0]['valor_total'], Decimal('720.00000000'))

        xml_solo_ref = xml_con_ambos.replace(
            b'<cac:Price>\n      <cbc:PriceAmount currencyID="PEN">144.00</cbc:PriceAmount>\n    </cac:Price>',
            b'',
        )
        parsed_ref = parsear_xml_ubl(xml_solo_ref)
        self.assertEqual(parsed_ref['detalles'][0]['precio_unitario'], Decimal('169.92000000'))

    def test_confirmacion_lote_ordena_compras_ventas_notas_y_resuelve_origen(self):
        # 1) Compra F401-0001 (10 und a 10.00), 2) Venta F401-0002 (2 und del producto interno),
        # 3) Nota de crédito FC41-0001 por devolución parcial (3 und) que referencia F401-0001.
        xml_compra = self._crear_xml(
            serie='F401', numero='0001', codigo='P-LOTE-1', cantidad='10', precio='10.00', fecha='2026-01-08',
        )
        xml_venta = construir_xml_ubl(
            tipo='01', serie='F401', numero='0002', fecha='2026-01-09', moneda='PEN',
            emisor=self.empresa.ruc, emisor_nombre=self.empresa.razon_social,
            receptor='20777000222', receptor_nombre='CLIENTE LOTE SAC',
            lineas=[{'codigo': self.producto.codigo_interno, 'descripcion': self.producto.descripcion, 'cantidad': '2', 'precio': '15.00'}],
        )
        xml_nc = construir_xml_ubl(
            tipo='07', serie='FC41', numero='0001', fecha='2026-01-10', moneda='PEN',
            emisor=RUC_PROV_A, emisor_nombre='PROVEEDOR MASIVO SAC',
            receptor=self.empresa.ruc, receptor_nombre=self.empresa.razon_social,
            motivo='06', referencia='F401-0001',
            lineas=[{'codigo': 'P-LOTE-1', 'descripcion': 'PRODUCTO PRUEBA', 'cantidad': '3', 'precio': '10.00'}],
        )

        resp_sub = self.client.post(
            reverse('documento-captura-subir-lote'),
            {
                'archivos': [
                    SimpleUploadedFile('nc.xml', xml_nc.encode(), content_type='application/xml'),
                    SimpleUploadedFile('venta.xml', xml_venta.encode(), content_type='application/xml'),
                    SimpleUploadedFile('compra.xml', xml_compra.encode(), content_type='application/xml'),
                ]
            },
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp_sub.status_code, 201, resp_sub.data)

        caps = {
            r['estado_operativo']['resumen']['serie_numero']: r
            for r in self.client.get(reverse('documento-captura-list'), **self.headers).data
        }
        cap_compra = caps['F401-1'] if 'F401-1' in caps else caps['F401-0001']
        cap_venta = caps['F401-2'] if 'F401-2' in caps else caps['F401-0002']
        cap_nc = caps['FC41-1'] if 'FC41-1' in caps else caps['FC41-0001']

        # Homologar código de proveedor P-LOTE-1
        self._homologar(cap_compra['id'], codigo='P-LOTE-1')

        # Al listar bandeja, la NC detecta que su origen está pendiente en bandeja y es confirmable en lote.
        caps_post = {
            r['id']: r
            for r in self.client.get(reverse('documento-captura-list'), **self.headers).data
        }
        op_nc = caps_post[cap_nc['id']]['estado_operativo']
        self.assertEqual(op_nc['semaforo'], 'LISTO_PARA_CONFIRMAR')
        self.assertTrue(op_nc['espera_origen_en_bandeja'])
        self.assertEqual(op_nc['origen_en_bandeja_id'], cap_compra['id'])
        self.assertTrue(op_nc['puede_confirmar_en_lote'])
        self.assertFalse(op_nc['puede_confirmar'])

        # Enviar en orden INVERSO: [NC, Venta, Compra] -> debe ejecutarse [Compra, Venta, NC]
        resp_conf = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {
                'captura_ids': [cap_nc['id'], cap_venta['id'], cap_compra['id']],
                'almacen_id': self.almacen.id,
            },
            format='json',
            **self.headers,
        )
        self.assertEqual(resp_conf.status_code, 200, resp_conf.data)
        self.assertEqual(resp_conf.data['confirmados'], 3, resp_conf.data)
        self.assertEqual(resp_conf.data['errores'], 0, resp_conf.data)
        self.assertEqual(
            resp_conf.data['orden_ejecucion'],
            [cap_compra['id'], cap_venta['id'], cap_nc['id']],
        )

        # Verificar enlace de documento_origen y stock final (10 - 2 - 3 = 5)
        doc_compra = Documento.objects.get(id=DocumentoCaptura.objects.get(pk=cap_compra['id']).documento_id)
        doc_nc = Documento.objects.get(id=DocumentoCaptura.objects.get(pk=cap_nc['id']).documento_id)
        self.assertEqual(doc_nc.documento_origen_id, doc_compra.id)
        self.assertEqual(doc_nc.estado, 'CONFIRMADO')
        saldo = SaldoCppActual.objects.get(empresa=self.empresa, producto=self.producto)
        self.assertEqual(saldo.cantidad_total, Decimal('5.00000000'))

    def test_revinculacion_borrador_nota_al_confirmar_lote_con_origen(self):
        xml_compra = self._crear_xml(
            serie='F402', numero='0001', codigo='P-LOTE-2', cantidad='8', precio='10.00', fecha='2026-01-11',
        )
        xml_nc = construir_xml_ubl(
            tipo='07', serie='FC42', numero='0001', fecha='2026-01-12', moneda='PEN',
            emisor=RUC_PROV_A, emisor_nombre='PROVEEDOR MASIVO SAC',
            receptor=self.empresa.ruc, receptor_nombre=self.empresa.razon_social,
            motivo='06', referencia='F402-0001',
            lineas=[{'codigo': 'P-LOTE-2', 'descripcion': 'PRODUCTO PRUEBA', 'cantidad': '2', 'precio': '10.00'}],
        )
        r_comp = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('c.xml', xml_compra.encode(), content_type='application/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        )
        r_nc = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('nc.xml', xml_nc.encode(), content_type='application/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(r_comp.status_code, 201)
        self.assertEqual(r_nc.status_code, 201)
        self._homologar(r_comp.data['id'], codigo='P-LOTE-2')

        # Generar primero el borrador de la NC sin origen todavía
        r_borr = self.client.post(
            reverse('documento-captura-generar-borrador', args=[r_nc.data['id']]),
            {'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_borr.status_code, 201, r_borr.data)
        doc_nc_prev = Documento.objects.get(pk=r_borr.data['documento_id'])
        self.assertIsNone(doc_nc_prev.documento_origen_id)
        self.assertTrue(
            Incidencia.objects.filter(
                empresa=self.empresa, documento=doc_nc_prev, tipo='DOCUMENTO_ORIGEN_PENDIENTE', estado='PENDIENTE'
            ).exists()
        )

        # Confirmar lote [NC, Compra] -> la NC re-vincula origen + detalle_origen y resuelve incidencia
        r_conf = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_ids': [r_nc.data['id'], r_comp.data['id']], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_conf.status_code, 200, r_conf.data)
        self.assertEqual(r_conf.data['confirmados'], 2, r_conf.data)
        doc_nc_prev.refresh_from_db()
        doc_comp = Documento.objects.get(pk=DocumentoCaptura.objects.get(pk=r_comp.data['id']).documento_id)
        self.assertEqual(doc_nc_prev.documento_origen_id, doc_comp.id)
        self.assertEqual(doc_nc_prev.estado, 'CONFIRMADO')
        self.assertFalse(
            Incidencia.objects.filter(
                empresa=self.empresa, documento=doc_nc_prev, tipo='DOCUMENTO_ORIGEN_PENDIENTE', estado='PENDIENTE'
            ).exists()
        )
        saldo = SaldoCppActual.objects.get(empresa=self.empresa, producto=self.producto)
        self.assertEqual(saldo.cantidad_total, Decimal('6.00000000'))

    def test_marcar_linea_no_inventariable_en_factura_mixta_y_bloqueo_todas_omitidas(self):
        xml_mixto = construir_xml_ubl(
            tipo='01', serie='F501', numero='0001', fecha='2026-01-15', moneda='PEN',
            emisor=RUC_PROV_A, emisor_nombre='PROVEEDOR MIXTO SAC',
            receptor=self.empresa.ruc, receptor_nombre=self.empresa.razon_social,
            lineas=[
                {'codigo': 'MERC-01', 'descripcion': 'MERCADERIA PRINCIPAL', 'cantidad': '5', 'precio': '20.00'},
                {'codigo': 'SERV-FLETE', 'descripcion': 'SERVICIO DE FLETE', 'cantidad': '1', 'precio': '30.00'},
            ],
        )
        r_sub = self.client.post(
            reverse('documento-captura-subir'),
            {'archivo': SimpleUploadedFile('mixta.xml', xml_mixto.encode(), content_type='application/xml'), 'tipo': 'XML'},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(r_sub.status_code, 201, r_sub.data)
        cid = r_sub.data['id']
        self._homologar(cid, codigo='MERC-01')

        # Inicialmente falta homologar la línea 2 (flete)
        det_antes = self.client.get(reverse('documento-captura-detail', args=[cid]), **self.headers).data
        self.assertEqual(det_antes['estado_operativo']['semaforo'], 'PENDIENTE_HOMOLOGACION')
        self.assertEqual(det_antes['estado_operativo']['pendientes_homologacion'], 1)

        # Aislamiento multiempresa en endpoint linea-kardex
        r_ajena = self.client.patch(
            reverse('documento-captura-linea-kardex', args=[cid]),
            {'numero_linea': 2, 'omitir_kardex': True},
            format='json',
            **self.headers_otra,
        )
        self.assertEqual(r_ajena.status_code, 400)

        # Marcar línea 2 como no inventariable
        r_omit = self.client.patch(
            reverse('documento-captura-linea-kardex', args=[cid]),
            {'numero_linea': 2, 'omitir_kardex': True},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_omit.status_code, 200, r_omit.data)
        self.assertEqual(r_omit.data['estado_operativo']['semaforo'], 'LISTO_PARA_CONFIRMAR')
        self.assertTrue(r_omit.data['estado_operativo']['puede_confirmar'])
        self.assertEqual(r_omit.data['homologacion']['pendientes_homologacion'], 0)
        lineas_h = {l['linea']: l for l in r_omit.data['homologacion']['lineas']}
        self.assertEqual(lineas_h[2]['estado'], 'NO_INVENTARIABLE')
        self.assertTrue(lineas_h[2]['omitir_kardex'])

        # Si se marcan TODAS las líneas como no inventariables, bloquea confirmación
        r_all = self.client.patch(
            reverse('documento-captura-linea-kardex', args=[cid]),
            {'numero_linea': 1, 'omitir_kardex': True},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_all.status_code, 200)
        self.assertEqual(r_all.data['estado_operativo']['semaforo'], 'REQUIERE_CORRECCION')
        self.assertFalse(r_all.data['estado_operativo']['puede_confirmar'])
        r_conf_block = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_ids': [cid], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_conf_block.data['errores'], 1)
        self.assertEqual(r_conf_block.data['confirmados'], 0)

        # Restaurar línea 1 y confirmar factura mixta
        r_rest = self.client.patch(
            reverse('documento-captura-linea-kardex', args=[cid]),
            {'numero_linea': 1, 'omitir_kardex': False},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_rest.data['estado_operativo']['semaforo'], 'LISTO_PARA_CONFIRMAR')

        r_conf = self.client.post(
            reverse('documento-captura-aprobar-confirmar'),
            {'captura_ids': [cid], 'almacen_id': self.almacen.id},
            format='json',
            **self.headers,
        )
        self.assertEqual(r_conf.status_code, 200, r_conf.data)
        self.assertEqual(r_conf.data['confirmados'], 1, r_conf.data)

        doc = Documento.objects.get(pk=r_conf.data['resultados'][0]['documento_id'])
        # Total completo preservado: (100 + 30) * 1.18 = 153.40
        self.assertEqual(doc.total, Decimal('153.40000000'))
        detalles = {d.linea: d for d in doc.detalles.all()}
        self.assertTrue(detalles[1].afecta_kardex_aplicado)
        self.assertEqual(detalles[1].producto_id, self.producto.id)
        self.assertFalse(detalles[2].afecta_kardex_aplicado)
        self.assertIsNone(detalles[2].producto_id)
        self.assertIsNone(detalles[2].costo_unitario_pen)
        self.assertEqual(Movimiento.objects.filter(empresa=self.empresa, documento_detalle__documento=doc).count(), 1)
        self.assertTrue(
            Auditoria.objects.filter(
                empresa_id=self.empresa.id,
                accion='MARCAR_LINEA_NO_INVENTARIABLE',
                registro_id=cid,
            ).exists()
        )
