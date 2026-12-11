export type TipoToast = 'success' | 'error' | 'warning' | 'info';

export interface ItemToast {
  id: number;
  tipo: TipoToast;
  titulo?: string;
  mensajes: string[];
  duracionMs: number;
  persistente: boolean;
}

export interface OpcionesToast {
  titulo?: string;
  duracionMs?: number;
  persistente?: boolean;
}

export const DURACION_TOAST_MS: Record<TipoToast, number> = {
  success: 4500,
  info: 4500,
  warning: 6500,
  error: 9000,
};

/** Limpia cadenas vacías y deduplica mensajes conservando el orden original. */
export function normalizarMensajesToast(entrada: string | string[]): string[] {
  const crudos = Array.isArray(entrada) ? entrada : [entrada];
  const vistos = new Set<string>();
  const resultado: string[] = [];
  for (const raw of crudos) {
    const limpio = String(raw || '').trim();
    if (!limpio || vistos.has(limpio)) continue;
    vistos.add(limpio);
    resultado.push(limpio);
  }
  return resultado;
}

/**
 * Agrega un toast a la lista evitando duplicados exactos (mismo tipo, título y mensajes)
 * y respetando un límite máximo de elementos visibles (preservando los persistentes cuando es posible).
 */
export function agregarToastALista(
  lista: readonly ItemToast[],
  nuevo: ItemToast,
  maxVisible = 5
): ItemToast[] {
  const firma = `${nuevo.tipo}::${nuevo.titulo || ''}::${nuevo.mensajes.join('\n')}`;
  const filtrados = lista.filter(
    (t) => `${t.tipo}::${t.titulo || ''}::${t.mensajes.join('\n')}` !== firma
  );
  const siguiente = [...filtrados, nuevo];
  while (siguiente.length > maxVisible) {
    const idxDescartable = siguiente.findIndex((t, idx) => idx < siguiente.length - 1 && !t.persistente);
    if (idxDescartable >= 0) {
      siguiente.splice(idxDescartable, 1);
    } else {
      siguiente.shift();
    }
  }
  return siguiente;
}

export function removerToastDeLista(lista: readonly ItemToast[], id: number): ItemToast[] {
  return lista.filter((t) => t.id !== id);
}
