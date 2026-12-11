import { NAV_SECCIONES, type IconoNav } from '../navegacion.ts';

export type CategoriaComando = 'ACCION' | 'MODULO' | 'EMPRESA';

export interface EmpresaComando {
  id: number;
  ruc: string;
  razon_social: string;
}

export interface ComandoPaleta {
  id: string;
  categoria: CategoriaComando;
  titulo: string;
  subtitulo: string;
  palabrasClave: string;
  icono: IconoNav | 'building';
  ruta?: string;
  empresaId?: number;
  empresaActiva?: boolean;
}

export interface ContextoComandos {
  esAdminGlobal: boolean;
  esAdminEmpresa: boolean;
  soloConsulta: boolean;
  empresas: readonly EmpresaComando[];
  empresaActivaId?: number | null;
}

/** Normaliza texto eliminando tildes/diacríticos y espacios sobrantes para búsqueda rápida. */
export function normalizarBusqueda(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function construirComandos(ctx: ContextoComandos): ComandoPaleta[] {
  const comandos: ComandoPaleta[] = [];

  if (!ctx.soloConsulta) {
    comandos.push(
      {
        id: 'accion:nuevo-comprobante',
        categoria: 'ACCION',
        titulo: 'Nuevo Comprobante',
        subtitulo: 'Registrar compra o venta manual',
        palabrasClave: 'crear registrar factura boleta compra venta comprobante',
        icono: 'comprobantes',
        ruta: '/comprobantes?nuevo=1',
      },
      {
        id: 'accion:subir-lote-xml-pdf',
        categoria: 'ACCION',
        titulo: 'Subir XML / PDF / ZIP',
        subtitulo: 'Importación y homologación de comprobantes',
        palabrasClave: 'escaner ocr sunat xml pdf imagen zip lote captura',
        icono: 'captura',
        ruta: '/captura-homologacion',
      }
    );
    if (ctx.esAdminEmpresa || ctx.esAdminGlobal) {
      comandos.push({
        id: 'accion:importar-excel',
        categoria: 'ACCION',
        titulo: 'Importar Excel al Kardex',
        subtitulo: 'Carga masiva histórica de entradas y salidas',
        palabrasClave: 'xlsx excel carga masiva historico kardex lotes',
        icono: 'comprobantes',
        ruta: '/comprobantes/importar',
      });
    }
  }

  for (const seccion of NAV_SECCIONES) {
    for (const item of seccion.items) {
      if (item.soloAdminGlobal && !ctx.esAdminGlobal) continue;
      comandos.push({
        id: `mod:${item.path}`,
        categoria: 'MODULO',
        titulo: item.label,
        subtitulo: seccion.title,
        palabrasClave: `${seccion.title} ${item.label} ${item.path}`,
        icono: item.icono,
        ruta: item.path,
      });
    }
  }

  if (ctx.esAdminEmpresa || ctx.esAdminGlobal) {
    comandos.push({
      id: 'mod:/comprobantes/importar',
      categoria: 'MODULO',
      titulo: 'Importación Masiva Excel',
      subtitulo: 'OPERACIONES',
      palabrasClave: 'excel xlsx importar masiva lotes diferencias kardex',
      icono: 'comprobantes',
      ruta: '/comprobantes/importar',
    });
  }

  for (const emp of ctx.empresas) {
    const esActiva = ctx.empresaActivaId === emp.id;
    comandos.push({
      id: `emp:${emp.id}`,
      categoria: 'EMPRESA',
      titulo: emp.razon_social,
      subtitulo: esActiva ? `RUC ${emp.ruc} · Activa` : `Cambiar a empresa · RUC ${emp.ruc}`,
      palabrasClave: `${emp.razon_social} ${emp.ruc} empresa cambiar`,
      icono: 'building',
      empresaId: emp.id,
      empresaActiva: esActiva,
    });
  }

  return comandos;
}

export function filtrarComandos(
  comandos: readonly ComandoPaleta[],
  consulta: string
): ComandoPaleta[] {
  const q = normalizarBusqueda(consulta);
  if (!q) {
    return comandos.filter((c) => !c.empresaActiva);
  }
  const terminos = q.split(/\s+/).filter(Boolean);
  return comandos.filter((c) => {
    const corpus = normalizarBusqueda(`${c.titulo} ${c.subtitulo} ${c.palabrasClave}`);
    return terminos.every((t) => corpus.includes(t));
  });
}
