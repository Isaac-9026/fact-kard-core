import apiClient from './http';
import type { Producto } from './inventario';
import { notificarCambioTrabajos } from '../utils/trabajosGlobal';

export interface CapturaCampo {
  id: number;
  seccion: 'CABECERA' | 'DETALLE';
  numero_linea: number | null;
  nombre_campo: string;
  valor_extraido: string | null;
  confianza: string | null;
  valor_corregido: string | null;
  corregido_por: number | null;
  corregido_por_username: string | null;
}

export type SemaforoCaptura =
  | 'CONFIRMADO'
  | 'ANULADO'
  | 'LISTO_PARA_CONFIRMAR'
  | 'PENDIENTE_HOMOLOGACION'
  | 'REQUIERE_CORRECCION';

export interface EstadoOperativoCaptura {
  semaforo: SemaforoCaptura;
  puede_confirmar: boolean;
  puede_confirmar_en_lote?: boolean;
  origen_en_bandeja_id?: number | null;
  espera_origen_en_bandeja?: boolean;
  aviso_origen_bandeja?: string | null;
  pendientes_homologacion: number;
  motivos: string[];
  resumen: {
    serie_numero: string;
    fecha_emision: string;
    moneda: string;
    total: string;
    clase: 'COMPRA' | 'VENTA' | null;
    contraparte_documento: string;
    contraparte_nombre: string;
  };
}

export interface DocumentoCaptura {
  id: number;
  tipo: 'XML' | 'PDF' | 'IMAGEN' | 'ESCANER';
  ruta_archivo: string;
  hash_sha256: string;
  estado_proceso: string;
  documento_id: number | null;
  documento_estado?: 'BORRADOR' | 'CONFIRMADO' | 'ANULADO' | null;
  documento_serie_numero?: string | null;
  subido_por: number | null;
  subido_por_username: string | null;
  creado_en: string;
  total_campos?: number;
  campos?: CapturaCampo[];
  /** QA2-001: homologación de cada línea con la misma regla que el borrador. */
  homologacion?: HomologacionCaptura;
  estado_operativo?: EstadoOperativoCaptura;
  fue_creado_nuevo?: boolean;
  mensaje?: string;
}

export interface LineaHomologacion {
  linea: number;
  codigo_externo: string;
  codigo_normalizado: string;
  descripcion: string;
  unidad: string;
  unidad_normalizada: string;
  criterio: 'codigo' | 'descripcion' | null;
  estado: 'HOMOLOGADA' | 'PENDIENTE' | 'NO_INVENTARIABLE';
  omitir_kardex?: boolean;
  motivo: string;
  equivalencia_id: number | null;
  producto_id: number | null;
  producto_codigo: string | null;
  producto_unidad_id: number | null;
  factor_conversion: string;
}

export interface HomologacionCaptura {
  clase: 'COMPRA' | 'VENTA' | null;
  proveedor: { documento: string; nombre: string; tercero_id: number | null; razon_social: string | null } | null;
  lineas: LineaHomologacion[];
  pendientes_homologacion: number | null;
  error?: string;
}

export interface ProductoEquivalencia {
  id: number;
  empresa: number;
  tercero: number | null;
  /** QA2-001: captura de origen; el backend usa su proveedor (y lo registra si aún no existe). */
  captura?: number | null;
  tercero_info?: {
    id: number;
    numero_documento: string;
    razon_social: string;
  };
  codigo_externo: string | null;
  descripcion_externa: string | null;
  unidad_externa_codigo: string | null;
  unidad_externa_nombre?: string | null;
  producto_unidad: number;
  producto_info?: {
    producto_id: number;
    producto_codigo: string;
    producto_descripcion: string;
    unidad_codigo: string;
    factor_a_base: string;
    es_base: boolean;
  };
  factor_conversion: string;
  confirmado_por: number | null;
  confirmado_por_username?: string | null;
  confirmado_en: string | null;
  activa: boolean;
}

export interface GenerarBorradorResponse {
  documento_id: number;
  serie_numero: string;
  estado: string;
  estado_revision: string;
  total_lineas: number;
  lineas_sin_homologar: number;
  incidencias: Array<{
    incidencia_id: number;
    linea: number;
    codigo_externo: string;
    descripcion: string;
  }>;
  mensaje: string;
}

