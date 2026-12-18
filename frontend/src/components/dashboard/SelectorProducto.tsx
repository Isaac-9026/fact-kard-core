import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Package, Search, X } from 'lucide-react';
import { filtrarProductos, type OpcionProducto } from '../../utils/graficosDashboard';

interface Props {
  productos: OpcionProducto[];
  valor: number | null;
  onCambio: (id: number | null) => void;
  id?: string;
  fullWidth?: boolean;
  mostrarPrefijo?: boolean;
  etiquetaTodos?: string;
  testId?: string;
}

export const SelectorProducto: React.FC<Props> = ({
  productos,
  valor,
  onCambio,
  id,
  fullWidth = false,
  mostrarPrefijo = true,
  etiquetaTodos = 'Todos',
  testId = 'dashboard-filtro-producto',
}) => {
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState('');
  const caja = useRef<HTMLDivElement>(null);
  const actual = productos.find((p) => p.id === valor) ?? null;
  const opciones = useMemo(() => filtrarProductos(productos, texto), [productos, texto]);

  useEffect(() => {
    if (!abierto) return;
    const cerrar = (e: MouseEvent) => {
      if (caja.current && !caja.current.contains(e.target as Node)) setAbierto(false);
    };
    document.addEventListener('mousedown', cerrar);
    return () => document.removeEventListener('mousedown', cerrar);
  }, [abierto]);

  const elegir = (id: number | null) => {
    onCambio(id);
    setAbierto(false);
    setTexto('');
  };

  return (
    <div ref={caja} className={`relative ${fullWidth ? 'w-full' : ''}`} data-testid={testId}>
      <button
        id={id}
        type="button"
        onClick={() => setAbierto((a) => !a)}
        className={`inline-flex h-9 items-center gap-2 rounded-md border border-slate-200 bg-white px-3 text-xs text-slate-700 shadow-xs transition-colors hover:border-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 cursor-pointer ${
          fullWidth ? 'w-full' : 'min-w-64 max-w-sm rounded-lg'
        }`}
      >
        <Package className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        {mostrarPrefijo && <span className="text-slate-400">Producto:</span>}
        <span className={`truncate ${actual ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>
          {actual
            ? mostrarPrefijo
              ? actual.descripcion
              : `${actual.codigo_interno} — ${actual.descripcion}`
            : etiquetaTodos}
        </span>
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button>
      {abierto && (
        <div
          className={`absolute left-0 z-30 mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg ${
            fullWidth ? 'w-full min-w-[260px]' : 'w-96 max-w-[90vw]'
          }`}
        >
          <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2 focus-within:bg-slate-50/70 focus-within:ring-2 focus-within:ring-inset focus-within:ring-slate-900/20">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input
              autoFocus
              aria-label="Buscar producto por código o nombre"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setAbierto(false);
                if (e.key === 'Enter' && opciones[0]) elegir(opciones[0].id);
              }}
              placeholder="Buscar por código o nombre"
              className="w-full bg-transparent text-xs focus-visible:outline-none placeholder:text-slate-400"
            />
          </div>
          <ul className="max-h-72 overflow-y-auto py-1 text-xs">
            <li>
              <button type="button" onClick={() => elegir(null)}
                className="flex w-full items-center justify-between px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-50">
                Todos los productos {valor === null && <Check className="h-3.5 w-3.5 text-[color:var(--tenant-dash-accent-text,#2563eb)]" />}
              </button>
            </li>
            {opciones.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => elegir(p.id)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50">
                  <span className="min-w-0">
                    <span className="block truncate text-slate-800">{p.descripcion}</span>
                    <span className="font-mono text-[10px] text-slate-400">{p.codigo_interno}</span>
                  </span>
                  {valor === p.id && <Check className="h-3.5 w-3.5 shrink-0 text-[color:var(--tenant-dash-accent-text,#2563eb)]" />}
                </button>
              </li>
            ))}
            {!opciones.length && <li className="px-3 py-3 text-slate-400">Sin coincidencias.</li>}
          </ul>
        </div>
      )}
      {actual && (
        <button type="button" onClick={() => elegir(null)} title="Ver todos"
          className="absolute -right-2 -top-2 rounded-full bg-slate-700 p-0.5 text-white shadow hover:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900">
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
};

export default SelectorProducto;
