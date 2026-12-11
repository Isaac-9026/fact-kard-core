import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DURACION_TOAST_MS,
  agregarAHistorialToast,
  agregarToastALista,
  contarNoLeidosHistorial,
  marcarHistorialLeido,
  normalizarMensajesToast,
  removerToastDeLista,
  type ItemHistorialToast,
  type ItemToast,
} from './notificaciones.ts';

test('normalizarMensajesToast: limpia vacíos y deduplica preservando el orden', () => {
  assert.deepEqual(normalizarMensajesToast('  Error de red  '), ['Error de red']);
  assert.deepEqual(normalizarMensajesToast(['', '  ', 'A', 'B', 'A', ' B ']), ['A', 'B']);
  assert.deepEqual(normalizarMensajesToast(''), []);
});

test('agregarToastALista: evita duplicar toasts idénticos y respeta límite protegiendo persistentes', () => {
  const base: ItemToast = {
    id: 1,
    tipo: 'error',
    titulo: 'Error crítico',
    mensajes: ['Línea 1 inválida', 'Línea 2 sin producto', 'Línea 3 sin fecha'],
    duracionMs: DURACION_TOAST_MS.error,
    persistente: true,
  };
  let lista: ItemToast[] = [];
  lista = agregarToastALista(lista, base, 3);
  assert.equal(lista.length, 1);

  // Toast duplicado reemplaza el mismo mensaje sin apilarlo dos veces
  lista = agregarToastALista(lista, { ...base, id: 2 }, 3);
  assert.equal(lista.length, 1);
  assert.equal(lista[0].id, 2);

  // Agregar más toasts hasta superar maxVisible=3: primero se descartan los no persistentes antiguos
  lista = agregarToastALista(
    lista,
    { id: 3, tipo: 'info', mensajes: ['Info 1'], duracionMs: 4500, persistente: false },
    3
  );
  lista = agregarToastALista(
    lista,
    { id: 4, tipo: 'success', mensajes: ['Ok 1'], duracionMs: 4500, persistente: false },
    3
  );
  lista = agregarToastALista(
    lista,
    { id: 5, tipo: 'warning', mensajes: ['Warn 1'], duracionMs: 6500, persistente: false },
    3
  );

  assert.equal(lista.length, 3);
  assert.deepEqual(
    lista.map((x) => x.id),
    [2, 4, 5]
  );
});

test('removerToastDeLista: elimina únicamente el id indicado', () => {
  const items: ItemToast[] = [
    { id: 10, tipo: 'info', mensajes: ['Uno'], duracionMs: 4500, persistente: false },
    { id: 20, tipo: 'success', mensajes: ['Dos'], duracionMs: 4500, persistente: false },
  ];
  assert.deepEqual(
    removerToastDeLista(items, 10).map((x) => x.id),
    [20]
  );
});

test('historial de notificaciones: limita cantidad, deduplica consecutivo, cuenta no leídos y marca leído', () => {
  let historial: ItemHistorialToast[] = [];
  historial = agregarAHistorialToast(
    historial,
    { id: 1, tipo: 'info', mensajes: ['Lote en cola'], creadoEn: '10:00:01', leido: false },
    3
  );
  historial = agregarAHistorialToast(
    historial,
    { id: 2, tipo: 'info', mensajes: ['Lote en cola'], creadoEn: '10:00:05', leido: false },
    3
  );
  assert.equal(historial.length, 1);
  assert.equal(historial[0].id, 2);

  historial = agregarAHistorialToast(
    historial,
    { id: 3, tipo: 'error', titulo: 'Validación', mensajes: ['Falta RUC'], creadoEn: '10:01:00', leido: false },
    3
  );
  assert.deepEqual(contarNoLeidosHistorial(historial), { total: 2, errores: 1 });

  historial = marcarHistorialLeido(historial);
  assert.deepEqual(contarNoLeidosHistorial(historial), { total: 0, errores: 0 });

  historial = agregarAHistorialToast(
    historial,
    { id: 4, tipo: 'success', mensajes: ['Grabado'], creadoEn: '10:02:00', leido: false },
    2
  );
  assert.equal(historial.length, 2);
  assert.deepEqual(
    historial.map((h) => h.id),
    [4, 3]
  );
});
