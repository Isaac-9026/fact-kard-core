import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contarEstadosSire, filtrarFilasSire, validarArchivoSire } from './sireConciliacion.ts';
import type { FilaConciliacionSire } from '../api/finanzas.ts';

test('validarArchivoSire acepta .txt, .csv y .xlsx y rechaza otros formatos o vacíos', () => {
  assert.equal(validarArchivoSire({ name: 'RCE_202601.txt', size: 1200 }), null);
  assert.equal(validarArchivoSire({ name: 'rvie.CSV', size: 500 }), null);
  assert.equal(validarArchivoSire({ name: 'propuesta.xlsx', size: 4096 }), null);
  assert.match(validarArchivoSire({ name: 'factura.pdf', size: 1000 }) || '', /no válido/);
  assert.match(validarArchivoSire({ name: 'vacio.txt', size: 0 }) || '', /vacío/);
  assert.match(validarArchivoSire({ name: 'grande.xlsx', size: 11 * 1024 * 1024 }) || '', /máximo/);
});

test('contarEstadosSire y filtrarFilasSire calculan pendientes y filtran por búsqueda', () => {
  const filas: FilaConciliacionSire[] = [
    {
      estado_conciliacion: 'COINCIDE',
      tipo_comprobante: '01',
      serie: 'F001',
      numero: '1',
      comprobante: 'F001-1',
      fecha_emision: '2026-01-10',
      tercero_documento: '20555111222',
      tercero_nombre: 'ALFA SAC',
      moneda: 'PEN',
      total_sire: '118.00',
      total_factkard: '118.00',
      diferencia: '0.00',
      estado_factkard: 'CONFIRMADO',
      documento_id: 1,
      observacion: '',
    },
    {
      estado_conciliacion: 'FALTANTE_EN_FACTKARD',
      tipo_comprobante: '01',
      serie: 'F002',
      numero: '8',
      comprobante: 'F002-8',
      fecha_emision: '2026-01-11',
      tercero_documento: '20666333444',
      tercero_nombre: 'BETA EIRL',
      moneda: 'PEN',
      total_sire: '236.00',
      total_factkard: null,
      diferencia: '236.00',
      estado_factkard: null,
      documento_id: null,
      observacion: 'No registrado',
    },
    {
      estado_conciliacion: 'BORRADOR_SIN_CONFIRMAR',
      tipo_comprobante: '01',
      serie: 'F001',
      numero: '3',
      comprobante: 'F001-3',
      fecha_emision: '2026-01-12',
      tercero_documento: '20555111222',
      tercero_nombre: 'ALFA SAC',
      moneda: 'PEN',
      total_sire: '59.00',
      total_factkard: '59.00',
      diferencia: '0.00',
      estado_factkard: 'BORRADOR',
      documento_id: 2,
      observacion: 'BORRADOR',
    },
  ];

  const conteos = contarEstadosSire(filas);
  assert.equal(conteos.TODOS, 3);
  assert.equal(conteos.PENDIENTES, 2);
  assert.equal(conteos.COINCIDE, 1);
  assert.equal(conteos.FALTANTE_EN_FACTKARD, 1);
  assert.equal(conteos.BORRADOR_SIN_CONFIRMAR, 1);

  assert.deepEqual(
    filtrarFilasSire(filas, 'PENDIENTES', '').map((f) => f.comprobante),
    ['F002-8', 'F001-3']
  );
  assert.deepEqual(
    filtrarFilasSire(filas, 'TODOS', 'beta').map((f) => f.comprobante),
    ['F002-8']
  );
});
