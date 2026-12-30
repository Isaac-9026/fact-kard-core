import type { EstadoConciliacionSire, FilaConciliacionSire } from '../api/finanzas.ts';

export type FiltroEstadoSire = 'TODOS' | 'PENDIENTES' | EstadoConciliacionSire;

export const EXTENSIONES_SIRE = ['.txt', '.csv', '.xlsx'] as const;
export const SIRE_MAX_MB = 10;
export const SIRE_MAX_BYTES = SIRE_MAX_MB * 1024 * 1024;

export const ETIQUETAS_ESTADO_SIRE: Record<
  EstadoConciliacionSire,
  { etiqueta: string; descripcion: string; variante: 'success' | 'destructive' | 'warning' | 'info' | 'neutral' }
> = {
  COINCIDE: {
    etiqueta: 'Coincide',
    descripcion: 'Confirmado en Fact-Kard con importe coincidente.',
    variante: 'success',
  },
  FALTANTE_EN_FACTKARD: {
    etiqueta: 'Falta en Fact-Kard',
    descripcion: 'Está en SIRE pero no se registró en este período.',
    variante: 'destructive',
  },
  BORRADOR_SIN_CONFIRMAR: {
    etiqueta: 'Borrador',
    descripcion: 'Existe en Fact-Kard pero aún no está confirmado en Kardex.',
    variante: 'warning',
  },
  CON_DIFERENCIA: {
    etiqueta: 'Con diferencia',
    descripcion: 'Difiere el importe, moneda o estado (anulado).',
    variante: 'info',
  },
  SOLO_EN_FACTKARD: {
    etiqueta: 'Solo en Fact-Kard',
    descripcion: 'Registrado en Fact-Kard pero ausente en el archivo SIRE.',
    variante: 'neutral',
  },
};

export const validarArchivoSire = (archivo: { name: string; size: number }): string | null => {
  const base = archivo.name.split(/[\\/]/).pop() ?? '';
  const idx = base.lastIndexOf('.');
  const ext = idx > 0 ? base.slice(idx).toLowerCase() : '';
  if (!EXTENSIONES_SIRE.includes(ext as (typeof EXTENSIONES_SIRE)[number])) {
    return `Formato no válido para "${archivo.name}". Use archivos ${EXTENSIONES_SIRE.join(', ')}.`;
  }
  if (archivo.size <= 0) {
    return 'El archivo seleccionado está vacío.';
  }
  if (archivo.size > SIRE_MAX_BYTES) {
    return `El archivo supera el máximo permitido (${SIRE_MAX_MB} MB).`;
  }
  return null;
};

export const contarEstadosSire = (
  filas: readonly FilaConciliacionSire[]
): Record<FiltroEstadoSire, number> => {
  const conteos: Record<FiltroEstadoSire, number> = {
    TODOS: filas.length,
    PENDIENTES: 0,
    COINCIDE: 0,
    FALTANTE_EN_FACTKARD: 0,
    BORRADOR_SIN_CONFIRMAR: 0,
    CON_DIFERENCIA: 0,
    SOLO_EN_FACTKARD: 0,
  };
  for (const f of filas) {
    conteos[f.estado_conciliacion] += 1;
    if (f.estado_conciliacion !== 'COINCIDE') {
      conteos.PENDIENTES += 1;
    }
  }
  return conteos;
};

export const filtrarFilasSire = (
  filas: readonly FilaConciliacionSire[],
  filtro: FiltroEstadoSire,
  busqueda: string
): FilaConciliacionSire[] => {
  const q = busqueda.trim().toLowerCase();
  return filas.filter((f) => {
    if (filtro === 'PENDIENTES' && f.estado_conciliacion === 'COINCIDE') return false;
    if (filtro !== 'TODOS' && filtro !== 'PENDIENTES' && f.estado_conciliacion !== filtro) return false;
    if (!q) return true;
    return (
      f.comprobante.toLowerCase().includes(q) ||
      f.tercero_documento.toLowerCase().includes(q) ||
      f.tercero_nombre.toLowerCase().includes(q) ||
      f.observacion.toLowerCase().includes(q) ||
      f.tipo_comprobante.toLowerCase().includes(q)
    );
  });
};
