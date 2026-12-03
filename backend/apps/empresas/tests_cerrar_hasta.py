"""
Cerrar varios períodos de una vez («Cerrar hasta aquí»): cierra en orden los pendientes hasta el
indicado con el mismo cierre de siempre; si un mes falla, se detiene y los anteriores quedan cerrados.
"""
from datetime import date

from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from apps.auditoria.models import Auditoria
from apps.documentos.fixtures_bloque2 import Bloque2Fixture
from apps.empresas.models import CierrePeriodo, Periodo
from apps.usuarios.models import Usuario, UsuarioEmpresa


class CerrarHastaTests(Bloque2Fixture, TestCase):
    def setUp(self):
        self.crear_base()
        self.febrero = self.mes(2, 28)
        self.marzo = self.mes(3, 31)
        self.compra_confirmada('10', '10', fecha='2026-01-05')

    def mes(self, numero, ultimo, estado='ABIERTO', empresa=None):
        return Periodo.objects.create(
            empresa=empresa or self.empresa, anio=2026, mes=numero, orden=202600 + numero,
            fecha_inicio=date(2026, numero, 1), fecha_fin=date(2026, numero, ultimo), estado=estado,
        )

    def cerrar_hasta(self, periodo, cliente=None):
        return (cliente or self.client).post(reverse('periodo-cerrar-hasta', args=[periodo.id]),
                                             format='json', **self.headers)

    def estados(self):
        for p in (self.enero, self.febrero, self.marzo):
            p.refresh_from_db()
        return [self.enero.estado, self.febrero.estado, self.marzo.estado]

    def test_cierra_todos_los_pendientes_en_orden(self):
        resp = self.cerrar_hasta(self.marzo)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data['cerrados'], ['2026-01', '2026-02', '2026-03'])
        self.assertIsNone(resp.data['fallo'])
        self.assertEqual(self.estados(), ['CERRADO'] * 3)
        # Cada mes con su propio cierre oficial y su auditoría, igual que el cierre individual.
        for p in (self.enero, self.febrero, self.marzo):
            self.assertEqual(CierrePeriodo.objects.filter(periodo=p, vigente=True).count(), 1)
            self.assertTrue(Auditoria.objects.filter(entidad='periodo', registro_id=p.id, accion='CERRAR').exists())

    def test_no_toca_los_meses_posteriores(self):
        resp = self.cerrar_hasta(self.febrero)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(self.estados(), ['CERRADO', 'CERRADO', 'ABIERTO'])

    def test_si_un_mes_falla_se_detiene_y_los_anteriores_quedan_cerrados(self):
        self.crear(self.payload('COMPRA', [self.linea('COMPRA', '1', '10')], fecha='2026-02-10', periodo=self.febrero))
        resp = self.cerrar_hasta(self.marzo)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data['cerrados'], ['2026-01'])
        self.assertEqual(resp.data['fallo']['periodo'], '2026-02')
        self.assertIn('BORRADOR', resp.data['fallo']['detalle'])
        self.assertEqual(self.estados(), ['CERRADO', 'ABIERTO', 'ABIERTO'])
        self.assertFalse(CierrePeriodo.objects.filter(periodo__in=[self.febrero, self.marzo]).exists())

    def test_si_falla_el_primero_responde_400_con_el_motivo(self):
        self.crear(self.payload('COMPRA', [self.linea('COMPRA', '1', '10')], fecha='2026-01-20'))
        resp = self.cerrar_hasta(self.marzo)
        self.assertEqual(resp.status_code, 400)
        self.assertIn('No se pudo cerrar 2026-01', str(resp.data['detail']))
        self.assertEqual(resp.data['cerrados'], [])
        self.assertEqual(self.estados(), ['ABIERTO'] * 3)

    def test_incluye_los_desactualizados(self):
        self.febrero.estado = 'DESACTUALIZADO'
        self.febrero.save(update_fields=['estado'])
        resp = self.cerrar_hasta(self.marzo)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(self.estados(), ['CERRADO'] * 3)

    def test_periodo_ya_cerrado_o_de_otra_empresa(self):
        self.assertEqual(self.cerrar_hasta(self.diciembre).status_code, 400)
        ajeno = self.mes(4, 30, empresa=self.otra_empresa)
        self.assertEqual(self.cerrar_hasta(ajeno).status_code, 400)
        self.assertEqual(self.estados(), ['ABIERTO'] * 3)

    def test_solo_admin(self):
        usuario = Usuario.objects.create(username='usuario_b2', email='usuario_b2@test.pe', password_hash='x')
        UsuarioEmpresa.objects.create(usuario=usuario, empresa=self.empresa, rol='USUARIO')
        cliente = APIClient()
        cliente.force_authenticate(user=usuario)
        self.assertEqual(self.cerrar_hasta(self.marzo, cliente).status_code, 403)
        self.assertEqual(self.estados(), ['ABIERTO'] * 3)
