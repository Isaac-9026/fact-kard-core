import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { obtenerEstablecimientos, type Establecimiento } from '../../api/empresas';
import { getProductos, type Producto } from '../../api/inventario';
import { obtenerPeriodos, type Periodo } from '../../api/periodos';
import {
  compararPiloto,
  descargarFormato131,
  obtenerFormato131,
  obtenerPiloto,
  type Formato131Response,
  type PilotoReal,
  type PilotoResultado,
} from '../../api/formato131';
import { useAuth } from '../../context/useAuth';
import { useToast } from '../../context/useToast';
import {
  FileCheck2,
  FileDown,
  Search,
  Scale,
  Gauge,
  RotateCcw,
  AlertCircle,
  CheckCircle2,
  Inbox,
  Loader2,
  ShieldCheck,
  TrendingDown,
  Info,
  Clock,
  Zap,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
} from 'lucide-react';
import { PageHeader } from '../../components/ui/page-header';
import { BotonCopiar } from '../../components/ui/boton-copiar';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '../../components/ui/card';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { SelectorProducto } from '../../components/dashboard/SelectorProducto';
import { guardarPeriodo, leerPeriodoGuardado, periodoInicialReporte } from '../../utils/kardexVista';
import { Label } from '../../components/ui/label';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs';
import { filaSaldoFinal, filaSaldoInicial } from '../../utils/formato131Saldos';
import { formatearDecimal, redondear, sumar } from '../../utils/decimal';
import { mensajeErrorExportacion, nombreArchivoFormato131 } from '../../utils/descargaArchivo';

const apiError = (error: unknown) => {
  const data = (error as { response?: { data?: Record<string, string | string[]> | string } }).response?.data;
  if (!data || typeof data === 'string') return 'No se pudo completar la operación. Intente nuevamente.';
  return Object.values(data).flat().join(' ');
};

const n = (value?: string | null) => (value !== null && value !== undefined && value !== '' ? value : '—');

const isZeroDiff = (val?: string | null) => {
  if (!val) return false;
  const s = val.trim();
  return s === '0' || /^0(\.0+)?$/.test(s);
};

