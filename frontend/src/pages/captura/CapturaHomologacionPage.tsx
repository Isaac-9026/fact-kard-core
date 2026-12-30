import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import { AlertCircle, CheckCircle2, Link2, Loader2, RefreshCw, ScanLine, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/useAuth';
import { useSoloConsulta } from '../../hooks/useSoloConsulta';
import { useToast } from '../../context/useToast';
import { useConfirm } from '../../context/useConfirm';
import {
  aprobarYConfirmarCapturas,
  cancelarTrabajoCaptura,
  descartarLoteCapturas,
  eliminarCaptura,
  generarBorradorDesdeCaptura,
  listarTrabajosCaptura,
  obtenerCapturaDetalle,
  obtenerCapturas,
  obtenerEquivalencias,
  obtenerTrabajoCaptura,
  subirLoteCapturas,
  type DocumentoCaptura,
  type ProductoEquivalencia,
  type ResumenLoteMixto,
  type TrabajoCapturaLote,
} from '../../api/captura';
import {
  getAlmacenes,
  getProductos,
  getTerceros,
  getTiposExistencia,
  getUnidadesMedida,
  type Almacen,
  type Producto,
  type Tercero,
  type TipoExistencia,
  type UnidadMedida,
} from '../../api/inventario';
import { PageHeader } from '../../components/ui/page-header';
import { Button } from '../../components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  esTrabajoCapturaActivo,
  filtrarCapturasBandeja,
  resumirColaLoteMixto,
  type OrdenCapturaBandeja,
  type SemaforoFiltro,
  type TipoFiltroCaptura,
} from '../../utils/capturaArchivos';
import { mensajesDeErrorApi } from '../../utils/errores';
import { ZonaSubidaMasiva } from './ZonaSubidaMasiva';
import { TablaBandejaCapturas } from './TablaBandejaCapturas';
import { PanelRevisionSplit } from './PanelRevisionSplit';
import { ModalHomologacionRapida, type ContextoHomologacionModal } from './ModalHomologacionRapida';
import { CatalogoEquivalenciasTab } from './CatalogoEquivalenciasTab';

