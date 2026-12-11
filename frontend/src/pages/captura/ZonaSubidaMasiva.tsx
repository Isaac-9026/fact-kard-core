import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileArchive,
  FileCode,
  FileText,
  Image as ImageIcon,
  Loader2,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Card, CardContent } from '../../components/ui/card';
import { Badge } from '../../components/ui/badge';
import type { ResumenLoteMixto, TrabajoCapturaLote } from '../../api/captura';
import {
  acceptCapturaLoteMixto,
  esTrabajoCapturaActivo,
  formatearTamanoKB,
  validarArchivoLoteMixto,
} from '../../utils/capturaArchivos';

interface ZonaSubidaMasivaProps {
  soloConsulta: boolean;
  subiendo: boolean;
  trabajoActivo: TrabajoCapturaLote | null;
  ultimoResumen: ResumenLoteMixto | null;
  onSubirArchivos: (archivos: File[]) => Promise<void>;
  onAbrirCaptura: (capturaId: number) => void;
  onCerrarResumen: () => void;
}

function iconoArchivo(nombre: string) {
  const n = nombre.toLowerCase();
  if (n.endsWith('.xml')) return <FileCode className="h-4 w-4 text-indigo-600 shrink-0" />;
  if (n.endsWith('.zip')) return <FileArchive className="h-4 w-4 text-amber-600 shrink-0" />;
  if (n.endsWith('.pdf')) return <FileText className="h-4 w-4 text-rose-600 shrink-0" />;
  return <ImageIcon className="h-4 w-4 text-emerald-600 shrink-0" />;
}

