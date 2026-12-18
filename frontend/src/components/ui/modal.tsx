import * as React from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '../../lib/utils'
import { ConfirmContext } from '../../context/useConfirm'

export interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title?: React.ReactNode
  description?: React.ReactNode
  icon?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '7xl'
  className?: string
  /** Si es false, hacer clic fuera del modal no lo cierra (protege formularios largos). */
  closeOnBackdrop?: boolean
  /** Si es false, la tecla Escape no cierra el modal. */
  closeOnEscape?: boolean
  /** Si es true, pide confirmación antes de cerrar cuando hay cambios sin guardar. */
  confirmOnClose?: boolean
  confirmCloseMessage?: string
}

const maxWidthMap = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
  '5xl': 'max-w-5xl',
  // formularios maestro-detalle anchos (comprobantes); en móvil sigue siendo w-full.
  '7xl': 'max-w-7xl',
}

let modalesAbiertosCount = 0

export function Modal({
  isOpen,
  onClose,
  title,
  description,
  icon,
  children,
  footer,
  maxWidth = 'lg',
  className,
  closeOnBackdrop = true,
  closeOnEscape = true,
  confirmOnClose = false,
  confirmCloseMessage = 'Hay cambios en curso. ¿Desea cerrar y descartarlos?',
}: ModalProps) {
  const confirm = React.useContext(ConfirmContext)

  const intentarCerrar = React.useCallback(async () => {
    if (!confirmOnClose || !confirm) {
      onClose()
      return
    }
    const ok = await confirm({
      titulo: 'Descartar cambios',
      descripcion: confirmCloseMessage,
      textoConfirmar: 'Cerrar sin guardar',
      textoCancelar: 'Seguir editando',
      variante: 'danger',
    })
    if (ok) onClose()
  }, [confirm, confirmCloseMessage, confirmOnClose, onClose])

  React.useEffect(() => {
    if (!isOpen) return
    modalesAbiertosCount += 1
    if (modalesAbiertosCount === 1) {
      document.body.style.overflow = 'hidden'
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !closeOnEscape) return
      if (document.querySelector('[data-confirm-dialog="true"]')) return
      void intentarCerrar()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      modalesAbiertosCount = Math.max(0, modalesAbiertosCount - 1)
      if (modalesAbiertosCount === 0) {
        document.body.style.overflow = 'unset'
      }
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen, closeOnEscape, intentarCerrar])

  if (!isOpen) return null

  const contenido = (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs transition-opacity animate-in fade-in motion-reduce:animate-none"
        onClick={closeOnBackdrop ? () => void intentarCerrar() : undefined}
        aria-hidden="true"
      />

      {/* Modal Dialog */}
      <div
        className={cn(
          'relative w-full rounded-xl bg-white border border-slate-200 shadow-xl z-10 overflow-hidden flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150 motion-reduce:animate-none',
          maxWidthMap[maxWidth] || 'max-w-lg',
          className
        )}
        role="dialog"
        aria-modal="true"
      >
        {/* Header */}
        {(title || icon) && (
          <div className="flex items-start justify-between p-5 border-b border-slate-100 bg-slate-50/50 shrink-0">
            <div className="flex items-center gap-3">
              {icon && (
                <div
                  className="h-9 w-9 rounded-lg border border-black/5 flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: 'var(--tenant-dash-accent-soft, #eef2ff)',
                    color: 'var(--tenant-dash-accent-text, #4f46e5)',
                  }}
                >
                  {icon}
                </div>
              )}
              <div>
                <h3 className="text-base font-semibold text-slate-900 leading-snug">{title}</h3>
                {description && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void intentarCerrar()}
              className="text-slate-400 hover:text-slate-600 rounded-md p-1 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Cerrar modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 min-w-0 text-sm text-slate-700">{children}</div>

        {/* Footer */}
        {footer && (
          <div className="flex items-center justify-end gap-2.5 p-4 border-t border-slate-100 bg-slate-50/50 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(contenido, document.body) : contenido
}

export const Dialog = Modal
