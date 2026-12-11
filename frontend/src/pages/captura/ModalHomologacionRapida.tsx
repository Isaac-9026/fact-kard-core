import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, PlusCircle, Sparkles, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import {
  altaRapidaProductoEquivalencia,
  crearEquivalencia,
  type AltaRapidaProductoResponse,
} from '../../api/captura';
import {
  getProductoUnidades,
  type Producto,
  type ProductoUnidad,
  type Tercero,
  type TipoExistencia,
  type UnidadMedida,
} from '../../api/inventario';
import { AFECTACIONES_IGV } from '../../utils/afectacionIgv';
import { mensajesDeErrorApi } from '../../utils/errores';

export interface ContextoHomologacionModal {
  capturaId: number;
  terceroId: number | null;
  proveedorLabel: string;
  codigoExterno: string;
  descripcionExterna: string;
  unidadExterna: string;
}

interface ModalHomologacionRapidaProps {
  open: boolean;
  contexto: ContextoHomologacionModal | null;
  productos: Producto[];
  terceros: Tercero[];
  unidadesMedida: UnidadMedida[];
  tiposExistencia: TipoExistencia[];
  onClose: () => void;
  onHomologado: (nuevoProducto?: AltaRapidaProductoResponse['producto']) => Promise<void>;
}

const PROVEEDOR_DE_CAPTURA = 'captura';

