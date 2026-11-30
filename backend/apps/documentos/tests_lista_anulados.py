"""
Listado de comprobantes: los anulados se ocultan por defecto con `excluir_anulados=1`.
Sin el parámetro la API responde igual que antes, y un `estado` pedido explícitamente prevalece.
"""
from django.test import TestCase
from django.urls import reverse

from apps.documentos.fixtures_bloque2 import Bloque2Fixture


class ListaAnuladosTests(Bloque2Fixture, TestCase):
    def setUp(self):
        self.crear_base()
        self.compra = self.documento_confirmado('COMPRA', [self.linea('COMPRA', '10', '5')])
        self.venta = self.documento_confirmado('VENTA', [self.linea('VENTA', '2', '9')], fecha='2026-01-12')
        self.anular(self.venta)
        self.borrador = self.crear(self.payload('COMPRA', [self.linea('COMPRA', '1', '5')], fecha='2026-01-13')).data['id']

    def ids(self, **params):
        resp = self.client.get(reverse('documento-list-create'), params, **self.headers)
        self.assertEqual(resp.status_code, 200, resp.data)
        datos = resp.data['results'] if isinstance(resp.data, dict) else resp.data
        return {d['id'] for d in datos}

    def test_sin_parametro_responde_igual_que_antes(self):
        self.assertEqual(self.ids(), {self.compra, self.venta, self.borrador})

    def test_excluir_anulados_oculta_solo_los_anulados(self):
        self.assertEqual(self.ids(excluir_anulados='1'), {self.compra, self.borrador})

    def test_estado_explicito_prevalece_sobre_excluir_anulados(self):
        self.assertEqual(self.ids(estado='ANULADO', excluir_anulados='1'), {self.venta})
        self.assertEqual(self.ids(estado='CONFIRMADO', excluir_anulados='1'), {self.compra})

    def test_valores_no_reconocidos_no_filtran(self):
        self.assertEqual(self.ids(excluir_anulados='0'), {self.compra, self.venta, self.borrador})
