import { createContext, useContext } from 'react';

export interface OpcionesConfirmacion {
  titulo: string;
  descripcion: string;
  textoConfirmar?: string;
  textoCancelar?: string;
  variante?: 'primary' | 'success' | 'danger';
}

export type ConfirmFn = (opciones: OpcionesConfirmacion) => Promise<boolean>;

export const ConfirmContext = createContext<ConfirmFn | undefined>(undefined);

export const useConfirm = (): ConfirmFn => {
  const context = useContext(ConfirmContext);
  if (!context) {
    throw new Error('useConfirm debe ser utilizado dentro de un ConfirmProvider');
  }
  return context;
};
