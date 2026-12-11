import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, HelpCircle, X } from 'lucide-react';
import { Button } from '../components/ui/button';
import { ConfirmContext, type ConfirmFn, type OpcionesConfirmacion } from './useConfirm';

interface EstadoDialogo {
  opciones: OpcionesConfirmacion;
  resolver: (valor: boolean) => void;
}

export const ConfirmProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [dialogo, setDialogo] = useState<EstadoDialogo | null>(null);
  const dialogoRef = useRef<EstadoDialogo | null>(null);

  const cerrar = useCallback((resultado: boolean) => {
    const actual = dialogoRef.current;
    dialogoRef.current = null;
    setDialogo(null);
    if (actual) {
      actual.resolver(resultado);
    }
  }, []);

  const confirmar = useCallback<ConfirmFn>((opciones) => {
    if (dialogoRef.current) {
      dialogoRef.current.resolver(false);
    }
    return new Promise<boolean>((resolve) => {
      const nuevo = { opciones, resolver: resolve };
      dialogoRef.current = nuevo;
      setDialogo(nuevo);
    });
  }, []);

  useEffect(() => {
    if (!dialogo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cerrar(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialogo, cerrar]);

  const variante = dialogo?.opciones.variante ?? 'primary';
  const botonVariant =
    variante === 'danger' ? 'destructive' : variante === 'success' ? 'success' : 'primary';

  return (
    <ConfirmContext.Provider value={confirmar}>
      {children}
      {typeof document !== 'undefined' &&
        dialogo &&
        createPortal(
          <div
            data-confirm-dialog="true"
            className="fixed inset-0 z-[150] flex items-center justify-center p-4"
          >
            <div
              className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs animate-in fade-in duration-150"
              onClick={() => cerrar(false)}
              aria-hidden="true"
            />
            <section
              role="dialog"
              aria-modal="true"
              aria-label={dialogo.opciones.titulo}
              className="relative z-10 w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
            >
              <div className="flex items-start gap-3 p-5">
                <div
                  className={`p-2 rounded-lg shrink-0 ${
                    variante === 'danger'
                      ? 'bg-rose-100 text-rose-700'
                      : variante === 'success'
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-indigo-100 text-indigo-700'
                  }`}
                >
                  {variante === 'danger' ? (
                    <AlertTriangle className="h-5 w-5" />
                  ) : variante === 'success' ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <HelpCircle className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                    {dialogo.opciones.titulo}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line">
                    {dialogo.opciones.descripcion}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => cerrar(false)}
                  className="text-slate-400 hover:text-slate-700 shrink-0"
                  aria-label="Cerrar confirmación"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex items-center justify-end gap-2 px-5 py-3 bg-slate-50 border-t border-slate-100">
                <Button type="button" variant="outline" size="sm" onClick={() => cerrar(false)}>
                  {dialogo.opciones.textoCancelar || 'Cancelar'}
                </Button>
                <Button type="button" variant={botonVariant} size="sm" onClick={() => cerrar(true)}>
                  {dialogo.opciones.textoConfirmar || 'Confirmar'}
                </Button>
              </div>
            </section>
          </div>,
          document.body
        )}
    </ConfirmContext.Provider>
  );
};
