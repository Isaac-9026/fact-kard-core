import React, { useMemo, useState } from 'react';
import { Check, Link2, Loader2, PlusCircle, Power, Search, X } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { actualizarEquivalencia, type ProductoEquivalencia } from '../../api/captura';
import { formatearDecimal } from '../../utils/decimal';
import { mensajesDeErrorApi } from '../../utils/errores';

interface CatalogoEquivalenciasTabProps {
  equivalencias: ProductoEquivalencia[];
  soloConsulta: boolean;
  onNuevaEquivalencia: () => void;
  onRefrescar: () => Promise<void>;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

export const CatalogoEquivalenciasTab: React.FC<CatalogoEquivalenciasTabProps> = ({
  equivalencias,
  soloConsulta,
  onNuevaEquivalencia,
  onRefrescar,
  onError,
  onSuccess,
}) => {
  const [busqueda, setBusqueda] = useState('');
  const [cambiandoId, setCambiandoId] = useState<number | null>(null);
  const [editandoId, setEditandoId] = useState<number | null>(null);
  const [factorEdit, setFactorEdit] = useState('');

  const filtradas = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    if (!q) return equivalencias;
    return equivalencias.filter((eq) => {
      const prov = (eq.tercero_info?.razon_social || eq.tercero_info?.numero_documento || '').toLowerCase();
      const codExt = (eq.codigo_externo || '').toLowerCase();
      const descExt = (eq.descripcion_externa || '').toLowerCase();
      const prod = `${eq.producto_info?.producto_codigo || ''} ${eq.producto_info?.producto_descripcion || ''}`.toLowerCase();
      return prov.includes(q) || codExt.includes(q) || descExt.includes(q) || prod.includes(q);
    });
  }, [equivalencias, busqueda]);

  const toggleActiva = async (eq: ProductoEquivalencia) => {
    setCambiandoId(eq.id);
    try {
      await actualizarEquivalencia(eq.id, { activa: !eq.activa });
      onSuccess(`Equivalencia ${!eq.activa ? 'activada' : 'desactivada'}.`);
      await onRefrescar();
    } catch (err) {
      onError(mensajesDeErrorApi(err, 'No se pudo actualizar la equivalencia.').join(' '));
    } finally {
      setCambiandoId(null);
    }
  };

  const guardarFactor = async (id: number) => {
    setCambiandoId(id);
    try {
      await actualizarEquivalencia(id, { factor_conversion: factorEdit });
      setEditandoId(null);
      onSuccess('Factor de conversión actualizado.');
      await onRefrescar();
    } catch (err) {
      onError(mensajesDeErrorApi(err, 'No se pudo guardar el factor.').join(' '));
    } finally {
      setCambiandoId(null);
    }
  };

  return (
    <Card className="border-slate-200/90 shadow-xs">
      <CardHeader className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <CardTitle className="text-sm flex items-center gap-2">
            <Link2 className="h-4 w-4 text-indigo-600" /> Catálogo de Equivalencias Confirmadas
          </CardTitle>
          <CardDescription className="text-xs">
            Cada equivalencia vincula el código/descripción de un proveedor con tu producto interno para automatizar futuras cargas.
          </CardDescription>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-64">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <Input
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Buscar proveedor, SKU o producto..."
              className="pl-8 h-8 text-xs"
            />
          </div>
          {!soloConsulta && (
            <Button type="button" variant="primary" size="sm" onClick={onNuevaEquivalencia}>
              <PlusCircle className="h-3.5 w-3.5 mr-1.5" /> Nueva Equivalencia
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {filtradas.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No hay equivalencias registradas que coincidan con tu búsqueda.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-2.5 px-3">Proveedor</th>
                  <th className="py-2.5 px-2">Ítem Proveedor</th>
                  <th className="py-2.5 px-2">Producto Interno</th>
                  <th className="py-2.5 px-2">Factor</th>
                  <th className="py-2.5 px-2">Estado</th>
                  <th className="py-2.5 px-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtradas.map((eq) => (
                  <tr key={eq.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-800">
                        {eq.tercero_info?.razon_social || 'Global / Sin proveedor'}
                      </div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {eq.tercero_info?.numero_documento || '—'}
                      </div>
                    </td>
                    <td className="py-2.5 px-2">
                      <div className="font-mono text-[11px] font-semibold text-slate-700">
                        {eq.codigo_externo || '(Sin código)'} · {eq.unidad_externa_codigo || 'NIU'}
                      </div>
                      <div className="text-slate-600 max-w-[240px] truncate">{eq.descripcion_externa || '—'}</div>
                    </td>
                    <td className="py-2.5 px-2">
                      <div className="font-mono text-[11px] font-semibold text-indigo-700">
                        {eq.producto_info?.producto_codigo}
                      </div>
                      <div className="text-slate-700 max-w-[240px] truncate">
                        {eq.producto_info?.producto_descripcion} ({eq.producto_info?.unidad_codigo})
                      </div>
                    </td>
                    <td className="py-2.5 px-2 font-mono">
                      {editandoId === eq.id ? (
                        <div className="inline-flex items-center gap-1">
                          <Input
                            value={factorEdit}
                            onChange={(e) => setFactorEdit(e.target.value)}
                            className="h-7 w-24 text-xs font-mono"
                          />
                          <button
                            type="button"
                            onClick={() => guardarFactor(eq.id)}
                            className="text-emerald-600 hover:text-emerald-800"
                            title="Guardar"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditandoId(null)}
                            className="text-slate-400 hover:text-slate-700"
                            title="Cancelar"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={soloConsulta}
                          onClick={() => {
                            setEditandoId(eq.id);
                            setFactorEdit(eq.factor_conversion);
                          }}
                          className="hover:underline text-slate-800 disabled:no-underline"
                          title="Clic para editar factor"
                        >
                          {formatearDecimal(eq.factor_conversion, { min: 2, max: 4 })}
                        </button>
                      )}
                    </td>
                    <td className="py-2.5 px-2">
                      <Badge variant={eq.activa ? 'success' : 'neutral'}>
                        {eq.activa ? 'Activa' : 'Inactiva'}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {!soloConsulta && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={cambiandoId === eq.id}
                          onClick={() => toggleActiva(eq)}
                          className="h-7 text-xs"
                        >
                          {cambiandoId === eq.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Power className="h-3.5 w-3.5 mr-1" />
                          )}
                          {eq.activa ? 'Desactivar' : 'Activar'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