export const CapturaHomologacionPage: React.FC = () => {
  const { usuario, empresaActiva } = useAuth();
  const soloConsulta = useSoloConsulta();
  const esAdmin = Boolean(usuario?.es_admin_global) || empresaActiva?.rol === 'ADMIN';
  const toast = useToast();
  const confirmar = useConfirm();

  const [activeTab, setActiveTab] = useState<'bandeja' | 'equivalencias'>('bandeja');
  const [cargando, setCargando] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  const [cancelandoSubida, setCancelandoSubida] = useState(false);
  const [cancelandoTrabajo, setCancelandoTrabajo] = useState(false);
  const [errorMsg, setErrorMsgState] = useState<string | null>(null);
  const [successMsg, setSuccessMsgState] = useState<string | null>(null);

  const abortSubidaRef = useRef<AbortController | null>(null);
  const ultimoProgresoRef = useRef<number>(0);

  const setErrorMsg = useCallback(
    (msg: string | null) => {
      setErrorMsgState(msg);
      if (msg) toast.error(msg);
    },
    [toast]
  );

  const setSuccessMsg = useCallback(
    (msg: string | null) => {
      setSuccessMsgState(msg);
      if (msg) toast.success(msg);
    },
    [toast]
  );

  // Datos principales
  const [capturas, setCapturas] = useState<DocumentoCaptura[]>([]);
  const [capturaDetalle, setCapturaDetalle] = useState<DocumentoCaptura | null>(null);
  const [equivalencias, setEquivalencias] = useState<ProductoEquivalencia[]>([]);
  const [almacenes, setAlmacenes] = useState<Almacen[]>([]);
  const [almacenId, setAlmacenId] = useState<number | ''>('');
  const [productos, setProductos] = useState<Producto[]>([]);
  const [terceros, setTerceros] = useState<Tercero[]>([]);
  const [unidadesMedida, setUnidadesMedida] = useState<UnidadMedida[]>([]);
  const [tiposExistencia, setTiposExistencia] = useState<TipoExistencia[]>([]);

  // Bandeja & selección & filtros
  const [filtroSemaforo, setFiltroSemaforo] = useState<SemaforoFiltro>('TODOS');
  const [filtroTipo, setFiltroTipo] = useState<TipoFiltroCaptura>('TODOS');
  const [orden, setOrden] = useState<OrdenCapturaBandeja>('RECIENTES');
  const [busqueda, setBusqueda] = useState('');
  const [filtroUltimoLoteIds, setFiltroUltimoLoteIds] = useState<number[] | null>(null);
  const [seleccionadosIds, setSeleccionadosIds] = useState<number[]>([]);
  const [confirmandoIds, setConfirmandoIds] = useState<number[]>([]);
  const [descartandoLote, setDescartandoLote] = useState(false);
  const [generandoBorrador, setGenerandoBorrador] = useState(false);

  // Subida en lote / polling
  const [trabajoActivo, setTrabajoActivo] = useState<TrabajoCapturaLote | null>(null);
  const [ultimoResumen, setUltimoResumen] = useState<ResumenLoteMixto | null>(null);

  // Modales
  const [modalHomoOpen, setModalHomoOpen] = useState(false);
  const [modalHomoCtx, setModalHomoCtx] = useState<ContextoHomologacionModal | null>(null);
  const [descartarTarget, setDescartarTarget] = useState<DocumentoCaptura | null>(null);
  const [descartando, setDescartando] = useState(false);

  const filtroUltimoLoteSet = useMemo(
    () => (filtroUltimoLoteIds && filtroUltimoLoteIds.length > 0 ? new Set(filtroUltimoLoteIds) : null),
    [filtroUltimoLoteIds]
  );

  const capturasExistentesIds = useMemo(() => new Set(capturas.map((c) => c.id)), [capturas]);

  const limpiarResumenTrasDescarte = useCallback((eliminadosIds: ReadonlySet<number>) => {
    setUltimoResumen((prev) => {
      if (!prev) return null;
      const resultadosActualizados = prev.resultados.map((r) =>
        r.captura_id && eliminadosIds.has(r.captura_id)
          ? { ...r, captura_id: null, detalle: 'Captura descartada de la bandeja.' }
          : r
      );
      const quedanCapturasVivas = resultadosActualizados.some((r) => r.captura_id !== null);
      const tieneOtrosResultados = prev.errores > 0 || (prev.omitidos ?? 0) > 0;
      if (!quedanCapturasVivas && !tieneOtrosResultados) {
        return null;
      }
      return {
        ...prev,
        ultima_captura_id:
          prev.ultima_captura_id && eliminadosIds.has(prev.ultima_captura_id)
            ? null
            : prev.ultima_captura_id,
        resultados: resultadosActualizados,
      };
    });
  }, []);

  const filtradas = useMemo(
    () =>
      filtrarCapturasBandeja(capturas, filtroSemaforo, busqueda, {
        tipoFiltro: filtroTipo,
        soloIds: filtroUltimoLoteSet,
        orden,
      }),
    [capturas, filtroSemaforo, busqueda, filtroTipo, filtroUltimoLoteSet, orden]
  );

  const cargarTodo = useCallback(async () => {
    if (!empresaActiva?.id) return;
    setCargando(true);
    try {
      const [caps, eqs, alms, prods, tercs, ums, tes, trabajos] = await Promise.all([
        obtenerCapturas(),
        obtenerEquivalencias(),
        getAlmacenes(),
        getProductos(),
        getTerceros({ tipo: 'proveedor' }),
        getUnidadesMedida(),
        getTiposExistencia(),
        listarTrabajosCaptura(),
      ]);
      setCapturas(caps);
      setEquivalencias(eqs);
      setAlmacenes(alms);
      setProductos(prods);
      setTerceros(tercs);
      setUnidadesMedida(ums);
      setTiposExistencia(tes);

      setAlmacenId((prev) => (prev === '' && alms.length > 0 ? alms[0].id : prev));
      const enCurso = trabajos.find((t) => esTrabajoCapturaActivo(t)) || null;
      setTrabajoActivo(enCurso);
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo cargar la bandeja de captura y homologación.').join(' '));
    } finally {
      setCargando(false);
    }
  }, [empresaActiva?.id, setErrorMsg]);

  useEffect(() => {
    let cancelado = false;
    const inicializar = async () => {
      await Promise.resolve();
      if (cancelado) return;
      setCapturaDetalle(null);
      setSeleccionadosIds([]);
      setUltimoResumen(null);
      setFiltroUltimoLoteIds(null);
      await cargarTodo();
    };
    void inicializar();
    return () => {
      cancelado = true;
    };
  }, [cargarTodo]);

  // Polling de trabajos asíncronos (CAPTURA_LOTE) cada 2 s
  const trabajoActivoId = trabajoActivo && esTrabajoCapturaActivo(trabajoActivo) ? trabajoActivo.id : null;
  useEffect(() => {
    if (!trabajoActivoId) {
      ultimoProgresoRef.current = 0;
      return;
    }
    let cancelado = false;
    const timer = window.setInterval(async () => {
      try {
        const actualizado = await obtenerTrabajoCaptura(trabajoActivoId);
        if (cancelado) return;
        setTrabajoActivo(actualizado);

        const actual = actualizado.progreso?.actual ?? 0;
        if (actualizado.estado === 'PROCESANDO' && actual - ultimoProgresoRef.current >= 3) {
          ultimoProgresoRef.current = actual;
          void obtenerCapturas().then((caps) => {
            if (!cancelado) setCapturas(caps);
          });
        }

        if (actualizado.estado === 'COMPLETADO') {
          window.clearInterval(timer);
          setTrabajoActivo(null);
          setCancelandoTrabajo(false);
          if (actualizado.resumen && 'resultados' in actualizado.resumen) {
            setUltimoResumen(actualizado.resumen as ResumenLoteMixto);
          }
          setSuccessMsg('Lote de comprobantes procesado exitosamente.');
          await cargarTodo();
        } else if (actualizado.estado === 'CANCELADO') {
          window.clearInterval(timer);
          setTrabajoActivo(null);
          setCancelandoTrabajo(false);
          if (actualizado.resumen && 'resultados' in actualizado.resumen) {
            const res = actualizado.resumen as ResumenLoteMixto;
            setUltimoResumen(res);
            toast.info(
              `Importación cancelada: ${res.total_procesados} procesado(s), ${res.omitidos ?? 0} omitido(s) sin consumo de cuota IA.`
            );
          } else {
            toast.info('Importación cancelada por el usuario.');
          }
          await cargarTodo();
        } else if (actualizado.estado === 'ERROR') {
          window.clearInterval(timer);
          setTrabajoActivo(null);
          setCancelandoTrabajo(false);
          setErrorMsg(actualizado.error_detalle || 'Error al procesar el lote de capturas.');
        }
      } catch {
        // Ignorar errores transitorios de polling
      }
    }, 2000);
    return () => {
      cancelado = true;
      window.clearInterval(timer);
    };
  }, [trabajoActivoId, cargarTodo, setErrorMsg, setSuccessMsg, toast]);

  const abrirCaptura = useCallback(
    async (id: number) => {
      setErrorMsg(null);
      try {
        const det = await obtenerCapturaDetalle(id);
        setCapturaDetalle(det);
      } catch (err) {
        setErrorMsg(mensajesDeErrorApi(err, 'No se pudo cargar el detalle del comprobante.').join(' '));
      }
    },
    [setErrorMsg]
  );

  const refrescarBandejaYDetalle = useCallback(async (capturaId?: number) => {
    const [caps, eqs] = await Promise.all([obtenerCapturas(), obtenerEquivalencias()]);
    setCapturas(caps);
    setEquivalencias(eqs);
    if (capturaId) {
      const det = await obtenerCapturaDetalle(capturaId);
      setCapturaDetalle(det);
    }
  }, []);

  const handleSubirLote = async (archivos: File[]) => {
    const resumenCola = resumirColaLoteMixto(archivos);
    if (resumenCola.requiereConfirmacionIa) {
      const detalleTipos = [
        resumenCola.xml > 0 ? `${resumenCola.xml} XML (sin cuota IA)` : null,
        resumenCola.ocr > 0 ? `${resumenCola.ocr} PDF/Imagen (consumirán IA OCR)` : null,
        resumenCola.zip > 0 ? `${resumenCola.zip} paquete(s) ZIP` : null,
      ]
        .filter(Boolean)
        .join(', ');
      const ok = await confirmar({
        titulo: 'Confirmar procesamiento masivo con IA OCR',
        descripcion: `Vas a subir ${resumenCola.total} archivo(s): ${detalleTipos}. El lote se encolará en segundo plano y podrás cancelarlo en cualquier momento antes de que procese los siguientes archivos.`,
        textoConfirmar: 'Iniciar importación',
        textoCancelar: 'Revisar lista',
        variante: 'primary',
      });
      if (!ok) return;
    }

    setErrorMsg(null);
    setSuccessMsg(null);
    setSubiendo(true);
    setCancelandoSubida(false);
    const controller = new AbortController();
    abortSubidaRef.current = controller;

    try {
      const res = await subirLoteCapturas(archivos, resumenCola.debeForzarAsincrono, controller.signal);
      if (res.modo === 'ASINCRONO') {
        setTrabajoActivo(res.trabajo);
        setSuccessMsg(
          `Lote #${res.trabajo_id} encolado para extracción IA en segundo plano. Puedes cancelarlo o seguir trabajando mientras avanza.`
        );
      } else {
        setUltimoResumen(res);
        await refrescarBandejaYDetalle(res.ultima_captura_id ?? undefined);
        setSuccessMsg(
          `Lote procesado: ${res.nuevos} nuevo(s), ${res.duplicados} reutilizado(s), ${res.errores} con error.`
        );
      }
    } catch (err) {
      if (axios.isCancel(err) || (err as { code?: string; name?: string })?.code === 'ERR_CANCELED') {
        toast.info('Subida cancelada antes de enviarse al servidor.');
      } else {
        setErrorMsg(mensajesDeErrorApi(err, 'Error al subir los comprobantes.').join(' '));
      }
    } finally {
      abortSubidaRef.current = null;
      setSubiendo(false);
      setCancelandoSubida(false);
    }
  };

  const handleCancelarSubida = () => {
    if (!abortSubidaRef.current) return;
    setCancelandoSubida(true);
    abortSubidaRef.current.abort();
  };

  const handleCancelarTrabajo = async (trabajoId: number) => {
    if (soloConsulta || cancelandoTrabajo) return;
    const ok = await confirmar({
      titulo: 'Cancelar importación masiva',
      descripcion:
        'Se detendrá el procesamiento antes del siguiente comprobante para no seguir consumiendo tu cuota de IA OCR. Los archivos ya extraídos quedarán disponibles en la bandeja para revisarlos o descartarlos en lote.',
      textoConfirmar: 'Sí, detener importación',
      textoCancelar: 'Seguir procesando',
      variante: 'danger',
    });
    if (!ok) return;

    setCancelandoTrabajo(true);
    try {
      const actualizado = await cancelarTrabajoCaptura(trabajoId);
      setTrabajoActivo(actualizado);
      if (actualizado.estado === 'CANCELADO') {
        setTrabajoActivo(null);
        setCancelandoTrabajo(false);
        if (actualizado.resumen && 'resultados' in actualizado.resumen) {
          setUltimoResumen(actualizado.resumen as ResumenLoteMixto);
        }
        toast.info('Importación cancelada antes de iniciar (sin consumo de cuota IA).');
        await cargarTodo();
      } else {
        toast.info('Cancelación solicitada. Deteniendo lote tras finalizar el archivo en curso…');
      }
    } catch (err) {
      setCancelandoTrabajo(false);
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo cancelar el trabajo en curso.').join(' '));
    }
  };

  const handleConfirmarKardex = async (ids: number[]) => {
    if (ids.length === 0 || !esAdmin || soloConsulta) return;
    const msg =
      ids.length === 1
        ? '¿Aprobar revisión y confirmar este comprobante directamente en el Kardex Valorizado?'
        : `¿Aprobar revisión y confirmar ${ids.length} comprobantes en el Kardex Valorizado? Se ordenarán automáticamente (Compras → Ventas → NC/ND) para vincular comprobantes de origen dentro del mismo lote.`;
    const ok = await confirmar({
      titulo: 'Confirmar en Kardex Valorizado',
      descripcion: msg,
      textoConfirmar: ids.length === 1 ? 'Aprobar y Confirmar' : `Confirmar (${ids.length})`,
      variante: 'success',
    });
    if (!ok) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setConfirmandoIds(ids);
    try {
      const res = await aprobarYConfirmarCapturas(ids, almacenId === '' ? undefined : almacenId);
      const erroresRes = res.resultados.filter((r) => r.estado === 'ERROR');
      if (res.confirmados > 0) {
        setSuccessMsg(
          `${res.confirmados} comprobante(s) aprobado(s) y confirmado(s) en Kardex Valorizado.`
        );
      }
      if (erroresRes.length > 0) {
        setErrorMsg(erroresRes.map((e) => `Captura #${e.captura_id}: ${e.detalle}`).join(' | '));
      }
      setSeleccionadosIds((prev) => prev.filter((id) => !ids.includes(id)));
      const idDetalle = capturaDetalle && ids.includes(capturaDetalle.id) ? capturaDetalle.id : undefined;
      await refrescarBandejaYDetalle(idDetalle);
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo confirmar en Kardex.').join(' '));
    } finally {
      setConfirmandoIds([]);
    }
  };

  const handleDescartarLote = async (ids: number[]) => {
    if (ids.length === 0 || soloConsulta) return;
    const targets = capturas.filter((c) => ids.includes(c.id));
    const borradoresCount = targets.filter((c) => c.documento_id !== null && c.documento_estado === 'BORRADOR').length;
    const descripcion =
      borradoresCount > 0
        ? `Se eliminarán permanentemente ${ids.length} captura(s) y ${borradoresCount} borrador(es) asociado(s). Cualquier comprobante ya confirmado o con serie asignada será omitido automáticamente.`
        : `Se eliminarán permanentemente ${ids.length} captura(s) seleccionada(s) de la bandeja. Esta acción no afecta a comprobantes ya confirmados en Kardex.`;

    const ok = await confirmar({
      titulo: `Descartar ${ids.length} captura(s)`,
      descripcion,
      textoConfirmar: `Eliminar (${ids.length})`,
      variante: 'danger',
    });
    if (!ok) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setDescartandoLote(true);
    try {
      const res = await descartarLoteCapturas(ids);
      const eliminadosIds = new Set(
        res.resultados.filter((r) => r.estado === 'ELIMINADO').map((r) => r.captura_id)
      );
      setSeleccionadosIds((prev) => prev.filter((id) => !eliminadosIds.has(id)));
      if (filtroUltimoLoteIds) {
        const restantes = filtroUltimoLoteIds.filter((id) => !eliminadosIds.has(id));
        setFiltroUltimoLoteIds(restantes.length > 0 ? restantes : null);
      }
      if (capturaDetalle && eliminadosIds.has(capturaDetalle.id)) {
        setCapturaDetalle(null);
      }
      if (eliminadosIds.size > 0) {
        limpiarResumenTrasDescarte(eliminadosIds);
      }

      if (res.eliminados > 0) {
        setSuccessMsg(
          `Se descartaron ${res.eliminados} captura(s)${res.omitidos > 0 ? ` (${res.omitidos} omitida(s) por protección contable)` : ''}.`
        );
      } else if (res.omitidos > 0) {
        toast.info(`${res.omitidos} captura(s) omitida(s) porque ya estaban confirmadas o tenían serie/pagos.`);
      }
      if (res.errores > 0) {
        setErrorMsg(`${res.errores} captura(s) no pudieron eliminarse.`);
      }
      await refrescarBandejaYDetalle();
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo descartar el lote de capturas.').join(' '));
    } finally {
      setDescartandoLote(false);
    }
  };

  const handleGenerarBorrador = async (capturaId: number) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setGenerandoBorrador(true);
    try {
      const res = await generarBorradorDesdeCaptura(capturaId, almacenId === '' ? undefined : almacenId);
      setSuccessMsg(`${res.mensaje} (${res.serie_numero})`);
      await refrescarBandejaYDetalle(capturaId);
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'Error al generar el comprobante en borrador.').join(' '));
    } finally {
      setGenerandoBorrador(false);
    }
  };

  const ejecutarDescartar = async () => {
    if (!descartarTarget) return;
    setDescartando(true);
    setErrorMsg(null);
    const idDescartado = descartarTarget.id;
    const idxActual = filtradas.findIndex((c) => c.id === idDescartado);
    const siguienteEnLista =
      idxActual >= 0 ? filtradas[idxActual + 1] ?? filtradas[idxActual - 1] ?? null : null;

    try {
      await eliminarCaptura(idDescartado);
      setSeleccionadosIds((prev) => prev.filter((id) => id !== idDescartado));
      if (filtroUltimoLoteIds) {
        const restantes = filtroUltimoLoteIds.filter((id) => id !== idDescartado);
        setFiltroUltimoLoteIds(restantes.length > 0 ? restantes : null);
      }
      limpiarResumenTrasDescarte(new Set([idDescartado]));
      setSuccessMsg(`Captura #${idDescartado} descartada.`);
      setDescartarTarget(null);

      if (capturaDetalle?.id === idDescartado) {
        if (siguienteEnLista) {
          await refrescarBandejaYDetalle(siguienteEnLista.id);
        } else {
          setCapturaDetalle(null);
          await refrescarBandejaYDetalle();
        }
      } else {
        await refrescarBandejaYDetalle();
      }
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo descartar la captura.').join(' '));
    } finally {
      setDescartando(false);
    }
  };

  const toggleSeleccion = (id: number) => {
    setSeleccionadosIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const indiceDetalle = useMemo(() => {
    if (!capturaDetalle) return -1;
    return filtradas.findIndex((c) => c.id === capturaDetalle.id);
  }, [capturaDetalle, filtradas]);

  const irAnterior =
    indiceDetalle > 0 ? () => void abrirCaptura(filtradas[indiceDetalle - 1].id) : undefined;
  const irSiguiente =
    indiceDetalle >= 0 && indiceDetalle < filtradas.length - 1
      ? () => void abrirCaptura(filtradas[indiceDetalle + 1].id)
      : undefined;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Captura Masiva, Homologación y Kardex"
        description="Sube comprobantes XML, PDF, fotos o ZIPs en lote, revisa el semáforo y confirma directamente al Kardex Valorizado."
        icon={<ScanLine className="h-5 w-5" />}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => void cargarTodo()} disabled={cargando}>
            {cargando ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />}
            Actualizar
          </Button>
        }
      />

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-rose-500 hover:text-rose-800">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
            <span>{successMsg}</span>
          </div>
          <button type="button" onClick={() => setSuccessMsg(null)} className="text-emerald-500 hover:text-emerald-800">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'bandeja' | 'equivalencias')}>
        <TabsList>
          <TabsTrigger value="bandeja">
            <ScanLine className="h-3.5 w-3.5 mr-1.5" /> Bandeja de Comprobantes ({capturas.length})
          </TabsTrigger>
          <TabsTrigger value="equivalencias">
            <Link2 className="h-3.5 w-3.5 mr-1.5" /> Equivalencias Guardadas ({equivalencias.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="bandeja" className="space-y-4 mt-3">
          <ZonaSubidaMasiva
            soloConsulta={soloConsulta}
            subiendo={subiendo}
            cancelandoSubida={cancelandoSubida}
            cancelandoTrabajo={cancelandoTrabajo}
            tieneCapturas={capturas.length > 0}
            capturasExistentesIds={capturasExistentesIds}
            trabajoActivo={trabajoActivo}
            ultimoResumen={ultimoResumen}
            onSubirArchivos={handleSubirLote}
            onCancelarSubida={handleCancelarSubida}
            onCancelarTrabajo={handleCancelarTrabajo}
            onAbrirCaptura={(id) => void abrirCaptura(id)}
            onCerrarResumen={() => setUltimoResumen(null)}
            onFiltrarUltimoLote={(ids) => {
              setFiltroUltimoLoteIds(ids);
              setFiltroSemaforo('TODOS');
              setFiltroTipo('TODOS');
              setBusqueda('');
            }}
            onDescartarUltimoLote={(ids) => void handleDescartarLote(ids)}
          />

          <TablaBandejaCapturas
            capturas={capturas}
            filtradas={filtradas}
            seleccionadaId={capturaDetalle?.id ?? null}
            seleccionadosIds={seleccionadosIds}
            filtroSemaforo={filtroSemaforo}
            filtroTipo={filtroTipo}
            orden={orden}
            busqueda={busqueda}
            filtroUltimoLoteCount={filtroUltimoLoteIds?.length ?? 0}
            almacenes={almacenes}
            almacenId={almacenId}
            soloConsulta={soloConsulta}
            esAdmin={esAdmin}
            confirmandoIds={confirmandoIds}
            descartandoLote={descartandoLote}
            onCambiarFiltroSemaforo={setFiltroSemaforo}
            onCambiarFiltroTipo={setFiltroTipo}
            onCambiarOrden={setOrden}
            onCambiarBusqueda={setBusqueda}
            onLimpiarFiltroUltimoLote={() => setFiltroUltimoLoteIds(null)}
            onCambiarAlmacenId={setAlmacenId}
            onToggleSeleccion={toggleSeleccion}
            onSeleccionarIds={setSeleccionadosIds}
            onLimpiarSeleccion={() => setSeleccionadosIds([])}
            onAbrirCaptura={(id) => void abrirCaptura(id)}
            onConfirmarSeleccionados={handleConfirmarKardex}
            onDescartarSeleccionados={handleDescartarLote}
            onSolicitarDescartar={setDescartarTarget}
          />
        </TabsContent>

        <TabsContent value="equivalencias" className="mt-3">
          <CatalogoEquivalenciasTab
            equivalencias={equivalencias}
            soloConsulta={soloConsulta}
            onNuevaEquivalencia={() => {
              setModalHomoCtx({
                capturaId: 0,
                terceroId: terceros[0]?.id ?? null,
                proveedorLabel: 'Proveedor',
                codigoExterno: '',
                descripcionExterna: '',
                unidadExterna: unidadesMedida[0]?.codigo || 'NIU',
              });
              setModalHomoOpen(true);
            }}
            onRefrescar={() => refrescarBandejaYDetalle(capturaDetalle?.id)}
            onError={setErrorMsg}
            onSuccess={setSuccessMsg}
          />
        </TabsContent>
      </Tabs>

      {capturaDetalle &&
        createPortal(
          <div className="fixed inset-0 z-40 flex items-center justify-center p-2 sm:p-4">
            <div
              className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
              onClick={() => setCapturaDetalle(null)}
              aria-hidden="true"
            />
            <div className="relative z-10 w-[96vw] max-w-[1440px] h-[92vh]">
              <PanelRevisionSplit
                key={capturaDetalle.id}
                captura={capturaDetalle}
                almacenes={almacenes}
                almacenId={almacenId}
                soloConsulta={soloConsulta}
                esAdmin={esAdmin}
                confirmando={confirmandoIds.includes(capturaDetalle.id)}
                generandoBorrador={generandoBorrador}
                onCambiarAlmacenId={setAlmacenId}
                onCerrar={() => setCapturaDetalle(null)}
                onRefrescarCaptura={(id) => refrescarBandejaYDetalle(id)}
                onAbrirModalHomologacion={(ctx) => {
                  setModalHomoCtx(ctx);
                  setModalHomoOpen(true);
                }}
                onConfirmarDirecto={(id) => handleConfirmarKardex([id])}
                onGenerarBorrador={handleGenerarBorrador}
                onSolicitarDescartar={setDescartarTarget}
                onError={setErrorMsg}
                onSuccess={setSuccessMsg}
                enDrawer
                bloquearEscape={modalHomoOpen || Boolean(descartarTarget)}
                indiceActual={indiceDetalle >= 0 ? indiceDetalle : undefined}
                totalLista={indiceDetalle >= 0 ? filtradas.length : undefined}
                onAnterior={irAnterior}
                onSiguiente={irSiguiente}
              />
            </div>
          </div>,
          document.body
        )}

      {modalHomoOpen && modalHomoCtx && (
        <ModalHomologacionRapida
          key={`${modalHomoCtx.capturaId}-${modalHomoCtx.codigoExterno}-${modalHomoCtx.descripcionExterna}`}
          open={modalHomoOpen}
          contexto={modalHomoCtx}
          productos={productos}
          terceros={terceros}
          unidadesMedida={unidadesMedida}
          tiposExistencia={tiposExistencia}
          onClose={() => setModalHomoOpen(false)}
          onHomologado={async (nuevoProd) => {
            if (nuevoProd) {
              setProductos((prev) => [nuevoProd, ...prev]);
            }
            const tercs = await getTerceros({ tipo: 'proveedor' });
            setTerceros(tercs);
            setSuccessMsg('Equivalencia guardada. Las capturas pendientes de este ítem se actualizaron automáticamente.');
            await refrescarBandejaYDetalle(capturaDetalle?.id);
          }}
        />
      )}

      {descartarTarget &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
              onClick={() => !descartando && setDescartarTarget(null)}
              aria-hidden="true"
            />
            <section
              className="relative z-10 w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl space-y-3"
              role="dialog"
              aria-modal="true"
              aria-label="Confirmar descarte de captura"
            >
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-lg bg-rose-100 text-rose-700 shrink-0">
                  <Trash2 className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    {descartarTarget.documento_id ? 'Eliminar captura y su borrador' : 'Descartar captura'}
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    {descartarTarget.documento_id
                      ? `Esta captura generó el borrador ${descartarTarget.documento_serie_numero || `#${descartarTarget.documento_id}`}. Al eliminarla se descartará también el borrador asociado.`
                      : `¿Deseas descartar la captura #${descartarTarget.id}?`}
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" disabled={descartando} onClick={() => setDescartarTarget(null)}>
                  Cancelar
                </Button>
                <Button type="button" variant="destructive" size="sm" disabled={descartando} onClick={ejecutarDescartar}>
                  {descartando && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                  Eliminar
                </Button>
              </div>
            </section>
          </div>,
          document.body
        )}
    </div>
  );
};

export default CapturaHomologacionPage;
