import { decimalOCero } from './decimal.ts';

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
  ruta_archivo?: string | null;
  creado_en?: string;
  documento_id?: number | null;
  documento_estado?: string | null;
  documento_serie_numero?: string | null;
  estado_operativo?: {
    semaforo: Exclude<SemaforoFiltro, 'TODOS'>;
    puede_confirmar?: boolean;
    puede_confirmar_en_lote?: boolean;
    origen_en_bandeja_id?: number | null;
    espera_origen_en_bandeja?: boolean;
    aviso_origen_bandeja?: string | null;
    resumen?: {
      serie_numero?: string;
      fecha_emision?: string;
      total?: string;
      contraparte_documento?: string;
      contraparte_nombre?: string;
    };
  };
}

export type TipoFiltroCaptura = 'TODOS' | 'XML' | 'PDF' | 'IMAGEN' | 'ESCANER';

export type OrdenCapturaBandeja = 'RECIENTES' | 'ESTADO' | 'FECHA_DESC' | 'TOTAL_DESC' | 'PROVEEDOR';

export interface ResumenColaLoteMixto {
  total: number;
  xml: number;
  ocr: number;
  zip: number;
  debeForzarAsincrono: boolean;
  requiereConfirmacionIa: boolean;
}

export const resumirColaLoteMixto = (
  archivos: readonly { name: string; size: number }[]
): ResumenColaLoteMixto => {
  let xml = 0;
  let ocr = 0;
  let zip = 0;

  for (const archivo of archivos) {
    const ext = extension(archivo.name);
    if (ext === '.xml') xml += 1;
    else if (ext === '.zip') zip += 1;
    else if (['.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff'].includes(ext)) ocr += 1;
  }

  return {
    total: archivos.length,
    xml,
    ocr,
    zip,
    debeForzarAsincrono: ocr >= 2 || zip >= 1,
    requiereConfirmacionIa: ocr > 3 || zip >= 1,
  };
};

export const nombreArchivoCaptura = (rutaArchivo?: string | null): string => {
  if (!rutaArchivo) return '';
  const base = rutaArchivo.split(/[\\/]/).pop() ?? '';
  if (!base) return '';
  const matchHash = /^([0-9a-f]{64})(\.[a-z0-9]+)$/i.exec(base);
  if (matchHash) {
    return `${matchHash[1].slice(0, 8)}…${matchHash[2].toLowerCase()}`;
  }
  return base;
};

export const esCapturaDescartable = (c: {
  documento_id?: number | null;
  documento_estado?: string | null;
}): boolean => c.documento_id === null || c.documento_id === undefined || c.documento_estado === 'BORRADOR';

const PRIORIDAD_ESTADO_ORDEN: Record<Exclude<SemaforoFiltro, 'TODOS'>, number> = {
  REQUIERE_CORRECCION: 0,
  PENDIENTE_HOMOLOGACION: 1,
  LISTO_PARA_CONFIRMAR: 2,
  CONFIRMADO: 3,
  ANULADO: 4,
};

