import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileCode,
  FileText,
  Image as ImageIcon,
  Loader2,
  Search,
  Trash2,
} from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import type { DocumentoCaptura, SemaforoCaptura } from '../../api/captura';
import type { Almacen } from '../../api/inventario';
import { formatearDecimal } from '../../utils/decimal';
import { contarPorSemaforo, filtrarCapturasBandeja, type SemaforoFiltro } from '../../utils/capturaArchivos';

interface TablaBandejaCapturasProps {
  capturas: DocumentoCaptura[];
  seleccionadaId: number | null;
  seleccionadosIds: number[];
  filtroSemaforo: SemaforoFiltro;
  busqueda: string;
  almacenes: Almacen[];
  almacenId: number | '';
  soloConsulta: boolean;
  esAdmin: boolean;
  confirmandoIds: number[];
  onCambiarFiltroSemaforo: (f: SemaforoFiltro) => void;
  onCambiarBusqueda: (q: string) => void;
  onCambiarAlmacenId: (id: number | '') => void;
  onToggleSeleccion: (id: number) => void;
  onSeleccionarTodosListos: () => void;
  onLimpiarSeleccion: () => void;
  onAbrirCaptura: (id: number) => void;
  onConfirmarSeleccionados: (ids: number[]) => Promise<void>;
  onSolicitarDescartar: (captura: DocumentoCaptura) => void;
}

const META_SEMAFORO: Record<
  SemaforoCaptura,
  { etiqueta: string; variante: 'success' | 'warning' | 'destructive' | 'neutral' | 'default' }
> = {
  LISTO_PARA_CONFIRMAR: { etiqueta: 'Listo para Kardex', variante: 'success' },
  PENDIENTE_HOMOLOGACION: { etiqueta: 'Por homologar', variante: 'warning' },
  REQUIERE_CORRECCION: { etiqueta: 'Por corregir', variante: 'destructive' },
  CONFIRMADO: { etiqueta: 'En Kardex', variante: 'default' },
  ANULADO: { etiqueta: 'Anulado', variante: 'neutral' },
};

function badgeTipo(tipo: DocumentoCaptura['tipo']) {
  if (tipo === 'XML') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700">
        <FileCode className="h-3 w-3" /> XML
      </span>
    );
  }
  if (tipo === 'PDF') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold text-rose-700">
        <FileText className="h-3 w-3" /> PDF
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">
      <ImageIcon className="h-3 w-3" /> {tipo}
    </span>
  );
}

