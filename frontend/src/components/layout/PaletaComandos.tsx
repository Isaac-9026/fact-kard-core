import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  BookOpenCheck,
  BookText,
  Building2,
  Calculator,
  CalendarRange,
  ClipboardList,
  CornerDownLeft,
  FileCheck2,
  FileMinus,
  FileSpreadsheet,
  Globe,
  HandCoins,
  Layers,
  LayoutDashboard,
  Lock,
  Package,
  Receipt,
  ScanLine,
  Search,
  ShieldCheck,
  ShoppingCart,
  Users,
  Wallet,
  Warehouse,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { IconoNav } from '../../navegacion';
import {
  construirComandos,
  filtrarComandos,
  type CategoriaComando,
  type ComandoPaleta,
  type EmpresaComando,
} from '../../utils/paletaComandos';

const ICONOS_COMANDO: Record<IconoNav | 'building', LucideIcon> = {
  dashboard: LayoutDashboard,
  empresas: Building2,
  periodos: CalendarRange,
  catalogos: Globe,
  usuarios: Users,
  productos: Package,
  almacenes: Warehouse,
  terceros: Users,
  saldoInicial: ClipboardList,
  inventario: Layers,
  compras: ShoppingCart,
  ventas: Receipt,
  comprobantes: FileSpreadsheet,
  notas: FileMinus,
  transferencias: ArrowLeftRight,
  captura: ScanLine,
  kardex: BookOpenCheck,
  incidencias: AlertTriangle,
  costoVenta: Calculator,
  cierres: Lock,
  formato131: FileCheck2,
  registroComercial: BookText,
  cuentasCobrar: HandCoins,
  cuentasPagar: Wallet,
  auditoria: ShieldCheck,
  building: Banknote,
};

const ORDEN_CATEGORIAS: { categoria: CategoriaComando; etiqueta: string }[] = [
  { categoria: 'ACCION', etiqueta: 'Acciones rápidas' },
  { categoria: 'MODULO', etiqueta: 'Ir al módulo' },
  { categoria: 'EMPRESA', etiqueta: 'Cambiar de empresa' },
];

export interface PaletaComandosProps {
  onClose: () => void;
  onNavegar: (ruta: string) => void;
  onCambiarEmpresa: (empresaId: number) => void;
  esAdminGlobal: boolean;
  esAdminEmpresa: boolean;
  soloConsulta: boolean;
  empresas: readonly EmpresaComando[];
  empresaActivaId?: number | null;
}

