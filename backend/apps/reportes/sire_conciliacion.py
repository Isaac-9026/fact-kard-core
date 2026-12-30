"""
Conciliador de completitud contra el SIRE de SUNAT (RCE Compras / RVIE Ventas).

Permite subir la propuesta/exportación del SIRE en formato `.txt` (delimitado por `|`),
`.csv` (`,`, `;` o `|`) o `.xlsx`, y cruzarla contra `Documento` de la empresa y período
activos para detectar:
- COINCIDE: registrado y confirmado en Fact-Kard con total coincidente.
- FALTANTE_EN_FACTKARD: presente en SIRE pero no registrado en el período en Fact-Kard
  (advierte si aparece en otro período de la misma empresa).
- BORRADOR_SIN_CONFIRMAR: existe en Fact-Kard pero aún está en BORRADOR (no mueve Kardex).
- CON_DIFERENCIA: existe en ambos pero difiere el total, moneda o estado (p. ej. ANULADO).
- SOLO_EN_FACTKARD: registrado (no anulado) en Fact-Kard para ese período/clase y ausente en SIRE.

Reglas estrictas:
- 100% lectura sobre la base de datos (no crea ni modifica comprobantes).
- Aislamiento estricto por `empresa_id`.
- 100% aritmética `decimal.Decimal` (`ROUND_HALF_UP`), cero `float`.
- Exportación `.xlsx` protegida contra inyección de fórmulas (`neutralizar_formulas`).
"""
import csv
import io
import os
import re
import unicodedata
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Dict, List, Optional, Tuple

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from rest_framework.exceptions import ValidationError

from apps.documentos.models import Documento
from apps.documentos.services import normalizar_numero, normalizar_serie
from apps.empresas.models import Periodo
from apps.inventario.homologacion import solo_digitos
from apps.reportes.excel_seguro import neutralizar_formulas

MAX_BYTES_SIRE = 10 * 1024 * 1024
TOLERANCIA_MONTO = Decimal('0.05')
EXTENSIONES_SIRE = ('.txt', '.csv', '.xlsx')
CERO = Decimal('0.00')
Q2 = Decimal('0.01')

_RE_NUMERO_LIMPIO = re.compile(r'[^0-9.,\-]')
_MONEDAS_SIRE = {'PEN', 'USD', 'SOL', 'SOLES', 'US$'}

ORDEN_ESTADOS = {
    'FALTANTE_EN_FACTKARD': 0,
    'BORRADOR_SIN_CONFIRMAR': 1,
    'CON_DIFERENCIA': 2,
    'SOLO_EN_FACTKARD': 3,
    'COINCIDE': 4,
}


def _normalizar_encabezado(valor: Any) -> str:
    texto = str(valor or '').strip().lower()
    texto = unicodedata.normalize('NFKD', texto)
    texto = ''.join(ch for ch in texto if not unicodedata.combining(ch))
    texto = re.sub(r'[^a-z0-9]+', ' ', texto)
    return texto.strip()


def _limpiar_celda(valor: Any) -> str:
    if valor is None:
        return ''
    if isinstance(valor, datetime):
        return valor.date().isoformat()
    if isinstance(valor, date):
        return valor.isoformat()
    if isinstance(valor, Decimal):
        return str(valor)
    return str(valor).strip()


def _parsear_fecha(valor: Any) -> str:
    if isinstance(valor, datetime):
        return valor.date().isoformat()
    if isinstance(valor, date):
        return valor.isoformat()
    texto = str(valor or '').strip()
    if not texto:
        return ''
    if re.match(r'^\d{4}-\d{2}-\d{2}', texto):
        return texto[:10]
    m_dmy = re.match(r'^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})', texto)
    if m_dmy:
        d, m, y = m_dmy.groups()
        try:
            return date(int(y), int(m), int(d)).isoformat()
        except ValueError:
            return ''
    return ''


