import { createContext, useContext } from 'react';
import type { OpcionesToast } from '../utils/notificaciones';

export interface ToastApi {
  success: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  info: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  warning: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  error: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  apiError: (err: unknown, fallback: string, titulo?: string) => number;
  dismiss: (id: number) => void;
  clear: () => void;
}

export const ToastContext = createContext<ToastApi | undefined>(undefined);

export const useToast = (): ToastApi => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast debe ser utilizado dentro de un ToastProvider');
  }
  return context;
};
