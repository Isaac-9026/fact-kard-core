import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectarTrabajosFinalizados,
  esTrabajoActivo,
  etiquetaResumenTrabajos,
  rutaDestinoTrabajo,
  type ResumenTrabajoGlobal,
} from './trabajosGlobal.ts';

test('esTrabajoActivo y rutaDestinoTrabajo mapean estados y destinos correctamente', () => {
  assert.equal(esTrabajoActivo('EN_COLA'), true);
  assert.equal(esTrabajoActivo('PROCESANDO'), true);
  assert.equal(esTrabajoActivo('COMPLETADO'), false);
  assert.equal(esTrabajoActivo('ERROR'), false);
  assert.equal(esTrabajoActivo('CANCELADO'), false);

  assert.equal(rutaDestinoTrabajo('CAPTURA_LOTE'), '/captura-homologacion');
  assert.equal(rutaDestinoTrabajo('CONFIRMAR'), '/comprobantes/importar');
  assert.equal(rutaDestinoTrabajo('ANULAR'), '/comprobantes/importar');
});

test('etiquetaResumenTrabajos formatea cola, progreso individual y múltiples trabajos', () => {
  assert.equal(etiquetaResumenTrabajos([]), '');
  assert.equal(
    etiquetaResumenTrabajos([{ id: 1, tipo: 'CAPTURA_LOTE', estado: 'EN_COLA' }]),
    'XML/PDF en cola…'
  );
  assert.equal(
    etiquetaResumenTrabajos([
      {
        id: 2,
        tipo: 'CONFIRMAR',
        estado: 'PROCESANDO',
        progreso: { actual: 35, total: 100, porcentaje: 35 },
      },
    ]),
    'Importando Excel · 35/100 (35%)'
  );
  assert.equal(
    etiquetaResumenTrabajos([
      { id: 1, tipo: 'CAPTURA_LOTE', estado: 'PROCESANDO' },
      { id: 2, tipo: 'CONFIRMAR', estado: 'EN_COLA' },
    ]),
    '2 procesos activos'
  );
});

test('detectarTrabajosFinalizados detecta únicamente los que pasaron de activos a terminados', () => {
  const previos = new Set([10, 11, 13]);
  const actuales: ResumenTrabajoGlobal[] = [
    { id: 10, tipo: 'CAPTURA_LOTE', estado: 'COMPLETADO' },
    { id: 11, tipo: 'CONFIRMAR', estado: 'PROCESANDO' },
    { id: 12, tipo: 'ANULAR', estado: 'ERROR' },
    { id: 13, tipo: 'CAPTURA_LOTE', estado: 'CANCELADO' },
  ];
  const fin = detectarTrabajosFinalizados(previos, actuales);
  assert.deepEqual(
    fin.map((t) => t.id),
    [10, 13]
  );
});
