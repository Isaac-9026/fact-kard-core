/**
 * Bloque 14 — reglas de archivo de la captura (mismas que valida el backend en
 * `apps/documentos/uploads.py`). Se muestran en pantalla y se verifican antes de subir para
 * dar un mensaje claro; el backend sigue siendo quien decide (extensión, MIME y contenido).
 */
export type TipoCaptura = 'XML' | 'PDF' | 'IMAGEN' | 'ESCANER';

export const TIPOS_CAPTURA: readonly TipoCaptura[] = ['XML', 'PDF', 'IMAGEN', 'ESCANER'];

/** Igual que `CAPTURA_MAX_BYTES` del backend (Nginx corta en 12 MB). */
export const CAPTURA_MAX_MB = 10;
export const CAPTURA_MAX_BYTES = CAPTURA_MAX_MB * 1024 * 1024;

export const EXTENSIONES_CAPTURA: Record<TipoCaptura, readonly string[]> = {
  XML: ['.xml'],
  PDF: ['.pdf'],
  IMAGEN: ['.jpg', '.jpeg', '.png'],
  ESCANER: ['.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff'],
};

export const DESCRIPCION_TIPO_CAPTURA: Record<TipoCaptura, { titulo: string; texto: string }> = {
  XML: {
    titulo: 'XML UBL 2.1',
    texto: 'Comprobante electrónico en XML UBL 2.1 (factura, boleta, nota de crédito o débito). Los datos se leen directamente del XML.',
  },
  PDF: {
    titulo: 'PDF',
    texto: 'PDF del comprobante. Si no tiene texto seleccionable, pegue abajo el texto obtenido con un programa de OCR y revise cada campo.',
  },
  IMAGEN: {
    titulo: 'Imagen',
    texto: 'Foto o captura del comprobante (JPG o PNG). Pegue abajo el texto reconocido por OCR y revise cada campo.',
  },
  ESCANER: {
    titulo: 'Escáner',
    texto: 'Comprobante en papel digitalizado con su escáner. Escanéelo con el programa del escáner, guárdelo como PDF, JPG, PNG o TIFF y súbalo aquí. El sistema no controla el escáner.',
  },
};

const extension = (nombre: string): string => {
  const base = nombre.split(/[\\/]/).pop() ?? '';
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i).toLowerCase() : '';
};

/** Lista para el atributo `accept` del input de archivo. */
export const acceptCaptura = (tipo: TipoCaptura): string => EXTENSIONES_CAPTURA[tipo].join(',');

/** Texto visible: ".pdf, .jpg, .jpeg, .png, .tif, .tiff · máx. 10 MB". */
export const formatosVisibles = (tipo: TipoCaptura): string =>
  `${EXTENSIONES_CAPTURA[tipo].join(', ')} · máx. ${CAPTURA_MAX_MB} MB`;

/**
 * Tipo sugerido según la extensión. Si el tipo actual ya admite el archivo se mantiene
 * (un PDF elegido con ESCANER sigue siendo ESCANER).
 */
export const tipoSugerido = (nombre: string, actual: TipoCaptura): TipoCaptura => {
  const ext = extension(nombre);
  if (EXTENSIONES_CAPTURA[actual].includes(ext)) return actual;
  if (ext === '.xml') return 'XML';
  if (ext === '.pdf') return 'PDF';
  if (['.jpg', '.jpeg', '.png'].includes(ext)) return 'IMAGEN';
  if (['.tif', '.tiff'].includes(ext)) return 'ESCANER';
  return actual;
};

/** Mensaje de error si el archivo no cumple las reglas visibles; `null` si puede enviarse. */
export const validarArchivoCaptura = (archivo: { name: string; size: number }, tipo: TipoCaptura): string | null => {
  const ext = extension(archivo.name);
  const permitidas = EXTENSIONES_CAPTURA[tipo];
  if (!ext || !permitidas.includes(ext)) {
    return `El archivo "${archivo.name}" no es válido para ${DESCRIPCION_TIPO_CAPTURA[tipo].titulo}. Formatos permitidos: ${permitidas.join(', ')}.`;
  }
  if (archivo.size <= 0) return 'El archivo está vacío.';
  if (archivo.size > CAPTURA_MAX_BYTES) {
    return `El archivo supera el tamaño máximo permitido (${CAPTURA_MAX_MB} MB).`;
  }
  return null;
};

/** Pasos del flujo, en el orden en que se recorren en pantalla. */
export const PASOS_CAPTURA = [
  'Archivo',
  'Extracción',
  'Vista previa',
  'Validación',
  'Homologación',
  'Crear comprobante',
] as const;

/** Atributo `accept` cuando se permite seleccionar lote de XML o paquete ZIP. */
export const acceptCapturaXMLConZip = (): string => '.xml,.zip';

