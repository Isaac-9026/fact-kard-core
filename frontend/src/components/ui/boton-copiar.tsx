import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '../../lib/utils';

interface BotonCopiarProps {
  valor: string;
  etiqueta?: string;
  tema?: 'light' | 'dark';
  className?: string;
  onCopiado?: () => void;
}

export const BotonCopiar: React.FC<BotonCopiarProps> = ({
  valor,
  etiqueta = 'Copiar',
  tema = 'light',
  className,
  onCopiado,
}) => {
  const [copiado, setCopiado] = useState(false);

  const copiar = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!valor) return;
    try {
      await navigator.clipboard.writeText(valor);
      setCopiado(true);
      onCopiado?.();
      window.setTimeout(() => setCopiado(false), 1500);
    } catch {
      // Fallback silencioso si el navegador restringe portapapeles
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void copiar(e)}
      title={copiado ? 'Copiado' : etiqueta}
      aria-label={copiado ? 'Copiado' : etiqueta}
      className={cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2',
        tema === 'dark'
          ? 'text-white/65 hover:bg-white/15 hover:text-white focus-visible:ring-white/60'
          : 'text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 focus-visible:ring-indigo-500',
        className
      )}
    >
      {copiado ? (
        <Check className={cn('h-3.5 w-3.5', tema === 'dark' ? 'text-emerald-300' : 'text-emerald-600')} />
      ) : (
        <Copy className="h-3 w-3" />
      )}
    </button>
  );
};
