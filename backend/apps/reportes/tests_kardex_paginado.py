"""
Kardex por páginas: con `paginado=True` (sin filtro de almacén) las filas se piden a la base de
datos por página y el resumen sale de agregados SQL. El resultado debe ser idéntico al recorrido
completo para cualquier combinación de filtros.
"""
from itertools import product as combinaciones

from django.test import TestCase
from django.urls import reverse

from apps.kardex.models import Movimiento
from apps.reportes.services import _FilasPorPagina, consultar_kardex_valorizado
from apps.reportes import tests_b3_conciliacion_cruzada as b3


class KardexPaginadoEquivalenciaTests(b3.ConciliacionCruzadaTests):
    """Hereda la base de conciliación (enero y febrero abiertos, un almacén, operaciones)."""

    def setUp(self):
        super().setUp()
        self.producto_b = self.crear_producto('P-B2-PAG')
        self.compra_confirmada('1', '1', fecha='2026-01-08')
        self.documento_confirmado('COMPRA', [self.linea('COMPRA', '4', '3', producto=self.producto_b)], fecha='2026-01-08')
        anulada = self.compra_confirmada('5', '2', fecha='2026-01-15')
        self.venta('1', fecha='2026-01-15')
        self.anular(anulada)
        self.compra_confirmada('2', '0.5', fecha='2026-01-09')
        self.documento_confirmado('VENTA', [self.linea('VENTA', '1', '9', producto=self.producto_b)], fecha='2026-01-18')
        self.venta('2', fecha='2026-01-20')
        self.compra_confirmada('3', '0.75', fecha='2026-02-03', periodo=self.febrero)
        self.documento_confirmado('VENTA', [self.linea('VENTA', '1', '30')], fecha='2026-02-10', periodo=self.febrero)

    def comparar(self, **filtros):
        lento = consultar_kardex_valorizado(**filtros)
        rapido = consultar_kardex_valorizado(**filtros, paginado=True)
        self.assertIsInstance(rapido['movimientos'], _FilasPorPagina)
        self.assertEqual(rapido['resumen'], lento['resumen'], filtros)
        self.assertEqual(rapido['saldos_iniciales'], lento['saldos_iniciales'], filtros)
        self.assertEqual(list(rapido['movimientos']), lento['movimientos'], filtros)
        self.assertEqual(len(rapido['movimientos']), len(lento['movimientos']))
        for desde in range(0, len(lento['movimientos']), 2):
            self.assertEqual(rapido['movimientos'][desde:desde + 2], lento['movimientos'][desde:desde + 2])
        return lento

    def test_mismo_resultado_que_el_recorrido_completo(self):
        periodos = [None, self.enero.id, self.febrero.id]
        productos = [None, self.producto.id, self.producto_b.id]
        revisados = 0
        for periodo_id, producto_id, ocultar in combinaciones(periodos, productos, (False, True)):
            revisados += len(self.comparar(
                empresa_id=self.empresa.id, periodo_id=periodo_id, producto_id=producto_id,
                ocultar_revertidos=ocultar,
            )['movimientos'])
        self.assertGreater(revisados, 20)

    def test_filtros_de_fecha_y_tipo_de_operacion(self):
        tipos = set(Movimiento.objects.filter(empresa=self.empresa).values_list('tipo_operacion_id', flat=True))
        self.assertGreater(len(tipos), 1)
        for tipo_id, ocultar in combinaciones(tipos, (False, True)):
            self.comparar(empresa_id=self.empresa.id, tipo_operacion_id=tipo_id, ocultar_revertidos=ocultar)
        self.comparar(empresa_id=self.empresa.id, fecha_desde='2026-01-10', fecha_hasta='2026-02-05')
        self.comparar(empresa_id=self.empresa.id, fecha_desde='2026-01-16', ocultar_revertidos=True)
        self.comparar(empresa_id=self.empresa.id, periodo_id=self.febrero.id, producto_id=self.producto_b.id)

    def test_con_almacen_sigue_el_recorrido_completo(self):
        resultado = consultar_kardex_valorizado(empresa_id=self.empresa.id, almacen_id=self.almacen.id, paginado=True)
        self.assertIsInstance(resultado['movimientos'], list)

    def test_api_por_paginas_devuelve_las_mismas_filas(self):
        completo = consultar_kardex_valorizado(empresa_id=self.empresa.id, ocultar_revertidos=True)
        url = reverse('kardex-report')
        filas = []
        pagina = 1
        while True:
            r = self.client.get(url, {'page': pagina, 'page_size': 3, 'ocultar_revertidos': '1'}, **self.headers)
            self.assertEqual(r.status_code, 200, r.content)
            filas.extend(f['id'] for f in r.data['movimientos'])
            self.assertEqual(r.data['paginacion']['count'], len(completo['movimientos']))
            if not r.data['paginacion']['next']:
                break
            pagina += 1
        self.assertEqual(filas, [f['id'] for f in completo['movimientos']])


# Evita que el runner vuelva a ejecutar aquí los tests de conciliación heredados.
for _nombre in [n for n in dir(b3.ConciliacionCruzadaTests) if n.startswith('test_')]:
    setattr(KardexPaginadoEquivalenciaTests, _nombre, None)