export const ZonaSubidaMasiva: React.FC<ZonaSubidaMasivaProps> = ({
  soloConsulta,
  subiendo,
  trabajoActivo,
  ultimoResumen,
  onSubirArchivos,
  onAbrirCaptura,
  onCerrarResumen,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [archivosCola, setArchivosCola] = useState<File[]>([]);
  const [erroresSeleccion, setErroresSeleccion] = useState<string[]>([]);
  const [arrastrando, setArrastrando] = useState(false);

  const agregarArchivos = (lista: FileList | null) => {
    if (!lista || lista.length === 0) return;
    const validos: File[] = [];
    const errores: string[] = [];

    Array.from(lista).forEach((archivo) => {
      const err = validarArchivoLoteMixto(archivo);
      if (err) {
        errores.push(err);
      } else {
        const yaExiste = archivosCola.some(
          (f) => f.name === archivo.name && f.size === archivo.size && f.lastModified === archivo.lastModified
        );
        if (!yaExiste) validos.push(archivo);
      }
    });

    setErroresSeleccion(errores);
    if (validos.length > 0) {
      setArchivosCola((prev) => [...prev, ...validos].slice(0, 100));
    }
  };

  const quitarArchivo = (index: number) => {
    setArchivosCola((prev) => prev.filter((_, idx) => idx !== index));
  };

  const procesar = async () => {
    if (archivosCola.length === 0 || subiendo || soloConsulta) return;
    const aEnviar = [...archivosCola];
    await onSubirArchivos(aEnviar);
    setArchivosCola([]);
    setErroresSeleccion([]);
    if (inputRef.current) inputRef.current.value = '';
  };

  const progreso = trabajoActivo?.progreso;
  const hayTrabajoEnCurso = esTrabajoCapturaActivo(trabajoActivo);

  return (
    <Card className="border-slate-200/90 shadow-xs">
      <CardContent className="p-4 space-y-3">
        {/* Zona Drag & Drop */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!soloConsulta) setArrastrando(true);
          }}
          onDragLeave={() => setArrastrando(false)}
          onDrop={(e) => {
            e.preventDefault();
            setArrastrando(false);
            if (!soloConsulta) agregarArchivos(e.dataTransfer.files);
          }}
          className={`rounded-xl border-2 border-dashed p-5 transition-colors flex flex-col md:flex-row md:items-center md:justify-between gap-4 ${
            arrastrando
              ? 'border-indigo-500 bg-indigo-50/70'
              : 'border-slate-300 bg-slate-50/60 hover:border-indigo-300'
          }`}
        >
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-100 text-indigo-700 shrink-0">
              <UploadCloud className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Subida rápida e importación masiva (XML, PDF, Imágenes, Escáner o ZIP)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Arrastra 1 o hasta 100 comprobantes mezclados (.xml, .pdf, .jpg, .png, .tif, .zip). Lotes grandes con PDF/imágenes se procesan en segundo plano automáticamente.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={acceptCapturaLoteMixto()}
              disabled={soloConsulta || subiendo}
              onChange={(e) => agregarArchivos(e.target.files)}
              className="hidden"
              id="input-lote-captura-mixto"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={soloConsulta || subiendo}
              onClick={() => inputRef.current?.click()}
            >
              Elegir archivos
            </Button>
            {archivosCola.length > 0 && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={soloConsulta || subiendo}
                onClick={procesar}
              >
                {subiendo ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                ) : (
                  <UploadCloud className="h-4 w-4 mr-1.5" />
                )}
                Procesar ({archivosCola.length})
              </Button>
            )}
          </div>
        </div>

        {/* Errores de validación local */}
        {erroresSeleccion.length > 0 && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
            <div className="space-y-0.5 flex-1">
              {erroresSeleccion.map((err, i) => (
                <p key={i}>{err}</p>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setErroresSeleccion([])}
              className="text-rose-500 hover:text-rose-800"
              aria-label="Cerrar alertas"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Cola de archivos listos para subir */}
        {archivosCola.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700">
                {archivosCola.length} archivo(s) seleccionado(s) para procesar
              </span>
              <button
                type="button"
                onClick={() => setArchivosCola([])}
                className="text-slate-500 hover:text-rose-600 inline-flex items-center gap-1"
              >
                <Trash2 className="h-3.5 w-3.5" /> Limpiar lista
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {archivosCola.map((f, idx) => (
                <span
                  key={`${f.name}-${f.size}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700"
                >
                  {iconoArchivo(f.name)}
                  <span className="max-w-[180px] truncate font-medium">{f.name}</span>
                  <span className="text-slate-400">({formatearTamanoKB(f.size)})</span>
                  <button
                    type="button"
                    onClick={() => quitarArchivo(idx)}
                    className="text-slate-400 hover:text-rose-600"
                    aria-label={`Quitar ${f.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Barra de progreso en vivo de trabajo en cola */}
        {hayTrabajoEnCurso && trabajoActivo && (
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 font-semibold text-indigo-900">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                <span>
                  Lote #{trabajoActivo.id} en procesamiento ({trabajoActivo.estado})
                </span>
              </div>
              <span className="font-mono font-semibold text-indigo-700">
                {progreso ? `${progreso.actual} / ${progreso.total} (${progreso.porcentaje}%)` : 'En cola...'}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-indigo-100 overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all duration-300"
                style={{ width: `${progreso?.porcentaje ?? 10}%` }}
              />
            </div>
            {progreso?.mensaje && <p className="text-xs text-indigo-800">{progreso.mensaje}</p>}
          </div>
        )}

        {/* Resumen del último lote procesado */}
        {ultimoResumen && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span className="font-semibold text-slate-800">
                  Lote procesado ({ultimoResumen.total_procesados} archivos):
                </span>
                <Badge variant="success">{ultimoResumen.nuevos} nuevos</Badge>
                {ultimoResumen.duplicados > 0 && (
                  <Badge variant="neutral">{ultimoResumen.duplicados} duplicados reutilizados</Badge>
                )}
                {ultimoResumen.errores > 0 && (
                  <Badge variant="destructive">{ultimoResumen.errores} con error</Badge>
                )}
              </div>
              <button
                type="button"
                onClick={onCerrarResumen}
                className="text-slate-400 hover:text-slate-700"
                aria-label="Ocultar resumen"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-32 overflow-y-auto divide-y divide-slate-200/70 text-xs">
              {ultimoResumen.resultados.map((r, i) => (
                <div key={i} className="py-1 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-slate-800 truncate">{r.nombre_archivo}</span>
                    {r.serie_numero && (
                      <span className="font-mono text-slate-600 shrink-0">{r.serie_numero}</span>
                    )}
                    <span className="text-slate-500 truncate">{r.detalle}</span>
                  </div>
                  {r.captura_id ? (
                    <button
                      type="button"
                      onClick={() => onAbrirCaptura(r.captura_id!)}
                      className="text-indigo-600 hover:underline font-medium shrink-0"
                    >
                      Abrir
                    </button>
                  ) : (
                    <span className="text-rose-600 font-medium shrink-0">Error</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
