import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EstadoPeriodo, Periodo } from '../api/periodos.ts';
import { mostrarCerrarHasta, pendientesHasta, textoConfirmacion, textoResultadoCierre } from './cerrarHasta.ts';

const periodo = (mes: number, estado: EstadoPeriodo = 'ABIERTO'): Periodo => ({
  id: mes, empresa: 1, anio: 2023, mes, orden: 202300 + mes, fecha_inicio: '', fecha_fin: '', estado,
  motivo_desactualizado: null, cerrado_por: null, cerrado_en: null, reabierto_por: null, reabierto_en: null,
  motivo_reapertura: null, config_igv: null,
});

// La lista llega del más reciente al más antiguo.
const lista = [periodo(4), periodo(3), periodo(2, 'DESACTUALIZADO'), periodo(1, 'CERRADO')];

test('pendientes hasta un mes: abiertos y desactualizados anteriores, en orden', () => {
  assert.deepEqual(pendientesHasta(lista, lista[0]).map((p) => p.mes), [2, 3, 4]);
  assert.deepEqual(pendientesHasta(lista, lista[2]).map((p) => p.mes), [2]);
});

test('el botón solo aparece con más de un mes pendiente', () => {
  assert.equal(mostrarCerrarHasta(lista, lista[0]), true);
  assert.equal(mostrarCerrarHasta(lista, lista[1]), true);
  assert.equal(mostrarCerrarHasta(lista, lista[2]), false);
  assert.equal(mostrarCerrarHasta(lista, lista[3]), false);
});

test('la confirmación indica cuántos y el rango', () => {
  assert.match(textoConfirmacion(pendientesHasta(lista, lista[0])), /Se cerrarán 3 períodos, en orden: 2023-02 a 2023-04\./);
});

test('resultado completo, parcial y sin ninguno cerrado', () => {
  assert.deepEqual(textoResultadoCierre({ cerrados: ['2023-01', '2023-02'], total_pendientes: 2, fallo: null, advertencias: [] }),
    { ok: 'Se cerraron 2 períodos: 2023-01 a 2023-02.', error: null });
  const parcial = textoResultadoCierre({
    cerrados: ['2023-01'], total_pendientes: 3, advertencias: [],
    fallo: { periodo_id: 2, periodo: '2023-02', detalle: 'hay 1 comprobante(s) en BORRADOR' },
  });
  assert.equal(parcial.ok, 'Se cerró 1 período: 2023-01.');
  assert.match(parcial.error ?? '', /^2023-02 no se pudo cerrar: hay 1 comprobante\(s\) en BORRADOR Corríjalo/);
  const ninguno = textoResultadoCierre({
    cerrados: [], total_pendientes: 3, advertencias: [],
    fallo: { periodo_id: 1, periodo: '2023-01', detalle: 'incidencias' },
  });
  assert.deepEqual(ninguno, { ok: null, error: '2023-01 no se pudo cerrar: incidencias' });
});
