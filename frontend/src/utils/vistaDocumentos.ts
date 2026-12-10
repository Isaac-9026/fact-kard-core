/**
 * Comprobantes y Notas de Crédito/Débito son la MISMA pantalla (DocumentosPage) con un modo
 * distinto. Aquí está toda la diferencia entre modos, como funciones puras: qué filtros fijos
 * se envían a la API, qué tipos de comprobante ofrece el formulario y con qué clase se abre.
 *
 * Bloque 13: Compras y Ventas dejaron de ser pantallas propias. Son las pestañas
 * `Todos | Compras | Ventas` de Comprobantes, guardadas en la URL (`/comprobantes?clase=COMPRA`);
 * las rutas antiguas `/compras` y `/ventas` redirigen ahí (navegacion.ts, RUTAS_ANTERIORES).
 */
export type ClaseVista = 'COMPRA' | 'VENTA';
export type VistaDocumentos = 'COMPROBANTES' | 'NOTAS';

export interface FiltrosUsuarioDocumentos {
  clase?: ClaseVista;
  periodo?: number;
  estado?: string;
  estado_revision?: string;
  search?: string;
  excluir_anulados?: '1';
}

export interface FiltrosApiDocumentos extends FiltrosUsuarioDocumentos {
  es_nota?: boolean;
}

export interface ConfigVistaDocumentos {
  titulo: string;
  descripcion: string;
  /** true = solo notas; false = sin notas. */
  esNota: boolean;
  botonNuevo: string;
}

export const CONFIG_VISTAS: Record<VistaDocumentos, ConfigVistaDocumentos> = {
  COMPROBANTES: {
    titulo: 'Comprobantes',
    descripcion: 'Gestión de comprobantes comerciales de compra y venta.',
    esNota: false,
    botonNuevo: 'Nuevo Comprobante',
  },
  NOTAS: {
    titulo: 'Notas de Crédito / Débito',
    descripcion: 'Notas de crédito y débito de compras y ventas, vinculadas a su comprobante de origen.',
    esNota: true,
    botonNuevo: 'Nueva Nota',
  },
};

/** Filtros que se envían a la API: los del usuario (incluida la clase de la pestaña) más los fijos de la vista. */
export const filtrosApiDocumentos = <F extends FiltrosUsuarioDocumentos>(
  vista: VistaDocumentos,
  usuario: F,
): F & { es_nota?: boolean } => ({ ...usuario, es_nota: CONFIG_VISTAS[vista].esNota });

/** Tipos de comprobante que ofrece el formulario según la vista (notas o no notas). */
export const tiposComprobanteDeVista = <T extends { es_nota?: boolean }>(vista: VistaDocumentos, tipos: T[]): T[] =>
  tipos.filter((t) => Boolean(t.es_nota) === CONFIG_VISTAS[vista].esNota);

// ---- Pestañas de Comprobantes -------------------------------------------------------------

export type TabComprobantes = 'TODOS' | ClaseVista;

export const TABS_COMPROBANTES: { valor: TabComprobantes; etiqueta: string }[] = [
  { valor: 'TODOS', etiqueta: 'Todos' },
  { valor: 'COMPRA', etiqueta: 'Compras' },
  { valor: 'VENTA', etiqueta: 'Ventas' },
];

/** `?clase=COMPRA` → Compras, `?clase=VENTA` → Ventas; sin parámetro (o inválido) → Todos. */
export const tabDesdeQuery = (clase: string | null | undefined): TabComprobantes => {
  const valor = (clase ?? '').trim().toUpperCase();
  return valor === 'COMPRA' || valor === 'VENTA' ? valor : 'TODOS';
};

/** Clase que se filtra en la API para la pestaña (Todos = sin filtro de clase). */
export const claseDeTab = (tab: TabComprobantes): ClaseVista | undefined => (tab === 'TODOS' ? undefined : tab);

/** Query de la URL al cambiar de pestaña: conserva los demás parámetros y solo cambia `clase`. */
export const queryConTab = (actual: string | URLSearchParams, tab: TabComprobantes): URLSearchParams => {
  const params = new URLSearchParams(actual);
  if (tab === 'TODOS') params.delete('clase');
  else params.set('clase', tab);
  return params;
};

/**
 * Clase con la que se abre "Nuevo Comprobante": la de la pestaña activa (Compras/Ventas) o la
 * última usada si se está en Todos. En el modal la clase se puede cambiar igual.
 */
export const claseInicialNuevo = (tab: TabComprobantes, actual: ClaseVista): ClaseVista => claseDeTab(tab) ?? actual;

/** Venta importada desde Excel: todas sus líneas sin precio de venta o solo algunas. */
export type EstadoPrecioVenta = 'SIN_PRECIO' | 'PRECIO_INCOMPLETO';

export const SIN_IMPORTE = '—';

export const MENSAJE_SIN_PRECIO_VENTA =
  'El Excel contiene el costo de salida del inventario. Para calcular el importe vendido se necesita el precio unitario de venta.';

/** Etiqueta de la venta según el dato guardado por el importador (null: se muestra normal). */
export const etiquetaPrecioVenta = (estado: EstadoPrecioVenta | null | undefined): string | null =>
  estado === 'SIN_PRECIO' ? 'Sin precio de venta' : estado === 'PRECIO_INCOMPLETO' ? 'Precio incompleto' : null;

/**
 * Base, IGV y Total del comprobante: con precio faltante (total o parcial) se muestra «—» en vez de
 * un importe que haría creer que el cliente pagó 0 o solo una parte. Un 0.00 informado se muestra tal cual.
 */
export const importeComprobante = (
  doc: { estado_precio_venta?: EstadoPrecioVenta | null },
  valor: string | number | null | undefined,
  formatear: (v: string | number | null | undefined) => string,
): string => (doc.estado_precio_venta ? SIN_IMPORTE : formatear(valor));

/** Venta con precio faltante (total o parcial): en Pagos no hay total ni saldo que mostrar. */
export const importePendienteDeDeterminar = (doc: { estado_precio_venta?: EstadoPrecioVenta | null }): boolean =>
  Boolean(doc.estado_precio_venta);

/** Línea de venta importada cuyo Excel no traía precio (false); null/undefined/true se muestran normal. */
export const lineaSinPrecioVenta = (det: { precio_venta_informado?: boolean | null }): boolean =>
  det.precio_venta_informado === false;

/**
 * Los anulados se ocultan por defecto. Se muestran si el usuario marca «Mostrar anulados» o si
 * elige un estado en el filtro (un estado explícito, p. ej. ANULADO, siempre prevalece).
 */
export const excluirAnulados = (estado: string | undefined, mostrarAnulados: boolean): '1' | undefined =>
  !mostrarAnulados && !estado ? '1' : undefined;

/** Mensaje tras anular: avisa que el comprobante deja de verse si los anulados están ocultos. */
export const mensajeAnulado = (numero: string, anuladosVisibles: boolean): string =>
  `Documento ${numero} anulado con extorno.`
  + (anuladosVisibles ? '' : ' Ya no aparece en la lista: active la casilla «Mostrar anulados» para verlo.');