export interface OpcionesFiltroBandeja {
  tipoFiltro?: TipoFiltroCaptura;
  soloIds?: ReadonlySet<number> | null;
  orden?: OrdenCapturaBandeja;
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
  busqueda: string,
  opciones: OpcionesFiltroBandeja = {}
): T[] => {
  const { tipoFiltro = 'TODOS', soloIds = null, orden = 'RECIENTES' } = opciones;
  const q = busqueda.trim().toLowerCase();

  const filtradas = capturas.filter((c) => {
    if (soloIds && !soloIds.has(c.id)) return false;
    const sem = c.estado_operativo?.semaforo ?? 'REQUIERE_CORRECCION';
    if (filtroSemaforo !== 'TODOS' && sem !== filtroSemaforo) return false;
    if (tipoFiltro !== 'TODOS' && (c.tipo || '').toUpperCase() !== tipoFiltro) return false;
    if (!q) return true;
    const sn = (c.estado_operativo?.resumen?.serie_numero || c.documento_serie_numero || '').toLowerCase();
    const doc = (c.estado_operativo?.resumen?.contraparte_documento || '').toLowerCase();
    const nombre = (c.estado_operativo?.resumen?.contraparte_nombre || '').toLowerCase();
    const tipo = (c.tipo || '').toLowerCase();
    const archivo = nombreArchivoCaptura(c.ruta_archivo).toLowerCase();
    return (
      sn.includes(q) ||
      doc.includes(q) ||
      nombre.includes(q) ||
      tipo.includes(q) ||
      archivo.includes(q) ||
      `#${c.id}`.includes(q)
    );
  });

  if (orden === 'RECIENTES') {
    return filtradas;
  }

  const copia = [...filtradas];
  copia.sort((a, b) => {
    if (orden === 'ESTADO') {
      const pa = PRIORIDAD_ESTADO_ORDEN[a.estado_operativo?.semaforo ?? 'REQUIERE_CORRECCION'];
      const pb = PRIORIDAD_ESTADO_ORDEN[b.estado_operativo?.semaforo ?? 'REQUIERE_CORRECCION'];
      if (pa !== pb) return pa - pb;
      return b.id - a.id;
    }
    if (orden === 'FECHA_DESC') {
      const fa = a.estado_operativo?.resumen?.fecha_emision || '';
      const fb = b.estado_operativo?.resumen?.fecha_emision || '';
      if (fa !== fb) return fb.localeCompare(fa);
      return b.id - a.id;
    }
    if (orden === 'TOTAL_DESC') {
      const ta = decimalOCero(a.estado_operativo?.resumen?.total);
      const tb = decimalOCero(b.estado_operativo?.resumen?.total);
      const cmp = tb.cmp(ta);
      if (cmp !== 0) return cmp;
      return b.id - a.id;
    }
    if (orden === 'PROVEEDOR') {
      const na = (a.estado_operativo?.resumen?.contraparte_nombre || '').toLowerCase();
      const nb = (b.estado_operativo?.resumen?.contraparte_nombre || '').toLowerCase();
      if (na !== nb) {
        if (!na) return 1;
        if (!nb) return -1;
        return na.localeCompare(nb);
      }
      return b.id - a.id;
    }
    return b.id - a.id;
  });
  return copia;
};

export const esTrabajoCapturaActivo = (trabajo?: { estado?: string } | null): boolean =>
  trabajo?.estado === 'EN_COLA' || trabajo?.estado === 'PROCESANDO';

/**
 * IDs confirmables en la bandeja cuando se pulsa "Seleccionar listos":
 * incluye comprobantes listos por sí solos y notas listas cuyo origen también está listo en la bandeja.
 */
export const idsListosParaLote = (capturas: readonly CapturaConSemaforo[]): number[] => {
  const listos = new Set<number>();
  for (const c of capturas) {
    if (c.estado_operativo?.puede_confirmar) {
      listos.add(c.id);
    }
  }
  // Segunda pasada: incorporar notas listas cuyo comprobante de origen ya forma parte del lote.
  for (const c of capturas) {
    const op = c.estado_operativo;
    if (
      op?.puede_confirmar_en_lote &&
      op.espera_origen_en_bandeja &&
      op.origen_en_bandeja_id != null &&
      listos.has(op.origen_en_bandeja_id)
    ) {
      listos.add(c.id);
    }
  }
  return capturas.filter((c) => listos.has(c.id)).map((c) => c.id);
};

/**
 * De los IDs seleccionados, retorna los que pueden confirmarse juntos en un solo lote:
 * comprobantes independientes listos o notas listas cuyo comprobante de origen también fue seleccionado.
 */
export const idsConfirmablesEnSeleccion = (
  capturas: readonly CapturaConSemaforo[],
  seleccionadosIds: readonly number[]
): number[] => {
  const selSet = new Set(seleccionadosIds);
  const porId = new Map(capturas.map((c) => [c.id, c]));
  const confirmables = new Set<number>();

  for (const id of seleccionadosIds) {
    const c = porId.get(id);
    if (c?.estado_operativo?.puede_confirmar) {
      confirmables.add(id);
    }
  }
  for (const id of seleccionadosIds) {
    const op = porId.get(id)?.estado_operativo;
    if (
      op?.puede_confirmar_en_lote &&
      op.espera_origen_en_bandeja &&
      op.origen_en_bandeja_id != null &&
      selSet.has(op.origen_en_bandeja_id) &&
      confirmables.has(op.origen_en_bandeja_id)
    ) {
      confirmables.add(id);
    }
  }
  return seleccionadosIds.filter((id) => confirmables.has(id));
};
