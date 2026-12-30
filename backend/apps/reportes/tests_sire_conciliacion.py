"""
Pruebas del conciliador de completitud contra SUNAT SIRE (RCE Compras / RVIE Ventas).
Verifica formatos .txt (pipe oficial), .csv, .xlsx, las 5 categorías de estado,
aislamiento multiempresa y protección contra inyección de fórmulas en Excel.
"""
import io
from datetime import date
from decimal import Decimal

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.urls import reverse
from openpyxl import Workbook, load_workbook

from apps.catalogos.models import TipoComprobante
from apps.documentos.fixtures_bloque2 import Bloque2Fixture
from apps.documentos.models import Documento
from apps.empresas.models import Periodo
from apps.inventario.models import Tercero
from apps.usuarios.models import UsuarioEmpresa


class SireConciliacionTests(Bloque2Fixture, TestCase):
    def setUp(self):
        self.crear_base()
        self.periodo = self.enero
        UsuarioEmpresa.objects.create(usuario=self.usuario, empresa=self.otra_empresa, rol='ADMIN')
        self.headers_otra = {'HTTP_X_EMPRESA_ID': str(self.otra_empresa.id)}
        self.periodo_otra = Periodo.objects.create(
            empresa=self.otra_empresa, anio=2026, mes=1, orden=202601,
            fecha_inicio=date(2026, 1, 1), fecha_fin=date(2026, 1, 31), estado='ABIERTO',
        )
        self.periodo_feb = Periodo.objects.create(
            empresa=self.empresa, anio=2026, mes=2, orden=202602,
            fecha_inicio=date(2026, 2, 1), fecha_fin=date(2026, 2, 28), estado='ABIERTO',
        )
        self.tc_factura = TipoComprobante.objects.get(codigo_sunat='01')
        self.tc_nc = TipoComprobante.objects.get(codigo_sunat='07')
        self.prov = Tercero.objects.create(
            empresa=self.empresa, tipo_documento='6', numero_documento='20555111222',
            razon_social='PROVEEDOR SIRE SAC', es_proveedor=True,
        )
        self.cli = Tercero.objects.create(
            empresa=self.empresa, tipo_documento='6', numero_documento='20666111333',
            razon_social='CLIENTE SIRE SAC', es_cliente=True,
        )

    def _doc(self, *, empresa=None, periodo=None, clase='COMPRA', tipo=None, serie='F001',
             numero='0001', ruc='20555111222', tercero=None, total='118.00', estado='CONFIRMADO',
             fecha=date(2026, 1, 10), moneda='PEN'):
        emp = empresa or self.empresa
        per = periodo or self.periodo
        tc = tipo or self.tc_factura
        tot = Decimal(total)
        sub = (tot / Decimal('1.18')).quantize(Decimal('0.01'))
        igv = tot - sub
        return Documento.objects.create(
            empresa=emp, clase=clase, periodo=per, tercero=tercero, ruc_emisor=ruc,
            tipo_comprobante=tc, serie=serie, serie_normalizada=serie,
            numero=numero, numero_normalizado=str(int(numero)),
            fecha_emision=fecha, moneda_codigo_id=moneda,
            subtotal=sub, igv=igv, total=tot, estado=estado,
            estado_revision='REVISADO' if estado == 'CONFIRMADO' else 'PENDIENTE',
            creado_por=self.usuario,
        )

    def test_rce_txt_pipe_oficial_todas_las_categorias_y_aislamiento(self):
        # Coincide (factura)
        self._doc(serie='F001', numero='0001', total='118.00', tercero=self.prov)
        # Coincide (NC negativa en SIRE vs positiva en Fact-Kard)
        self._doc(tipo=self.tc_nc, serie='FC01', numero='0001', total='59.00', tercero=self.prov)
        # Borrador sin confirmar
        self._doc(serie='F001', numero='0002', total='236.00', estado='BORRADOR', tercero=self.prov)
        # Con diferencia de importe
        self._doc(serie='F001', numero='0003', total='100.00', tercero=self.prov)
        # Solo en Fact-Kard
        self._doc(serie='F001', numero='0004', total='50.00', tercero=self.prov)
        # En otro período (febrero) -> faltante en enero con aviso
        self._doc(periodo=self.periodo_feb, serie='F001', numero='0006', total='88.00',
                  fecha=date(2026, 2, 3), tercero=self.prov)
        # Documento idéntico en OTRA EMPRESA -> no debe cruzarse
        self._doc(empresa=self.otra_empresa, periodo=self.periodo_otra, serie='F001', numero='0005',
                  total='300.00', tercero=None)

        def _fila_rce(fecha, tipo, serie, num, ruc, razon, total, mon='PEN'):
            cols = [''] * 28
            cols[0] = self.empresa.ruc
            cols[2] = '202601'
            cols[4] = fecha
            cols[6] = tipo
            cols[7] = serie
            cols[9] = num
            cols[11] = '6'
            cols[12] = ruc
            cols[13] = razon
            cols[24] = total
            cols[25] = mon
            return '|'.join(cols)

        contenido = '\n'.join([
            _fila_rce('10/01/2026', '01', 'F001', '1', '20555111222', 'PROVEEDOR SIRE SAC', '118.00'),
            _fila_rce('11/01/2026', '07', 'FC01', '1', '20555111222', 'PROVEEDOR SIRE SAC', '-59.00'),
            _fila_rce('12/01/2026', '01', 'F001', '2', '20555111222', 'PROVEEDOR SIRE SAC', '236.00'),
            _fila_rce('13/01/2026', '01', 'F001', '3', '20555111222', 'PROVEEDOR SIRE SAC', '118.00'),
            _fila_rce('14/01/2026', '01', 'F001', '5', '20555111222', '=SUM(1+1) PROVEEDOR', '300.00'),
            _fila_rce('15/01/2026', '01', 'F001', '6', '20555111222', 'PROVEEDOR SIRE SAC', '88.00'),
        ])
        archivo = SimpleUploadedFile('RCE_202601.txt', contenido.encode('utf-8'), content_type='text/plain')

        resp = self.client.post(
            reverse('sire-conciliar'),
            {'clase': 'COMPRA', 'periodo_id': self.periodo.id, 'archivo': archivo},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        res = resp.data['resumen']
        self.assertEqual(res['coincide'], 2)
        self.assertEqual(res['borrador_sin_confirmar'], 1)
        self.assertEqual(res['con_diferencia'], 1)
        self.assertEqual(res['faltante_en_factkard'], 2)
        self.assertEqual(res['solo_en_factkard'], 1)
        self.assertEqual(res['total_sire'], 6)

        por_comp = {f['comprobante']: f for f in resp.data['filas']}
        # F001-5 existe en otra empresa, pero para la empresa activa sigue faltando
        self.assertEqual(por_comp['F001-5']['estado_conciliacion'], 'FALTANTE_EN_FACTKARD')
        # F001-6 avisa que está en otro período
        self.assertIn('2026-02', por_comp['F001-6']['observacion'])

        # Exportar Excel y verificar 3 hojas + neutralización de fórmula
        archivo_xl = SimpleUploadedFile('RCE_202601.txt', contenido.encode('utf-8'), content_type='text/plain')
        resp_xl = self.client.post(
            reverse('sire-conciliar-excel'),
            {'clase': 'COMPRA', 'periodo_id': self.periodo.id, 'archivo': archivo_xl},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp_xl.status_code, 200)
        wb = load_workbook(io.BytesIO(resp_xl.content))
        self.assertEqual(wb.sheetnames, ['Resumen', 'Detalle Conciliacion', 'Pendientes y Diferencias'])
        celdas_pend = [
            wb['Pendientes y Diferencias'].cell(r, 7)
            for r in range(2, wb['Pendientes y Diferencias'].max_row + 1)
        ]
        celda_formula = next((c for c in celdas_pend if str(c.value or '').startswith('=SUM')), None)
        self.assertIsNotNone(celda_formula)
        self.assertEqual(celda_formula.data_type, 's')

        # Rechazar período de otra empresa
        archivo_bad = SimpleUploadedFile('RCE_202601.txt', contenido.encode('utf-8'), content_type='text/plain')
        resp_bad = self.client.post(
            reverse('sire-conciliar'),
            {'clase': 'COMPRA', 'periodo_id': self.periodo_otra.id, 'archivo': archivo_bad},
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp_bad.status_code, 400)

    def test_rvie_csv_y_rce_xlsx_con_encabezados(self):
        self._doc(clase='VENTA', serie='F001', numero='0010', ruc=self.empresa.ruc,
                  tercero=self.cli, total='590.00', estado='CONFIRMADO')
        csv_data = (
            'Fecha de emisión;Tipo CP;Serie del CDP;Nro CP;Nro Doc Identidad;Razón Social;Moneda;Total CP\n'
            '2026-01-10;01;F001;000010;20666111333;CLIENTE SIRE SAC;PEN;590.00\n'
        )
        resp_csv = self.client.post(
            reverse('sire-conciliar'),
            {
                'clase': 'VENTA',
                'periodo_id': self.periodo.id,
                'archivo': SimpleUploadedFile('rvie.csv', csv_data.encode('utf-8'), content_type='text/csv'),
            },
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp_csv.status_code, 200, resp_csv.data)
        self.assertEqual(resp_csv.data['resumen']['coincide'], 1)
        self.assertEqual(resp_csv.data['resumen']['porcentaje_completitud'], '100.00')

        wb = Workbook()
        ws = wb.active
        ws.append(['Fecha de emision', 'Tipo CP', 'Serie', 'Nro CP', 'RUC', 'Razon Social', 'Moneda', 'Total CP'])
        ws.append(['2026-01-10', '01', 'F900', '1', '20555111222', 'PROVEEDOR XL', 'PEN', '118.00'])
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        resp_xlsx = self.client.post(
            reverse('sire-conciliar'),
            {
                'clase': 'COMPRA',
                'periodo_id': self.periodo.id,
                'archivo': SimpleUploadedFile(
                    'rce.xlsx', buf.read(),
                    content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                ),
            },
            format='multipart',
            **self.headers,
        )
        self.assertEqual(resp_xlsx.status_code, 200, resp_xlsx.data)
        self.assertEqual(resp_xlsx.data['resumen']['faltante_en_factkard'], 1)
