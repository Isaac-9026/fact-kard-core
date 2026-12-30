import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FileCode,
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Maximize2,
  RotateCw,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import {
  corregirCampoCaptura,
  marcarLineaKardexCaptura,
  obtenerArchivoCaptura,
  type CapturaCampo,
  type DocumentoCaptura,
} from '../../api/captura';
import type { Almacen } from '../../api/inventario';
import { Select } from '../../components/ui/select';
import { aDecimal, formatearDecimal } from '../../utils/decimal';
import { mensajesDeErrorApi } from '../../utils/errores';
import type { ContextoHomologacionModal } from './ModalHomologacionRapida';

interface PanelRevisionSplitProps {
  captura: DocumentoCaptura;
  almacenes: Almacen[];
  almacenId: number | '';
  soloConsulta: boolean;
  esAdmin: boolean;
  confirmando: boolean;
  generandoBorrador: boolean;
  onCambiarAlmacenId: (id: number | '') => void;
  onCerrar: () => void;
  onRefrescarCaptura: (id: number) => Promise<void>;
  onAbrirModalHomologacion: (ctx: ContextoHomologacionModal) => void;
  onConfirmarDirecto: (capturaId: number) => Promise<void>;
  onGenerarBorrador: (capturaId: number) => Promise<void>;
  onSolicitarDescartar: (captura: DocumentoCaptura) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
  indiceActual?: number;
  totalLista?: number;
  onAnterior?: () => void;
  onSiguiente?: () => void;
  enDrawer?: boolean;
  bloquearEscape?: boolean;
}

const ETIQUETA_CAMPO: Record<string, string> = {
  tipo_comprobante: 'Tipo Comp.',
  serie: 'Serie',
  numero: 'Número',
  serie_numero: 'Serie-Núm.',
  fecha_emision: 'Fecha Emisión',
  moneda: 'Moneda',
  ruc_emisor: 'RUC Emisor',
  ruc_cliente: 'RUC Cliente',
  razon_social_emisor: 'Razón Social Emisor',
  subtotal: 'Subtotal',
  igv: 'IGV',
  total: 'Total',
  codigo_externo: 'Código',
  descripcion: 'Descripción',
  unidad_medida: 'Und.',
  cantidad: 'Cantidad',
  precio_unitario: 'V. Unitario',
  valor_total: 'Valor Total',
  afectacion_igv: 'Afect. IGV',
};

const CAMPOS_CABECERA_ORDEN = [
  'ruc_emisor',
  'razon_social_emisor',
  'ruc_cliente',
  'tipo_comprobante',
  'serie',
  'numero',
  'fecha_emision',
  'moneda',
  'subtotal',
  'igv',
  'total',
];

const CAMPOS_DETALLE_ORDEN = [
  'codigo_externo',
  'descripcion',
  'unidad_medida',
  'cantidad',
  'precio_unitario',
  'valor_total',
  'igv',
  'afectacion_igv',
];