export const PaletaComandos: React.FC<PaletaComandosProps> = ({
  onClose,
  onNavegar,
  onCambiarEmpresa,
  esAdminGlobal,
  esAdminEmpresa,
  soloConsulta,
  empresas,
  empresaActivaId,
}) => {
  const [consulta, setConsulta] = useState('');
  const [indiceActivo, setIndiceActivo] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const comandosBase = useMemo(
    () =>
      construirComandos({
        esAdminGlobal,
        esAdminEmpresa,
        soloConsulta,
        empresas,
        empresaActivaId,
      }),
    [esAdminGlobal, esAdminEmpresa, soloConsulta, empresas, empresaActivaId]
  );

  const resultados = useMemo(
    () => filtrarComandos(comandosBase, consulta),
    [comandosBase, consulta]
  );

  const grupos = useMemo(() => {
    const lista: { categoria: CategoriaComando; etiqueta: string; items: ComandoPaleta[] }[] = [];
    for (const def of ORDEN_CATEGORIAS) {
      const items = resultados.filter((r) => r.categoria === def.categoria);
      if (items.length > 0) lista.push({ ...def, items });
    }
    return lista;
  }, [resultados]);

  const ordenVisual = useMemo(() => grupos.flatMap((g) => g.items), [grupos]);
  const indiceSeguro = ordenVisual.length === 0 ? -1 : Math.min(indiceActivo, ordenVisual.length - 1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const ejecutarComando = (cmd: ComandoPaleta) => {
    onClose();
    if (cmd.ruta) {
      onNavegar(cmd.ruta);
    } else if (cmd.empresaId) {
      onCambiarEmpresa(cmd.empresaId);
    }
  };

  const manejarTeclado = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (ordenVisual.length > 0) {
        setIndiceActivo((prev) => (prev + 1) % ordenVisual.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (ordenVisual.length > 0) {
        setIndiceActivo((prev) => (prev - 1 + ordenVisual.length) % ordenVisual.length);
      }
      return;
    }
    if (e.key === 'Enter' && indiceSeguro >= 0 && ordenVisual[indiceSeguro]) {
      e.preventDefault();
      ejecutarComando(ordenVisual[indiceSeguro]);
    }
  };

  const nodo = (
    <div
      className="fixed inset-0 z-[130] flex items-start justify-center pt-[10vh] px-4"
      onKeyDown={manejarTeclado}
    >
      <div
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs animate-in fade-in duration-150"
        onClick={onClose}
        aria-hidden="true"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Buscador rápido de módulos y empresas"
        className="relative z-10 w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150 motion-reduce:animate-none"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-100 focus-within:ring-2 focus-within:ring-inset focus-within:ring-slate-900/20">
          <Search className="h-4 w-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            aria-label="Buscar módulo, acción o empresa"
            value={consulta}
            onChange={(e) => {
              setConsulta(e.target.value);
              setIndiceActivo(0);
            }}
            placeholder="Ir a módulo, acción o empresa (RUC / razón social)…"
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-none"
          />
          {consulta && (
            <button
              type="button"
              onClick={() => {
                setConsulta('');
                setIndiceActivo(0);
                inputRef.current?.focus();
              }}
              aria-label="Limpiar búsqueda"
              className="rounded p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-mono text-slate-500">
            ESC
          </kbd>
        </div>

        <div className="max-h-[60vh] overflow-y-auto py-2">
          {ordenVisual.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No se encontraron módulos ni empresas que coincidan con “{consulta}”.
            </div>
          ) : (
            grupos.map((grupo) => (
              <div key={grupo.categoria} className="mb-2 last:mb-0">
                <div className="px-4 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {grupo.etiqueta}
                </div>
                <ul>
                  {grupo.items.map((item) => {
                    const idxGlobal = ordenVisual.indexOf(item);
                    const seleccionado = idxGlobal === indiceSeguro;
                    const Icono = ICONOS_COMANDO[item.icono] ?? Building2;
                    return (
                      <li key={item.id} className="px-2">
                        <button
                          type="button"
                          onMouseEnter={() => setIndiceActivo(idxGlobal)}
                          onClick={() => ejecutarComando(item)}
                          disabled={item.empresaActiva}
                          className={`w-full flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer disabled:cursor-default ${
                            seleccionado
                              ? 'bg-indigo-50 text-indigo-950'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                                item.categoria === 'ACCION'
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : seleccionado
                                  ? 'bg-white border-indigo-200 text-indigo-600'
                                  : 'bg-slate-50 border-slate-200 text-slate-500'
                              }`}
                            >
                              {item.categoria === 'ACCION' ? (
                                <Zap className="h-3.5 w-3.5" />
                              ) : (
                                <Icono className="h-3.5 w-3.5" />
                              )}
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold truncate">{item.titulo}</p>
                              <p className="text-[11px] text-slate-500 truncate font-mono">
                                {item.subtitulo}
                              </p>
                            </div>
                          </div>
                          {seleccionado && !item.empresaActiva && (
                            <CornerDownLeft className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2 border-t border-slate-100 bg-slate-50/70 text-[11px] text-slate-500">
          <div className="flex items-center gap-3">
            <span>↑↓ navegar</span>
            <span>↵ abrir</span>
          </div>
          <span>Ctrl + K para abrir desde cualquier pantalla</span>
        </div>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(nodo, document.body) : nodo;
};
