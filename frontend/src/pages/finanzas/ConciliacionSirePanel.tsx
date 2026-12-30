import { useCallback, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileDown,
  FileSpreadsheet,
  Search,
  Upload,
} from 'lucide-react';
import {
  conciliarConSire,
  descargarConciliacionSireExcel,
  type ResultadoConciliacionSire,
} from '../../api/finanzas';
import type { Periodo } from '../../api/periodos';
import { useAuth } from '../../context/useAuth';
import { useToast } from '../../context/useToast';
import { Card, CardContent } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { Input } from '../../components/ui/input';
import { Badge } from '../../components/ui/badge';
import { AlertaFormulario } from '../../components/ui/alerta-formulario';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { formatearDecimal } from '../../utils/decimal';
import { mensajesDeErrorApi } from '../../utils/errores';
import {
  ErrorExportacion,
  TIPO_XLSX,
  descargarBlob,
  esXlsx,
  mensajeErrorExportacion,
  nombreSeguro,
} from '../../utils/descargaArchivo';
import {
  ETIQUETAS_ESTADO_SIRE,
  contarEstadosSire,
  filtrarFilasSire,
  validarArchivoSire,
  type FiltroEstadoSire,
} from '../../utils/sireConciliacion';

interface ConciliacionSirePanelProps {
  periodos: Periodo[];
  periodoInicial: number | '';
}

