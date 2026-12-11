import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Link2, Loader2, RefreshCw, ScanLine, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/useAuth';
import { useSoloConsulta } from '../../hooks/useSoloConsulta';
import { useToast } from '../../context/useToast';
import { useConfirm } from '../../context/useConfirm';
import {
  aprobarYConfirmarCapturas,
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
import { esTrabajoCapturaActivo, type SemaforoFiltro } from '../../utils/capturaArchivos';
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
  const [errorMsg, setErrorMsgState] = useState<string | null>(null);
  const [successMsg, setSuccessMsgState] = useState<string | null>(null);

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

  // Bandeja & selección
  const [filtroSemaforo, setFiltroSemaforo] = useState<SemaforoFiltro>('TODOS');
  const [busqueda, setBusqueda] = useState('');
  const [seleccionadosIds, setSeleccionadosIds] = useState<number[]>([]);
  const [confirmandoIds, setConfirmandoIds] = useState<number[]>([]);
  const [generandoBorrador, setGenerandoBorrador] = useState(false);

  // Subida en lote / polling
  const [trabajoActivo, setTrabajoActivo] = useState<TrabajoCapturaLote | null>(null);
  const [ultimoResumen, setUltimoResumen] = useState<ResumenLoteMixto | null>(null);

  // Modales
  const [modalHomoOpen, setModalHomoOpen] = useState(false);
  const [modalHomoCtx, setModalHomoCtx] = useState<ContextoHomologacionModal | null>(null);
  const [descartarTarget, setDescartarTarget] = useState<DocumentoCaptura | null>(null);
  const [descartando, setDescartando] = useState(false);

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
    if (!trabajoActivoId) return;
    let cancelado = false;
    const timer = window.setInterval(async () => {
      try {
        const actualizado = await obtenerTrabajoCaptura(trabajoActivoId);
        if (cancelado) return;
        setTrabajoActivo(actualizado);
        if (actualizado.estado === 'COMPLETADO') {
          window.clearInterval(timer);
          setTrabajoActivo(null);
          if (actualizado.resumen && 'resultados' in actualizado.resumen) {
            setUltimoResumen(actualizado.resumen as ResumenLoteMixto);
          }
          setSuccessMsg('Lote de comprobantes procesado exitosamente.');
          await cargarTodo();
        } else if (actualizado.estado === 'ERROR') {
          window.clearInterval(timer);
          setTrabajoActivo(null);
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
  }, [trabajoActivoId, cargarTodo, setErrorMsg, setSuccessMsg]);

  const abrirCaptura = useCallback(async (id: number) => {
    setErrorMsg(null);
    try {
      const det = await obtenerCapturaDetalle(id);
      setCapturaDetalle(det);
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo cargar el detalle del comprobante.').join(' '));
    }
  }, [setErrorMsg]);

  const refrescarBandejaYDetalle = useCallback(
    async (capturaId?: number) => {
      const [caps, eqs] = await Promise.all([obtenerCapturas(), obtenerEquivalencias()]);
      setCapturas(caps);
      setEquivalencias(eqs);
      if (capturaId) {
        const det = await obtenerCapturaDetalle(capturaId);
        setCapturaDetalle(det);
      }
    },
    []
  );

  const handleSubirLote = async (archivos: File[]) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubiendo(true);
    try {
      const res = await subirLoteCapturas(archivos);
      if (res.modo === 'ASINCRONO') {
        setTrabajoActivo(res.trabajo);
        setSuccessMsg(
          `Lote #${res.trabajo_id} encolado para extracción IA en segundo plano. Puedes seguir trabajando mientras avanza.`
        );
      } else {
        setUltimoResumen(res);
        await refrescarBandejaYDetalle(res.ultima_captura_id ?? undefined);
        setSuccessMsg(`Lote procesado: ${res.nuevos} nuevo(s), ${res.duplicados} reutilizado(s), ${res.errores} con error.`);
      }
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'Error al subir los comprobantes.').join(' '));
    } finally {
      setSubiendo(false);
    }
  };

  const handleConfirmarKardex = async (ids: number[]) => {
    if (ids.length === 0 || !esAdmin || soloConsulta) return;
    const msg =
      ids.length === 1
        ? '¿Aprobar revisión y confirmar este comprobante directamente en el Kardex Valorizado?'
        : `¿Aprobar revisión y confirmar ${ids.length} comprobantes directamente en el Kardex Valorizado?`;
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
        setErrorMsg(
          erroresRes.map((e) => `Captura #${e.captura_id}: ${e.detalle}`).join(' | ')
        );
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
    try {
      await eliminarCaptura(descartarTarget.id);
      if (capturaDetalle?.id === descartarTarget.id) setCapturaDetalle(null);
      setSeleccionadosIds((prev) => prev.filter((id) => id !== descartarTarget.id));
      setSuccessMsg(`Captura #${descartarTarget.id} descartada.`);
      setDescartarTarget(null);
      await refrescarBandejaYDetalle();
    } catch (err) {
      setErrorMsg(mensajesDeErrorApi(err, 'No se pudo descartar la captura.').join(' '));
    } finally {
      setDescartando(false);
    }
  };

  const toggleSeleccion = (id: number) => {
    setSeleccionadosIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const seleccionarTodosListos = () => {
    const listos = capturas.filter((c) => c.estado_operativo?.puede_confirmar).map((c) => c.id);
    setSeleccionadosIds(listos);
  };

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
            trabajoActivo={trabajoActivo}
            ultimoResumen={ultimoResumen}
            onSubirArchivos={handleSubirLote}
            onAbrirCaptura={(id) => void abrirCaptura(id)}
            onCerrarResumen={() => setUltimoResumen(null)}
          />

          <TablaBandejaCapturas
            capturas={capturas}
            seleccionadaId={capturaDetalle?.id ?? null}
            seleccionadosIds={seleccionadosIds}
            filtroSemaforo={filtroSemaforo}
            busqueda={busqueda}
            almacenes={almacenes}
            almacenId={almacenId}
            soloConsulta={soloConsulta}
            esAdmin={esAdmin}
            confirmandoIds={confirmandoIds}
            onCambiarFiltroSemaforo={setFiltroSemaforo}
            onCambiarBusqueda={setBusqueda}
            onCambiarAlmacenId={setAlmacenId}
            onToggleSeleccion={toggleSeleccion}
            onSeleccionarTodosListos={seleccionarTodosListos}
            onLimpiarSeleccion={() => setSeleccionadosIds([])}
            onAbrirCaptura={(id) => void abrirCaptura(id)}
            onConfirmarSeleccionados={handleConfirmarKardex}
            onSolicitarDescartar={setDescartarTarget}
          />

          {capturaDetalle && (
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
            />
          )}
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