export const TablaBandejaCapturas: React.FC<TablaBandejaCapturasProps> = ({
  capturas,
  seleccionadaId,
  seleccionadosIds,
  filtroSemaforo,
  busqueda,
  almacenes,
  almacenId,
  soloConsulta,
  esAdmin,
  confirmandoIds,
  onCambiarFiltroSemaforo,
  onCambiarBusqueda,
  onCambiarAlmacenId,
  onToggleSeleccion,
  onSeleccionarTodosListos,
  onLimpiarSeleccion,
  onAbrirCaptura,
  onConfirmarSeleccionados,
  onSolicitarDescartar,
}) => {
  const conteos = contarPorSemaforo(capturas);
  const filtradas = filtrarCapturasBandeja(capturas, filtroSemaforo, busqueda);

  const filtros: Array<{ id: SemaforoFiltro; label: string; count: number }> = [
    { id: 'TODOS', label: 'Todos', count: conteos.TODOS },
    { id: 'LISTO_PARA_CONFIRMAR', label: 'Listos', count: conteos.LISTO_PARA_CONFIRMAR },
    { id: 'PENDIENTE_HOMOLOGACION', label: 'Por homologar', count: conteos.PENDIENTE_HOMOLOGACION },
    { id: 'REQUIERE_CORRECCION', label: 'Por corregir', count: conteos.REQUIERE_CORRECCION },
    { id: 'CONFIRMADO', label: 'Confirmados', count: conteos.CONFIRMADO },
  ];

  const listosSeleccionados = seleccionadosIds.filter((id) => {
    const c = capturas.find((x) => x.id === id);
    return c?.estado_operativo?.puede_confirmar;
  });

  const confirmandoEnCurso = confirmandoIds.length > 0;

  return (
    <Card className="border-slate-200/90 shadow-xs">
      <CardHeader className="p-4 pb-3 border-b border-slate-100 space-y-3">
        {/* Filtros de semáforo y búsqueda */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {filtros.map((f) => {
              const activo = filtroSemaforo === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onCambiarFiltroSemaforo(f.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    activo
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <span>{f.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                      activo ? 'bg-white/20 text-white' : 'bg-white text-slate-600'
                    }`}
                  >
                    {f.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-72">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <Input
              value={busqueda}
              onChange={(e) => onCambiarBusqueda(e.target.value)}
              placeholder="Buscar serie, RUC o proveedor..."
              className="pl-8 h-8 text-xs"
            />
          </div>
        </div>

        {/* Barra de acción masiva */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-200/80 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={conteos.LISTO_PARA_CONFIRMAR === 0 || soloConsulta || !esAdmin}
              onClick={onSeleccionarTodosListos}
            >
              Seleccionar todos los listos ({conteos.LISTO_PARA_CONFIRMAR})
            </Button>
            {seleccionadosIds.length > 0 && (
              <button
                type="button"
                onClick={onLimpiarSeleccion}
                className="text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Quitar selección ({seleccionadosIds.length})
              </button>
            )}
          </div>

          {!soloConsulta && esAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={almacenId}
                onChange={(e) => onCambiarAlmacenId(e.target.value ? Number(e.target.value) : '')}
                className="h-7 text-xs w-44"
                aria-label="Almacén destino"
              >
                <option value="">Almacén por defecto</option>
                {almacenes.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.codigo} - {a.nombre}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="success"
                size="sm"
                className="h-7 text-xs"
                disabled={listosSeleccionados.length === 0 || confirmandoEnCurso}
                onClick={() => onConfirmarSeleccionados(listosSeleccionados)}
              >
                {confirmandoEnCurso ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                )}
                Aprobar y Confirmar en Kardex ({listosSeleccionados.length})
              </Button>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {filtradas.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No hay comprobantes en esta vista. Sube archivos arriba o cambia el filtro del semáforo.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-2.5 pl-3 pr-2 w-8">Sel.</th>
                  <th className="py-2.5 px-2">Tipo</th>
                  <th className="py-2.5 px-2">Comprobante</th>
                  <th className="py-2.5 px-2">Contraparte</th>
                  <th className="py-2.5 px-2">Fecha</th>
                  <th className="py-2.5 px-2 text-right">Total</th>
                  <th className="py-2.5 px-2">Estado</th>
                  <th className="py-2.5 pr-3 pl-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtradas.map((c) => {
                  const op = c.estado_operativo;
                  const sem: SemaforoCaptura = op?.semaforo ?? 'REQUIERE_CORRECCION';
                  const meta = META_SEMAFORO[sem];
                  const puedeConfirmar = Boolean(op?.puede_confirmar);
                  const seleccionado = seleccionadosIds.includes(c.id);
                  const esActivo = seleccionadaId === c.id;
                  const confirmandoFila = confirmandoIds.includes(c.id);
                  const puedeDescartar = c.documento_id === null || c.documento_estado === 'BORRADOR';

                  return (
                    <tr
                      key={c.id}
                      onClick={() => onAbrirCaptura(c.id)}
                      className={`cursor-pointer transition-colors ${
                        esActivo ? 'bg-indigo-50/70' : 'hover:bg-slate-50/90'
                      }`}
                    >
                      <td className="py-2.5 pl-3 pr-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={seleccionado}
                          disabled={!puedeConfirmar || soloConsulta || !esAdmin}
                          onChange={() => onToggleSeleccion(c.id)}
                          aria-label={`Seleccionar captura ${c.id}`}
                          className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-40"
                        />
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">{badgeTipo(c.tipo)}</td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900">
                          {op?.resumen?.serie_numero || c.documento_serie_numero || `#${c.id}`}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {op?.resumen?.clase || 'SIN CLASIFICAR'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 max-w-[220px]">
                        <div className="truncate font-medium text-slate-800">
                          {op?.resumen?.contraparte_nombre || 'Sin contraparte'}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {op?.resumen?.contraparte_documento || '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap text-slate-600">
                        {op?.resumen?.fecha_emision || '—'}
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap text-right font-mono font-semibold text-slate-800">
                        {op?.resumen?.total
                          ? `${op.resumen.moneda || ''} ${formatearDecimal(op.resumen.total)}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={meta.variante}>{meta.etiqueta}</Badge>
                          {sem === 'PENDIENTE_HOMOLOGACION' && (op?.pendientes_homologacion ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-700">
                              <AlertTriangle className="h-3 w-3" /> {op?.pendientes_homologacion}
                            </span>
                          )}
                          {sem === 'REQUIERE_CORRECCION' && op?.motivos?.[0] && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] text-rose-700 max-w-[170px] truncate"
                              title={op.motivos.join(' | ')}
                            >
                              <AlertCircle className="h-3 w-3 shrink-0" /> {op.motivos[0]}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 pl-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={() => onAbrirCaptura(c.id)}
                          >
                            <Eye className="h-3.5 w-3.5 mr-1" /> Revisar
                          </Button>
                          {!soloConsulta && esAdmin && puedeConfirmar && (
                            <Button
                              type="button"
                              variant="success"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={confirmandoFila}
                              onClick={() => onConfirmarSeleccionados([c.id])}
                              title="Aprobar y Confirmar directamente en Kardex"
                            >
                              {confirmandoFila ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                              )}
                              Confirmar
                            </Button>
                          )}
                          {!soloConsulta && puedeDescartar && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              onClick={() => onSolicitarDescartar(c)}
                              title="Descartar captura"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
