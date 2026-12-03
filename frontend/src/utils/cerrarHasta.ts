/**
 * «Cerrar hasta aquí» (Períodos): qué meses se cerrarían y los textos de confirmación y resultado.
 * El cierre lo hace el backend, mes por mes y en orden, con las validaciones de siempre.
 */
import type { Periodo, ResultadoCerrarHasta } from '../api/periodos.ts';

export const etiquetaPeriodo = (p: Pick<Periodo, 'anio' | 'mes'>): string =>
  `${p.anio}-${String(p.mes).padStart(2, '0')}`;

/** Períodos pendientes de cierre (abiertos o desactualizados) hasta `hasta`, en orden. */
export const pendientesHasta = (periodos: Periodo[], hasta: Periodo): Periodo[] =>
  periodos
    .filter((p) => (p.estado === 'ABIERTO' || p.estado === 'DESACTUALIZADO') && p.orden <= hasta.orden)
    .sort((a, b) => a.orden - b.orden);

/** El botón solo aparece cuando hay más de un mes por cerrar (con uno basta «Cerrar»). */
export const mostrarCerrarHasta = (periodos: Periodo[], p: Periodo): boolean =>
  p.estado !== 'CERRADO' && pendientesHasta(periodos, p).length > 1;

const rango = (etiquetas: string[]): string =>
  etiquetas.length === 1 ? etiquetas[0] : `${etiquetas[0]} a ${etiquetas[etiquetas.length - 1]}`;

export const textoConfirmacion = (pendientes: Periodo[]): string =>
  `Se cerrarán ${pendientes.length} períodos, en orden: ${rango(pendientes.map(etiquetaPeriodo))}.\n\n` +
  'Si alguno no se puede cerrar (por ejemplo, tiene comprobantes en borrador), el proceso se detiene ahí ' +
  'y los anteriores quedan cerrados. ¿Continuar?';

export const textoResultadoCierre = (r: ResultadoCerrarHasta): { ok: string | null; error: string | null } => {
  const hechos = r.cerrados.length
    ? (r.cerrados.length === 1 ? `Se cerró 1 período: ${r.cerrados[0]}.` : `Se cerraron ${r.cerrados.length} períodos: ${rango(r.cerrados)}.`)
    : '';
  if (!r.fallo) return { ok: hechos, error: null };
  const falla = `${r.fallo.periodo} no se pudo cerrar: ${r.fallo.detalle}`;
  return { ok: hechos || null, error: hechos ? `${falla} Corríjalo y vuelva a usar «Cerrar hasta aquí» para seguir.` : falla };
};
