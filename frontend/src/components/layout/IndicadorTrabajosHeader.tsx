import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/useAuth';
import { useToast } from '../../context/useToast';
import { listarTrabajosImportacion } from '../../api/importacion';
import { listarTrabajosCaptura } from '../../api/captura';
import {
  EVENTO_TRABAJOS_ACTUALIZADOS,
  detectarTrabajosFinalizados,
  esTrabajoActivo,
  etiquetaResumenTrabajos,
  rutaDestinoTrabajo,
  tituloTipoTrabajo,
  type ResumenTrabajoGlobal,
} from '../../utils/trabajosGlobal';

const INTERVALO_ACTIVO_MS = 3000;

export const IndicadorTrabajosHeader: React.FC = () => {
  const { usuario, empresaActiva } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const [activos, setActivos] = useState<ResumenTrabajoGlobal[]>([]);
  const activosPreviosRef = useRef<Set<number>>(new Set());
  const empresaConsultadaRef = useRef<number | null>(null);
  const rutaActualRef = useRef(location.pathname);

  useEffect(() => {
    rutaActualRef.current = location.pathname;
  }, [location.pathname]);

  const empresaId = empresaActiva?.id ?? null;
  const esAdmin = Boolean(usuario?.es_admin_global || empresaActiva?.rol === 'ADMIN');

  const consultarTrabajos = useCallback(async () => {
    if (!empresaId) return;
    try {
      const lista: ResumenTrabajoGlobal[] = esAdmin
        ? await listarTrabajosImportacion()
        : await listarTrabajosCaptura();

      if (empresaConsultadaRef.current !== empresaId) {
        empresaConsultadaRef.current = empresaId;
        activosPreviosRef.current = new Set();
      }

      const finalizados = detectarTrabajosFinalizados(activosPreviosRef.current, lista);
      for (const job of finalizados) {
        const rutaJob = rutaDestinoTrabajo(job.tipo);
        if (rutaActualRef.current !== rutaJob) {
          const titulo = tituloTipoTrabajo(job.tipo);
          if (job.estado === 'COMPLETADO') {
            toast.success(`${titulo} finalizó correctamente.`, { titulo });
          } else if (job.estado === 'CANCELADO') {
            toast.info(`${titulo} fue cancelada.`, { titulo });
          } else {
            toast.error(job.error_detalle || `${titulo} finalizó con error.`, { titulo });
          }
        }
      }

      const siguientesActivos = lista.filter((t) => esTrabajoActivo(t.estado));
      activosPreviosRef.current = new Set(siguientesActivos.map((t) => t.id));
      setActivos(siguientesActivos);
    } catch {
      // Fallo silencioso: este indicador es auxiliar y no debe interrumpir la navegación
    }
  }, [empresaId, esAdmin, toast]);

  useEffect(() => {
    if (!empresaId) {
      activosPreviosRef.current = new Set();
      empresaConsultadaRef.current = null;
      return;
    }

    const timerInicial = window.setTimeout(() => {
      void consultarTrabajos();
    }, 0);

    const onEvento = () => {
      void consultarTrabajos();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void consultarTrabajos();
      }
    };

    window.addEventListener(EVENTO_TRABAJOS_ACTUALIZADOS, onEvento);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearTimeout(timerInicial);
      window.removeEventListener(EVENTO_TRABAJOS_ACTUALIZADOS, onEvento);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [empresaId, consultarTrabajos]);

  useEffect(() => {
    if (!empresaId || activos.length === 0) return;
    const interval = window.setInterval(() => {
      void consultarTrabajos();
    }, INTERVALO_ACTIVO_MS);
    return () => window.clearInterval(interval);
  }, [empresaId, activos.length, consultarTrabajos]);

  if (!empresaId || activos.length === 0) return null;

  const destino = rutaDestinoTrabajo(activos[0].tipo);
  const texto = etiquetaResumenTrabajos(activos);

  return (
    <button
      type="button"
      onClick={() => navigate(destino)}
      title={`${texto} — Clic para abrir seguimiento`}
      aria-label={texto}
      className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50/90 hover:bg-indigo-100 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 shadow-2xs transition-colors cursor-pointer shrink-0 max-w-[200px]"
    >
      <Loader2 className="h-3 w-3 animate-spin shrink-0 text-indigo-600" />
      <span className="truncate">{texto}</span>
    </button>
  );
};
