import React from 'react';
import { RotateCcw, X } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface FiltroActivoChip {
  clave: string;
  etiqueta: string;
  valor?: string;
  onClear: () => void;
}

interface FiltrosActivosProps {
  chips: FiltroActivoChip[];
  onLimpiarTodo?: () => void;
  className?: string;
}

export const FiltrosActivos: React.FC<FiltrosActivosProps> = ({
  chips,
  onLimpiarTodo,
  className,
}) => {
  if (chips.length === 0) return null;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-1.5 text-xs', className)}
      data-testid="filtros-activos"
    >
      <span className="text-slate-500 font-medium mr-0.5">Filtros activos:</span>
      {chips.map((chip) => (
        <button
          key={chip.clave}
          type="button"
          onClick={chip.onClear}
          aria-label={`Quitar filtro ${chip.etiqueta}`}
          className="inline-flex items-center gap-1 rounded-md border border-black/5 px-2 py-0.5 text-xs transition-colors hover:brightness-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          style={{
            backgroundColor: 'var(--tenant-dash-accent-soft, #eef2ff)',
            color: 'var(--tenant-dash-accent-text, #4f46e5)',
          }}
        >
          <span>
            {chip.etiqueta}
            {chip.valor ? (
              <>
                {': '}
                <strong className="font-semibold">{chip.valor}</strong>
              </>
            ) : null}
          </span>
          <X className="h-3 w-3 shrink-0 opacity-75" />
        </button>
      ))}
      {onLimpiarTodo && (
        <button
          type="button"
          onClick={onLimpiarTodo}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer ml-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        >
          <RotateCcw className="h-3 w-3" />
          Limpiar todo
        </button>
      )}
    </div>
  );
};