/** Validación previa para archivos individuales dentro de una selección de lote XML o ZIP. */
export const validarArchivoLoteXML = (archivo: { name: string; size: number }): string | null => {
  const ext = extension(archivo.name);
  if (!['.xml', '.zip'].includes(ext)) {
    return `El archivo "${archivo.name}" no es válido. Solo se admiten archivos .xml o paquetes .zip.`;
  }
  if (archivo.size <= 0) return `El archivo "${archivo.name}" está vacío.`;
  if (archivo.size > CAPTURA_MAX_BYTES) {
    return `El archivo "${archivo.name}" supera el tamaño máximo permitido (${CAPTURA_MAX_MB} MB).`;
  }
  return null;
};

/**
 * Paso en el que está la captura seleccionada (índice de PASOS_CAPTURA): sin captura → Archivo;
 * subida y sin comprobante → Validación (revisar, corregir y homologar); con borrador → Crear
 * comprobante (falta confirmarlo en Comprobantes: nada se registra solo).
 */
export const pasoActualCaptura = (c: { documento_id?: number | null } | null): number => {
  if (!c) return 0;
  return c.documento_id ? 5 : 3;
};

export const EXTENSIONES_LOTE_MIXTO = ['.xml', '.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff', '.zip'] as const;

export const acceptCapturaLoteMixto = (): string => EXTENSIONES_LOTE_MIXTO.join(',');

export const validarArchivoLoteMixto = (archivo: { name: string; size: number }): string | null => {
  const ext = extension(archivo.name);
  if (!EXTENSIONES_LOTE_MIXTO.includes(ext as (typeof EXTENSIONES_LOTE_MIXTO)[number])) {
    return `El archivo "${archivo.name}" no es válido. Formatos permitidos: ${EXTENSIONES_LOTE_MIXTO.join(', ')}.`;
  }
  if (archivo.size <= 0) return `El archivo "${archivo.name}" está vacío.`;
  const maxBytes = ext === '.zip' ? CAPTURA_MAX_BYTES * 5 : CAPTURA_MAX_BYTES;
  const maxMb = ext === '.zip' ? CAPTURA_MAX_MB * 5 : CAPTURA_MAX_MB;
  if (archivo.size > maxBytes) {
    return `El archivo "${archivo.name}" supera el máximo permitido (${maxMb} MB).`;
  }
  return null;
};

export const formatearTamanoKB = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) {
    const mbDecimos = Math.round((bytes * 10) / (1024 * 1024));
    const enteros = Math.floor(mbDecimos / 10);
    const dec = mbDecimos % 10;
    return `${enteros}.${dec} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

export type SemaforoFiltro =
  | 'TODOS'
  | 'LISTO_PARA_CONFIRMAR'
  | 'PENDIENTE_HOMOLOGACION'
  | 'REQUIERE_CORRECCION'
  | 'CONFIRMADO'
  | 'ANULADO';

export interface CapturaConSemaforo {
  id: number;
  tipo: string;
  documento_serie_numero?: string | null;
  estado_operativo?: {
    semaforo: Exclude<SemaforoFiltro, 'TODOS'>;
    resumen?: {
      serie_numero?: string;
      contraparte_documento?: string;
      contraparte_nombre?: string;
    };
  };
}

export const contarPorSemaforo = (capturas: readonly CapturaConSemaforo[]): Record<SemaforoFiltro, number> => {
  const conteos: Record<SemaforoFiltro, number> = {
    TODOS: capturas.length,
    LISTO_PARA_CONFIRMAR: 0,
    PENDIENTE_HOMOLOGACION: 0,
    REQUIERE_CORRECCION: 0,
    CONFIRMADO: 0,
    ANULADO: 0,
  };
  for (const c of capturas) {
    const sem = c.estado_operativo?.semaforo ?? 'REQUIERE_CORRECCION';
    conteos[sem] = (conteos[sem] || 0) + 1;
  }
  return conteos;
};

export const filtrarCapturasBandeja = <T extends CapturaConSemaforo>(
  capturas: readonly T[],
  filtroSemaforo: SemaforoFiltro,
  busqueda: string
): T[] => {
  const q = busqueda.trim().toLowerCase();
  return capturas.filter((c) => {
    const sem = c.estado_operativo?.semaforo ?? 'REQUIERE_CORRECCION';
    if (filtroSemaforo !== 'TODOS' && sem !== filtroSemaforo) return false;
    if (!q) return true;
    const sn = (c.estado_operativo?.resumen?.serie_numero || c.documento_serie_numero || '').toLowerCase();
    const doc = (c.estado_operativo?.resumen?.contraparte_documento || '').toLowerCase();
    const nombre = (c.estado_operativo?.resumen?.contraparte_nombre || '').toLowerCase();
    const tipo = (c.tipo || '').toLowerCase();
    return sn.includes(q) || doc.includes(q) || nombre.includes(q) || tipo.includes(q) || `#${c.id}`.includes(q);
  });
};

export const esTrabajoCapturaActivo = (trabajo?: { estado?: string } | null): boolean =>
  trabajo?.estado === 'EN_COLA' || trabajo?.estado === 'PROCESANDO';