export function ConciliacionSirePanel({ periodos, periodoInicial }: ConciliacionSirePanelProps) {
  const { empresaActiva } = useAuth();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [clase, setClase] = useState<'COMPRA' | 'VENTA'>('COMPRA');
  const [periodoId, setPeriodoId] = useState<number | ''>(periodoInicial);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [resultado, setResultado] = useState<ResultadoConciliacionSire | null>(null);
  const [filtro, setFiltro] = useState<FiltroEstadoSire>('TODOS');
  const [busqueda, setBusqueda] = useState('');
  const [procesando, setProcesando] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [error, setErrorState] = useState<string[] | null>(null);

  const periodoEfectivo = periodoId || periodoInicial || periodos[0]?.id || '';

  const setError = useCallback(
    (msgs: string[] | null) => {
      setErrorState(msgs);
      if (msgs && msgs.length > 0) toast.error(msgs);
    },
    [toast]
  );

  const handleArchivo = (file: File | null) => {
    if (!file) {
      setArchivo(null);
      return;
    }
    const errValid = validarArchivoSire(file);
    if (errValid) {
      setArchivo(null);
      setError([errValid]);
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    setError(null);
    setArchivo(file);
    setResultado(null);
  };

  const ejecutarConciliacion = async () => {
    if (!periodoEfectivo) return setError(['Seleccione un período contable.']);
    if (!archivo) return setError(['Seleccione el archivo exportado del SIRE (.txt, .csv o .xlsx).']);
    setError(null);
    setProcesando(true);
    try {
      const res = await conciliarConSire(clase, periodoEfectivo, archivo);
      setResultado(res);
      setFiltro(res.resumen.coincide === res.resumen.total_sire && res.resumen.solo_en_factkard === 0 ? 'TODOS' : 'PENDIENTES');
      toast.success(
        `Conciliación ${res.registro_sire} completada: ${res.resumen.coincide} de ${res.resumen.total_sire} comprobantes coinciden.`
      );
    } catch (e) {
      setResultado(null);
      setError(mensajesDeErrorApi(e, 'No se pudo conciliar el archivo SIRE.'));
    } finally {
      setProcesando(false);
    }
  };

  const exportarExcel = async () => {
    if (!periodoEfectivo || !archivo) return;
    setError(null);
    setExportando(true);
    try {
      const blob = await descargarConciliacionSireExcel(clase, periodoEfectivo, archivo);
      if (!(blob instanceof Blob) || !(await esXlsx(blob))) {
        throw new ErrorExportacion('La respuesta del servidor no es un archivo Excel válido.');
      }
      const p = periodos.find((x) => x.id === periodoEfectivo);
      const registro = clase === 'COMPRA' ? 'RCE' : 'RVIE';
      const nombre = `${nombreSeguro(
        ['Conciliacion_SIRE', registro, p ? `${p.anio}-${String(p.mes).padStart(2, '0')}` : '', empresaActiva?.ruc ?? '']
          .filter(Boolean)
          .join('_')
      )}.xlsx`;
      descargarBlob(blob.type === TIPO_XLSX ? blob : new Blob([blob], { type: TIPO_XLSX }), nombre);
    } catch (e) {
      setError([await mensajeErrorExportacion(e, 'No se pudo exportar la conciliación SIRE.')]);
    } finally {
      setExportando(false);
    }
  };

  const conteos = useMemo(() => contarEstadosSire(resultado?.filas ?? []), [resultado]);
  const filasFiltradas = useMemo(
    () => filtrarFilasSire(resultado?.filas ?? [], filtro, busqueda),
    [resultado, filtro, busqueda]
  );

  const tarjetas: Array<{ id: FiltroEstadoSire; label: string; valor: number; tono: string }> = resultado
    ? [
        {
          id: 'COINCIDE',
          label: 'Coinciden',
          valor: conteos.COINCIDE,
          tono: 'border-emerald-200 bg-emerald-50/70 text-emerald-900',
        },
        {
          id: 'FALTANTE_EN_FACTKARD',
          label: 'Faltan en Fact-Kard',
          valor: conteos.FALTANTE_EN_FACTKARD,
          tono: 'border-rose-200 bg-rose-50/70 text-rose-900',
        },
        {
          id: 'BORRADOR_SIN_CONFIRMAR',
          label: 'Borradores',
          valor: conteos.BORRADOR_SIN_CONFIRMAR,
          tono: 'border-amber-200 bg-amber-50/70 text-amber-900',
        },
        {
          id: 'CON_DIFERENCIA',
          label: 'Con diferencias',
          valor: conteos.CON_DIFERENCIA,
          tono: 'border-sky-200 bg-sky-50/70 text-sky-900',
        },
        {
          id: 'SOLO_EN_FACTKARD',
          label: 'Solo en Fact-Kard',
          valor: conteos.SOLO_EN_FACTKARD,
          tono: 'border-slate-200 bg-slate-50 text-slate-900',
        },
      ]
    : [];

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4 pt-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-3">
              <Label required htmlFor="sire-clase">Registro SIRE</Label>
              <Select
                id="sire-clase"
                value={clase}
                onChange={(e) => {
                  setClase(e.target.value as 'COMPRA' | 'VENTA');
                  setResultado(null);
                }}
              >
                <option value="COMPRA">RCE — Compras</option>
                <option value="VENTA">RVIE — Ventas</option>
              </Select>
            </div>
            <div className="space-y-1 lg:col-span-2">
              <Label required htmlFor="sire-periodo">Período</Label>
              <Select
                id="sire-periodo"
                value={periodoEfectivo}
                onChange={(e) => {
                  setPeriodoId(e.target.value ? Number(e.target.value) : '');
                  setResultado(null);
                }}
              >
                <option value="">Seleccione…</option>
                {periodos.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.anio}-{String(p.mes).padStart(2, '0')} ({p.estado})
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1 lg:col-span-4">
              <Label required htmlFor="sire-archivo">Propuesta / Exportación SIRE (.txt, .csv, .xlsx)</Label>
              <div className="flex items-center gap-2">
                <input
                  ref={inputRef}
                  id="sire-archivo"
                  type="file"
                  accept=".txt,.csv,.xlsx"
                  className="block w-full text-xs text-slate-600 file:mr-2.5 file:rounded-md file:border file:border-slate-300 file:bg-slate-50 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-100"
                  onChange={(e) => handleArchivo(e.target.files?.[0] ?? null)}
                />
              </div>
              {archivo && (
                <p className="text-[11px] text-slate-500 flex items-center gap-1">
                  <FileSpreadsheet className="h-3.5 w-3.5 text-slate-400" />
                  {archivo.name}
                </p>
              )}
            </div>
            <div className="flex items-end gap-2 lg:col-span-3">
              <Button
                variant="primary"
                className="flex-1"
                onClick={ejecutarConciliacion}
                isLoading={procesando}
                disabled={!archivo || !periodoEfectivo}
              >
                <Upload className="h-4 w-4" /> Conciliar
              </Button>
              {resultado && (
                <Button
                  variant="secondary"
                  onClick={exportarExcel}
                  isLoading={exportando}
                  title="Exportar conciliación y diferencias a Excel"
                >
                  <FileDown className="h-4 w-4" /> Excel
                </Button>
              )}
            </div>
          </div>
          <p className="text-xs text-slate-500">
            Cruce de solo lectura contra los comprobantes registrados en Fact-Kard (no crea ni modifica registros). Admite TXT delimitado por <code>|</code> descargado del SIRE, CSV o Excel.
          </p>
        </CardContent>
      </Card>

      {error && <AlertaFormulario titulo="No se pudo conciliar con SIRE" mensajes={error} />}

      {resultado && (
        <>
          {/* Resumen de completitud y tarjetas interactivas */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="col-span-2 sm:col-span-3 lg:col-span-1 rounded-lg border border-slate-200 bg-white p-3">
              <div className="text-[11px] font-medium text-slate-500">Completitud {resultado.registro_sire}</div>
              <div className="mt-1 flex items-baseline gap-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                {formatearDecimal(resultado.resumen.porcentaje_completitud, { min: 0, max: 2 })}%
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {resultado.resumen.coincide} / {resultado.resumen.total_sire} en SIRE
              </div>
            </div>
            {tarjetas.map((t) => {
              const activo = filtro === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFiltro(activo ? 'TODOS' : t.id)}
                  className={`rounded-lg border p-3 text-left transition-all ${t.tono} ${
                    activo ? 'ring-2 ring-slate-900/20 shadow-xs' : 'hover:shadow-xs'
                  }`}
                >
                  <div className="text-[11px] font-medium opacity-80">{t.label}</div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums">{t.valor}</div>
                </button>
              );
            })}
          </div>

          {resultado.advertencias.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                Observaciones de lectura del archivo ({resultado.advertencias.length})
              </div>
              <ul className="list-disc pl-5 space-y-0.5 max-h-28 overflow-auto">
                {resultado.advertencias.map((adv, idx) => (
                  <li key={idx}>{adv}</li>
                ))}
              </ul>
            </div>
          )}

          <Card>
            <CardContent className="space-y-3 pt-4">
              {/* Totales por moneda + filtros */}
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap gap-2 text-xs">
                  {Object.entries(resultado.resumen.totales_por_moneda).map(([moneda, vals]) => (
                    <div
                      key={moneda}
                      className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono tabular-nums"
                    >
                      <span className="font-sans font-semibold">{moneda}</span> · SIRE{' '}
                      {formatearDecimal(vals.sire)} · Fact-Kard {formatearDecimal(vals.factkard)} · Dif.{' '}
                      <strong>{formatearDecimal(vals.diferencia)}</strong>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        ['PENDIENTES', `Pendientes (${conteos.PENDIENTES})`],
                        ['TODOS', `Todos (${conteos.TODOS})`],
                      ] as const
                    ).map(([id, label]) => (
                      <Button
                        key={id}
                        type="button"
                        size="sm"
                        variant={filtro === id ? 'primary' : 'outline'}
                        className="h-8 text-xs"
                        onClick={() => setFiltro(id)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <div className="relative w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <Input
                      value={busqueda}
                      onChange={(e) => setBusqueda(e.target.value)}
                      placeholder="Buscar serie, RUC o razón…"
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <Table data-testid="tabla-conciliacion-sire">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Estado</TableHead>
                      <TableHead>Tipo</TableHead>
                      <TableHead>Comprobante</TableHead>
                      <TableHead>Fecha</TableHead>
                      <TableHead>{resultado.clase === 'COMPRA' ? 'Proveedor' : 'Cliente'}</TableHead>
                      <TableHead>Mon.</TableHead>
                      <TableHead numeric>Total SIRE</TableHead>
                      <TableHead numeric>Fact-Kard</TableHead>
                      <TableHead numeric>Diferencia</TableHead>
                      <TableHead>Observación</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filasFiltradas.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={10} className="py-8 text-center text-xs text-slate-500">
                          {filtro === 'PENDIENTES' && conteos.PENDIENTES === 0 ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                              <CheckCircle2 className="h-4 w-4" />
                              Todo el período coincide al 100% con el archivo SIRE.
                            </span>
                          ) : (
                            'No hay comprobantes para el filtro seleccionado.'
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                    {filasFiltradas.map((f, idx) => {
                      const meta = ETIQUETAS_ESTADO_SIRE[f.estado_conciliacion];
                      return (
                        <TableRow key={`${f.estado_conciliacion}-${f.tipo_comprobante}-${f.comprobante}-${f.tercero_documento}-${idx}`}>
                          <TableCell className="whitespace-nowrap">
                            <Badge size="sm" variant={meta.variante}>
                              {meta.etiqueta}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono">{f.tipo_comprobante}</TableCell>
                          <TableCell className="font-mono whitespace-nowrap">{f.comprobante}</TableCell>
                          <TableCell className="font-mono whitespace-nowrap">{f.fecha_emision || '—'}</TableCell>
                          <TableCell className="min-w-[180px]">
                            <span className="block text-xs text-slate-900">{f.tercero_nombre || '—'}</span>
                            <span className="font-mono text-[11px] text-slate-500">{f.tercero_documento || '—'}</span>
                          </TableCell>
                          <TableCell>{f.moneda}</TableCell>
                          <TableCell numeric>
                            {f.total_sire !== null ? formatearDecimal(f.total_sire) : '—'}
                          </TableCell>
                          <TableCell numeric>
                            {f.total_factkard !== null ? formatearDecimal(f.total_factkard) : '—'}
                          </TableCell>
                          <TableCell numeric className="font-semibold">
                            {f.diferencia !== null ? formatearDecimal(f.diferencia) : '—'}
                          </TableCell>
                          <TableCell className="min-w-[200px] text-xs text-slate-600">
                            {f.observacion || '—'}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