def _parsear_decimal(valor: Any) -> Optional[Decimal]:
    if isinstance(valor, Decimal):
        return valor.quantize(Q2, rounding=ROUND_HALF_UP)
    if isinstance(valor, bool) or valor is None:
        return None
    if isinstance(valor, int):
        return Decimal(valor).quantize(Q2, rounding=ROUND_HALF_UP)
    texto = str(valor).strip()
    if not texto:
        return None
    limpio = _RE_NUMERO_LIMPIO.sub('', texto)
    if not limpio or limpio in ('-', '.', ','):
        return None
    if ',' in limpio and '.' in limpio:
        if limpio.rfind(',') > limpio.rfind('.'):
            limpio = limpio.replace('.', '').replace(',', '.')
        else:
            limpio = limpio.replace(',', '')
    elif ',' in limpio:
        partes = limpio.split(',')
        if len(partes) == 2 and len(partes[1]) <= 2:
            limpio = limpio.replace(',', '.')
        else:
            limpio = limpio.replace(',', '')
    try:
        return Decimal(limpio).quantize(Q2, rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return None


def _normalizar_moneda(valor: Any) -> str:
    m = str(valor or '').strip().upper()
    if m in ('', 'SOL', 'SOLES', 'S/', 'S/.'):
        return 'PEN'
    if m in ('US$', 'DOLARES', 'DÓLARES'):
        return 'USD'
    return m[:3]


def _normalizar_tipo_cp(valor: Any) -> str:
    texto = str(valor or '').strip().upper()
    if not texto:
        return ''
    dig = solo_digitos(texto)
    if dig and len(dig) <= 2:
        return dig.zfill(2)
    return texto[:2]


def _decodificar_texto(raw: bytes) -> str:
    for encoding in ('utf-8-sig', 'utf-8', 'latin-1'):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode('latin-1', errors='replace')


def _detectar_delimitador(lineas_muestra: List[str]) -> str:
    if not lineas_muestra:
        return '|'
    conteos = {d: sum(linea.count(d) for linea in lineas_muestra) for d in ('|', ';', ',')}
    # En SIRE oficial el pipe '|' aparece ~25+ veces por línea.
    if conteos['|'] >= len(lineas_muestra) * 3:
        return '|'
    mejor = max((';', ',', '|'), key=lambda d: conteos[d])
    return mejor if conteos[mejor] > 0 else ','


def _leer_filas_crudas(archivo) -> List[List[str]]:
    if archivo is None:
        raise ValidationError({'archivo': 'Adjunte el archivo exportado del SIRE (.txt, .csv o .xlsx).'})
    nombre = str(getattr(archivo, 'name', '') or '')
    ext = os.path.splitext(nombre.lower())[1]
    if ext not in EXTENSIONES_SIRE:
        raise ValidationError({
            'archivo': f'Formato "{ext or "desconocido"}" no soportado. Use archivos .txt, .csv o .xlsx.'
        })
    tamano = getattr(archivo, 'size', None)
    if tamano is not None:
        if tamano <= 0:
            raise ValidationError({'archivo': 'El archivo SIRE está vacío.'})
        if tamano > MAX_BYTES_SIRE:
            raise ValidationError({'archivo': 'El archivo SIRE supera el tamaño máximo permitido (10 MB).'})

    raw = archivo.read()
    if not raw:
        raise ValidationError({'archivo': 'El archivo SIRE está vacío.'})
    if len(raw) > MAX_BYTES_SIRE:
        raise ValidationError({'archivo': 'El archivo SIRE supera el tamaño máximo permitido (10 MB).'})

    if ext == '.xlsx':
        try:
            wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        except Exception as exc:  # noqa: BLE001
            raise ValidationError({'archivo': f'No se pudo leer el archivo Excel: {exc}'})
        ws = wb.active
        filas = [[_limpiar_celda(c) for c in row] for row in ws.iter_rows(values_only=True)]
        wb.close()
        return [f for f in filas if any(c != '' for c in f)]

    texto = _decodificar_texto(raw)
    lineas_no_vacias = [ln for ln in texto.splitlines() if ln.strip()]
    if not lineas_no_vacias:
        raise ValidationError({'archivo': 'El archivo SIRE no contiene registros.'})
    delim = _detectar_delimitador(lineas_no_vacias[:10])
    reader = csv.reader(io.StringIO(texto), delimiter=delim)
    return [[c.strip() for c in row] for row in reader if any(c.strip() for c in row)]


def _mapear_columnas_encabezado(fila: List[str]) -> Optional[Dict[str, int]]:
    norm = [_normalizar_encabezado(c) for c in fila]
    joined = ' '.join(norm)
    pistas = ('serie', 'tipo cp', 'total cp', 'fecha de emision', 'fecha emision', 'nro doc identidad', 'car sunat', 'ruc')
    if sum(1 for p in pistas if p in joined) < 2:
        return None

    mapa: Dict[str, int] = {}
    for idx, h in enumerate(norm):
        if not h:
            continue
        if 'car sunat' in h or h == 'car':
            mapa.setdefault('car', idx)
        elif 'fecha' in h and ('emision' in h or 'emitido' in h or h == 'fecha'):
            mapa.setdefault('fecha_emision', idx)
        elif 'tipo doc identidad' in h or 'tipo doc id' in h or 'tipo doc proveedor' in h or 'tipo doc cliente' in h:
            mapa.setdefault('tipo_doc_identidad', idx)
        elif 'tipo cp' in h or 'tipo comprobante' in h or 'tipo cdp' in h or h in ('tipo', 'td'):
            mapa.setdefault('tipo_cp', idx)
        elif 'serie' in h:
            mapa.setdefault('serie', idx)
        elif (
            'nro doc identidad' in h
            or 'num doc identidad' in h
            or 'numero doc identidad' in h
            or h in ('ruc', 'ruc proveedor', 'ruc emisor', 'ruc cliente', 'documento tercero', 'doc tercero')
            or ('nro' in h and 'identidad' in h)
        ):
            # Evitar confundir el RUC de la propia empresa en col 0 con el del tercero si hay columna específica.
            if h == 'ruc' and idx == 0 and any('identidad' in x for x in norm):
                continue
            mapa.setdefault('ruc', idx)
        elif (
            'nro cp' in h
            or 'num cp' in h
            or 'numero cp' in h
            or 'nro comprobante' in h
            or 'nro cdp' in h
            or 'correlativo' in h
            or h in ('numero', 'nro', 'num', 'nro doc', 'nro inicial')
        ):
            mapa.setdefault('numero', idx)
        elif 'razon social' in h or 'apellidos nombres' in h or 'apellidos y nombres' in h or h in ('proveedor', 'cliente', 'tercero', 'nombre'):
            if idx <= 2 and any('identidad' in x for x in norm):
                continue
            mapa.setdefault('razon_social', idx)
        elif 'total cp' in h or 'importe total' in h or h in ('total', 'total cdp', 'monto total'):
            mapa.setdefault('total', idx)
        elif 'moneda' in h:
            mapa.setdefault('moneda', idx)
        elif h in ('estado', 'estado cp', 'estado cdp', 'estado sunat'):
            mapa.setdefault('estado', idx)

    if 'serie' in mapa and ('numero' in mapa or 'total' in mapa) and ('tipo_cp' in mapa or 'total' in mapa):
        return mapa
    return None


def _valor_en(fila: List[str], idx: Optional[int]) -> str:
    if idx is None or idx < 0 or idx >= len(fila):
        return ''
    return fila[idx].strip()


def _es_fila_total(fila: List[str]) -> bool:
    inicio = ' '.join(_normalizar_encabezado(c) for c in fila[:5])
    return inicio.startswith('total') or inicio.startswith('resumen')


def _extraer_fila_sire_oficial(fila: List[str], *, clase: str, linea: int) -> Optional[Dict[str, Any]]:
    if len(fila) < 13:
        return None
    fecha = _parsear_fecha(_valor_en(fila, 4))
    tipo_cp = _normalizar_tipo_cp(_valor_en(fila, 6))
    serie = _valor_en(fila, 7)
    if clase == 'COMPRA':
        numero = _valor_en(fila, 9)
        ruc = solo_digitos(_valor_en(fila, 12))
        razon = _valor_en(fila, 13)
    else:
        numero = _valor_en(fila, 8)
        ruc = solo_digitos(_valor_en(fila, 11))
        razon = _valor_en(fila, 12)

    # Buscar columna de moneda en la ventana estándar del SIRE para localizar el Total CP justo antes.
    moneda = 'PEN'
    total: Optional[Decimal] = None
    for idx in range(18, min(len(fila), 36)):
        token = fila[idx].strip().upper()
        if token in _MONEDAS_SIRE:
            moneda = _normalizar_moneda(token)
            total = _parsear_decimal(fila[idx - 1])
            break
    if total is None:
        # Respaldo posicional habitual
        for cand_idx in (24, 23, 25, 22):
            if cand_idx < len(fila):
                val = _parsear_decimal(fila[cand_idx])
                if val is not None:
                    total = val
                    break

    if not tipo_cp or not serie or not numero:
        return None

    return {
        'linea': linea,
        'fecha_emision': fecha,
        'tipo_comprobante': tipo_cp,
        'serie': normalizar_serie(serie),
        'numero': normalizar_numero(numero),
        'ruc': ruc,
        'razon_social': razon,
        'moneda': moneda,
        'total': total if total is not None else CERO,
        'estado_sire': '',
    }


def parsear_archivo_sire(archivo, *, clase: str) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Parsea un archivo SIRE (RCE o RVIE) y retorna (registros, advertencias)."""
    if clase not in ('COMPRA', 'VENTA'):
        raise ValidationError({'clase': 'Use COMPRA (RCE) o VENTA (RVIE).'})

    filas = _leer_filas_crudas(archivo)
    advertencias: List[str] = []
    registros: List[Dict[str, Any]] = []

    idx_header: Optional[int] = None
    mapa: Optional[Dict[str, int]] = None
    for i, fila in enumerate(filas[:10]):
        detectado = _mapear_columnas_encabezado(fila)
        if detectado is not None:
            idx_header = i
            mapa = detectado
            break

    if mapa is not None and idx_header is not None:
        for num_fila, fila in enumerate(filas[idx_header + 1:], start=idx_header + 2):
            if _es_fila_total(fila):
                continue
            tipo_cp = _normalizar_tipo_cp(_valor_en(fila, mapa.get('tipo_cp')))
            serie_raw = _valor_en(fila, mapa.get('serie'))
            numero_raw = _valor_en(fila, mapa.get('numero'))
            if not serie_raw or not numero_raw:
                advertencias.append(f'Fila {num_fila}: omitida por no indicar serie o número.')
                continue
            total_dec = _parsear_decimal(_valor_en(fila, mapa.get('total')))
            if total_dec is None:
                advertencias.append(f'Fila {num_fila} ({serie_raw}-{numero_raw}): total no numérico, se asumió 0.00.')
                total_dec = CERO
            registros.append({
                'linea': num_fila,
                'fecha_emision': _parsear_fecha(_valor_en(fila, mapa.get('fecha_emision'))),
                'tipo_comprobante': tipo_cp or '01',
                'serie': normalizar_serie(serie_raw),
                'numero': normalizar_numero(numero_raw),
                'ruc': solo_digitos(_valor_en(fila, mapa.get('ruc'))),
                'razon_social': _valor_en(fila, mapa.get('razon_social')),
                'moneda': _normalizar_moneda(_valor_en(fila, mapa.get('moneda'))),
                'total': total_dec,
                'estado_sire': _valor_en(fila, mapa.get('estado')).upper(),
            })
    else:
        for num_fila, fila in enumerate(filas, start=1):
            if _es_fila_total(fila):
                continue
            reg = _extraer_fila_sire_oficial(fila, clase=clase, linea=num_fila)
            if reg is None:
                advertencias.append(f'Fila {num_fila}: formato no reconocido, omitida.')
                continue
            registros.append(reg)

    if not registros:
        raise ValidationError({
            'archivo': 'No se pudieron leer comprobantes válidos del archivo SIRE. Verifique el formato y las columnas.'
        })
    return registros, advertencias


def _texto_dec(valor: Optional[Decimal]) -> Optional[str]:
    if valor is None:
        return None
    return str(valor.quantize(Q2, rounding=ROUND_HALF_UP))


def _clave_doc(clase: str, ruc: str, tipo_cp: str, serie_norm: str, num_norm: str) -> Tuple[str, ...]:
    if clase == 'COMPRA':
        return (solo_digitos(ruc), tipo_cp, serie_norm, num_norm)
    return (tipo_cp, serie_norm, num_norm)


def conciliar_con_sire(*, empresa_id: int, periodo_id: int, clase: str, archivo) -> Dict[str, Any]:
    """Ejecuta la conciliación de completitud SIRE (RCE/RVIE) contra Fact-Kard en solo lectura."""
    clase = (clase or '').strip().upper()
    if clase not in ('COMPRA', 'VENTA'):
        raise ValidationError({'clase': 'Use COMPRA (RCE) o VENTA (RVIE).'})

    periodo = Periodo.objects.select_related('empresa').filter(pk=periodo_id, empresa_id=empresa_id).first()
    if periodo is None:
        raise ValidationError({'periodo_id': 'El período no existe o no pertenece a la empresa activa.'})

    registros_sire, advertencias = parsear_archivo_sire(archivo, clase=clase)

    docs_periodo = list(
        Documento.objects.filter(empresa_id=empresa_id, periodo=periodo, clase=clase)
        .select_related('tercero', 'tipo_comprobante', 'moneda_codigo')
        .exclude(estado='ANULADO', importacion_lote__isnull=False)
        .order_by('fecha_emision', 'tipo_comprobante__codigo_sunat', 'serie_normalizada', 'id')
    )

    indice_docs: Dict[Tuple[str, ...], Documento] = {}
    indice_docs_sin_ruc: Dict[Tuple[str, str, str], List[Documento]] = {}
    for d in docs_periodo:
        tipo_sunat = d.tipo_comprobante.codigo_sunat
        ruc_doc = solo_digitos(d.ruc_emisor if clase == 'COMPRA' else (d.tercero.numero_documento if d.tercero else ''))
        clave = _clave_doc(clase, ruc_doc, tipo_sunat, d.serie_normalizada, d.numero_normalizado)
        indice_docs[clave] = d
        indice_docs_sin_ruc.setdefault((tipo_sunat, d.serie_normalizada, d.numero_normalizado), []).append(d)

    docs_emparejados_ids = set()
    filas: List[Dict[str, Any]] = []
    claves_sire_vistas = set()
    faltantes_indices: List[int] = []
    totales_por_moneda: Dict[str, Dict[str, Decimal]] = {}

    def _acumular_moneda(moneda: str, sire_m: Decimal, fk_m: Decimal) -> None:
        m = moneda or 'PEN'
        acc = totales_por_moneda.setdefault(m, {'sire': CERO, 'factkard': CERO})
        acc['sire'] += sire_m
        acc['factkard'] += fk_m

    for reg in registros_sire:
        clave = _clave_doc(clase, reg['ruc'], reg['tipo_comprobante'], reg['serie'], reg['numero'])
        if clave in claves_sire_vistas:
            advertencias.append(
                f"Comprobante duplicado en el archivo SIRE: {reg['tipo_comprobante']} {reg['serie']}-{reg['numero']}."
            )
            continue
        claves_sire_vistas.add(clave)

        doc = indice_docs.get(clave)
        if doc is None and clase == 'COMPRA' and not reg['ruc']:
            cands = indice_docs_sin_ruc.get((reg['tipo_comprobante'], reg['serie'], reg['numero']), [])
            if len(cands) == 1:
                doc = cands[0]

        total_sire_abs = abs(reg['total']).quantize(Q2, rounding=ROUND_HALF_UP)

        if doc is None:
            _acumular_moneda(reg['moneda'], total_sire_abs, CERO)
            faltantes_indices.append(len(filas))
            filas.append({
                'estado_conciliacion': 'FALTANTE_EN_FACTKARD',
                'tipo_comprobante': reg['tipo_comprobante'],
                'serie': reg['serie'],
                'numero': reg['numero'],
                'comprobante': f"{reg['serie']}-{reg['numero']}",
                'fecha_emision': reg['fecha_emision'],
                'tercero_documento': reg['ruc'],
                'tercero_nombre': reg['razon_social'],
                'moneda': reg['moneda'],
                'total_sire': _texto_dec(total_sire_abs),
                'total_factkard': None,
                'diferencia': _texto_dec(total_sire_abs),
                'estado_factkard': None,
                'documento_id': None,
                'observacion': 'No registrado en Fact-Kard en este período.',
            })
            continue

        docs_emparejados_ids.add(doc.id)
        total_fk_abs = abs(doc.total or CERO).quantize(Q2, rounding=ROUND_HALF_UP)
        diferencia = (total_sire_abs - total_fk_abs).quantize(Q2, rounding=ROUND_HALF_UP)
        moneda_fk = doc.moneda_codigo_id or reg['moneda']
        tercero_doc = doc.ruc_emisor if clase == 'COMPRA' else (doc.tercero.numero_documento if doc.tercero else reg['ruc'])
        tercero_nom = doc.tercero.razon_social if doc.tercero else reg['razon_social']

        if doc.estado == 'BORRADOR':
            estado_conc = 'BORRADOR_SIN_CONFIRMAR'
            obs = 'Existe en Fact-Kard en BORRADOR; confirme para reflejar en Kardex.'
            _acumular_moneda(reg['moneda'], total_sire_abs, CERO)
        elif doc.estado == 'ANULADO':
            estado_conc = 'CON_DIFERENCIA'
            obs = 'El comprobante figura ANULADO en Fact-Kard pero aparece en el archivo SIRE.'
            _acumular_moneda(reg['moneda'], total_sire_abs, CERO)
        elif reg['moneda'] and moneda_fk != reg['moneda']:
            estado_conc = 'CON_DIFERENCIA'
            obs = f"Moneda distinta: SIRE ({reg['moneda']}) vs Fact-Kard ({moneda_fk})."
            _acumular_moneda(reg['moneda'], total_sire_abs, total_fk_abs)
        elif abs(diferencia) > TOLERANCIA_MONTO:
            estado_conc = 'CON_DIFERENCIA'
            obs = f"Diferencia de importe: SIRE {_texto_dec(total_sire_abs)} vs Fact-Kard {_texto_dec(total_fk_abs)}."
            _acumular_moneda(reg['moneda'], total_sire_abs, total_fk_abs)
        else:
            estado_conc = 'COINCIDE'
            obs = ''
            _acumular_moneda(reg['moneda'], total_sire_abs, total_fk_abs)

        filas.append({
            'estado_conciliacion': estado_conc,
            'tipo_comprobante': doc.tipo_comprobante.codigo_sunat,
            'serie': doc.serie_normalizada,
            'numero': doc.numero_normalizado,
            'comprobante': f'{doc.serie_normalizada}-{doc.numero_normalizado}',
            'fecha_emision': doc.fecha_emision.isoformat() if doc.fecha_emision else reg['fecha_emision'],
            'tercero_documento': tercero_doc or reg['ruc'],
            'tercero_nombre': tercero_nom or reg['razon_social'],
            'moneda': reg['moneda'] or moneda_fk,
            'total_sire': _texto_dec(total_sire_abs),
            'total_factkard': _texto_dec(total_fk_abs),
            'diferencia': _texto_dec(diferencia),
            'estado_factkard': doc.estado,
            'documento_id': doc.id,
            'observacion': obs,
        })

    # Detectar en una sola consulta si algún faltante fue registrado en OTRO período de la misma empresa
    if faltantes_indices:
        series_falt = {filas[i]['serie'] for i in faltantes_indices}
        nums_falt = {filas[i]['numero'] for i in faltantes_indices}
        otros = (
            Documento.objects.filter(
                empresa_id=empresa_id,
                clase=clase,
                serie_normalizada__in=series_falt,
                numero_normalizado__in=nums_falt,
            )
            .exclude(periodo=periodo)
            .exclude(estado='ANULADO', importacion_lote__isnull=False)
            .select_related('periodo', 'tipo_comprobante')
        )
        mapa_otros: Dict[Tuple[str, ...], Documento] = {}
        for d in otros:
            ruc_d = solo_digitos(d.ruc_emisor if clase == 'COMPRA' else '')
            mapa_otros[_clave_doc(clase, ruc_d, d.tipo_comprobante.codigo_sunat, d.serie_normalizada, d.numero_normalizado)] = d
        for i in faltantes_indices:
            f = filas[i]
            ruc_f = solo_digitos(f['tercero_documento']) if clase == 'COMPRA' else ''
            otro = mapa_otros.get(_clave_doc(clase, ruc_f, f['tipo_comprobante'], f['serie'], f['numero']))
            if otro is not None:
                f['observacion'] = (
                    f'Registrado en Fact-Kard en otro período: {otro.periodo.anio}-{otro.periodo.mes:02d} ({otro.estado}).'
                )

    # Documentos presentes en Fact-Kard (no anulados) pero ausentes en el archivo SIRE
    for d in docs_periodo:
        if d.id in docs_emparejados_ids or d.estado == 'ANULADO':
            continue
        total_fk_abs = abs(d.total or CERO).quantize(Q2, rounding=ROUND_HALF_UP)
        _acumular_moneda(d.moneda_codigo_id, CERO, total_fk_abs)
        tercero_doc = d.ruc_emisor if clase == 'COMPRA' else (d.tercero.numero_documento if d.tercero else '')
        tercero_nom = d.tercero.razon_social if d.tercero else ('CLIENTES VARIOS' if clase == 'VENTA' else '')
        filas.append({
            'estado_conciliacion': 'SOLO_EN_FACTKARD',
            'tipo_comprobante': d.tipo_comprobante.codigo_sunat,
            'serie': d.serie_normalizada,
            'numero': d.numero_normalizado,
            'comprobante': f'{d.serie_normalizada}-{d.numero_normalizado}',
            'fecha_emision': d.fecha_emision.isoformat() if d.fecha_emision else '',
            'tercero_documento': tercero_doc,
            'tercero_nombre': tercero_nom,
            'moneda': d.moneda_codigo_id,
            'total_sire': None,
            'total_factkard': _texto_dec(total_fk_abs),
            'diferencia': _texto_dec(-total_fk_abs),
            'estado_factkard': d.estado,
            'documento_id': d.id,
            'observacion': 'Registrado en Fact-Kard pero no aparece en el archivo SIRE cargado.',
        })

    filas.sort(key=lambda f: (
        ORDEN_ESTADOS.get(f['estado_conciliacion'], 9),
        f['fecha_emision'] or '9999-12-31',
        f['serie'],
        f['numero'],
    ))

    conteos = {k: 0 for k in ORDEN_ESTADOS}
    for f in filas:
        conteos[f['estado_conciliacion']] = conteos.get(f['estado_conciliacion'], 0) + 1

    total_sire = sum(
        conteos[k] for k in ('COINCIDE', 'FALTANTE_EN_FACTKARD', 'BORRADOR_SIN_CONFIRMAR', 'CON_DIFERENCIA')
    )
    porcentaje_completitud = (
        (Decimal(conteos['COINCIDE']) * Decimal('100') / Decimal(total_sire)).quantize(Q2, rounding=ROUND_HALF_UP)
        if total_sire > 0
        else Decimal('100.00')
    )

    return {
        'clase': clase,
        'registro_sire': 'RCE' if clase == 'COMPRA' else 'RVIE',
        'periodo': {'id': periodo.id, 'anio': periodo.anio, 'mes': periodo.mes},
        'empresa': {'ruc': periodo.empresa.ruc, 'razon_social': periodo.empresa.razon_social},
        'resumen': {
            'total_sire': total_sire,
            'total_factkard': conteos['COINCIDE'] + conteos['BORRADOR_SIN_CONFIRMAR'] + conteos['CON_DIFERENCIA'] + conteos['SOLO_EN_FACTKARD'],
            'coincide': conteos['COINCIDE'],
            'faltante_en_factkard': conteos['FALTANTE_EN_FACTKARD'],
            'borrador_sin_confirmar': conteos['BORRADOR_SIN_CONFIRMAR'],
            'con_diferencia': conteos['CON_DIFERENCIA'],
            'solo_en_factkard': conteos['SOLO_EN_FACTKARD'],
            'porcentaje_completitud': _texto_dec(porcentaje_completitud),
            'totales_por_moneda': {
                m: {
                    'sire': _texto_dec(v['sire']),
                    'factkard': _texto_dec(v['factkard']),
                    'diferencia': _texto_dec(v['sire'] - v['factkard']),
                }
                for m, v in sorted(totales_por_moneda.items())
            },
        },
        'advertencias': advertencias,
        'filas': filas,
    }


def nombre_archivo_conciliacion_sire(resultado: Dict[str, Any]) -> str:
    p = resultado['periodo']
    ruc = ''.join(c for c in resultado['empresa']['ruc'] if c.isalnum())
    return f"Conciliacion_SIRE_{resultado['registro_sire']}_{p['anio']}-{p['mes']:02d}_{ruc}.xlsx"


def exportar_conciliacion_sire_excel(resultado: Dict[str, Any]) -> io.BytesIO:
    """Exporta la conciliación SIRE en un libro Excel de 3 hojas protegido contra fórmulas."""
    libro = Workbook()
    header_fill = PatternFill('solid', fgColor='17365D')
    header_font = Font(bold=True, color='FFFFFF')
    bold = Font(bold=True)

    p = resultado['periodo']
    res = resultado['resumen']

    # Hoja 1: Resumen
    h_res = libro.active
    h_res.title = 'Resumen'
    h_res['A1'] = f"CONCILIACIÓN SIRE ({resultado['registro_sire']}) — {p['anio']}-{p['mes']:02d}"
    h_res['A1'].font = Font(bold=True, size=13)
    h_res['A2'] = f"{resultado['empresa']['ruc']} — {resultado['empresa']['razon_social']}"

    metricas = [
        ('Total comprobantes en SIRE', res['total_sire']),
        ('Total comprobantes en Fact-Kard (período)', res['total_factkard']),
        ('Coinciden', res['coincide']),
        ('Faltan en Fact-Kard', res['faltante_en_factkard']),
        ('Borradores sin confirmar', res['borrador_sin_confirmar']),
        ('Con diferencias', res['con_diferencia']),
        ('Solo en Fact-Kard', res['solo_en_factkard']),
        ('Completitud (%)', Decimal(res['porcentaje_completitud'])),
    ]
    for idx, (label, val) in enumerate(metricas, start=4):
        h_res.cell(idx, 1, label).font = bold
        c_val = h_res.cell(idx, 2, val)
        if label == 'Completitud (%)':
            c_val.number_format = '0.00'

    fila_m = 14
    for col, txt in enumerate(('Moneda', 'Total SIRE', 'Total Fact-Kard', 'Diferencia'), start=1):
        cel = h_res.cell(fila_m, col, txt)
        cel.font = header_font
        cel.fill = header_fill
        cel.alignment = Alignment(horizontal='center')
    for moneda, vals in sorted(res['totales_por_moneda'].items()):
        fila_m += 1
        h_res.cell(fila_m, 1, moneda)
        for col, key in ((2, 'sire'), (3, 'factkard'), (4, 'diferencia')):
            cel = h_res.cell(fila_m, col, Decimal(vals[key]))
            cel.number_format = '#,##0.00'
    for col, ancho in enumerate((40, 18, 18, 18), start=1):
        h_res.column_dimensions[get_column_letter(col)].width = ancho

    def _poblar_detalle(hoja, datos_filas: List[Dict[str, Any]]) -> None:
        encabezados = [
            'Estado', 'Tipo CP', 'Serie', 'Número', 'Fecha', 'Doc. Tercero',
            'Razón Social', 'Moneda', 'Total SIRE', 'Total Fact-Kard',
            'Diferencia', 'Estado Fact-Kard', 'Observación',
        ]
        for col, h in enumerate(encabezados, start=1):
            cel = hoja.cell(1, col, h)
            cel.font = header_font
            cel.fill = header_fill
            cel.alignment = Alignment(horizontal='center')
        for r_idx, f in enumerate(datos_filas, start=2):
            vals = [
                f['estado_conciliacion'], f['tipo_comprobante'], f['serie'], f['numero'],
                f['fecha_emision'], f['tercero_documento'], f['tercero_nombre'], f['moneda'],
                Decimal(f['total_sire']) if f['total_sire'] is not None else None,
                Decimal(f['total_factkard']) if f['total_factkard'] is not None else None,
                Decimal(f['diferencia']) if f['diferencia'] is not None else None,
                f['estado_factkard'] or '', f['observacion'],
            ]
            for col, v in enumerate(vals, start=1):
                cel = hoja.cell(r_idx, col, v)
                if col in (9, 10, 11) and v is not None:
                    cel.number_format = '#,##0.00'
        for col, ancho in enumerate((24, 8, 9, 12, 12, 15, 36, 8, 14, 15, 14, 16, 48), start=1):
            hoja.column_dimensions[get_column_letter(col)].width = ancho
        hoja.freeze_panes = 'A2'

    # Hoja 2: Detalle completo
    h_det = libro.create_sheet('Detalle Conciliacion')
    _poblar_detalle(h_det, resultado['filas'])

    # Hoja 3: Pendientes y Diferencias
    h_pend = libro.create_sheet('Pendientes y Diferencias')
    _poblar_detalle(h_pend, [f for f in resultado['filas'] if f['estado_conciliacion'] != 'COINCIDE'])

    neutralizar_formulas(libro)
    buffer = io.BytesIO()
    libro.save(buffer)
    buffer.seek(0)
    return buffer