export const ModalHomologacionRapida: React.FC<ModalHomologacionRapidaProps> = ({
  open,
  contexto,
  productos,
  terceros,
  unidadesMedida,
  tiposExistencia,
  onClose,
  onHomologado,
}) => {
  const [modo, setModo] = useState<'vincular' | 'alta_rapida'>(() =>
    productos.length === 0 ? 'alta_rapida' : 'vincular'
  );
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [terceroVal, setTerceroVal] = useState<string>(() =>
    contexto?.terceroId ? String(contexto.terceroId) : PROVEEDOR_DE_CAPTURA
  );
  const [codigoExt, setCodigoExt] = useState(() => contexto?.codigoExterno || '');
  const [descExt, setDescExt] = useState(() => contexto?.descripcionExterna || '');
  const [unidadExt, setUnidadExt] = useState(() => contexto?.unidadExterna || 'NIU');
  const [factor, setFactor] = useState('1.00000000');

  // Modo vincular
  const [productoId, setProductoId] = useState('');
  const [productoUnidades, setProductoUnidades] = useState<ProductoUnidad[]>([]);
  const [productoUnidadId, setProductoUnidadId] = useState('');

  // Modo alta rápida
  const [nuevoCodigo, setNuevoCodigo] = useState('');
  const [nuevoDesc, setNuevoDesc] = useState(() => (contexto?.descripcionExterna || '').slice(0, 250));
  const [nuevoTipoExistencia, setNuevoTipoExistencia] = useState(() => tiposExistencia[0]?.codigo || '01');
  const [nuevoUnidadBase, setNuevoUnidadBase] = useState(
    () => contexto?.unidadExterna || unidadesMedida[0]?.codigo || 'NIU'
  );
  const [nuevoAfectacion, setNuevoAfectacion] = useState('GRAVADO');
  const [nuevoPrecioVenta, setNuevoPrecioVenta] = useState('');

  const handleSeleccionarProducto = async (val: string) => {
    setProductoId(val);
    setProductoUnidades([]);
    setProductoUnidadId('');
    if (!val) return;
    try {
      const unidades = await getProductoUnidades(Number(val));
      setProductoUnidades(unidades);
      const base = unidades.find((u) => u.es_base) || unidades[0];
      setProductoUnidadId(base ? String(base.id) : '');
    } catch {
      setProductoUnidades([]);
    }
  };

  if (!open || !contexto) return null;

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setGuardando(true);
    try {
      const esDeCaptura = terceroVal === PROVEEDOR_DE_CAPTURA;
      const terceroIdNum = !esDeCaptura && terceroVal ? Number(terceroVal) : null;

      if (modo === 'alta_rapida') {
        if (!nuevoDesc.trim()) {
          setError('La descripción del nuevo producto es obligatoria.');
          setGuardando(false);
          return;
        }
        const res = await altaRapidaProductoEquivalencia({
          captura: esDeCaptura ? contexto.capturaId : null,
          tercero: terceroIdNum,
          codigo_interno: nuevoCodigo.trim() || null,
          descripcion: nuevoDesc.trim(),
          tipo_existencia_codigo: nuevoTipoExistencia,
          unidad_base_codigo: nuevoUnidadBase,
          afectacion_igv_defecto: nuevoAfectacion,
          precio_venta_sugerido: nuevoPrecioVenta.trim() || null,
          codigo_externo: codigoExt.trim() || null,
          descripcion_externa: descExt.trim() || null,
          unidad_externa_codigo: unidadExt,
          factor_conversion: factor,
        });
        await onHomologado(res.producto);
      } else {
        if (!productoUnidadId) {
          setError('Seleccione un producto y presentación interna.');
          setGuardando(false);
          return;
        }
        await crearEquivalencia({
          captura: esDeCaptura ? contexto.capturaId : null,
          tercero: terceroIdNum,
          codigo_externo: codigoExt.trim() || null,
          descripcion_externa: descExt.trim() || null,
          unidad_externa_codigo: unidadExt,
          producto_unidad: Number(productoUnidadId),
          factor_conversion: factor,
          activa: true,
        });
        await onHomologado();
      }
      onClose();
    } catch (err) {
      setError(mensajesDeErrorApi(err, 'No se pudo registrar la homologación.').join(' '));
    } finally {
      setGuardando(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs" onClick={onClose} aria-hidden="true" />
      <section
        className="relative z-10 w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Homologación de producto"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-semibold text-slate-900">Homologar producto del comprobante</h3>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700" aria-label="Cerrar">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={guardar} className="p-4 space-y-3 max-h-[80vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-slate-100">
            <button
              type="button"
              onClick={() => setModo('vincular')}
              className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                modo === 'vincular' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Vincular con catálogo existente
            </button>
            <button
              type="button"
              onClick={() => setModo('alta_rapida')}
              className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                modo === 'alta_rapida' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Crear producto nuevo y vincular
            </button>
          </div>

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>
          )}

          <div className="space-y-1">
            <Label htmlFor="mod-tercero">Proveedor</Label>
            <Select id="mod-tercero" value={terceroVal} onChange={(e) => setTerceroVal(e.target.value)}>
              {!contexto.terceroId && (
                <option value={PROVEEDOR_DE_CAPTURA}>{contexto.proveedorLabel} (registrar al guardar)</option>
              )}
              {terceros.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.numero_documento} - {t.razon_social}
                </option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="mod-cod-ext">Código externo</Label>
              <Input
                id="mod-cod-ext"
                value={codigoExt}
                onChange={(e) => setCodigoExt(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mod-und-ext">Unidad en comprobante</Label>
              <Select id="mod-und-ext" value={unidadExt} onChange={(e) => setUnidadExt(e.target.value)}>
                {unidadesMedida.map((u) => (
                  <option key={u.codigo} value={u.codigo}>
                    {u.codigo} - {u.descripcion}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="mod-desc-ext">Descripción en comprobante</Label>
            <Input id="mod-desc-ext" value={descExt} onChange={(e) => setDescExt(e.target.value)} />
          </div>

          {modo === 'vincular' ? (
            <div className="border-t border-slate-100 pt-3 space-y-3">
              <div className="space-y-1">
                <Label htmlFor="mod-prod">Producto interno (*)</Label>
                <Select id="mod-prod" value={productoId} onChange={(e) => void handleSeleccionarProducto(e.target.value)} required>
                  <option value="">Seleccione un producto...</option>
                  {productos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.codigo_interno} - {p.descripcion}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="mod-pu">Presentación</Label>
                  <Select
                    id="mod-pu"
                    value={productoUnidadId}
                    onChange={(e) => setProductoUnidadId(e.target.value)}
                    disabled={productoUnidades.length === 0}
                    required
                  >
                    {productoUnidades.map((pu) => (
                      <option key={pu.id} value={pu.id}>
                        {pu.unidad_codigo} (Factor: {pu.factor_a_base}) {pu.es_base ? '★' : ''}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="mod-factor">Factor conversión (*)</Label>
                  <Input
                    id="mod-factor"
                    value={factor}
                    onChange={(e) => setFactor(e.target.value)}
                    className="font-mono text-xs"
                    required
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="border-t border-slate-100 pt-3 space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="mod-n-cod">Código interno</Label>
                  <Input
                    id="mod-n-cod"
                    value={nuevoCodigo}
                    onChange={(e) => setNuevoCodigo(e.target.value)}
                    placeholder="Auto"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1 col-span-2">
                  <Label htmlFor="mod-n-desc">Descripción interna (*)</Label>
                  <Input
                    id="mod-n-desc"
                    value={nuevoDesc}
                    onChange={(e) => setNuevoDesc(e.target.value)}
                    maxLength={250}
                    required
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="mod-n-t5">Tipo existencia</Label>
                  <Select
                    id="mod-n-t5"
                    value={nuevoTipoExistencia}
                    onChange={(e) => setNuevoTipoExistencia(e.target.value)}
                  >
                    {tiposExistencia.map((t) => (
                      <option key={t.codigo} value={t.codigo}>
                        {t.codigo} - {t.descripcion}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="mod-n-ub">Unidad base</Label>
                  <Select id="mod-n-ub" value={nuevoUnidadBase} onChange={(e) => setNuevoUnidadBase(e.target.value)}>
                    {unidadesMedida.map((u) => (
                      <option key={u.codigo} value={u.codigo}>
                        {u.codigo} - {u.descripcion}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="mod-n-af">IGV</Label>
                  <Select id="mod-n-af" value={nuevoAfectacion} onChange={(e) => setNuevoAfectacion(e.target.value)}>
                    {AFECTACIONES_IGV.map((a) => (
                      <option key={a.valor} value={a.valor}>
                        {a.etiqueta}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="mod-n-pv">Precio venta</Label>
                  <Input
                    id="mod-n-pv"
                    value={nuevoPrecioVenta}
                    onChange={(e) => setNuevoPrecioVenta(e.target.value)}
                    placeholder="0.00"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="mod-n-fac">Factor (*)</Label>
                  <Input
                    id="mod-n-fac"
                    value={factor}
                    onChange={(e) => setFactor(e.target.value)}
                    className="font-mono text-xs"
                    required
                  />
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={guardando}>
              {guardando ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              ) : modo === 'alta_rapida' ? (
                <PlusCircle className="h-3.5 w-3.5 mr-1.5" />
              ) : (
                <Check className="h-3.5 w-3.5 mr-1.5" />
              )}
              {modo === 'alta_rapida' ? 'Crear y Homologar' : 'Guardar Homologación'}
            </Button>
          </div>
        </form>
      </section>
    </div>,
    document.body
  );
};
