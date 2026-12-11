import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DURACION_TOAST_MS,
  agregarToastALista,
  normalizarMensajesToast,
  removerToastDeLista,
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
