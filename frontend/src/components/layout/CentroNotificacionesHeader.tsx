import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Trash2,
} from 'lucide-react';
import { useToastHistory } from '../../context/useToast';
import type { ItemHistorialToast, TipoToast } from '../../utils/notificaciones';

const ICONOS_HISTORIAL: Record<TipoToast, React.ReactNode> = {
  success: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />,
  error: <AlertCircle className="h-3.5 w-3.5 text-rose-600 shrink-0 mt-0.5" />,
  warning: <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />,
  info: <Info className="h-3.5 w-3.5 text-indigo-600 shrink-0 mt-0.5" />,
};

const TITULO_DEFECTO: Record<TipoToast, string> = {
  success: 'Operación completada',
  error: 'Error registrado',
  warning: 'Atención',
  info: 'Información',
};

export const CentroNotificacionesHeader: React.FC = () => {
  const { historial, noLeidos, erroresNoLeidos, marcarLeido, limpiarHistorial } =
    useToastHistory();
  const [abierto, setAbierto] = useState(false);
  const [copiadoId, setCopiadoId] = useState<number | null>(null);
  const contenedorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!abierto) return;
    const onPointerDown = (e: MouseEvent) => {
      if (contenedorRef.current && !contenedorRef.current.contains(e.target as Node)) {
        setAbierto(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAbierto(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [abierto]);

  const toggle = () => {
    const proximo = !abierto;
    setAbierto(proximo);
    if (proximo && noLeidos > 0) {
      marcarLeido();
    }
  };

  const copiarItem = async (item: ItemHistorialToast) => {
    const texto = [item.titulo, ...item.mensajes].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(texto);
      setCopiadoId(item.id);
      window.setTimeout(() => setCopiadoId((actual) => (actual === item.id ? null : actual)), 1600);
    } catch {
      // El navegador puede bloquear portapapeles en contextos sin foco; no interrumpir la UI
    }
  };

  return (
    <div ref={contenedorRef} className="relative">
      <button
        type="button"
        onClick={toggle}
        title="Historial de avisos de la sesión"
        aria-label="Historial de avisos de la sesión"
        aria-expanded={abierto}
        className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200/90 bg-slate-50/70 hover:bg-slate-100 hover:text-slate-900 text-slate-600 shadow-2xs transition-colors duration-150 enabled:active:scale-[0.96] cursor-pointer"
      >
        <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
        {noLeidos > 0 && (
          <span
            className={`absolute -top-1 -right-1 flex min-w-4 h-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white shadow-xs ${
              erroresNoLeidos > 0 ? 'bg-rose-600' : 'bg-indigo-600'
            }`}
          >
            {noLeidos > 9 ? '9+' : noLeidos}
          </span>
        )}
      </button>

      {abierto && (
        <div
          role="region"
          aria-label="Avisos recientes de la sesión"
          className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-slate-200 bg-white shadow-xl z-40 overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        >
          <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-100 bg-slate-50/80">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">Avisos recientes</h3>
              <p className="text-[11px] text-slate-500">Últimos {historial.length} mensajes de la sesión</p>
            </div>
            {historial.length > 0 && (
              <button
                type="button"
                onClick={limpiarHistorial}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
              >
                <Trash2 className="h-3 w-3" /> Limpiar
              </button>
            )}
          </div>

          {historial.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No hay avisos ni errores registrados en esta sesión.
            </div>
          ) : (
            <ul className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {historial.map((item) => (
                <li key={item.id} className="px-3.5 py-2.5 hover:bg-slate-50/80 transition-colors">
                  <div className="flex items-start gap-2">
                    {ICONOS_HISTORIAL[item.tipo]}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800 truncate">
                          {item.titulo || TITULO_DEFECTO[item.tipo]}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10px] font-mono tabular-nums text-slate-400">
                            {item.creadoEn}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copiarItem(item)}
                            title="Copiar mensaje"
                            aria-label="Copiar mensaje"
                            className="rounded p-0.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            {copiadoId === item.id ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>
                      {item.mensajes.length === 1 ? (
                        <p className="text-xs text-slate-600 leading-relaxed break-words">
                          {item.mensajes[0]}
                        </p>
                      ) : (
                        <ul className="list-disc pl-4 space-y-0.5 text-xs text-slate-600">
                          {item.mensajes.map((msg, idx) => (
                            <li key={idx} className="break-words">{msg}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
