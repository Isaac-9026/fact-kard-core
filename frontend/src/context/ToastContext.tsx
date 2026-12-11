import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import {
  DURACION_TOAST_MS,
  agregarAHistorialToast,
  agregarToastALista,
  contarNoLeidosHistorial,
  marcarHistorialLeido,
  normalizarMensajesToast,
  removerToastDeLista,
  type ItemHistorialToast,
  type ItemToast,
  type OpcionesToast,
  type TipoToast,
} from '../utils/notificaciones';
import { mensajesDeErrorApi } from '../utils/errores';
import {
  ToastContext,
  ToastHistoryContext,
  type ToastApi,
  type ToastHistoryApi,
} from './useToast';

const ESTILOS_TOAST: Record<
  TipoToast,
  { contenedor: string; icono: React.ReactNode; tituloDefecto: string }
> = {
  success: {
    contenedor: 'border-emerald-200 border-l-4 border-l-emerald-600 bg-white text-slate-800',
    icono: <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />,
    tituloDefecto: 'Operación completada',
  },
  error: {
    contenedor: 'border-rose-300 border-l-4 border-l-rose-600 bg-white text-slate-900',
    icono: <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />,
    tituloDefecto: 'No se pudo completar la operación',
  },
  warning: {
    contenedor: 'border-amber-200 border-l-4 border-l-amber-500 bg-white text-slate-900',
    icono: <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />,
    tituloDefecto: 'Atención',
  },
  info: {
    contenedor: 'border-indigo-200 border-l-4 border-l-indigo-600 bg-white text-slate-800',
    icono: <Info className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" aria-hidden="true" />,
    tituloDefecto: 'Información',
  },
};

const TarjetaToast: React.FC<{
  item: ItemToast;
  onDismiss: (id: number) => void;
}> = ({ item, onDismiss }) => {
  const [pausado, setPausado] = useState(false);

  useEffect(() => {
    if (item.persistente || pausado) return;
    const timer = window.setTimeout(() => {
      onDismiss(item.id);
    }, item.duracionMs);
    return () => window.clearTimeout(timer);
  }, [item.id, item.duracionMs, item.persistente, pausado, onDismiss]);

  const estilo = ESTILOS_TOAST[item.tipo];
  const esError = item.tipo === 'error';

  return (
    <div
      role={esError ? 'alert' : 'status'}
      aria-live={esError ? 'assertive' : 'polite'}
      onMouseEnter={() => setPausado(true)}
      onMouseLeave={() => setPausado(false)}
      className={`pointer-events-auto rounded-lg border shadow-lg px-3.5 py-3 text-xs flex items-start gap-2.5 animate-in slide-in-from-right-4 fade-in duration-150 ${estilo.contenedor}`}
    >
      {estilo.icono}
      <div className="min-w-0 flex-1 space-y-1">
        {(item.titulo || item.mensajes.length > 1) && (
          <p className="font-semibold text-slate-900 leading-snug">
            {item.titulo || estilo.tituloDefecto}
          </p>
        )}
        {item.mensajes.length === 1 ? (
          <p className="leading-relaxed break-words whitespace-pre-line text-slate-700">
            {item.mensajes[0]}
          </p>
        ) : (
          <ul className="list-disc pl-4 space-y-0.5 leading-relaxed break-words text-slate-700 max-h-40 overflow-y-auto">
            {item.mensajes.map((msg, idx) => (
              <li key={idx}>{msg}</li>
            ))}
          </ul>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        className="text-slate-400 hover:text-slate-700 shrink-0 rounded p-0.5 transition-colors"
        aria-label="Cerrar notificación"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

export const ToastProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ItemToast[]>([]);
  const [historial, setHistorial] = useState<ItemHistorialToast[]>([]);
  const seqRef = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => removerToastDeLista(prev, id));
  }, []);

  const clear = useCallback(() => {
    setToasts([]);
  }, []);

  const marcarLeido = useCallback(() => {
    setHistorial((prev) => marcarHistorialLeido(prev));
  }, []);

  const limpiarHistorial = useCallback(() => {
    setHistorial([]);
  }, []);

  const push = useCallback(
    (tipo: TipoToast, entrada: string | string[], opciones?: OpcionesToast): number => {
      const mensajes = normalizarMensajesToast(entrada);
      if (mensajes.length === 0) return 0;
      const id = seqRef.current++;
      const persistente = Boolean(
        opciones?.persistente ?? (tipo === 'error' && mensajes.length > 2)
      );
      const duracionMs =
        opciones?.duracionMs ??
        (tipo === 'error' && mensajes.length > 1 ? 11000 : DURACION_TOAST_MS[tipo]);

      const ahora = new Date();
      const creadoEn = [ahora.getHours(), ahora.getMinutes(), ahora.getSeconds()]
        .map((v) => String(v).padStart(2, '0'))
        .join(':');

      setToasts((prev) =>
        agregarToastALista(prev, {
          id,
          tipo,
          titulo: opciones?.titulo,
          mensajes,
          duracionMs,
          persistente,
        })
      );
      setHistorial((prev) =>
        agregarAHistorialToast(prev, {
          id,
          tipo,
          titulo: opciones?.titulo,
          mensajes,
          creadoEn,
          leido: false,
        })
      );
      return id;
    },
    []
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (m, opt) => push('success', m, opt),
      info: (m, opt) => push('info', m, opt),
      warning: (m, opt) => push('warning', m, opt),
      error: (m, opt) => push('error', m, opt),
      apiError: (err, fallback, titulo) =>
        push('error', mensajesDeErrorApi(err, fallback), { titulo }),
      dismiss,
      clear,
    }),
    [push, dismiss, clear]
  );

  const conteo = useMemo(() => contarNoLeidosHistorial(historial), [historial]);
  const historyApi = useMemo<ToastHistoryApi>(
    () => ({
      historial,
      noLeidos: conteo.total,
      erroresNoLeidos: conteo.errores,
      marcarLeido,
      limpiarHistorial,
    }),
    [historial, conteo.total, conteo.errores, marcarLeido, limpiarHistorial]
  );

  return (
    <ToastHistoryContext.Provider value={historyApi}>
      <ToastContext.Provider value={api}>
        {children}
        {typeof document !== 'undefined' &&
          toasts.length > 0 &&
          createPortal(
            <div
              aria-label="Notificaciones del sistema"
              className="fixed top-4 right-4 z-[200] flex flex-col gap-2.5 w-[calc(100vw-2rem)] max-w-md pointer-events-none"
            >
              {toasts.map((item) => (
                <TarjetaToast key={item.id} item={item} onDismiss={dismiss} />
              ))}
            </div>,
            document.body
          )}
      </ToastContext.Provider>
    </ToastHistoryContext.Provider>
  );
};
