import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileCode,
  FileText,
  Image as ImageIcon,
  Loader2,
  Rows3,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Paginacion } from '../../components/ui/paginacion';
import { Select } from '../../components/ui/select';
import type { DocumentoCaptura, SemaforoCaptura } from '../../api/captura';
import type { Almacen } from '../../api/inventario';
import { formatearDecimal } from '../../utils/decimal';
import {
  contarPorSemaforo,
  esCapturaDescartable,
  idsConfirmablesEnSeleccion,
  idsListosParaLote,
  nombreArchivoCaptura,
  type OrdenCapturaBandeja,
  type SemaforoFiltro,
  type TipoFiltroCaptura,
} from '../../utils/capturaArchivos';

interface TablaBandejaCapturasProps {
  capturas: DocumentoCaptura[];
  filtradas: DocumentoCaptura[];
  seleccionadaId: number | null;
  seleccionadosIds: number[];
  filtroSemaforo: SemaforoFiltro;
  filtroTipo: TipoFiltroCaptura;
  orden: OrdenCapturaBandeja;
  busqueda: string;
  filtroUltimoLoteCount: number;
  almacenes: Almacen[];
  almacenId: number | '';
  soloConsulta: boolean;
  esAdmin: boolean;
  confirmandoIds: number[];
  descartandoLote: boolean;
  onCambiarFiltroSemaforo: (f: SemaforoFiltro) => void;
  onCambiarFiltroTipo: (t: TipoFiltroCaptura) => void;
  onCambiarOrden: (o: OrdenCapturaBandeja) => void;
  onCambiarBusqueda: (q: string) => void;
  onLimpiarFiltroUltimoLote: () => void;
  onCambiarAlmacenId: (id: number | '') => void;
  onToggleSeleccion: (id: number) => void;
  onSeleccionarIds: (ids: number[]) => void;
  onLimpiarSeleccion: () => void;
  onAbrirCaptura: (id: number) => void;
  onConfirmarSeleccionados: (ids: number[]) => Promise<void>;
  onDescartarSeleccionados: (ids: number[]) => Promise<void>;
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
  filtradas,
  seleccionadaId,
  seleccionadosIds,
  filtroSemaforo,
  filtroTipo,
  orden,
  busqueda,
  filtroUltimoLoteCount,
  almacenes,
  almacenId,
  soloConsulta,
  esAdmin,
  confirmandoIds,
  descartandoLote,
  onCambiarFiltroSemaforo,
  onCambiarFiltroTipo,
  onCambiarOrden,
  onCambiarBusqueda,
  onLimpiarFiltroUltimoLote,
  onCambiarAlmacenId,
  onToggleSeleccion,
  onSeleccionarIds,
  onLimpiarSeleccion,
  onAbrirCaptura,
  onConfirmarSeleccionados,
  onDescartarSeleccionados,
  onSolicitarDescartar,
}) => {
  const [paginaState, setPaginaState] = useState<{ clave: string; page: number }>({
    clave: '',
    page: 1,
  });
  const [pageSize, setPageSize] = useState<number>(25);
  const [compacta, setCompacta] = useState(true);
  const ultimoIndiceSeleccionRef = useRef<{ clave: string; idx: number } | null>(null);
  const masterCheckboxRef = useRef<HTMLInputElement | null>(null);

  const conteos = useMemo(() => contarPorSemaforo(capturas), [capturas]);

  const claveFiltro = `${filtroSemaforo}|${filtroTipo}|${orden}|${busqueda}|${filtroUltimoLoteCount}|${pageSize}`;
  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / pageSize));
  const paginaActual = paginaState.clave === claveFiltro ? paginaState.page : 1;
  const paginaSegura = Math.min(paginaActual, totalPaginas);
  const cambiarPagina = (nuevaPagina: number) => {
    setPaginaState({ clave: claveFiltro, page: nuevaPagina });
    ultimoIndiceSeleccionRef.current = null;
  };

  const paginadas = useMemo(() => {
    const inicio = (paginaSegura - 1) * pageSize;
    return filtradas.slice(inicio, inicio + pageSize);
  }, [filtradas, paginaSegura, pageSize]);

  const esFilaSeleccionable = (c: DocumentoCaptura): boolean => {
    if (soloConsulta) return false;
    const puedeConfirmar =
      Boolean(c.estado_operativo?.puede_confirmar || c.estado_operativo?.puede_confirmar_en_lote) && esAdmin;
    return puedeConfirmar || esCapturaDescartable(c);
  };

  const elegiblesPagina = useMemo(
    () => paginadas.filter((c) => esFilaSeleccionable(c)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paginadas, soloConsulta, esAdmin]
  );

  const elegiblesFiltro = useMemo(
    () => filtradas.filter((c) => esFilaSeleccionable(c)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtradas, soloConsulta, esAdmin]
  );

  const seleccionadosSet = useMemo(() => new Set(seleccionadosIds), [seleccionadosIds]);

  const marcadosEnPagina = elegiblesPagina.filter((c) => seleccionadosSet.has(c.id)).length;
  const todosPaginaMarcados = elegiblesPagina.length > 0 && marcadosEnPagina === elegiblesPagina.length;
  const algunosPaginaMarcados = marcadosEnPagina > 0 && marcadosEnPagina < elegiblesPagina.length;

  useEffect(() => {
    if (masterCheckboxRef.current) {
      masterCheckboxRef.current.indeterminate = algunosPaginaMarcados;
    }
  }, [algunosPaginaMarcados]);

  const listosSeleccionados = useMemo(
    () => idsConfirmablesEnSeleccion(capturas, seleccionadosIds),
    [seleccionadosIds, capturas]
  );

  const descartablesSeleccionados = useMemo(
    () =>
      seleccionadosIds.filter((id) => {
        const c = capturas.find((x) => x.id === id);
        return c ? esCapturaDescartable(c) : false;
      }),
    [seleccionadosIds, capturas]
  );

  const conErrorCount = conteos.REQUIERE_CORRECCION;
  const confirmandoEnCurso = confirmandoIds.length > 0;
  const bloqueadoMasivo = confirmandoEnCurso || descartandoLote;

  const toggleTodosPagina = () => {
    const idsPagina = elegiblesPagina.map((c) => c.id);
    if (idsPagina.length === 0) return;
    if (todosPaginaMarcados) {
      const setPag = new Set(idsPagina);
      onSeleccionarIds(seleccionadosIds.filter((id) => !setPag.has(id)));
    } else {
      onSeleccionarIds(Array.from(new Set([...seleccionadosIds, ...idsPagina])));
    }
  };

  const handleClickCheckbox = (e: React.MouseEvent<HTMLInputElement>, filaIdx: number, id: number) => {
    e.stopPropagation();
    const prev = ultimoIndiceSeleccionRef.current;
    if (e.shiftKey && prev && prev.clave === claveFiltro) {
      const inicio = Math.min(prev.idx, filaIdx);
      const fin = Math.max(prev.idx, filaIdx);
      const rangoIds = paginadas
        .slice(inicio, fin + 1)
        .filter((item) => esFilaSeleccionable(item))
        .map((item) => item.id);
      onSeleccionarIds(Array.from(new Set([...seleccionadosIds, ...rangoIds])));
    } else {
      onToggleSeleccion(id);
    }
    ultimoIndiceSeleccionRef.current = { clave: claveFiltro, idx: filaIdx };
  };

  const seleccionarPorEstado = (tipoAccion: 'LISTOS' | 'CORREGIR') => {
    const objetivo =
      tipoAccion === 'LISTOS'
        ? idsListosParaLote(filtradas)
        : filtradas
            .filter(
              (c) =>
                (c.estado_operativo?.semaforo ?? 'REQUIERE_CORRECCION') === 'REQUIERE_CORRECCION' &&
                esCapturaDescartable(c)
            )
            .map((c) => c.id);
    onSeleccionarIds(objetivo);
  };

  const filtros: Array<{ id: SemaforoFiltro; label: string; count: number }> = [
    { id: 'TODOS', label: 'Todos', count: conteos.TODOS },
    { id: 'LISTO_PARA_CONFIRMAR', label: 'Listos', count: conteos.LISTO_PARA_CONFIRMAR },
    { id: 'PENDIENTE_HOMOLOGACION', label: 'Por homologar', count: conteos.PENDIENTE_HOMOLOGACION },
    { id: 'REQUIERE_CORRECCION', label: 'Por corregir', count: conteos.REQUIERE_CORRECCION },
    { id: 'CONFIRMADO', label: 'Confirmados', count: conteos.CONFIRMADO },
  ];

  const cellPy = compacta ? 'py-1.5' : 'py-2.5';

  return (
    <Card className="border-slate-200/90 shadow-xs">
      <CardHeader className="p-4 pb-3 border-b border-slate-100 space-y-3">
        {/* Filtros de semáforo, tipo, orden y búsqueda */}
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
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
            {filtroUltimoLoteCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800">
                Último lote ({filtroUltimoLoteCount})
                <button
                  type="button"
                  onClick={onLimpiarFiltroUltimoLote}
                  className="text-indigo-500 hover:text-indigo-900"
                  title="Quitar filtro de último lote"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={filtroTipo}
              onChange={(e) => onCambiarFiltroTipo(e.target.value as TipoFiltroCaptura)}
              className="h-8 text-xs w-32"
              aria-label="Filtrar por tipo de archivo"
            >
              <option value="TODOS">Todos tipos</option>
              <option value="XML">XML</option>
              <option value="PDF">PDF</option>
              <option value="IMAGEN">Imagen</option>
              <option value="ESCANER">Escáner</option>
            </Select>

            <Select
              value={orden}
              onChange={(e) => onCambiarOrden(e.target.value as OrdenCapturaBandeja)}
              className="h-8 text-xs w-44"
              aria-label="Ordenar bandeja"
            >
              <option value="RECIENTES">Más recientes</option>
              <option value="ESTADO">Pendientes / errores primero</option>
              <option value="FECHA_DESC">Fecha emisión (reciente)</option>
              <option value="TOTAL_DESC">Mayor importe</option>
              <option value="PROVEEDOR">Proveedor (A-Z)</option>
            </Select>

            <div className="relative w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={busqueda}
                onChange={(e) => onCambiarBusqueda(e.target.value)}
                placeholder="Buscar serie, RUC, proveedor o archivo..."
                className="pl-8 h-8 text-xs"
              />
            </div>

            <Button
              type="button"
              variant={compacta ? 'secondary' : 'outline'}
              size="sm"
              className="h-8 px-2.5 text-xs"
              onClick={() => setCompacta((v) => !v)}
              title={compacta ? 'Cambiar a vista cómoda' : 'Cambiar a vista compacta'}
            >
              <Rows3 className="h-3.5 w-3.5 mr-1" />
              {compacta ? 'Compacta' : 'Cómoda'}
            </Button>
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
              onClick={() => seleccionarPorEstado('LISTOS')}
            >
              Seleccionar listos ({conteos.LISTO_PARA_CONFIRMAR})
            </Button>
            {!soloConsulta && conErrorCount > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs text-rose-700 border-rose-200 hover:bg-rose-50"
                onClick={() => seleccionarPorEstado('CORREGIR')}
              >
                Por corregir ({conErrorCount})
              </Button>
            )}
            {seleccionadosIds.length > 0 && (
              <button
                type="button"
                onClick={onLimpiarSeleccion}
                className="text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Quitar selección ({seleccionadosIds.length})
              </button>
            )}
            <span className="text-[11px] text-slate-400 hidden md:inline">
              Tip: usa Shift + Clic para seleccionar un rango
            </span>
          </div>

          {!soloConsulta && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="h-7 text-xs"
                disabled={descartablesSeleccionados.length === 0 || bloqueadoMasivo}
                onClick={() => void onDescartarSeleccionados(descartablesSeleccionados)}
                title="Descartar permanentemente las capturas seleccionadas (omite comprobantes ya confirmados)"
              >
                {descartandoLote ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                )}
                Descartar ({descartablesSeleccionados.length})
              </Button>

              {esAdmin && (
                <>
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
                    disabled={listosSeleccionados.length === 0 || bloqueadoMasivo}
                    onClick={() => void onConfirmarSeleccionados(listosSeleccionados)}
                  >
                    {confirmandoEnCurso ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Aprobar y Confirmar ({listosSeleccionados.length})
                  </Button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Banner tipo Gmail para seleccionar todas las páginas del filtro */}
        {!soloConsulta &&
          todosPaginaMarcados &&
          elegiblesFiltro.length > elegiblesPagina.length &&
          elegiblesFiltro.some((c) => !seleccionadosSet.has(c.id)) && (
            <div className="rounded-md border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs text-indigo-900 flex flex-wrap items-center justify-center gap-2">
              <span>
                Están seleccionadas las {elegiblesPagina.length} capturas elegibles de esta página.
              </span>
              <button
                type="button"
                onClick={() => onSeleccionarIds(elegiblesFiltro.map((c) => c.id))}
                className="font-semibold text-indigo-700 hover:underline"
              >
                Seleccionar todas las {elegiblesFiltro.length} capturas elegibles de este filtro
              </button>
            </div>
          )}
      </CardHeader>

      <CardContent className="p-0">
        {filtradas.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No hay comprobantes en esta vista. Sube archivos arriba o cambia los filtros.
          </div>
        ) : (
          <>
            <div className="overflow-auto max-h-[58vh]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 shadow-2xs">
                  <tr className="border-b border-slate-200 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th className="py-2.5 pl-3 pr-2 w-8">
                      <input
                        ref={masterCheckboxRef}
                        type="checkbox"
                        checked={todosPaginaMarcados}
                        disabled={elegiblesPagina.length === 0 || soloConsulta}
                        onChange={toggleTodosPagina}
                        aria-label="Seleccionar todas las capturas de esta página"
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-40"
                      />
                    </th>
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
                  {paginadas.map((c, idx) => {
                    const op = c.estado_operativo;
                    const sem: SemaforoCaptura = op?.semaforo ?? 'REQUIERE_CORRECCION';
                    const meta = META_SEMAFORO[sem];
                    const puedeConfirmar = Boolean(op?.puede_confirmar);
                    const puedeDescartar = esCapturaDescartable(c);
                    const seleccionable = esFilaSeleccionable(c);
                    const seleccionado = seleccionadosSet.has(c.id);
                    const esActivo = seleccionadaId === c.id;
                    const confirmandoFila = confirmandoIds.includes(c.id);
                    const nombreArchivo = nombreArchivoCaptura(c.ruta_archivo);

                    return (
                      <tr
                        key={c.id}
                        tabIndex={0}
                        onClick={() => onAbrirCaptura(c.id)}
                        onKeyDown={(e) => {
                          if ((e.target as HTMLElement).closest('button,input,a,select,textarea')) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onAbrirCaptura(c.id);
                          }
                        }}
                        className={`cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${
                          esActivo
                            ? 'bg-indigo-50/80'
                            : seleccionado
                            ? 'bg-amber-50/40 hover:bg-amber-50/70'
                            : 'hover:bg-slate-50/90'
                        }`}
                      >
                        <td className={`${cellPy} pl-3 pr-2`} onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={seleccionado}
                            disabled={!seleccionable}
                            onClick={(e) => handleClickCheckbox(e, idx, c.id)}
                            onChange={() => {}}
                            aria-label={`Seleccionar captura ${c.id}`}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-40"
                          />
                        </td>
                        <td className={`${cellPy} px-2 whitespace-nowrap`}>{badgeTipo(c.tipo)}</td>
                        <td className={`${cellPy} px-2 whitespace-nowrap`}>
                          <div className="font-mono font-semibold text-slate-900">
                            {op?.resumen?.serie_numero || c.documento_serie_numero || `#${c.id}`}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate max-w-[160px]" title={nombreArchivo}>
                            {op?.resumen?.clase || 'SIN CLASIFICAR'}
                            {nombreArchivo ? ` · ${nombreArchivo}` : ''}
                          </div>
                        </td>
                        <td className={`${cellPy} px-2 max-w-[220px]`}>
                          <div className="truncate font-medium text-slate-800">
                            {op?.resumen?.contraparte_nombre || 'Sin contraparte'}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {op?.resumen?.contraparte_documento || '—'}
                          </div>
                        </td>
                        <td className={`${cellPy} px-2 whitespace-nowrap text-slate-600`}>
                          {op?.resumen?.fecha_emision || '—'}
                        </td>
                        <td className={`${cellPy} px-2 whitespace-nowrap text-right font-mono font-semibold text-slate-800`}>
                          {op?.resumen?.total
                            ? `${op.resumen.moneda || ''} ${formatearDecimal(op.resumen.total)}`
                            : '—'}
                        </td>
                        <td className={`${cellPy} px-2`}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={meta.variante}>{meta.etiqueta}</Badge>
                            {op?.espera_origen_en_bandeja && (
                              <span
                                className="inline-flex items-center gap-0.5 rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[10px] font-medium text-sky-800"
                                title={op.aviso_origen_bandeja || 'Seleccione junto con su comprobante de origen para confirmar en lote.'}
                              >
                                Origen en bandeja
                              </span>
                            )}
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
                        <td
                          className={`${cellPy} pr-3 pl-2 text-right whitespace-nowrap`}
                          onClick={(e) => e.stopPropagation()}
                        >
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
                                disabled={confirmandoFila || bloqueadoMasivo}
                                onClick={() => void onConfirmarSeleccionados([c.id])}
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
                                disabled={bloqueadoMasivo}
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

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-t border-slate-100 bg-slate-50/50">
              <div className="flex items-center gap-2 px-4 pt-2 sm:pt-0 text-xs text-slate-600">
                <span>Filas por página:</span>
                <Select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="h-7 text-xs w-20"
                  aria-label="Filas por página"
                >
                  <option value={15}>15</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </Select>
              </div>
              <div className="flex-1 [&>[data-testid='paginacion']]:border-t-0 [&>[data-testid='paginacion']]:bg-transparent">
                <Paginacion
                  page={paginaSegura}
                  pageSize={pageSize}
                  count={filtradas.length}
                  enPagina={paginadas.length}
                  onCambiarPagina={cambiarPagina}
                  etiqueta="comprobantes"
                />
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
};