export interface SugerirEquivalenciaResponse {
  encontrado: boolean;
  sugerencia: ProductoEquivalencia | null;
  estado?: string;
  mensaje: string;
}

/**
 * Sube un archivo XML o documento para OCR a la bandeja de captura.
 */
export const subirCaptura = async (
  archivo: File,
  tipo: 'XML' | 'PDF' | 'IMAGEN' | 'ESCANER',
  textoOcr?: string
): Promise<DocumentoCaptura> => {
  const formData = new FormData();
  formData.append('archivo', archivo);
  formData.append('tipo', tipo);
  if (textoOcr) {
    formData.append('texto_ocr', textoOcr);
  }

  const response = await apiClient.post<DocumentoCaptura>('/documentos/capturas/subir/', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  return response.data;
};

/**
 * Obtiene la lista de capturas realizadas.
 */
export const obtenerCapturas = async (tipo?: string, estado?: string): Promise<DocumentoCaptura[]> => {
  const params: Record<string, string> = {};
  if (tipo) params.tipo = tipo;
  if (estado) params.estado = estado;

  const response = await apiClient.get<DocumentoCaptura[]>('/documentos/capturas/', { params });
  return response.data;
};

/**
 * Obtiene el detalle de una captura con sus campos y confianza.
 */
export const obtenerCapturaDetalle = async (id: number): Promise<DocumentoCaptura> => {
  const response = await apiClient.get<DocumentoCaptura>(`/documentos/capturas/${id}/`);
  return response.data;
};

/**
 * Descarta / elimina una captura pendiente o ligada a un comprobante en estado BORRADOR.
 */
export const eliminarCaptura = async (id: number): Promise<void> => {
  await apiClient.delete(`/documentos/capturas/${id}/`);
};

/**
 * Descarga el binario temporal de la captura autenticada para renderizado en visor.
 */
export const obtenerArchivoCaptura = async (id: number): Promise<Blob> => {
  const response = await apiClient.get<Blob>(`/documentos/capturas/${id}/archivo/`, {
    responseType: 'blob',
  });
  return response.data;
};

/**
 * Corrige un valor extraído en la revisión humana de la captura.
 */
export const corregirCampoCaptura = async (
  capturaId: number,
  campoId: number,
  valorCorregido: string
): Promise<CapturaCampo> => {
  const response = await apiClient.patch<CapturaCampo>(`/documentos/capturas/${capturaId}/corregir-campo/`, {
    campo_id: campoId,
    valor_corregido: valorCorregido,
  });
  return response.data;
};

/**
 * Genera un comprobante comercial estrictamente en BORRADOR desde la captura.
 */
export const generarBorradorDesdeCaptura = async (
  capturaId: number,
  almacenId?: number
): Promise<GenerarBorradorResponse> => {
  const response = await apiClient.post<GenerarBorradorResponse>(
    `/documentos/capturas/${capturaId}/generar-borrador/`,
    { almacen_id: almacenId }
  );
  return response.data;
};

/**
 * Lista las equivalencias de productos del catálogo de homologación.
 */
export const obtenerEquivalencias = async (
  terceroId?: number,
  codigoExterno?: string,
  activa?: boolean
): Promise<ProductoEquivalencia[]> => {
  const params: Record<string, string> = {};
  if (terceroId) params.tercero_id = String(terceroId);
  if (codigoExterno) params.codigo_externo = codigoExterno;
  if (activa !== undefined) params.activa = String(activa);

  const response = await apiClient.get<ProductoEquivalencia[]>('/inventario/equivalencias/', { params });
  return response.data;
};

/**
 * Registra y confirma una nueva equivalencia de producto.
 */
export const crearEquivalencia = async (
  data: Partial<ProductoEquivalencia>
): Promise<ProductoEquivalencia> => {
  const response = await apiClient.post<ProductoEquivalencia>('/inventario/equivalencias/', data);
  return response.data;
};

/**
 * Actualiza una equivalencia existente.
 */
export const actualizarEquivalencia = async (
  id: number,
  data: Partial<ProductoEquivalencia>
): Promise<ProductoEquivalencia> => {
  const response = await apiClient.patch<ProductoEquivalencia>(`/inventario/equivalencias/${id}/`, data);
  return response.data;
};

/**
 * Sugiere una equivalencia automática para un proveedor y código/descripción externa.
 */
export const sugerirEquivalencia = async (
  terceroId: number,
  codigoExterno?: string,
  descripcion?: string
): Promise<SugerirEquivalenciaResponse> => {
  const params: Record<string, string> = { tercero_id: String(terceroId) };
  if (codigoExterno) params.codigo_externo = codigoExterno;
  if (descripcion) params.descripcion = descripcion;

  const response = await apiClient.get<SugerirEquivalenciaResponse>('/inventario/equivalencias/sugerir/', {
    params,
  });
  return response.data;
};

export interface AltaRapidaProductoPayload {
  captura?: number | null;
  tercero?: number | null;
  codigo_interno?: string | null;
  descripcion: string;
  tipo_existencia_codigo?: string;
  unidad_base_codigo?: string;
  afectacion_igv_defecto?: string;
  precio_venta_sugerido?: string | null;
  codigo_externo?: string | null;
  descripcion_externa?: string | null;
  unidad_externa_codigo?: string | null;
  factor_conversion?: string;
}

export interface AltaRapidaProductoResponse {
  mensaje: string;
  producto: Producto;
  producto_unidad: {
    id: number;
    unidad_codigo: string;
    factor_a_base: string;
    es_base: boolean;
  };
  equivalencia: ProductoEquivalencia;
}

/**
 * Registra un Producto nuevo + su ProductoUnidad base + ProductoEquivalencia en 1 solo paso atómico.
 */
export const altaRapidaProductoEquivalencia = async (
  payload: AltaRapidaProductoPayload
): Promise<AltaRapidaProductoResponse> => {
  const response = await apiClient.post<AltaRapidaProductoResponse>(
    '/inventario/equivalencias/alta-rapida/',
    payload
  );
  return response.data;
};

export interface ItemResultadoLoteXml {
  nombre_archivo: string;
  estado: 'NUEVO' | 'DUPLICADO_REUTILIZADO' | 'ERROR';
  captura_id: number | null;
  serie_numero: string | null;
  pendientes_homologacion: number | null;
  detalle: string;
}

export interface ResumenLoteXml {
  total_procesados: number;
  nuevos: number;
  duplicados: number;
  errores: number;
  ultima_captura_id: number | null;
  resultados: ItemResultadoLoteXml[];
}

/**
 * Sube un lote de archivos XML y/o paquetes ZIP con comprobantes electrónicos.
 */
export const subirLoteXmlCaptura = async (archivos: File[]): Promise<ResumenLoteXml> => {
  const formData = new FormData();
  archivos.forEach((f) => formData.append('archivos', f));
  const response = await apiClient.post<ResumenLoteXml>('/documentos/capturas/subir-lote-xml/', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data;
};

export interface ItemResultadoLoteMixto {
  nombre_archivo: string;
  tipo: 'XML' | 'PDF' | 'IMAGEN' | 'ESCANER' | null;
  estado: 'NUEVO' | 'DUPLICADO_REUTILIZADO' | 'ERROR' | 'CANCELADO';
  captura_id: number | null;
  serie_numero: string | null;
  pendientes_homologacion: number | null;
  semaforo: SemaforoCaptura;
  detalle: string;
}

export interface ResumenLoteMixto {
  total_procesados: number;
  nuevos: number;
  duplicados: number;
  errores: number;
  omitidos?: number;
  cancelado?: boolean;
  ultima_captura_id: number | null;
  resultados: ItemResultadoLoteMixto[];
}

export interface ProgresoTrabajoCaptura {
  trabajo_id: number;
  fase: string;
  actual: number;
  total: number;
  porcentaje: number;
  mensaje: string;
  heartbeat?: string;
}

export interface TrabajoCapturaLote {
  id: number;
  trabajo_id: number;
  tipo: 'CAPTURA_LOTE';
  estado: 'EN_COLA' | 'PROCESANDO' | 'COMPLETADO' | 'ERROR' | 'CANCELADO';
  archivos: string[];
  cancelacion_solicitada?: boolean;
  resumen: ResumenLoteMixto | Record<string, never>;
  error_detalle: string;
  progreso: ProgresoTrabajoCaptura | null;
  creado_en: string;
  iniciado_en: string | null;
  finalizado_en: string | null;
}

export type RespuestaSubirLoteMixto =
  | ({ modo: 'SINCRONO' } & ResumenLoteMixto)
  | {
      modo: 'ASINCRONO';
      trabajo_id: number;
      estado: 'EN_COLA' | 'PROCESANDO';
      trabajo: TrabajoCapturaLote;
    };

export interface ItemResultadoAprobarConfirmar {
  captura_id: number;
  estado: 'CONFIRMADO' | 'ERROR';
  documento_id: number | null;
  serie_numero: string | null;
  detalle: string;
}

export interface RespuestaAprobarConfirmar {
  total_solicitados: number;
  confirmados: number;
  errores: number;
  orden_ejecucion?: number[];
  resultados: ItemResultadoAprobarConfirmar[];
}

/**
 * Sube un lote unificado (XML, PDF, imágenes, escáner TIFF y ZIP mixtos).
 * Con >3 PDFs/imágenes o asincrono=true, encola en segundo plano (202 Accepted).
 */
export const subirLoteCapturas = async (
  archivos: File[],
  asincrono = false,
  signal?: AbortSignal
): Promise<RespuestaSubirLoteMixto> => {
  const formData = new FormData();
  archivos.forEach((f) => formData.append('archivos', f));
  if (asincrono) {
    formData.append('asincrono', '1');
  }
  const response = await apiClient.post<RespuestaSubirLoteMixto>('/documentos/capturas/subir-lote/', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    signal,
  });
  if (response.data.modo === 'ASINCRONO') {
    notificarCambioTrabajos();
  }
  return response.data;
};

export const listarTrabajosCaptura = async (estado?: string): Promise<TrabajoCapturaLote[]> => {
  const params: Record<string, string> = {};
  if (estado) params.estado = estado;
  const response = await apiClient.get<TrabajoCapturaLote[]>('/documentos/capturas/trabajos/', { params });
  return response.data;
};

export const obtenerTrabajoCaptura = async (id: number): Promise<TrabajoCapturaLote> => {
  const response = await apiClient.get<TrabajoCapturaLote>(`/documentos/capturas/trabajos/${id}/`);
  return response.data;
};

export const cancelarTrabajoCaptura = async (id: number): Promise<TrabajoCapturaLote> => {
  const response = await apiClient.post<TrabajoCapturaLote>(`/documentos/capturas/trabajos/${id}/cancelar/`);
  notificarCambioTrabajos();
  return response.data;
};

export interface ItemResultadoDescartarLote {
  captura_id: number;
  estado: 'ELIMINADO' | 'OMITIDO' | 'ERROR';
  detalle: string;
}

export interface RespuestaDescartarLote {
  total_solicitados: number;
  eliminados: number;
  omitidos: number;
  errores: number;
  resultados: ItemResultadoDescartarLote[];
}

/**
 * Descarta en lote capturas pendientes o ligadas a un comprobante en estado BORRADOR.
 */
export const descartarLoteCapturas = async (capturaIds: number[]): Promise<RespuestaDescartarLote> => {
  const response = await apiClient.post<RespuestaDescartarLote>('/documentos/capturas/descartar-lote/', {
    captura_ids: capturaIds,
  });
  return response.data;
};

/**
 * Aprueba revisión y confirma directamente en Kardex Valorizado (individual o en lote).
 */
export const aprobarYConfirmarCapturas = async (
  capturaIds: number[],
  almacenId?: number
): Promise<RespuestaAprobarConfirmar> => {
  const response = await apiClient.post<RespuestaAprobarConfirmar>('/documentos/capturas/aprobar-confirmar/', {
    captura_ids: capturaIds,
    almacen_id: almacenId ?? null,
  });
  return response.data;
};

/**
 * Marca o desmarca una línea de captura como no inventariable (servicio/gasto).
 */
export const marcarLineaKardexCaptura = async (
  capturaId: number,
  numeroLinea: number,
  omitirKardex: boolean
): Promise<DocumentoCaptura> => {
  const response = await apiClient.patch<DocumentoCaptura>(
    `/documentos/capturas/${capturaId}/linea-kardex/`,
    {
      numero_linea: numeroLinea,
      omitir_kardex: omitirKardex,
    }
  );
  return response.data;
};