export const Formato131Page: React.FC = () => {
  const { empresaActiva } = useAuth();
  const [tab, setTab] = useState<'formato' | 'piloto'>('formato');
  const [periodos, setPeriodos] = useState<Periodo[]>([]);
  const [establecimientos, setEstablecimientos] = useState<Establecimiento[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);
  const [periodo, setPeriodo] = useState('');
  const [establecimiento, setEstablecimiento] = useState('');
  const [producto, setProducto] = useState('');
  const [reporte, setReporte] = useState<Formato131Response | null>(null);
  const [colapsados, setColapsados] = useState<Record<string, boolean>>({});
  const [real, setReal] = useState<PilotoReal | null>(null);
  const [resultado, setResultado] = useState<PilotoResultado | null>(null);
  const [form, setForm] = useState({
    cantidad_esperada: '',
    cpp_esperado: '',
    valor_esperado: '',
    tiempo_manual_segundos: '',
    tiempo_factkard_segundos: '',
  });
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const [error, setErrorState] = useState('');
  // Bloque 13: el aviso dice si falló la consulta o la exportación.
  const [errorTitulo, setErrorTituloState] = useState('Error al consultar');
  const errorTituloRef = useRef('Error al consultar');
  const setErrorTitulo = useCallback((titulo: string) => {
    errorTituloRef.current = titulo;
    setErrorTituloState(titulo);
  }, []);
  const setError = useCallback(
    (msg: string) => {
      setErrorState(msg);
      if (msg) toast.error(msg, { titulo: errorTituloRef.current });
    },
    [toast]
  );

  useEffect(() => {
    let active = true;
    Promise.all([obtenerPeriodos(), obtenerEstablecimientos(), getProductos()])
      .then(([p, e, pr]) => {
        if (!active) return;
        setPeriodos(p);
        setEstablecimientos(e);
        setProductos(pr);
        setPeriodo(periodoInicialReporte(p, leerPeriodoGuardado(empresaActiva?.id)));
        setProducto('');
        setReporte(null);
        setColapsados({});
        setProducto(pr[0] ? String(pr[0].id) : '');
      })
      .catch((e) => active && setError(apiError(e)));
    return () => {
      active = false;
    };
  }, [empresaActiva?.id, setError]);

  const consultar = async () => {
    setErrorTitulo('Error al consultar');
    if (!periodo) return setError('Selecciona un período contable para generar el reporte.');
    setBusy(true);
    setError('');
    try {
      const data = await obtenerFormato131({
        periodo_id: periodo,
        establecimiento_id: establecimiento || undefined,
        producto_id: producto || undefined,
      });
      setReporte(data);
      setColapsados({});
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const descargarExcel = async () => {
    setErrorTitulo('Error al exportar');
    if (!periodo) return setError('Selecciona un período contable.');
    setExporting(true);
    setError('');
    const p = periodos.find((x) => String(x.id) === String(periodo));
    const nombre = nombreArchivoFormato131({
      periodo: p ? `${p.anio}-${String(p.mes).padStart(2, '0')}` : `periodo_${periodo}`,
      ruc: empresaActiva?.ruc,
    });
    try {
      await descargarFormato131({
        periodo_id: periodo,
        establecimiento_id: establecimiento || undefined,
        producto_id: producto || undefined,
      }, nombre);
    } catch (e) {
      // Antes: el cuerpo del error es un Blob y apiError() devolvía '' → no se mostraba nada.
      setError(await mensajeErrorExportacion(e));
    } finally {
      setExporting(false);
    }
  };

  const consultarReal = async () => {
    if (!periodo || !producto) return setError('Seleccione un período y un producto.');
    setBusy(true);
    setError('');
    setResultado(null);
    try {
      setReal(await obtenerPiloto(periodo, producto));
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const comparar = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await compararPiloto({
        periodo_id: periodo,
        producto_id: producto,
        ...form,
      });
      setReal(data);
      setResultado(data);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const periodoSeleccionadoObj = useMemo(
    () => periodos.find((p) => String(p.id) === String(periodo)) ?? null,
    [periodos, periodo]
  );

  const totalValorizadoPeriodo = useMemo(() => {
    if (!reporte || reporte.reportes.length === 0) return null;
    const total = sumar(
      ...reporte.reportes.map((r) => {
        const fin = filaSaldoFinal(r);
        return fin.costoTotal !== '—' ? fin.costoTotal : '0';
      })
    );
    return formatearDecimal(redondear(total, 2));
  }, [reporte]);

  const todosColapsados = Boolean(
    reporte &&
      reporte.reportes.length > 1 &&
      reporte.reportes.every((r) => colapsados[`${r.cabecera.establecimiento.id}-${r.cabecera.producto_id}`])
  );

  const alternarTodosColapsados = () => {
    if (!reporte) return;
    if (todosColapsados) {
      setColapsados({});
    } else {
      const next: Record<string, boolean> = {};
      for (const r of reporte.reportes) {
        next[`${r.cabecera.establecimiento.id}-${r.cabecera.producto_id}`] = true;
      }
      setColapsados(next);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. Encabezado principal estándar + Pestañas y Exportación */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as 'formato' | 'piloto')}>
        <PageHeader
          title="Kardex Valorizado (Formato 13.1)"
          description="Registro de inventario permanente valorizado (SUNAT Res. 234-2006) y conciliación paralela"
          icon={FileCheck2}
          actions={
            <>
              <TabsList className="inline-flex items-center h-9 p-1 overflow-hidden bg-slate-100 border border-slate-200/80 rounded-lg shadow-2xs">
                <TabsTrigger value="formato" className="h-7 gap-1.5 px-3 text-xs font-semibold leading-none">
                  <FileCheck2 className="h-3.5 w-3.5" />
                  Formato 13.1
                </TabsTrigger>
                <TabsTrigger value="piloto" className="h-7 gap-1.5 px-3 text-xs font-semibold leading-none">
                  <Gauge className="h-3.5 w-3.5" />
                  Piloto Paralelo
                </TabsTrigger>
              </TabsList>

              {tab === 'formato' && (
                <Button
                  type="button"
                  variant="success"
                  size="sm"
                  disabled={!periodo || busy || exporting}
                  onClick={descargarExcel}
                  className="shadow-xs h-9 text-xs font-semibold"
                  title="Exportar archivo oficial en formato Excel (.xlsx)"
                >
                  {exporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                  ) : (
                    <FileDown className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  {exporting ? 'Generando Excel...' : 'Exportar Excel'}
                </Button>
              )}
            </>
          }
        />

        {/* 2. Alertas */}
        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">{errorTitulo}</p>
              <p className="mt-0.5">{error}</p>
            </div>
          </div>
        )}

        {/* ==================================================================== */}
        {/* PESTAÑA 1: REPORTE REGLAMENTARIO FORMATO 13.1                        */}
        {/* ==================================================================== */}
        <TabsContent value="formato" className="space-y-4 pt-1 mt-3">
          {/* Barra de Filtros Compacta de Alta Densidad */}
          <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 shadow-2xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
              <div className="space-y-1 lg:col-span-3">
                <Label htmlFor="f131-periodo" className="text-xs font-semibold text-slate-700">
                  Período Contable
                </Label>
                <Select
                  id="f131-periodo"
                  value={periodo}
                  onChange={(e) => {
                    setPeriodo(e.target.value);
                    guardarPeriodo(empresaActiva?.id, e.target.value);
                  }}
                  className="h-9 text-xs"
                >
                  <option value="">Seleccione un período...</option>
                  {periodos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.anio}-{String(p.mes).padStart(2, '0')} · {p.estado}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="space-y-1 lg:col-span-3">
                <Label htmlFor="f131-establecimiento" className="text-xs font-semibold text-slate-700">
                  Establecimiento SUNAT
                </Label>
                <Select
                  id="f131-establecimiento"
                  value={establecimiento}
                  onChange={(e) => setEstablecimiento(e.target.value)}
                  className="h-9 text-xs"
                >
                  <option value="">Todos los establecimientos</option>
                  {establecimientos.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.codigo_sunat} · {e.nombre}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="space-y-1 lg:col-span-4">
                <Label htmlFor="f131-producto" className="text-xs font-semibold text-slate-700">
                  Producto / Existencia
                </Label>
                <SelectorProducto
                  id="f131-producto"
                  productos={productos}
                  valor={producto ? Number(producto) : null}
                  onCambio={(id) => setProducto(id ? String(id) : '')}
                  fullWidth
                  mostrarPrefijo={false}
                  etiquetaTodos="Todos los productos"
                  testId="f131-filtro-producto"
                />
              </div>

              <div className="lg:col-span-2">
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy || !periodo}
                  onClick={consultar}
                  className="w-full h-9 text-xs font-semibold shadow-xs"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Search className="h-3.5 w-3.5 mr-1.5" />}
                  {busy ? 'Consultando...' : 'Consultar Libro'}
                </Button>
              </div>
            </div>
          </div>

          {/* Estado Inicial o Vacío */}
          {!reporte && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/50 py-12 px-4 text-center">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400 mb-2">
                <FileCheck2 className="h-5 w-5 text-slate-500" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                {periodoSeleccionadoObj
                  ? `Listo para emitir el Formato 13.1 de ${periodoSeleccionadoObj.anio}-${String(periodoSeleccionadoObj.mes).padStart(2, '0')}`
                  : 'Seleccione un período para consultar el reporte oficial'}
              </h3>
              <p className="text-xs text-slate-600 max-w-md mx-auto mt-1">
                Emisión reglamentaria de kardex permanente valorizado bajo normativa SUNAT Res. 234-2006.
              </p>
              {periodoSeleccionadoObj && (
                <div className="mt-4">
                  <Button type="button" variant="primary" size="sm" disabled={busy} onClick={consultar}>
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Search className="h-3.5 w-3.5 mr-1.5" />}
                    {busy ? 'Consultando...' : 'Consultar período seleccionado'}
                  </Button>
                </div>
              )}
            </div>
          )}

          {reporte && reporte.reportes.length === 0 && (
            <div className="rounded-xl border border-slate-200 bg-white py-12 text-center">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400 mb-2">
                <Inbox className="h-5 w-5" />
              </div>
              <h3 className="text-xs font-semibold text-slate-900">Sin movimientos registrados</h3>
              <p className="text-xs text-slate-600 max-w-md mx-auto mt-0.5">
                No existen operaciones para el período y filtros seleccionados.
              </p>
            </div>
          )}

          {/* Cinta de resumen consolidado cuando hay más de una existencia */}
          {reporte && reporte.reportes.length > 1 && (
            <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                <span className="font-semibold text-slate-900">
                  {reporte.reportes.length} existencias consultadas
                </span>
                {totalValorizadoPeriodo && (
                  <span className="text-slate-600">
                    Saldo final consolidado:{' '}
                    <strong className="font-mono font-bold text-slate-950 tabular-nums">
                      S/ {totalValorizadoPeriodo}
                    </strong>
                  </span>
                )}
                {reporte.fuente_cierre ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-xs text-slate-700">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span className="font-medium">Cierre v{reporte.fuente_cierre.version}</span>
                    <span className="text-slate-300">|</span>
                    <code className="font-mono text-[11px] font-semibold text-slate-800">
                      {reporte.fuente_cierre.hash.slice(0, 14)}…
                    </code>
                    <BotonCopiar
                      valor={reporte.fuente_cierre.hash}
                      etiqueta="Copiar hash SHA-256"
                      className="h-5 w-5"
                      onCopiado={() => toast.info('Hash SHA-256 copiado al portapapeles.')}
                    />
                  </span>
                ) : (
                  <Badge variant="neutral" size="xs">Cálculo Preliminar</Badge>
                )}
              </div>

              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={alternarTodosColapsados}
                className="h-7 shrink-0 gap-1.5 text-xs"
              >
                <ChevronsUpDown className="h-3.5 w-3.5 text-slate-500" />
                {todosColapsados ? 'Expandir todas' : 'Contraer todas'}
              </Button>
            </div>
          )}

          {/* Listado de reportes oficiales por existencia */}
          {reporte?.reportes.map((r) => {
            const clave = `${r.cabecera.establecimiento.id}-${r.cabecera.producto_id}`;
            const estaColapsado = Boolean(colapsados[clave]);
            const resumenFinal = filaSaldoFinal(r);
            return (
            <div key={clave} className="shadow-2xs rounded-xl overflow-hidden border border-slate-200 bg-white">
              {/* ============================================================ */}
              {/* CABECERA DE LA EXISTENCIA (DATOS ESENCIALES SIN DUPLICADOS) */}
              {/* ============================================================ */}
              <div className="border-b border-slate-200 bg-slate-50/75 px-4 py-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  {/* Identificación de la Existencia (Esencial e importante) */}
                  <div className="flex items-start gap-2 min-w-0">
                    {reporte.reportes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setColapsados((prev) => ({ ...prev, [clave]: !prev[clave] }))}
                        aria-expanded={!estaColapsado}
                        aria-label={estaColapsado ? 'Expandir movimientos' : 'Contraer movimientos'}
                        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                      >
                        {estaColapsado ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </button>
                    )}
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-xs bg-white text-slate-900 px-2 py-0.5 rounded border border-slate-300 shadow-2xs tabular-nums">
                          {r.cabecera.codigo_existencia}
                        </span>
                        <h2 className="font-bold text-sm text-slate-900 leading-tight">
                          {r.cabecera.descripcion_existencia}
                        </h2>
                        {estaColapsado && (
                          <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                            · Saldo final: S/ {resumenFinal.costoTotal} ({resumenFinal.cantidad} u.)
                          </span>
                        )}
                      </div>

                      {/* Metadatos Técnicos SUNAT (Sin repetir RUC, Razón Social ni Período ya filtrado) */}
                      <div className="flex items-center gap-2.5 text-xs text-slate-600 flex-wrap">
                        <div className="flex items-center gap-1">
                          <span className="text-slate-600 font-medium">Establecimiento:</span>
                          <span className="font-medium text-slate-800">
                            <span className="font-mono font-bold text-slate-700">{r.cabecera.establecimiento.codigo_sunat}</span> · {r.cabecera.establecimiento.nombre}
                          </span>
                        </div>
                        <span className="text-slate-300">·</span>
                        <div className="flex items-center gap-1">
                          <span className="text-slate-600 font-medium">Tipo:</span>
                          <span className="text-slate-700">
                            <span className="font-mono font-bold text-slate-800">{r.cabecera.tipo_existencia.codigo}</span> · {r.cabecera.tipo_existencia.descripcion}
                          </span>
                        </div>
                        <span className="text-slate-300">·</span>
                        <div className="flex items-center gap-1">
                          <span className="text-slate-600 font-medium">Unidad:</span>
                          <span className="text-slate-700">
                            <span className="font-mono font-bold text-slate-800">{r.cabecera.unidad_medida.codigo}</span> · {r.cabecera.unidad_medida.descripcion}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Sello de Auditoría Criptográfica o Estado Preliminar */}
                  <div className="shrink-0 flex items-center gap-2">
                    {reporte.fuente_cierre ? (
                      <div className="inline-flex items-center gap-2 text-xs bg-slate-50 px-2.5 py-1 rounded-md border border-slate-200/80">
                        <div className="flex items-center gap-1.5 font-medium text-slate-800">
                          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                          <span>Cierre v{reporte.fuente_cierre.version}</span>
                        </div>
                        <span className="text-slate-200">|</span>
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-xs text-slate-600">SHA-256:</span>
                          <code className="font-mono text-xs font-semibold text-slate-800 bg-white px-1.5 py-0.5 rounded border border-slate-200/80">
                            {reporte.fuente_cierre.hash.slice(0, 16)}…
                          </code>
                          <BotonCopiar
                            valor={reporte.fuente_cierre.hash}
                            etiqueta="Copiar hash SHA-256"
                            className="h-5 w-5"
                            onCopiado={() => toast.info('Hash SHA-256 copiado al portapapeles.')}
                          />
                        </div>
                      </div>
                    ) : (
                      <Badge variant="neutral" size="sm" className="font-medium text-slate-600 bg-slate-100 border border-slate-200/80">
                        Cálculo Preliminar
                      </Badge>
                    )}
                  </div>
                </div>
              </div>

              {/* ============================================================ */}
              {/* TABLA OFICIAL DE MOVIMIENTOS SUNAT                           */}
              {/* ============================================================ */}
              {!estaColapsado && (
              <div className="max-h-[65vh] overflow-auto bg-white overscroll-contain">
                <table className="w-full text-sm text-left border-collapse">
                  <thead className="sticky top-0 z-10 shadow-2xs">
                    <tr className="bg-slate-100 text-xs font-bold text-slate-800 uppercase tracking-wider text-center border-b border-slate-300">
                      <th rowSpan={2} className="py-2.5 px-3 border-r border-slate-200 w-24 bg-slate-100">Fecha</th>
                      <th colSpan={3} className="py-1.5 px-3 border-r border-slate-200 bg-slate-100 text-slate-700">
                        Documento de Traslado / Comprobante
                      </th>
                      <th rowSpan={2} className="py-2.5 px-3 border-r border-slate-300 w-20 bg-slate-100">Tipo Op.</th>
                      <th colSpan={3} className="py-1.5 px-3 border-r border-slate-300 bg-emerald-50/90 text-emerald-900 font-bold">
                        Entradas
                      </th>
                      <th colSpan={3} className="py-1.5 px-3 border-r border-slate-300 bg-amber-50/90 text-amber-900 font-bold">
                        Salidas
                      </th>
                      <th colSpan={3} className="py-1.5 px-3 bg-slate-200/80 text-slate-900 font-extrabold">
                        Saldo Final
                      </th>
                    </tr>
                    <tr className="bg-slate-50 text-xs font-semibold text-slate-700 border-b border-slate-300">
                      {/* Documento */}
                      <th className="py-1.5 px-2 text-center bg-slate-50">Tipo</th>
                      <th className="py-1.5 px-2 text-center bg-slate-50">Serie</th>
                      <th className="py-1.5 px-2 text-center border-r border-slate-200 bg-slate-50">Número</th>

                      {/* Entradas */}
                      <th className="py-1.5 px-2.5 text-right font-mono bg-emerald-50/40">Cantidad</th>
                      <th className="py-1.5 px-2.5 text-right font-mono bg-emerald-50/40">Costo Unit.</th>
                      <th className="py-1.5 px-2.5 text-right font-mono border-r border-slate-300 font-bold bg-emerald-50/40">Costo Total</th>

                      {/* Salidas */}
                      <th className="py-1.5 px-2.5 text-right font-mono bg-amber-50/40">Cantidad</th>
                      <th className="py-1.5 px-2.5 text-right font-mono bg-amber-50/40">Costo Unit.</th>
                      <th className="py-1.5 px-2.5 text-right font-mono border-r border-slate-300 font-bold bg-amber-50/40">Costo Total</th>

                      {/* Saldo Final */}
                      <th className="py-1.5 px-2.5 text-right font-mono bg-slate-100/90">Cantidad</th>
                      <th className="py-1.5 px-2.5 text-right font-mono bg-slate-100/90">Costo Unit.</th>
                      <th className="py-1.5 px-2.5 text-right font-mono font-bold text-slate-900 bg-slate-100/90">Costo Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums text-sm">
                    {(() => {
                      // Si ya existe un movimiento de Saldo Inicial en la lista (Op. 16 o serie SI),
                      // o si el arrastre previo es cero, no mostramos fila fantasma adicional.
                      const tieneMovSaldoInicial = r.movimientos.some(
                        (m) => m.tipo_operacion === '16' || m.documento?.serie === 'SI'
                      );
                      const ini = filaSaldoInicial(r);
                      const tieneArrastre =
                        ini.cantidad !== '—' &&
                        ini.cantidad !== '0.00000000' &&
                        ini.cantidad !== '0' &&
                        (ini.costoTotal !== '—' && ini.costoTotal !== '0.00000000' && ini.costoTotal !== '0');

                      if (tieneMovSaldoInicial || !tieneArrastre) return null;

                      return (
                        <tr className="bg-slate-50/80 font-semibold text-slate-900 border-b border-slate-200">
                          <td colSpan={5} className="py-2.5 px-3 text-left font-sans text-xs uppercase tracking-wide text-slate-800 font-bold border-r border-slate-300">
                            Saldo Inicial del Período
                          </td>
                          {/* Entradas del saldo inicial: completamente vacío */}
                          <td colSpan={3} className="border-r border-slate-300" />
                          {/* Salidas del saldo inicial: completamente vacío */}
                          <td colSpan={3} className="border-r border-slate-300" />
                          {/* Saldo Final Valorizado: de frente muestra los valores */}
                          <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-900 font-bold">{ini.cantidad}</td>
                          <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-700">{ini.costoUnitario}</td>
                          <td className="py-2.5 px-2.5 text-right font-mono tabular-nums font-extrabold text-slate-950">{ini.costoTotal}</td>
                        </tr>
                      );
                    })()}
                    {r.movimientos.length === 0 && (
                      <tr>
                        <td colSpan={14} className="py-8 px-3 text-center font-sans text-slate-400 italic">
                          Sin movimientos registrados en este establecimiento durante el período
                        </td>
                      </tr>
                    )}
                    {r.movimientos.map((m) => {
                      const esSaldoInicial = m.tipo_operacion === '16' || m.documento?.serie === 'SI';

                      return (
                        <tr key={m.movimiento_id} className="hover:bg-slate-50/80 transition-colors border-b border-slate-100">
                          <td className="py-2 px-3 text-center text-slate-700 whitespace-nowrap font-mono tabular-nums border-r border-slate-100">{m.fecha_emision}</td>
                          <td className="py-2 px-2 text-center font-mono tabular-nums text-slate-700">{m.documento.tipo_documento}</td>
                          <td className="py-2 px-2 text-center text-slate-600 font-mono tabular-nums">{m.documento.serie || '—'}</td>
                          <td className="py-2 px-2 text-center border-r border-slate-200 text-slate-800 font-mono tabular-nums">{m.documento.numero || '—'}</td>
                          <td className="py-2 px-3 text-center border-r border-slate-300 font-mono font-medium text-slate-700">
                            {m.tipo_operacion || '—'}
                          </td>

                          {/* Entradas (En Saldo Inicial va vacío para reflejarse directamente en Saldo Final) */}
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-900">
                            {esSaldoInicial ? <span className="text-slate-300 select-none font-mono">—</span> : n(m.entrada?.cantidad)}
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-600">
                            {esSaldoInicial ? <span className="text-slate-300 select-none font-mono">—</span> : n(m.entrada?.costo_unitario)}
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums border-r border-slate-300 font-semibold text-slate-900">
                            {esSaldoInicial ? <span className="text-slate-300 select-none font-mono">—</span> : n(m.entrada?.costo_total)}
                          </td>

                          {/* Salidas */}
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-900">
                            {esSaldoInicial ? <span className="text-slate-300 select-none font-mono">—</span> : n(m.salida?.cantidad)}
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-600">
                            {esSaldoInicial ? <span className="text-slate-300 select-none font-mono">—</span> : n(m.salida?.costo_unitario)}
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums border-r border-slate-300 font-semibold text-slate-900">
                            {esSaldoInicial ? <span className="text-slate-300 select-none font-mono">—</span> : n(m.salida?.costo_total)}
                          </td>

                          {/* Saldo Final (Refleja directamente el saldo inicial o acumulado) */}
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-slate-900">{n(m.saldo_final.cantidad)}</td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-700">{n(m.saldo_final.costo_unitario)}</td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-slate-950">
                            {n(m.saldo_final.costo_total)}
                          </td>
                        </tr>
                      );
                    })}
                    {(() => {
                      const fin = filaSaldoFinal(r);
                      return (
                        <tr className="bg-slate-100/90 font-semibold text-slate-900 border-t-2 border-slate-800">
                          <td colSpan={5} className="py-2.5 px-3 text-left font-sans text-xs uppercase tracking-wide text-slate-900 font-bold border-r border-slate-300">
                            Saldo Final del Período
                          </td>
                          {/* Entradas: vacío */}
                          <td colSpan={3} className="border-r border-slate-300" />
                          {/* Salidas: vacío */}
                          <td colSpan={3} className="border-r border-slate-300" />
                          {/* Saldo Final */}
                          <td className="py-2.5 px-2.5 text-right text-slate-950 font-bold font-mono tabular-nums">{fin.cantidad}</td>
                          <td className="py-2.5 px-2.5 text-right text-slate-900 font-mono tabular-nums">{fin.costoUnitario}</td>
                          <td className="py-2.5 px-2.5 text-right font-black text-slate-950 text-xs font-mono tabular-nums">{fin.costoTotal}</td>
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
              )}

              {/* Microdiferencia de cierre si aplica */}
              {!estaColapsado && r.microdiferencia_cierre !== '0.00000000' && (
                <div className="bg-amber-50 border-t border-amber-200 px-4 py-2 text-xs text-amber-800 flex items-center gap-2">
                  <Info className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>
                    <strong>
                      {r.fuente_saldo_final === 'CALCULADO'
                        ? 'Ajuste de redondeo del reparto por establecimiento:'
                        : 'Microdiferencia oficial asignada al establecimiento principal:'}
                    </strong>{' '}
                    S/ <code className="font-mono tabular-nums font-semibold">{r.microdiferencia_cierre}</code>{' '}
                    {r.fuente_saldo_final === 'CALCULADO'
                      ? '(el total de la empresa es el saldo contable real; no es una diferencia contable).'
                      : '(absorbida por redondeo contable).'}
                  </span>
                </div>
              )}
            </div>
          );
          })}
        </TabsContent>

        {/* ==================================================================== */}
        {/* PESTAÑA 2: LABORATORIO DE PILOTO PARALELO                            */}
        {/* ==================================================================== */}
        <TabsContent value="piloto" className="space-y-4 pt-1 mt-3">
          {/* Fila Superior: Configuración y Entrada de Parámetros */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Formulario de Contraste */}
            <Card className="lg:col-span-6">
              <CardHeader className="pb-3 border-b border-slate-100">
                <CardTitle className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Scale className="h-4 w-4 text-indigo-600" />
                  Contraste con el Proceso Actual / Sistema Anterior
                </CardTitle>
                <CardDescription className="text-xs">
                  Ingrese los valores calculados manualmente por el contador o extraídos del ERP previo para validar la exactitud de FACT-KARD.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-3.5">
                <form onSubmit={comparar} className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="piloto-periodo" className="text-xs font-semibold text-slate-700">Período a Evaluar</Label>
                      <Select
                        id="piloto-periodo"
                        value={periodo}
                        onChange={(e) => setPeriodo(e.target.value)}
                        className="h-9 text-xs"
                      >
                        <option value="">Seleccione...</option>
                        {periodos.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.anio}-{String(p.mes).padStart(2, '0')} · {p.estado}
                          </option>
                        ))}
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="piloto-producto" className="text-xs font-semibold text-slate-700">Producto de Muestra</Label>
                      <SelectorProducto
                        id="piloto-producto"
                        productos={productos}
                        valor={producto ? Number(producto) : null}
                        onCambio={(id) => setProducto(id ? String(id) : '')}
                        fullWidth
                        mostrarPrefijo={false}
                        etiquetaTodos="Seleccione un producto..."
                        testId="piloto-filtro-producto"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={consultarReal}
                      disabled={busy || !periodo || !producto}
                      className="text-xs text-indigo-600 hover:text-indigo-700 p-0 h-auto"
                    >
                      <RotateCcw className="h-3 w-3 mr-1" />
                      Consultar valores FACT-KARD en tiempo real
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                    <div className="space-y-1">
                      <Label htmlFor="piloto-cant" className="text-xs font-semibold text-slate-700">Cantidad Esperada</Label>
                      <Input
                        id="piloto-cant"
                        required
                        inputMode="decimal"
                        value={form.cantidad_esperada}
                        onChange={(e) => setForm((v) => ({ ...v, cantidad_esperada: e.target.value }))}
                        placeholder="Ej. 100.00"
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="piloto-cpp" className="text-xs font-semibold text-slate-700">CPP Esperado (PEN)</Label>
                      <Input
                        id="piloto-cpp"
                        required
                        inputMode="decimal"
                        value={form.cpp_esperado}
                        onChange={(e) => setForm((v) => ({ ...v, cpp_esperado: e.target.value }))}
                        placeholder="Ej. 12.500000"
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="piloto-val" className="text-xs font-semibold text-slate-700">Valor Esperado (S/)</Label>
                      <Input
                        id="piloto-val"
                        required
                        inputMode="decimal"
                        value={form.valor_esperado}
                        onChange={(e) => setForm((v) => ({ ...v, valor_esperado: e.target.value }))}
                        placeholder="Ej. 1250.00"
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1">
                      <Label htmlFor="piloto-t-man" className="text-xs font-semibold text-slate-700">Tiempo Manual Previo (segundos)</Label>
                      <Input
                        id="piloto-t-man"
                        required
                        inputMode="numeric"
                        value={form.tiempo_manual_segundos}
                        onChange={(e) => setForm((v) => ({ ...v, tiempo_manual_segundos: e.target.value }))}
                        placeholder="Ej. 1800 (30 min)"
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="piloto-t-fk" className="text-xs font-semibold text-slate-700">Tiempo FACT-KARD (segundos)</Label>
                      <Input
                        id="piloto-t-fk"
                        required
                        inputMode="numeric"
                        value={form.tiempo_factkard_segundos}
                        onChange={(e) => setForm((v) => ({ ...v, tiempo_factkard_segundos: e.target.value }))}
                        placeholder="Ej. 5 (5 seg)"
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={busy}
                      className="w-full h-9 font-semibold text-xs shadow-xs"
                    >
                      {busy ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Gauge className="h-4 w-4 mr-1.5" />}
                      {busy ? 'Comparando...' : 'Comparar Resultados y Medir Eficiencia'}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Métrica Destacada: % de Reducción de Tiempo Operativo */}
            <div className="lg:col-span-6 space-y-4">
              <Card className="border-slate-200 bg-white shadow-2xs">
                <CardHeader className="pb-2.5 border-b border-slate-100">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                      <TrendingDown className="h-4 w-4 text-emerald-600" />
                      Eficiencia & Reducción de Tiempo Operativo
                    </CardTitle>
                    {resultado && (
                      <Badge variant="success" dot className="font-mono text-xs">
                        Benchmark Activo
                      </Badge>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="pt-4">
                  {resultado ? (
                    <div className="space-y-3.5">
                      {/* Gran métrica de eficiencia */}
                      <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <span className="text-xs font-bold text-emerald-800 uppercase tracking-wider block">
                            Reducción de Tiempo Operativo
                          </span>
                          <p className="text-xs text-emerald-700/90 mt-0.5">
                            Ahorro directo en horas hombre de cálculo contable y conciliación de inventarios
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-mono text-4xl sm:text-5xl font-black text-emerald-600 tabular-nums">
                            {resultado.reduccion_porcentaje}%
                          </span>
                        </div>
                      </div>

                      {/* Comparativa de tiempos */}
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/50">
                          <span className="text-xs uppercase font-bold text-slate-600 block mb-1">
                            Tiempo Proceso Previo
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Clock className="h-4 w-4 text-slate-400 shrink-0" />
                            <span className="font-mono text-sm font-bold text-slate-700 tabular-nums">
                              {form.tiempo_manual_segundos || '—'} s
                            </span>
                          </div>
                        </div>

                        <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/30">
                          <span className="text-xs uppercase font-bold text-emerald-800 block mb-1">
                            Tiempo Motor FACT-KARD
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Zap className="h-4 w-4 text-emerald-600 shrink-0" />
                            <span className="font-mono text-sm font-bold text-emerald-950 tabular-nums">
                              {form.tiempo_factkard_segundos || '—'} s
                            </span>
                            <span className="text-xs text-emerald-700 font-semibold bg-emerald-100/80 px-1 rounded">
                              Instantáneo
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Estado general del cuadre */}
                      <div
                        className={`rounded-lg p-3 border text-xs flex items-center gap-2.5 ${
                          resultado.cuadra_100
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-medium'
                            : 'bg-amber-50 border-amber-300 text-amber-900 font-medium'
                        }`}
                      >
                        {resultado.cuadra_100 ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertCircle className="h-5 w-5 text-amber-600 shrink-0" />
                        )}
                        <div>
                          <strong>
                            {resultado.cuadra_100
                              ? 'CUADRE CONTABLE PERFECTO (100% MATCH)'
                              : 'DISCREPANCIA DETECTADA — REQUIERE CONCILIACIÓN'}
                          </strong>
                          <p className="text-xs opacity-90 mt-0.5">
                            {resultado.cuadra_100
                              ? 'El motor FACT-KARD calculó exactamente los mismos valores requeridos sin desviación.'
                              : 'Existen diferencias numéricas entre la hoja manual y los movimientos del motor oficial.'}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="py-10 text-center text-xs text-slate-400">
                      <Gauge className="h-8 w-8 mx-auto text-slate-300 mb-2" />
                      Complete el formulario y ejecute la comparación para visualizar la reducción porcentual de tiempo y el contraste contable.
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>

          {/* ================================================================= */}
          {/* MESA DE CONCILIACIÓN LADO A LADO (Manual Excel vs Motor FACT-KARD)*/}
          {/* ================================================================= */}
          <Card className="overflow-hidden">
            <CardHeader className="pb-3 border-b border-slate-100 bg-slate-50/50">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Scale className="h-4 w-4 text-indigo-600" />
                    Mesa de Conciliación Lado a Lado (Manual Excel vs Motor FACT-KARD)
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Comparación exhaustiva campo a campo con cálculo en tiempo real de tolerancias y deltas contables
                  </CardDescription>
                </div>
                {real && (
                  <Badge variant="outline" className="font-mono text-xs bg-white text-slate-700">
                    Fuente: {real.fuente.replaceAll('_', ' ')}
                  </Badge>
                )}
              </div>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-xs font-bold text-slate-800 uppercase tracking-wider border-b border-slate-200">
                    <th className="py-2.5 px-4 w-48">Variable Contable</th>
                    <th className="py-2.5 px-4 text-right bg-slate-50 border-r border-slate-200">
                      Manual / Hoja Excel Previa
                    </th>
                    <th className="py-2.5 px-4 text-right bg-slate-100/80 text-slate-900 border-r border-slate-200 font-bold">
                      Motor Oficial FACT-KARD
                    </th>
                    <th className="py-2.5 px-4 text-right bg-slate-50 border-r border-slate-200">
                      Diferencia (Δ Absoluta)
                    </th>
                    <th className="py-2.5 px-4 text-center">Estado de Conciliación</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums text-xs">
                  {/* Fila 1: Cantidad Física */}
                  <tr className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-sans font-semibold text-slate-900">
                      Cantidad Física en Stock
                    </td>
                    <td className="py-3 px-4 text-right text-slate-700 font-medium border-r border-slate-200 bg-slate-50/30">
                      {form.cantidad_esperada || '—'}
                    </td>
                    <td className="py-3 px-4 text-right text-slate-950 font-bold border-r border-slate-200 bg-slate-50/50">
                      {real ? real.cantidad_factkard : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-bold border-r border-slate-200 bg-slate-50/30">
                      {resultado ? (
                        <span className={isZeroDiff(resultado.diferencias.cantidad) ? 'text-emerald-600' : 'text-rose-600'}>
                          {resultado.diferencias.cantidad}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 text-center">
                      {resultado ? (
                        isZeroDiff(resultado.diferencias.cantidad) ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-300">
                            <Check className="h-3 w-3 text-emerald-600" />
                            0.000000 · Cuadre Exacto
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-300">
                            <AlertCircle className="h-3 w-3 text-rose-600" />
                            Discrepancia {resultado.diferencias.cantidad}
                          </span>
                        )
                      ) : (
                        <span className="text-slate-600 font-sans text-xs">Pendiente de comparar</span>
                      )}
                    </td>
                  </tr>

                  {/* Fila 2: Costo Promedio Ponderado (CPP) */}
                  <tr className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-sans font-semibold text-slate-900">
                      Costo Unitario Promedio (CPP en PEN)
                    </td>
                    <td className="py-3 px-4 text-right text-slate-700 font-medium border-r border-slate-200 bg-slate-50/30">
                      {form.cpp_esperado || '—'}
                    </td>
                    <td className="py-3 px-4 text-right text-slate-950 font-bold border-r border-slate-200 bg-slate-50/50">
                      {real ? real.cpp_factkard : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-bold border-r border-slate-200 bg-slate-50/30">
                      {resultado ? (
                        <span className={isZeroDiff(resultado.diferencias.cpp) ? 'text-emerald-600' : 'text-rose-600'}>
                          {resultado.diferencias.cpp}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 text-center">
                      {resultado ? (
                        isZeroDiff(resultado.diferencias.cpp) ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-300">
                            <Check className="h-3 w-3 text-emerald-600" />
                            0.000000 · Cuadre Exacto
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-300">
                            <AlertCircle className="h-3 w-3 text-rose-600" />
                            Discrepancia {resultado.diferencias.cpp}
                          </span>
                        )
                      ) : (
                        <span className="text-slate-600 font-sans text-xs">Pendiente de comparar</span>
                      )}
                    </td>
                  </tr>

                  {/* Fila 3: Saldo Valor Total */}
                  <tr className="hover:bg-slate-50 transition-colors bg-slate-50/40">
                    <td className="py-3 px-4 font-sans font-bold text-slate-950">
                      Valor Total de Inventario (S/)
                    </td>
                    <td className="py-3 px-4 text-right text-slate-900 font-bold border-r border-slate-200 bg-slate-50/30">
                      {form.valor_esperado ? `S/ ${form.valor_esperado}` : '—'}
                    </td>
                    <td className="py-3 px-4 text-right text-emerald-700 font-black border-r border-slate-200 bg-slate-50/50">
                      {real ? `S/ ${real.valor_factkard}` : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-black border-r border-slate-200 bg-slate-50/30">
                      {resultado ? (
                        <span className={isZeroDiff(resultado.diferencias.valor) ? 'text-emerald-600' : 'text-rose-600'}>
                          S/ {resultado.diferencias.valor}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 text-center">
                      {resultado ? (
                        isZeroDiff(resultado.diferencias.valor) ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-300">
                            <Check className="h-3 w-3 text-emerald-600" />
                            0.000000 · Cuadre Exacto
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-300">
                            <AlertCircle className="h-3 w-3 text-rose-600" />
                            Discrepancia S/ {resultado.diferencias.valor}
                          </span>
                        )
                      ) : (
                        <span className="text-slate-600 font-sans text-xs">Pendiente de comparar</span>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Formato131Page;
