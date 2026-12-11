import { createContext, useContext } from 'react';
import type { ItemHistorialToast, OpcionesToast } from '../utils/notificaciones';

export interface ToastApi {
  success: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  info: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  warning: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  error: (mensaje: string | string[], opciones?: OpcionesToast) => number;
  apiError: (err: unknown, fallback: string, titulo?: string) => number;
  dismiss: (id: number) => void;
  clear: () => void;
}

export interface ToastHistoryApi {
  historial: ItemHistorialToast[];
  noLeidos: number;
  erroresNoLeidos: number;
  marcarLeido: () => void;
  limpiarHistorial: () => void;
}

export const ToastContext = createContext<ToastApi | undefined>(undefined);
export const ToastHistoryContext = createContext<ToastHistoryApi | undefined>(undefined);

export const useToast = (): ToastApi => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast debe ser utilizado dentro de un ToastProvider');
  }
  return context;
};

export const useToastHistory = (): ToastHistoryApi => {
  const context = useContext(ToastHistoryContext);
  if (!context) {
    throw new Error('useToastHistory debe ser utilizado dentro de un ToastProvider');
  }
  return context;
};