export const PanelRevisionSplit: React.FC<PanelRevisionSplitProps> = ({
  captura,
  almacenes,
  almacenId,
  soloConsulta,
  esAdmin,
  confirmando,
  generandoBorrador,
  onCambiarAlmacenId,
  onCerrar,
  onRefrescarCaptura,
  onAbrirModalHomologacion,
  onConfirmarDirecto,
  onGenerarBorrador,
  onSolicitarDescartar,
  onError,
  onSuccess,
  indiceActual,
  totalLista,
  onAnterior,
  onSiguiente,
  enDrawer = false,
  bloquearEscape = false,
}) => {
  const [editCampoId, setEditCampoId] = useState<number | null>(null);
  const [editValor, setEditValor] = useState('');
  const [guardandoCampo, setGuardandoCampo] = useState(false);
  const [togglingLinea, setTogglingLinea] = useState<number | null>(null);

  // Visor binario
  const [archivoUrl, setArchivoUrl] = useState<string | null>(null);
  const [archivoTipo, setArchivoTipo] = useState<'pdf' | 'image' | 'xml' | null>(() =>
    captura.tipo === 'XML' ? 'xml' : null
  );
  const [cargandoArchivo, setCargandoArchivo] = useState(() => captura.tipo !== 'XML');
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [localTipo, setLocalTipo] = useState<'pdf' | 'image' | null>(null);
  const [zoom, setZoom] = useState(100);
  const [rotacion, setRotacion] = useState(0);
  const [pantallaCompleta, setPantallaCompleta] = useState(false);

  useEffect(() => {
    if (captura.tipo === 'XML') return;

    let activo = true;
    let urlCreada: string | null = null;

    obtenerArchivoCaptura(captura.id)
      .then((blob) => {
        if (!activo) return;
        urlCreada = URL.createObjectURL(blob);
        setArchivoUrl(urlCreada);
        setArchivoTipo(blob.type.includes('pdf') ? 'pdf' : 'image');
      })
      .catch(() => {
        if (!activo) return;
        setArchivoUrl(null);
        setArchivoTipo(null);
      })
      .finally(() => {
        if (activo) setCargandoArchivo(false);
      });

    return () => {
      activo = false;
      if (urlCreada) URL.revokeObjectURL(urlCreada);
    };
  }, [captura.id, captura.tipo]);

  useEffect(() => {
    if (localUrl) {
      return () => {
        URL.revokeObjectURL(localUrl);
      };
    }
    return undefined;
  }, [localUrl]);

  useEffect(() => {
    if (!enDrawer) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (pantallaCompleta || bloquearEscape) return;
      if (document.querySelector('[data-confirm-dialog="true"]')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCerrar();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.altKey && e.key === 'ArrowLeft' && onAnterior) {
        e.preventDefault();
        onAnterior();
      } else if (e.altKey && e.key === 'ArrowRight' && onSiguiente) {
        e.preventDefault();
        onSiguiente();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enDrawer, pantallaCompleta, bloquearEscape, onCerrar, onAnterior, onSiguiente]);

  const handleArchivoLocal = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setLocalUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
    setLocalTipo(file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'image');
  };

  const previewUrl = localUrl || archivoUrl;
  const previewTipo = localUrl ? localTipo : archivoTipo;

  const camposCabecera = useMemo(() => {
    const todos = (captura.campos || []).filter((c) => c.seccion === 'CABECERA');
    const porNombre = new Map<string, CapturaCampo>();
    todos.forEach((c) => {
      if (c.nombre_campo !== 'alerta_validacion') porNombre.set(c.nombre_campo, c);
    });
    return CAMPOS_CABECERA_ORDEN.map((n) => porNombre.get(n)).filter((x): x is CapturaCampo => Boolean(x));
  }, [captura.campos]);

  const alertasIA = useMemo(
    () => (captura.campos || []).filter((c) => c.nombre_campo === 'alerta_validacion'),
    [captura.campos]
  );

  const lineasDetalle = useMemo(() => {
    const mapa = new Map<number, Map<string, CapturaCampo>>();
    (captura.campos || [])
      .filter((c) => c.seccion === 'DETALLE' && c.numero_linea !== null && c.nombre_campo !== 'omitir_kardex')
      .forEach((c) => {
        const ln = c.numero_linea!;
        if (!mapa.has(ln)) mapa.set(ln, new Map());
        mapa.get(ln)!.set(c.nombre_campo, c);
      });
    return Array.from(mapa.keys())
      .sort((a, b) => a - b)
      .map((ln) => ({ linea: ln, campos: mapa.get(ln)! }));
  }, [captura.campos]);

  const homoPorLinea = useMemo(() => {
    const m = new Map<number, NonNullable<DocumentoCaptura['homologacion']>['lineas'][number]>();
    (captura.homologacion?.lineas || []).forEach((l) => m.set(l.linea, l));
    return m;
  }, [captura.homologacion]);

  const guardarCorreccion = async (campoId: number) => {
    setGuardandoCampo(true);
    try {
      await corregirCampoCaptura(captura.id, campoId, editValor);
      setEditCampoId(null);
      onSuccess('Campo actualizado y validado.');
      await onRefrescarCaptura(captura.id);
    } catch (err) {
      onError(mensajesDeErrorApi(err, 'No se pudo guardar el campo.').join(' '));
    } finally {
      setGuardandoCampo(false);
    }
  };

  const handleToggleOmitirKardex = async (numeroLinea: number, omitir: boolean) => {
    setTogglingLinea(numeroLinea);
    try {
      await marcarLineaKardexCaptura(captura.id, numeroLinea, omitir);
      onSuccess(
        omitir
          ? `Línea #${numeroLinea} marcada como no inventariable (se mantiene en el total pero no mueve Kardex).`
          : `Línea #${numeroLinea} incluida nuevamente en Kardex.`
      );
      await onRefrescarCaptura(captura.id);
    } catch (err) {
      onError(mensajesDeErrorApi(err, 'No se pudo actualizar el estado Kardex de la línea.').join(' '));
    } finally {
      setTogglingLinea(null);
    }
  };

  const op = captura.estado_operativo;
  const semaforo = op?.semaforo ?? 'REQUIERE_CORRECCION';
  const esEditable = !soloConsulta && captura.documento_estado !== 'CONFIRMADO' && captura.documento_estado !== 'ANULADO';
  const puedeDescartar = captura.documento_id === null || captura.documento_estado === 'BORRADOR';

  const valorEfectivo = (c: CapturaCampo) => (c.valor_corregido ?? c.valor_extraido ?? '').trim();

  const bajaConfianza = (c: CapturaCampo) => {
    if (!c.confianza || c.valor_corregido) return false;
    const dec = aDecimal(c.confianza);
    return dec !== null && dec.lt(70);
  };

  return (
    <Card className={enDrawer ? 'border-slate-200 shadow-2xl h-full flex flex-col overflow-hidden' : 'border-slate-200 shadow-sm'}>
      <CardHeader className="p-3.5 sm:px-4 border-b border-slate-200 bg-slate-50/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Badge variant="neutral">{captura.tipo}</Badge>
          <CardTitle className="text-sm font-mono truncate">
            {op?.resumen?.serie_numero || captura.documento_serie_numero || `Captura #${captura.id}`}
          </CardTitle>
          {op?.resumen?.contraparte_nombre && (
            <span className="text-xs text-slate-600 truncate max-w-[280px]">
              · {op.resumen.contraparte_nombre}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {typeof indiceActual === 'number' && typeof totalLista === 'number' && totalLista > 0 && (
            <div className="inline-flex items-center gap-1 mr-2 rounded-md border border-slate-200 bg-white px-1.5 py-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="h-6 w-6"
                disabled={!onAnterior}
                onClick={onAnterior}
                title="Comprobante anterior (Alt + ←)"
                aria-label="Comprobante anterior"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <span className="text-[11px] font-mono text-slate-600 px-1">
                {indiceActual + 1} / {totalLista}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="h-6 w-6"
                disabled={!onSiguiente}
                onClick={onSiguiente}
                title="Comprobante siguiente (Alt + →)"
                aria-label="Comprobante siguiente"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={onCerrar} className="h-7 text-xs">
            <X className="h-3.5 w-3.5 mr-1" /> Cerrar
          </Button>
        </div>
      </CardHeader>

      <CardContent className={enDrawer ? 'p-4 flex-1 min-h-0 overflow-y-auto xl:overflow-hidden' : 'p-4'}>
        <div className={enDrawer ? 'grid grid-cols-1 xl:grid-cols-12 gap-4 xl:h-full' : 'grid grid-cols-1 xl:grid-cols-12 gap-4'}>
          {/* Columna izquierda: Visor de archivo / XML */}
          <div className={enDrawer ? 'xl:col-span-5 flex flex-col gap-2 min-h-0' : 'xl:col-span-5 space-y-2'}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Documento original</span>
              {previewUrl && previewTipo !== 'xml' && (
                <div className="flex items-center gap-1">
                  {previewTipo === 'image' && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setZoom((z) => Math.max(50, z - 25))}
                        title="Alejar"
                      >
                        <ZoomOut className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setZoom((z) => Math.min(200, z + 25))}
                        title="Acercar"
                      >
                        <ZoomIn className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setRotacion((r) => (r + 90) % 360)}
                        title="Rotar"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setPantallaCompleta(true)}
                    title="Pantalla completa"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </div>

            {cargandoArchivo ? (
              <div className="h-80 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin mr-2" /> Cargando vista previa...
              </div>
            ) : previewTipo === 'xml' ? (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-4 text-xs text-indigo-900 flex items-start gap-3">
                <FileCode className="h-7 w-7 text-indigo-600 shrink-0" />
                <div>
                  <p className="font-semibold">Comprobante Electrónico XML UBL 2.1</p>
                  <p className="text-indigo-800 mt-1">
                    Extraído directamente de las etiquetas oficiales SUNAT con 100% de fidelidad.
                  </p>
                </div>
              </div>
            ) : previewUrl && previewTipo === 'pdf' ? (
              <div className={enDrawer ? 'flex-1 min-h-[380px] rounded-lg border border-slate-200 overflow-hidden bg-white' : 'h-[460px] rounded-lg border border-slate-200 overflow-hidden bg-white'}>
                <iframe src={previewUrl} title="Vista previa PDF" className="w-full h-full" />
              </div>
            ) : previewUrl && previewTipo === 'image' ? (
              <div className={enDrawer ? 'flex-1 min-h-[380px] rounded-lg border border-slate-200 bg-slate-100 overflow-auto flex items-center justify-center p-2' : 'h-[460px] rounded-lg border border-slate-200 bg-slate-100 overflow-auto flex items-center justify-center p-2'}>
                <img
                  src={previewUrl}
                  alt="Comprobante escaneado"
                  style={{
                    transform: `scale(${zoom / 100}) rotate(${rotacion}deg)`,
                    transition: 'transform 150ms ease',
                  }}
                  className="max-w-full max-h-full object-contain"
                />
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600 space-y-2">
                <FileText className="h-7 w-7 text-slate-400 mx-auto" />
                <p className="font-semibold text-slate-800">Archivo temporal no disponible</p>
                <p>Puedes cargar una copia local si necesitas inspeccionar el PDF o imagen.</p>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer font-semibold">
                  <Upload className="h-3.5 w-3.5 text-indigo-600" /> Vincular archivo local
                  <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" onChange={handleArchivoLocal} className="hidden" />
                </label>
              </div>
            )}
          </div>

          {/* Columna derecha: Semáforo, Cabecera, Líneas + Homologación y Acciones */}
          <div className={enDrawer ? 'xl:col-span-7 xl:overflow-y-auto xl:pr-1 space-y-4 min-h-0' : 'xl:col-span-7 space-y-4'}>
            {/* Banner de estado */}
            {semaforo === 'LISTO_PARA_CONFIRMAR' && !op?.espera_origen_en_bandeja && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>
                  <strong>Listo para Kardex:</strong> Todos los importes cuadran, el período está abierto y los productos están homologados.
                </span>
              </div>
            )}
            {op?.espera_origen_en_bandeja && (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
                <span>
                  <strong>Comprobante de origen en bandeja:</strong>{' '}
                  {op.aviso_origen_bandeja || 'Seleccione esta nota junto a su factura de origen en la bandeja para confirmar ambas en lote.'}
                </span>
              </div>
            )}
            {semaforo === 'PENDIENTE_HOMOLOGACION' && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Falta homologación:</strong> Vincula o crea los productos marcados como <em>Pendiente</em> en la tabla de líneas.
                </div>
              </div>
            )}
            {semaforo === 'REQUIERE_CORRECCION' && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" /> Requiere corrección antes de confirmar:
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {(op?.motivos || []).map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                  {alertasIA.map((a) => (
                    <li key={a.id}>{a.valor_extraido}</li>
                  ))}
                </ul>
              </div>
            )}
            {semaforo === 'CONFIRMADO' && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-indigo-600 shrink-0" />
                <span>
                  Comprobante <strong>{captura.documento_serie_numero}</strong> ya confirmado en Kardex Valorizado.
                </span>
              </div>
            )}

            {/* Cabecera */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Datos de cabecera {esEditable && '(clic en el lápiz para corregir)'}
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {camposCabecera.map((campo) => {
                  const enEdicion = editCampoId === campo.id;
                  const val = valorEfectivo(campo);
                  const rojo = bajaConfianza(campo);
                  return (
                    <div
                      key={campo.id}
                      className={`rounded-md border px-2.5 py-1.5 text-xs ${
                        rojo
                          ? 'border-rose-300 bg-rose-50/70'
                          : campo.valor_corregido
                          ? 'border-indigo-200 bg-indigo-50/50'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-500 mb-0.5">
                        <span className="font-semibold">{ETIQUETA_CAMPO[campo.nombre_campo] || campo.nombre_campo}</span>
                        {esEditable && !enEdicion && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditCampoId(campo.id);
                              setEditValor(val);
                            }}
                            className="text-slate-400 hover:text-indigo-600"
                            title="Editar campo"
                          >
                            <Edit3 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      {enEdicion ? (
                        <div className="flex items-center gap-1 mt-1">
                          <Input
                            value={editValor}
                            onChange={(e) => setEditValor(e.target.value)}
                            className="h-6 text-xs px-1.5"
                          />
                          <button
                            type="button"
                            disabled={guardandoCampo}
                            onClick={() => guardarCorreccion(campo.id)}
                            className="text-emerald-600 hover:text-emerald-800"
                          >
                            {guardandoCampo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditCampoId(null)}
                            className="text-slate-400 hover:text-slate-700"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="font-mono text-slate-900 truncate" title={val || '(vacío)'}>
                          {val || <span className="text-slate-400 italic">(vacío)</span>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Líneas y Homologación Inline */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Ítems y Homologación ({lineasDetalle.length})
              </h4>
              <div className="rounded-lg border border-slate-200 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500 text-left">
                      <th className="py-2 px-2">#</th>
                      <th className="py-2 px-2">Ítem extraído</th>
                      <th className="py-2 px-2 text-right">Cant.</th>
                      <th className="py-2 px-2 text-right">V.Unit</th>
                      <th className="py-2 px-2 text-right">Total</th>
                      <th className="py-2 px-2">Homologación</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lineasDetalle.map(({ linea, campos }) => {
                      const descCampo = campos.get('descripcion');
                      const codCampo = campos.get('codigo_externo');
                      const undCampo = campos.get('unidad_medida');
                      const cantCampo = campos.get('cantidad');
                      const puCampo = campos.get('precio_unitario');
                      const vtCampo = campos.get('valor_total');
                      const homo = homoPorLinea.get(linea);
                      const esNoInventariable = Boolean(homo?.omitir_kardex || homo?.estado === 'NO_INVENTARIABLE');
                      const alternandoEsta = togglingLinea === linea;
                      const descVal = descCampo ? valorEfectivo(descCampo) : '';
                      const codVal = codCampo ? valorEfectivo(codCampo) : '';
                      const undVal = undCampo ? valorEfectivo(undCampo) : 'NIU';

                      return (
                        <tr
                          key={linea}
                          className={esNoInventariable ? 'bg-slate-50/75 text-slate-500' : 'hover:bg-slate-50/70'}
                        >
                          <td className="py-2 px-2 font-mono text-slate-500 align-top">{linea}</td>
                          <td className="py-2 px-2 align-top space-y-1 max-w-[230px]">
                            <div className="font-medium text-slate-800 break-words">
                              {descVal || <span className="text-rose-600 italic">Sin descripción</span>}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              {codVal || 'Sin código'} · {undVal}
                            </div>
                            {esEditable && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {CAMPOS_DETALLE_ORDEN.map((nombre) => {
                                  const cf = campos.get(nombre);
                                  if (!cf) return null;
                                  const enEd = editCampoId === cf.id;
                                  if (enEd) {
                                    return (
                                      <div key={cf.id} className="flex items-center gap-1 w-full bg-indigo-50 p-1 rounded">
                                        <span className="text-[10px] font-semibold text-indigo-800 shrink-0">
                                          {ETIQUETA_CAMPO[nombre] || nombre}:
                                        </span>
                                        <Input
                                          value={editValor}
                                          onChange={(e) => setEditValor(e.target.value)}
                                          className="h-6 text-xs px-1.5 flex-1"
                                        />
                                        <button
                                          type="button"
                                          disabled={guardandoCampo}
                                          onClick={() => guardarCorreccion(cf.id)}
                                          className="text-emerald-600"
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                        </button>
                                        <button type="button" onClick={() => setEditCampoId(null)} className="text-slate-400">
                                          <X className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    );
                                  }
                                  return (
                                    <button
                                      key={cf.id}
                                      type="button"
                                      onClick={() => {
                                        setEditCampoId(cf.id);
                                        setEditValor(valorEfectivo(cf));
                                      }}
                                      className="rounded border border-slate-200 bg-slate-50 hover:bg-indigo-50 px-1.5 py-0.5 text-[10px] text-slate-600 hover:text-indigo-700"
                                      title={`Editar ${ETIQUETA_CAMPO[nombre] || nombre}`}
                                    >
                                      {ETIQUETA_CAMPO[nombre] || nombre}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right font-mono align-top">
                            {cantCampo ? formatearDecimal(valorEfectivo(cantCampo), { min: 2, max: 4 }) : '—'}
                          </td>
                          <td className="py-2 px-2 text-right font-mono align-top">
                            {puCampo ? formatearDecimal(valorEfectivo(puCampo), { min: 2, max: 4 }) : '—'}
                          </td>
                          <td className="py-2 px-2 text-right font-mono font-semibold align-top">
                            {vtCampo ? formatearDecimal(valorEfectivo(vtCampo)) : '—'}
                          </td>
                          <td className="py-2 px-2 align-top">
                            {esNoInventariable ? (
                              <div className="space-y-1">
                                <Badge variant="neutral">No inventariable</Badge>
                                <div className="text-[10px] text-slate-500">
                                  Omitida de Kardex (mantiene total)
                                </div>
                                {esEditable && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={alternandoEsta}
                                    className="h-6 px-2 text-[11px]"
                                    onClick={() => void handleToggleOmitirKardex(linea, false)}
                                  >
                                    {alternandoEsta && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                                    Incluir en Kardex
                                  </Button>
                                )}
                              </div>
                            ) : homo?.estado === 'HOMOLOGADA' ? (
                              <div className="space-y-1">
                                <Badge variant="success">Homologado</Badge>
                                <div className="text-[10px] font-mono text-slate-600">{homo.producto_codigo}</div>
                                {esEditable && (
                                  <button
                                    type="button"
                                    disabled={alternandoEsta}
                                    onClick={() => void handleToggleOmitirKardex(linea, true)}
                                    className="block text-[10px] text-slate-500 hover:text-slate-800 underline disabled:opacity-50"
                                    title="Marcar esta línea como servicio o gasto que no mueve Kardex"
                                  >
                                    {alternandoEsta ? 'Actualizando…' : 'No mueve Kardex'}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <Badge variant="warning">Pendiente</Badge>
                                {!soloConsulta && (
                                  <div className="flex flex-wrap items-center gap-1">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-6 px-2 text-[11px]"
                                      onClick={() =>
                                        onAbrirModalHomologacion({
                                          capturaId: captura.id,
                                          terceroId: captura.homologacion?.proveedor?.tercero_id ?? null,
                                          proveedorLabel:
                                            captura.homologacion?.proveedor?.razon_social ||
                                            captura.homologacion?.proveedor?.nombre ||
                                            captura.homologacion?.proveedor?.documento ||
                                            'Proveedor del comprobante',
                                          codigoExterno: codVal,
                                          descripcionExterna: descVal,
                                          unidadExterna: undVal,
                                        })
                                      }
                                    >
                                      <Link2 className="h-3 w-3 mr-1" /> Homologar
                                    </Button>
                                    {esEditable && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={alternandoEsta}
                                        className="h-6 px-2 text-[11px] text-slate-600 hover:bg-slate-100"
                                        onClick={() => void handleToggleOmitirKardex(linea, true)}
                                        title="Marcar como servicio/gasto que no mueve Kardex (conserva el total del comprobante)"
                                      >
                                        {alternandoEsta && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                                        No mueve Kardex
                                      </Button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Barra de acciones */}
            {!soloConsulta && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
                <div className="flex items-center gap-2">
                  {esAdmin && captura.documento_estado !== 'CONFIRMADO' && (
                    <Select
                      value={almacenId}
                      onChange={(e) => onCambiarAlmacenId(e.target.value ? Number(e.target.value) : '')}
                      className="h-8 text-xs w-44"
                      aria-label="Almacén para confirmar"
                    >
                      <option value="">Almacén por defecto</option>
                      {almacenes.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.codigo} - {a.nombre}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {puedeDescartar && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => onSolicitarDescartar(captura)}
                      className="text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Descartar
                    </Button>
                  )}

                  {captura.documento_id === null && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={generandoBorrador || confirmando}
                      onClick={() => onGenerarBorrador(captura.id)}
                    >
                      {generandoBorrador && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                      Solo generar borrador
                    </Button>
                  )}

                  {esAdmin && captura.documento_estado !== 'CONFIRMADO' && (
                    <Button
                      type="button"
                      variant="success"
                      size="sm"
                      disabled={!op?.puede_confirmar || confirmando || generandoBorrador}
                      onClick={() => onConfirmarDirecto(captura.id)}
                      title={
                        op?.puede_confirmar
                          ? 'Aprobar y confirmar directamente en Kardex Valorizado'
                          : op?.motivos?.[0] || 'Complete las correcciones u homologaciones pendientes'
                      }
                    >
                      {confirmando ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                      )}
                      Aprobar y Confirmar en Kardex
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </CardContent>

      {pantallaCompleta &&
        previewUrl &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <div
              className="fixed inset-0 bg-slate-950/80 backdrop-blur-xs"
              onClick={() => setPantallaCompleta(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 w-full max-w-6xl h-[90vh] rounded-xl bg-white shadow-2xl flex flex-col overflow-hidden">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 bg-slate-50">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  {previewTipo === 'pdf' ? <FileText className="h-4 w-4 text-rose-600" /> : <ImageIcon className="h-4 w-4 text-emerald-600" />}
                  <span>Comprobante original · {op?.resumen?.serie_numero || `#${captura.id}`}</span>
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => setPantallaCompleta(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex-1 bg-slate-100 overflow-auto flex items-center justify-center p-2">
                {previewTipo === 'pdf' ? (
                  <iframe src={previewUrl} title="PDF pantalla completa" className="w-full h-full bg-white rounded" />
                ) : (
                  <img
                    src={previewUrl}
                    alt="Comprobante ampliado"
                    style={{ transform: `rotate(${rotacion}deg)` }}
                    className="max-w-full max-h-full object-contain"
                  />
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </Card>
  );
};
