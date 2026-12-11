export const EVENTO_TRABAJOS_ACTUALIZADOS = 'factkard:trabajos-actualizados';

export type EstadoTrabajoGlobal = 'EN_COLA' | 'PROCESANDO' | 'COMPLETADO' | 'ERROR' | 'CANCELADO';

export interface ProgresoTrabajoGlobal {
  actual: number;
  total: number;
  porcentaje: number;
  mensaje?: string;
}

export interface ResumenTrabajoGlobal {
  id: number;
  tipo: string;
  estado: EstadoTrabajoGlobal;
  error_detalle?: string;
  progreso?: ProgresoTrabajoGlobal | null;
}

export function notificarCambioTrabajos(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(EVENTO_TRABAJOS_ACTUALIZADOS));
  }
}

export function esTrabajoActivo(estado: EstadoTrabajoGlobal | string): boolean {
  return estado === 'EN_COLA' || estado === 'PROCESANDO';
}

export function rutaDestinoTrabajo(tipo: string): string {
  if (tipo === 'CAPTURA_LOTE') return '/captura-homologacion';
  return '/comprobantes/importar';
}

export function tituloTipoTrabajo(tipo: string): string {
  if (tipo === 'CAPTURA_LOTE') return 'Importación XML/PDF';
  if (tipo === 'ANULAR') return 'Anulación de lote Excel';
  return 'Importación Excel a Kardex';
}

export function etiquetaResumenTrabajos(activos: readonly ResumenTrabajoGlobal[]): string {
  if (activos.length === 0) return '';
  if (activos.length > 1) return `${activos.length} procesos activos`;

  const t = activos[0];
  const base = t.tipo === 'CAPTURA_LOTE' ? 'XML/PDF' : t.tipo === 'ANULAR' ? 'Anulando lote' : 'Importando Excel';
  if (t.estado === 'EN_COLA') return `${base} en cola…`;
  const p = t.progreso;
  if (p && p.total > 0) return `${base} · ${p.actual}/${p.total} (${p.porcentaje}%)`;
  return `${base}…`;
}

/**
 * Compara los trabajos que estaban activos en la encuesta anterior contra el listado actual
 * y devuelve aquellos que acaban de terminar (`COMPLETADO`, `ERROR` o `CANCELADO`).
 */
export function detectarTrabajosFinalizados<T extends ResumenTrabajoGlobal>(
  idsActivosPrevios: ReadonlySet<number>,
  actuales: readonly T[]
): T[] {
  if (idsActivosPrevios.size === 0) return [];
  return actuales.filter(
    (t) =>
      idsActivosPrevios.has(t.id) &&
      (t.estado === 'COMPLETADO' || t.estado === 'ERROR' || t.estado === 'CANCELADO')
  );
}
