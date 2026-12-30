import base64
import hashlib
import io
import json
import logging
import os
import re
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import zlib
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Callable, Dict, List, Optional, Tuple

from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import transaction
from django.db.models import Case, Q, When
from rest_framework.exceptions import ValidationError

logger = logging.getLogger(__name__)

from apps.documentos.uploads import (
    TIPOS_CON_ARCHIVO_TMP,
    convertir_tiff_para_web,
    eliminar_archivo_captura_si_huerfano,
    guardar_archivo_captura_tmp,
    nombre_seguro,
    prefijo_captura_tmp_empresa,
    validar_archivo_captura,
)
from apps.documentos.afectacion_igv import (
    TOLERANCIA_IGV, igv_esperado, resolver_afectacion, tasa_igv, validar_igv_linea,
)
from apps.auditoria.services import registrar_auditoria
from apps.catalogos.models import Moneda, TipoComprobante, TipoOperacion
from apps.documentos.clasificacion_captura import clasificar_comprobante
from apps.documentos.models import Documento, DocumentoCaptura, DocumentoDetalle, CapturaCampo
from apps.empresas.models import Empresa
from apps.empresas.periodos import parsear_fecha_calendario, periodo_abierto_para_fecha
from apps.inventario.documentos_identidad import es_ruc_valido
from apps.inventario.homologacion import (
    es_linea_omitida_kardex, homologar_linea, solo_digitos, tercero_por_documento, valores_captura,
)
from apps.inventario.models import Almacen
from apps.kardex.models import Incidencia

DECIMAL_CERO = Decimal('0.00000000')
DECIMAL_UNO = Decimal('1.00000000')
Q8 = Decimal('0.00000001')
Q4 = Decimal('0.0001')


def calcular_hash_sha256(content: bytes) -> str:
    """Calcula el hash SHA-256 de los bytes de un archivo."""
    return hashlib.sha256(content).hexdigest()


def _strip_namespaces(root: ET.Element) -> None:
    """Elimina los prefijos de namespaces de todas las etiquetas XML para facilitar el recorrido."""
    for elem in root.iter():
        if '}' in elem.tag:
            elem.tag = elem.tag.split('}', 1)[1]


def _find_text(element: ET.Element, tag_name: str, default: Optional[str] = None) -> Optional[str]:
    """Busca el primer elemento con tag_name y retorna su texto limpio."""
    found = element.find(f".//{tag_name}")
    if found is not None and found.text:
        return found.text.strip()
    return default


def parsear_xml_ubl(content: bytes) -> Dict[str, Any]:
    """
    Parsea de forma segura un XML UBL 2.1 de factura (01), boleta (03) o nota de crédito (07)
    según las especificaciones técnicas de SUNAT.
    """
    try:
        root = ET.fromstring(content)
    except ET.ParseError as e:
        raise ValidationError({'archivo': f'El archivo XML no tiene un formato válido: {str(e)}'})

    _strip_namespaces(root)

    root_tag = root.tag
    is_credit_note = 'CreditNote' in root_tag
    is_debit_note = 'DebitNote' in root_tag

    # 1. Tipo de comprobante
    tipo_comp = _find_text(root, 'InvoiceTypeCode')
    if not tipo_comp:
        if is_credit_note:
            tipo_comp = '07'
        elif is_debit_note:
            tipo_comp = '08'
        else:
            tipo_comp = '01'

    # 2. Serie y número (ej. F001-00001234 o F001-1234)
    id_doc = _find_text(root, 'ID') or ''
    serie = ''
    numero = ''
    if '-' in id_doc:
        partes = id_doc.split('-', 1)
        serie = partes[0].strip().upper()
        numero = partes[1].strip()
    else:
        serie = id_doc[:4].upper()
        numero = id_doc[4:] if len(id_doc) > 4 else id_doc

    # 2.1 Documento de referencia (para notas de crédito / débito)
    doc_modificado = (
        _find_text(root, 'BillingReference/InvoiceDocumentReference/ID')
        or _find_text(root, 'InvoiceDocumentReference/ID')
        or _find_text(root, 'DiscrepancyResponse/ReferenceID')
        or ''
    )

    # 3. Fecha de emisión (CON-001): se conserva literal. Si falta o es inválida queda
    #    tal cual para que el borrador la rechace; nunca se reemplaza por "hoy".
    fecha_str = (_find_text(root, 'IssueDate') or '').strip()
    try:
        fecha_emision_txt = datetime.strptime(fecha_str, '%Y-%m-%d').date().strftime('%Y-%m-%d')
    except ValueError:
        fecha_emision_txt = fecha_str

    # 4. Moneda
    moneda_str = _find_text(root, 'DocumentCurrencyCode') or 'PEN'

    # 5. Emisor (Proveedor)
    ruc_emisor = ''
    razon_social_emisor = ''
    supplier = root.find('.//AccountingSupplierParty')
    if supplier is not None:
        # RUC
        party_id = _find_text(supplier, 'ID')
        if not party_id or len(party_id) != 11:
            party_id = _find_text(supplier, 'CompanyID')
        ruc_emisor = party_id or ''

        # Razón Social
        legal_name = _find_text(supplier, 'RegistrationName')
        if not legal_name:
            legal_name = _find_text(supplier, 'Name')
        razon_social_emisor = legal_name or ''

    # 6. Adquiriente (Cliente / Empresa receptora)
    ruc_cliente = ''
    razon_social_cliente = ''
    customer = root.find('.//AccountingCustomerParty')
    if customer is not None:
        ruc_cliente = _find_text(customer, 'ID') or _find_text(customer, 'CompanyID') or ''
        razon_social_cliente = _find_text(customer, 'RegistrationName') or _find_text(customer, 'Name') or ''

    # 6.1 Motivo de la nota (Catálogos 09/10 SUNAT): decide devolución vs ajuste de valor.
    motivo_nota = _find_text(root, 'DiscrepancyResponse/ResponseCode') or ''

    # 7. Totales monetarios
    subtotal_str = _find_text(root, 'LineExtensionAmount') or '0.00'
    igv_str = '0.00'
    tax_total = root.find('.//TaxTotal')
    if tax_total is not None:
        igv_str = _find_text(tax_total, 'TaxAmount') or '0.00'
    total_str = _find_text(root, 'PayableAmount') or _find_text(root, 'LineExtensionAmount') or '0.00'

    try:
        subtotal = Decimal(subtotal_str).quantize(Q8, rounding=ROUND_HALF_UP)
    except Exception:
        subtotal = DECIMAL_CERO

    try:
        igv = Decimal(igv_str).quantize(Q8, rounding=ROUND_HALF_UP)
    except Exception:
        igv = DECIMAL_CERO

    try:
        total = Decimal(total_str).quantize(Q8, rounding=ROUND_HALF_UP)
    except Exception:
        total = subtotal + igv

    # 8. Líneas de Detalle
    line_tag = 'CreditNoteLine' if is_credit_note else ('DebitNoteLine' if is_debit_note else 'InvoiceLine')
    lines = root.findall(f'.//{line_tag}')
    detalles = []

    for index, line in enumerate(lines, start=1):
        # Cantidad y unidad
        qty_elem = line.find('.//InvoicedQuantity')
        if qty_elem is None:
            qty_elem = line.find('.//CreditedQuantity')
        if qty_elem is None:
            qty_elem = line.find('.//DebitedQuantity')

        cant_str = qty_elem.text.strip() if (qty_elem is not None and qty_elem.text) else '1.0'
        unit_code = qty_elem.get('unitCode', 'NIU') if qty_elem is not None else 'NIU'

        # Código externo y descripción del ítem
        item = line.find('.//Item')
        codigo_externo = ''
        descripcion = ''
        if item is not None:
            # QA-002: el código del proveedor es SellersItemIdentification/ID; antes se tomaba el
            # primer <ID> del ítem (podía ser BuyersItemIdentification o StandardItemIdentification).
            sellers = item.find('.//SellersItemIdentification')
            sellers_id = _find_text(sellers, 'ID') if sellers is not None else None
            codigo_externo = sellers_id or _find_text(item, 'ID') or ''
            descripcion = _find_text(item, 'Description') or ''

        # Valor unitario (sin IGV): leer primero <cac:Price><cbc:PriceAmount> antes del
        # fallback <cac:PricingReference>, ya que en UBL 2.1 PricingReference aparece primero
        # en el XML y contiene el precio unitario CON IGV.
        price_el = line.find('Price')
        price = _find_text(price_el, 'PriceAmount') if price_el is not None else None
        if not price:
            alt_price = line.find('.//PricingReference')
            if alt_price is not None:
                price = _find_text(alt_price, 'PriceAmount')

        # Subtotal de la línea
        line_ext = _find_text(line, 'LineExtensionAmount')

        try:
            cant_dec = Decimal(cant_str).quantize(Q8, rounding=ROUND_HALF_UP)
        except Exception:
            cant_dec = DECIMAL_UNO

        try:
            precio_dec = Decimal(price or '0.00').quantize(Q8, rounding=ROUND_HALF_UP)
        except Exception:
            precio_dec = DECIMAL_CERO

        try:
            val_total_dec = Decimal(line_ext or str(cant_dec * precio_dec)).quantize(Q8, rounding=ROUND_HALF_UP)
        except Exception:
            val_total_dec = (cant_dec * precio_dec).quantize(Q8, rounding=ROUND_HALF_UP)

        # Bloque 3: IGV y afectación (Catálogo 07) de la línea, tal como vienen en el XML.
        igv_linea_txt = None
        codigo_afectacion = ''
        tax_linea = line.find('TaxTotal')
        if tax_linea is not None:
            igv_linea_txt = _find_text(tax_linea, 'TaxAmount')
            codigo_afectacion = (_find_text(tax_linea, 'TaxExemptionReasonCode') or '').strip()
        try:
            igv_linea_dec = Decimal(igv_linea_txt).quantize(Q8, rounding=ROUND_HALF_UP) if igv_linea_txt else None
        except Exception:
            igv_linea_dec = None

        detalles.append({
            'numero_linea': index,
            'codigo_externo': codigo_externo,
            'descripcion': descripcion,
            'unidad_medida': unit_code,
            'cantidad': cant_dec,
            'precio_unitario': precio_dec,
            'valor_total': val_total_dec,
            'igv': igv_linea_dec,
            'codigo_afectacion_igv': codigo_afectacion,
        })

    return {
        'tipo': 'XML',
        'cabecera': {
            'tipo_comprobante': tipo_comp,
            'serie': serie,
            'numero': numero,
            'serie_numero': id_doc or f"{serie}-{numero}",
            'fecha_emision': fecha_emision_txt,
            'moneda': moneda_str,
            'ruc_emisor': ruc_emisor,
            'razon_social_emisor': razon_social_emisor,
            'ruc_cliente': ruc_cliente,
            'razon_social_cliente': razon_social_cliente,
            'subtotal': str(subtotal),
            'igv': str(igv),
            'total': str(total),
            'doc_modificado': doc_modificado,
            'motivo_nota': motivo_nota,
        },
        'detalles': detalles,
        'confianza_global': Decimal('100.0000'),
    }


MIME_TYPES_OCR = {
    '.pdf': 'application/pdf',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
}


def _extraer_texto_pdf_nativo(content: bytes) -> str:
    """
    Intenta extraer texto plano de un documento PDF de forma nativa sin
    dependencias pesadas de sistema operativo (cero Poppler / Tesseract).
    """
    if not content or not content.startswith(b'%PDF'):
        return ''

    # 1. Intentar con pypdf si estuviera instalado
    try:
        import io
        import pypdf  # type: ignore
        reader = pypdf.PdfReader(io.BytesIO(content))
        textos_pag = [p.extract_text() or '' for p in reader.pages]
        texto_unido = '\n'.join(textos_pag).strip()
        if texto_unido:
            return texto_unido
    except Exception:
        pass

    # 2. Extracción nativa de streams de texto PDF (Tj / TJ / FlateDecode) preservando saltos de línea
    def _unescape_pdf(raw_bytes: bytes) -> str:
        s = raw_bytes.decode('latin-1', errors='ignore')
        return s.replace('\\(', '(').replace('\\)', ')').replace('\\\\', '\\')

    lineas_pdf: List[str] = []
    stream_regex = re.compile(rb'stream[\r\n]+(.*?)[\r\n]+endstream', re.DOTALL)
    token_regex = re.compile(rb'\(((?:\\.|[^\\)])*)\)\s*Tj|\[(.*?)\]\s*TJ')
    for m in stream_regex.finditer(content):
        raw_stream = m.group(1)
        try:
            decomp = zlib.decompress(raw_stream)
        except Exception:
            decomp = raw_stream

        for tok in token_regex.finditer(decomp):
            if tok.group(1) is not None:
                txt = _unescape_pdf(tok.group(1)).strip()
                if txt:
                    lineas_pdf.append(txt)
            elif tok.group(2) is not None:
                partes = [_unescape_pdf(p) for p in re.findall(rb'\(((?:\\.|[^\\)])*)\)', tok.group(2))]
                unido = ''.join(partes).strip()
                if unido:
                    lineas_pdf.append(unido)

    if lineas_pdf:
        return '\n'.join(lineas_pdf)

    # 3. Fallback de decodificación directa
    try:
        return content.decode('utf-8', errors='ignore')
    except Exception:
        return ''


def _extraer_ocr_local(texto: str) -> Dict[str, Any]:
    """
    Extracción mediante expresiones regulares para texto plano o comprobantes
    con layout legible, garantizando fidelidad contable y tests 100% deterministas.
    """
    texto = texto or ''

    # RUC (11 dígitos, empieza en 10 o 20). El primero es el emisor; el siguiente
    # distinto, el receptor. Sin dato no se inventa: queda vacío y con confianza 0.
    rucs = list(dict.fromkeys(re.findall(r'\b(10\d{9}|20\d{9})\b', texto)))
    ruc_emisor = rucs[0] if rucs else ''
    conf_ruc = Decimal('95.0000') if rucs else Decimal('0.0000')
    ruc_cliente = rucs[1] if len(rucs) > 1 else ''
    conf_ruc_cliente = Decimal('80.0000') if ruc_cliente else Decimal('0.0000')

    # Tipo Comprobante (Bloque 5: sin palabra clave no se supone factura)
    tipo_comp, conf_tipo = '', Decimal('0.0000')
    if re.search(r'\bNOTA\s+DE\s+CR[EÉ]DITO\b', texto, re.IGNORECASE):
        tipo_comp, conf_tipo = '07', Decimal('90.0000')
    elif re.search(r'\bNOTA\s+DE\s+D[EÉ]BITO\b', texto, re.IGNORECASE):
        tipo_comp, conf_tipo = '08', Decimal('90.0000')
    elif re.search(r'\bBOLETA\b', texto, re.IGNORECASE):
        tipo_comp, conf_tipo = '03', Decimal('90.0000')
    elif re.search(r'\bFACTURA\b', texto, re.IGNORECASE):
        tipo_comp, conf_tipo = '01', Decimal('90.0000')

    # Serie y Número (ej. F001-1234 o E001-5678)
    serie_match = re.search(r'\b([FEB][0-9A-Z]{3})[- ]?([0-9]{1,8})\b', texto)
    if serie_match:
        serie = serie_match.group(1).upper()
        numero = serie_match.group(2)
        conf_serie_num = Decimal('92.0000')
    else:
        # Bloque 5: antes se inventaba F001-00000001; ahora queda para corrección humana.
        serie, numero = '', ''
        conf_serie_num = Decimal('0.0000')

    # Fecha (YYYY-MM-DD o DD/MM/YYYY)
    fecha_match = re.search(r'\b(\d{4}[-/]\d{2}[-/]\d{2})\b', texto)
    if fecha_match:
        fecha_emision = fecha_match.group(1).replace('/', '-')
        conf_fecha = Decimal('90.0000')
    else:
        fecha_alt = re.search(r'\b(\d{2})[/.-](\d{2})[/.-](\d{4})\b', texto)
        if fecha_alt:
            fecha_emision = f"{fecha_alt.group(3)}-{fecha_alt.group(2)}-{fecha_alt.group(1)}"
            conf_fecha = Decimal('88.0000')
        else:
            # CON-001: sin fecha detectada no se inventa "hoy"; requiere corrección humana.
            fecha_emision = ''
            conf_fecha = Decimal('0.0000')

    # Moneda
    if re.search(r'\b(USD|D[OÓ]LARES?|\$)\b', texto, re.IGNORECASE):
        moneda = 'USD'
        conf_moneda = Decimal('94.0000')
    elif re.search(r'S/|\bSOLES\b|\bPEN\b', texto, re.IGNORECASE):
        moneda = 'PEN'
        conf_moneda = Decimal('92.0000')
    else:
        moneda = ''  # Bloque 5: sin evidencia no se supone PEN
        conf_moneda = Decimal('0.0000')

    # Totales e IGV (Bloque 4): solo lo que el texto evidencia. Antes se asumía
    # subtotal = total / 1.18 (gravado 18 %) y, sin total, se inventaba 118.00.
    def _monto(patron):
        m = re.search(patron + r'[:\s]*(?:S/\.?|\$)?\s*([0-9,]+\.[0-9]{2})\b', texto, re.IGNORECASE)
        return Decimal(m.group(1).replace(',', '')).quantize(Q8, rounding=ROUND_HALF_UP) if m else None

    total_dec = _monto(r'(?<!SUB\s)(?<!SUB-)(?<!SUB)\bTOTAL(?:\s+A\s+PAGAR)?')
    conf_total = Decimal('88.0000') if total_dec is not None else Decimal('0.0000')
    igv_explicito = _monto(r'\bI\.?G\.?V\.?(?:\s*\(?\s*\d{1,2}(?:\.\d+)?\s*%\s*\)?)?')
    subtotal_explicito = _monto(r'\b(?:OP(?:ERACI[OÓ]N(?:ES)?)?\.?\s*GRAVADAS?|SUB\s*-?\s*TOTAL|VALOR\s+(?:DE\s+)?VENTA)')
    hay_exonerada = bool(re.search(r'\bEXONERAD[OA]S?\b', texto, re.IGNORECASE))
    hay_inafecta = bool(re.search(r'\bINAFECT[OA]S?\b', texto, re.IGNORECASE))

    afectacion_ocr = ''  # sin evidencia: pendiente de clasificación (revisión manual)
    if igv_explicito is not None and igv_explicito > DECIMAL_CERO:
        afectacion_ocr = 'GRAVADO'
        igv_dec = igv_explicito
        if subtotal_explicito is not None:
            subtotal_dec = subtotal_explicito
        elif total_dec is not None:
            subtotal_dec = (total_dec - igv_dec).quantize(Q8, rounding=ROUND_HALF_UP)
        else:
            subtotal_dec = None
    elif not igv_explicito and hay_exonerada != hay_inafecta:
        afectacion_ocr = 'EXONERADO' if hay_exonerada else 'INAFECTO'
        igv_dec = DECIMAL_CERO
        subtotal_dec = subtotal_explicito if subtotal_explicito is not None else total_dec
    else:
        igv_dec = None
        subtotal_dec = subtotal_explicito if subtotal_explicito is not None else None
    conf_afectacion = Decimal('85.0000') if afectacion_ocr else Decimal('0.0000')

    def _texto(valor):
        return str(valor) if valor is not None else ''

    # Razón Social Emisor (truncada al límite físico de BD: varchar(200))
    rz_match = re.search(r'\b(?:SE[NÑ]OR(?:ES)?|EMISOR|PROVEEDOR|RAZ[OÓ]N\s+SOCIAL)[:\s]+([^\n\r]+)', texto, re.IGNORECASE)
    razon_social = (rz_match.group(1).strip() if rz_match else '')[:200]
    conf_rz = Decimal('85.0000') if razon_social else Decimal('0.0000')

    # Líneas (Bloque 5): "cantidad [código] descripción precio_unitario importe", aceptada
    # solo si cantidad × precio = importe (± 0.01). Si las líneas no suman el subtotal
    # leído, no se usan. Sin líneas válidas queda una línea vacía para revisión manual.
    detalles = []
    patron_linea = re.compile(
        r'^\s*(?P<cant>\d+(?:\.\d+)?)\s+(?:(?P<cod>(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{1,19})\s+)?'
        r'(?P<desc>[^\d\s].*?)\s+(?P<pu>\d[\d,]*\.\d{2,8})\s+(?P<imp>\d[\d,]*\.\d{2})\s*$',
        re.MULTILINE,
    )
    for m in patron_linea.finditer(texto):
        cant = Decimal(m.group('cant'))
        pu = Decimal(m.group('pu').replace(',', ''))
        imp = Decimal(m.group('imp').replace(',', ''))
        if cant <= DECIMAL_CERO or abs(cant * pu - imp) > Decimal('0.01'):
            continue
        detalles.append({'codigo_externo': (m.group('cod') or '')[:80], 'descripcion': m.group('desc').strip()[:250],
                         'cantidad': cant.quantize(Q8), 'precio_unitario': pu.quantize(Q8),
                         'valor_total': imp.quantize(Q8)})
    if detalles:
        suma = sum((d['valor_total'] for d in detalles), DECIMAL_CERO)
        if subtotal_dec is not None and abs(suma - subtotal_dec) > Decimal('0.01'):
            detalles = []  # no cuadran con el subtotal: ambiguo
        elif subtotal_dec is None:
            subtotal_dec = suma
    if detalles:
        for d in detalles:
            d.update({
                'unidad_medida': 'NIU', 'confianza': Decimal('80.0000'),
                # IGV por línea solo cuando hay una única línea y el IGV es explícito.
                'igv': _texto(igv_dec) if len(detalles) == 1 or afectacion_ocr in ('EXONERADO', 'INAFECTO') else '',
                'afectacion_igv': afectacion_ocr,
                'confianzas': {'igv': conf_afectacion, 'afectacion_igv': conf_afectacion},
            })
    else:
        detalles = [{
            'codigo_externo': '', 'descripcion': '', 'unidad_medida': 'NIU',
            'cantidad': Decimal('1.00000000'),
            'precio_unitario': subtotal_dec if subtotal_dec is not None else DECIMAL_CERO,
            'valor_total': subtotal_dec if subtotal_dec is not None else DECIMAL_CERO,
            'igv': _texto(igv_dec), 'afectacion_igv': afectacion_ocr,
            'confianza': Decimal('0.0000'),
            'confianzas': {'igv': conf_afectacion, 'afectacion_igv': conf_afectacion},
        }]
    for numero_linea, d in enumerate(detalles, start=1):
        d['numero_linea'] = numero_linea

    return {
        'tipo': 'OCR',
        'cabecera': {
            'tipo_comprobante': (tipo_comp, conf_tipo),
            'serie': (serie, conf_serie_num),
            'numero': (numero, conf_serie_num),
            'serie_numero': (f"{serie}-{numero}", conf_serie_num),
            'fecha_emision': (fecha_emision, conf_fecha),
            'moneda': (moneda, conf_moneda),
            'ruc_emisor': (ruc_emisor, conf_ruc),
            'ruc_cliente': (ruc_cliente, conf_ruc_cliente),
            'razon_social_emisor': (razon_social, conf_rz),
            'subtotal': (_texto(subtotal_dec), Decimal('85.0000') if subtotal_dec is not None else Decimal('0.0000')),
            'igv': (_texto(igv_dec), conf_afectacion),
            'total': (_texto(total_dec), conf_total),
        },
        'detalles': detalles,
        'confianza_global': Decimal('84.0000'),
        'alertas': [],
    }


def _extraer_ocr_gemini(
    content: bytes,
    filename: str,
    mime_type: str,
    api_key: str,
    model: str = 'gemini-2.5-flash',
    debe_cancelar: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """
    Extracción multimodal de comprobantes peruanos (SUNAT) mediante Gemini.
    Utiliza HTTPS puro vía urllib.request (cero dependencias de SO, cero binarios).
    Aplica motor estricto de validación contable y consistencia:
      - Validación matemática de RUC emisor y cliente mediante módulo 11 de SUNAT.
      - Normalización de serie y número (desglose de guiones, validación de series físicas y electrónicas).
      - Cuadre matemático estricto por cada línea: cantidad × valor_unitario = valor_total.
      - Cuadre de totales: suma de líneas = subtotal, subtotal × 18% = IGV, subtotal + IGV = total.
      - Alertas automáticas y degradación de confianza a rojo (< 70%) ante incoherencias.
    """
    b64_content = base64.b64encode(content).decode('ascii')
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"

    prompt = (
        "Eres un Senior Contable peruano y extractor experto de comprobantes de pago autorizados "
        "por la SUNAT (Facturas, Boletas de Venta, Notas de Crédito, Notas de Débito).\n"
        "Analiza detalladamente la imagen adjunta y extrae con máxima fidelidad literal todos los "
        "datos estructurados en un único objeto JSON estricto con la siguiente estructura exacta:\n"
        "{\n"
        '  "ruc_emisor": "RUC de 11 dígitos que figura en el recuadro oficial de RUC del comprobante (arriba a la derecha o membrete principal)",\n'
        '  "razon_social_emisor": "Nombre comercial o razón social completa del emisor",\n'
        '  "ruc_cliente": "RUC o DNI del receptor/cliente si figura en el comprobante (o cadena vacía)",\n'
        '  "razon_social_cliente": "Razón social o nombre del cliente si figura (o cadena vacía)",\n'
        '  "tipo_comprobante": "Código SUNAT de 2 dígitos: 01 (Factura), 03 (Boleta), 07 (Nota de Crédito), 08 (Nota de Débito)",\n'
        '  "serie": "Serie del comprobante tal como está impresa (ej. F001, B001, o física 001, 002). NUNCA inventes letras si no están impresas",\n'
        '  "numero": "Número correlativo ÚNICAMENTE dígitos sin serie ni guiones (ej. si dice 001-201, serie=\"001\" y numero=\"201\")",\n'
        '  "fecha_emision": "Fecha de emisión en formato estricto YYYY-MM-DD",\n'
        '  "moneda": "Código de moneda: PEN (Soles S/) o USD (Dólares $)",\n'
        '  "subtotal": "Base imponible u operación gravada (sin IGV) tal como figura en el comprobante como string decimal, ej. \"180.00\"",\n'
        '  "igv": "Monto del IGV 18% como string decimal, ej. \"32.40\" (o \"0.00\" si es exonerado o inafecto)",\n'
        '  "total": "Importe total a pagar como string decimal, ej. \"212.40\"",\n'
        '  "afectacion_igv": "GRAVADO, EXONERADO o INAFECTO según aplique",\n'
        '  "items": [\n'
        "    {\n"
        '      "codigo": "Código de producto o SKU si figura, o cadena vacía",\n'
        '      "descripcion": "Descripción del bien o servicio",\n'
        '      "unidad_medida": "Código de unidad de medida SUNAT (ej. NIU, KGM, ZZ, BX, etc., o NIU por defecto)",\n'
        '      "cantidad": "Cantidad como string decimal, ej. \"10.00\"",\n'
        '      "valor_unitario": "Valor unitario SIN IGV impreso en el comprobante como string decimal, ej. \"18.00\"",\n'
        '      "precio_unitario": "Precio unitario CON IGV si figura impreso como string decimal, ej. \"21.24\" (o vacío si no figura)",\n'
        '      "valor_total": "Valor total o venta de la línea SIN IGV como string decimal, ej. \"180.00\"",\n'
        '      "importe_total": "Importe total de la línea CON IGV si figura impreso como string decimal"\n'
        "    }\n"
        "  ],\n"
        '  "confianza": 95\n'
        "}\n\n"
        "Reglas contables estrictas (CERO invenciones):\n"
        "1. Serie y correlativo: Si el comprobante dice '001-201', '001-000201' o 'N° 001 - 201', la serie es '001' y el número es '201'. NUNCA antepongas la letra 'F' o 'B' a la serie si no está explícitamente impresa. El campo 'numero' debe contener EXCLUSIVAMENTE dígitos correlativos, jamás guiones ni partes de la serie.\n"
        "2. RUC del Emisor: Debe ser única y exclusivamente el RUC que figura dentro del recuadro oficial del comprobante ('R.U.C. N° ...'). NUNCA tomes números de RUC de enunciados externos, ejercicios académicos o membretes ajenos.\n"
        "3. Líneas de detalle: 'valor_unitario' y 'valor_total' son valores SIN IGV. 'precio_unitario' e 'importe_total' son valores CON IGV. En facturas comerciales, cantidad × valor_unitario DEBE ser igual a valor_total.\n"
        "4. No inventes cálculos ni completes datos que no sean legibles en la imagen. Si un dato no figura, déjalo como cadena vacía (\"\").\n"
        "5. Todos los números deben entregarse como strings con punto decimal (ej. \"18.00\"). Cero bloques markdown, solo JSON puro."
    )

    payload = {
        "contents": [
            {
                "parts": [
                    {
                        "inlineData": {
                            "mimeType": mime_type,
                            "data": b64_content,
                        }
                    },
                    {
                        "text": prompt,
                    }
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.0,
        }
    }

    import time

    modelos_a_intentar = [model]
    if model != 'gemini-2.5-flash-lite':
        modelos_a_intentar.append('gemini-2.5-flash-lite')

    resp_data = None
    ultimo_error: Optional[Exception] = None
    body_bytes = json.dumps(payload).encode('utf-8')

    for idx_m, modelo_actual in enumerate(modelos_a_intentar):
        url_actual = f"https://generativelanguage.googleapis.com/v1beta/models/{modelo_actual}:generateContent?key={api_key}"
        intentos_modelo = 2 if idx_m == 0 else 1
        for intento in range(intentos_modelo):
            if debe_cancelar and debe_cancelar():
                raise _CancelacionCapturaError('Importación cancelada por el usuario.')
            req = urllib.request.Request(
                url_actual,
                data=body_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=45) as resp:
                    resp_bytes = resp.read()
                    resp_data = json.loads(resp_bytes.decode('utf-8'))
                break
            except urllib.error.HTTPError as exc:
                ultimo_error = exc
                if exc.code in (429, 500, 502, 503, 504):
                    if intento + 1 < intentos_modelo and not getattr(settings, 'EJECUTANDO_TESTS', False):
                        time.sleep(1.2)
                    continue
                raise
        if resp_data is not None:
            break

    if resp_data is None:
        assert ultimo_error is not None
        raise ultimo_error

    candidates = resp_data.get("candidates") or []
    if not candidates:
        raise ValueError("Gemini API no retornó candidatos de respuesta válidos.")

    parts = candidates[0].get("content", {}).get("parts", [])
    raw_text = "".join(p.get("text", "") for p in parts).strip()
    if raw_text.startswith("```"):
        raw_text = re.sub(r"^```(?:json)?\s*", "", raw_text)
        raw_text = re.sub(r"\s*```$", "", raw_text)

    parsed = json.loads(raw_text)

    def _dec(val: Any) -> Optional[Decimal]:
        if val is None or val == '':
            return None
        try:
            limpio = str(val).replace(',', '').strip()
            return Decimal(limpio).quantize(Q8, rounding=ROUND_HALF_UP)
        except Exception:
            return None

    def _txt(val: Optional[Decimal]) -> str:
        return str(val) if val is not None else ''

    alertas: List[str] = []

    # 1. RUC Emisor con validación estricta de módulo 11 de SUNAT
    raw_ruc_emisor = str(parsed.get('ruc_emisor') or '').strip()
    m_ruc_e = re.search(r'\b(10\d{9}|15\d{9}|16\d{9}|17\d{9}|20\d{9})\b', raw_ruc_emisor)
    ruc_emisor = m_ruc_e.group(1) if m_ruc_e else re.sub(r'\D', '', raw_ruc_emisor)

    if len(ruc_emisor) == 11 and es_ruc_valido(ruc_emisor):
        conf_ruc = Decimal('98.0000')
    elif ruc_emisor:
        conf_ruc = Decimal('50.0000')  # ROJO: no pasa módulo 11 o formato
        alertas.append(f"RUC del emisor '{ruc_emisor}' inválido: no supera el algoritmo de validación de SUNAT (módulo 11).")
    else:
        conf_ruc = Decimal('0.0000')
        alertas.append("No se detectó RUC del emisor en el comprobante.")

    # 2. RUC Cliente con validación
    raw_ruc_cli = str(parsed.get('ruc_cliente') or '').strip()
    m_ruc_c = re.search(r'\b(\d{8}|\d{11})\b', raw_ruc_cli)
    ruc_cliente = m_ruc_c.group(1) if m_ruc_c else re.sub(r'\D', '', raw_ruc_cli)

    if ruc_cliente:
        if len(ruc_cliente) == 11:
            if es_ruc_valido(ruc_cliente):
                conf_ruc_cliente = Decimal('95.0000')
            else:
                conf_ruc_cliente = Decimal('50.0000')  # ROJO
                alertas.append(f"RUC del cliente '{ruc_cliente}' inválido según SUNAT (módulo 11).")
        elif len(ruc_cliente) == 8:
            conf_ruc_cliente = Decimal('90.0000')
        else:
            conf_ruc_cliente = Decimal('50.0000')
            alertas.append(f"Documento del cliente '{ruc_cliente}' no tiene 8 u 11 dígitos.")
    else:
        conf_ruc_cliente = Decimal('0.0000')

    # 3. Tipo Comprobante
    tipo_comp = str(parsed.get('tipo_comprobante') or '').strip()
    if tipo_comp not in ('01', '03', '07', '08'):
        tipo_upper = tipo_comp.upper()
        if 'NOTA' in tipo_upper and 'CR' in tipo_upper:
            tipo_comp = '07'
        elif 'NOTA' in tipo_upper and 'D' in tipo_upper:
            tipo_comp = '08'
        elif 'BOLETA' in tipo_upper:
            tipo_comp = '03'
        elif 'FACTURA' in tipo_upper:
            tipo_comp = '01'
        else:
            tipo_comp = ''
    conf_tipo = Decimal('98.0000') if tipo_comp else Decimal('0.0000')

    # 4. Serie y Número con desambiguación y limpieza de guiones
    raw_serie = str(parsed.get('serie') or '').strip().upper()
    raw_numero = str(parsed.get('numero') or '').strip()

    # Si en numero viene algo como "1-201" o "001-201"
    if '-' in raw_numero:
        partes_sn = raw_numero.split('-', 1)
        raw_numero = partes_sn[1].strip()
        prefijo_extraido = partes_sn[0].strip().upper()
        if not raw_serie:
            raw_serie = prefijo_extraido

    # Si en serie viene con guión pero numero venía vacío
    if '-' in raw_serie and not raw_numero:
        partes_sn = raw_serie.split('-', 1)
        raw_serie = partes_sn[0].strip()
        raw_numero = partes_sn[1].strip()

    serie_limpia = re.sub(r'[^A-Z0-9]', '', raw_serie)
    if re.match(r'^\d+$', serie_limpia) and len(serie_limpia) < 3:
        serie_limpia = serie_limpia.zfill(3)

    numero_limpio = re.sub(r'\D', '', raw_numero)
    numero = numero_limpio.lstrip('0') or '0' if numero_limpio else ''
    serie = serie_limpia

    # Validación de formato SUNAT:
    # Electrónica: F\w{3}, B\w{3}, E\w{3}
    # Física: 1 a 4 caracteres alfanuméricos (ej. 001, 0001, 1, 01)
    es_serie_valida = bool(re.match(r'^(?:[FEB][0-9A-Z]{3}|[0-9]{1,4}|[A-Z0-9]{1,4})$', serie))
    es_numero_valido = bool(numero and numero != '0' and len(numero) <= 8)

    if es_serie_valida and es_numero_valido:
        conf_serie_num = Decimal('98.0000')
    else:
        conf_serie_num = Decimal('50.0000')  # ROJO
        if not es_serie_valida:
            alertas.append(f"Serie '{serie}' con formato no reconocido.")
        if not es_numero_valido:
            alertas.append(f"Número correlativo '{numero}' no válido (debe contener solo dígitos, 1-8 dígitos).")

    # 5. Fecha de emisión
    fecha_emision = str(parsed.get('fecha_emision') or '').strip()
    if fecha_emision:
        m_f = re.search(r'\b(\d{4}[-/]\d{2}[-/]\d{2})\b', fecha_emision)
        if m_f:
            fecha_emision = m_f.group(1).replace('/', '-')
        else:
            m_alt = re.search(r'\b(\d{2})[/.-](\d{2})[/.-](\d{4})\b', fecha_emision)
            fecha_emision = f"{m_alt.group(3)}-{m_alt.group(2)}-{m_alt.group(1)}" if m_alt else ''
    conf_fecha = Decimal('96.0000') if fecha_emision else Decimal('0.0000')

    # 6. Moneda
    moneda_raw = str(parsed.get('moneda') or '').strip().upper()
    if 'USD' in moneda_raw or 'DOLAR' in moneda_raw or '$' in moneda_raw:
        moneda = 'USD'
    elif 'PEN' in moneda_raw or 'SOL' in moneda_raw or 'S/' in moneda_raw:
        moneda = 'PEN'
    else:
        moneda = ''
    conf_moneda = Decimal('96.0000') if moneda else Decimal('0.0000')

    # 7. Razón Social Emisor (truncada a varchar(200) de BD)
    razon_social = str(parsed.get('razon_social_emisor') or '').strip()[:200]
    conf_rz = Decimal('94.0000') if razon_social else Decimal('0.0000')

    # 8. Importes globales
    total_dec = _dec(parsed.get('total'))
    igv_dec = _dec(parsed.get('igv'))
    subtotal_dec = _dec(parsed.get('subtotal'))

    afectacion = str(parsed.get('afectacion_igv') or '').strip().upper()
    if not afectacion:
        if igv_dec is not None and igv_dec > DECIMAL_CERO:
            afectacion = 'GRAVADO'
        elif igv_dec is not None and igv_dec == DECIMAL_CERO:
            afectacion = 'EXONERADO'

    conf_afectacion = Decimal('94.0000') if afectacion else Decimal('0.0000')

    # 9. Ítems / Detalles con cuadre y resolución de valor unitario sin IGV
    raw_items = parsed.get('items') or []
    detalles: List[Dict[str, Any]] = []

    for idx, item in enumerate(raw_items, start=1):
        cant = _dec(item.get('cantidad')) or DECIMAL_UNO
        vu = _dec(item.get('valor_unitario'))
        pu = _dec(item.get('precio_unitario'))
        vt = _dec(item.get('valor_total'))
        it = _dec(item.get('importe_total'))

        # Resolución matemática del valor unitario sin IGV para Kardex:
        # Caso A: vu y vt ya cuadran directamente (cant * vu ≈ vt)
        if vu is not None and vt is not None and abs((cant * vu) - vt) <= Decimal('0.05'):
            unit_val = vu
            tot_val = vt
        # Caso B: vt sin IGV dado, pero pu fue extraído con IGV (ej. vt=180, cant=10 -> vu=18, pu=21.24)
        elif vt is not None and cant > DECIMAL_CERO:
            vu_derivado = (vt / cant).quantize(Q8, rounding=ROUND_HALF_UP)
            if pu is not None and abs((vu_derivado * Decimal('1.18')).quantize(Q8, rounding=ROUND_HALF_UP) - pu) <= Decimal('0.05'):
                # pu incluía IGV; usamos el verdadero valor unitario sin IGV
                unit_val = vu_derivado
                tot_val = vt
            elif vu is not None and abs((cant * vu) - vt) <= Decimal('0.05'):
                unit_val = vu
                tot_val = vt
            elif vu is not None:
                unit_val = vu
                tot_val = vt
            elif pu is not None:
                unit_val = pu
                tot_val = vt
            else:
                unit_val = vu_derivado
                tot_val = vt
        # Caso C: vu dado pero no vt
        elif vu is not None:
            unit_val = vu
            tot_val = (cant * vu).quantize(Q8, rounding=ROUND_HALF_UP)
        # Caso D: comprobantes con desglose completo con IGV
        elif pu is not None:
            if it is not None:
                if abs((cant * pu) - it) <= Decimal('0.05'):
                    unit_val = (pu / Decimal('1.18')).quantize(Q8, rounding=ROUND_HALF_UP)
                    tot_val = (cant * unit_val).quantize(Q8, rounding=ROUND_HALF_UP)
                else:
                    unit_val = (pu / Decimal('1.18')).quantize(Q8, rounding=ROUND_HALF_UP)
                    tot_val = (it / Decimal('1.18')).quantize(Q8, rounding=ROUND_HALF_UP)
            else:
                unit_val = pu
                tot_val = (cant * pu).quantize(Q8, rounding=ROUND_HALF_UP)
        else:
            unit_val = DECIMAL_CERO
            tot_val = DECIMAL_CERO

        # Cuadre estricto de la línea: cant * unit_val ≈ tot_val
        diff_linea = abs((cant * unit_val) - tot_val)
        if diff_linea <= Decimal('0.05'):
            conf_linea = Decimal('95.0000')
        else:
            conf_linea = Decimal('50.0000')  # ROJO
            alertas.append(
                f"Línea #{idx}: Incoherencia en cálculo de línea: cantidad ({cant}) × valor unitario ({unit_val}) = "
                f"{(cant * unit_val).quantize(Decimal('0.01'))} ≠ valor total ({tot_val.quantize(Decimal('0.01'))})."
            )

        cod = str(item.get('codigo') or item.get('codigo_externo') or '').strip()[:80]
        desc = str(item.get('descripcion') or '').strip()[:250]
        um = str(item.get('unidad_medida') or 'NIU').strip().upper()[:10] or 'NIU'

        detalles.append({
            'numero_linea': idx,
            'codigo_externo': cod,
            'descripcion': desc,
            'unidad_medida': um,
            'cantidad': cant.quantize(Q8),
            'valor_unitario': unit_val.quantize(Q8),
            'precio_unitario': unit_val.quantize(Q8),
            'valor_total': tot_val.quantize(Q8),
            'igv': _txt(igv_dec) if len(raw_items) == 1 else '',
            'afectacion_igv': afectacion,
            'confianza': conf_linea,
            'confianzas': {
                'cantidad': conf_linea,
                'valor_unitario': conf_linea,
                'precio_unitario': conf_linea,
                'valor_total': conf_linea,
                'igv': conf_afectacion,
                'afectacion_igv': conf_afectacion,
            },
        })

    if not detalles:
        detalles = [{
            'numero_linea': 1,
            'codigo_externo': '',
            'descripcion': '',
            'unidad_medida': 'NIU',
            'cantidad': DECIMAL_UNO,
            'precio_unitario': subtotal_dec if subtotal_dec is not None else DECIMAL_CERO,
            'valor_total': subtotal_dec if subtotal_dec is not None else DECIMAL_CERO,
            'igv': _txt(igv_dec),
            'afectacion_igv': afectacion,
            'confianza': Decimal('50.0000'),
            'confianzas': {'igv': conf_afectacion, 'afectacion_igv': conf_afectacion},
        }]

    # 10. Cuadre de Totales (Suma de líneas, IGV 18% y Total general)
    suma_items = sum((d['valor_total'] for d in detalles), DECIMAL_CERO)
    if subtotal_dec is None:
        subtotal_dec = suma_items
        conf_subtotal = Decimal('94.0000')
    else:
        diff_subtotal = abs(suma_items - subtotal_dec)
        if diff_subtotal > Decimal('0.05'):
            conf_subtotal = Decimal('50.0000')  # ROJO
            alertas.append(
                f"Descuadre de subtotal: la suma de las líneas ({suma_items.quantize(Decimal('0.01'))}) "
                f"no coincide con el subtotal declarado ({subtotal_dec.quantize(Decimal('0.01'))})."
            )
        else:
            conf_subtotal = Decimal('94.0000')

    # Validación de IGV
    if afectacion == 'GRAVADO' and subtotal_dec > DECIMAL_CERO:
        igv_calculado = (subtotal_dec * Decimal('0.18')).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        if igv_dec is not None:
            if abs(igv_dec - igv_calculado) > Decimal('0.05'):
                conf_afectacion = Decimal('50.0000')  # ROJO
                alertas.append(
                    f"Descuadre de IGV: el IGV extraído ({igv_dec.quantize(Decimal('0.01'))}) "
                    f"no coincide con el 18% del subtotal ({igv_calculado})."
                )
            else:
                conf_afectacion = Decimal('94.0000')
        else:
            igv_dec = igv_calculado.quantize(Q8)
            conf_afectacion = Decimal('90.0000')

    # Validación de Total general
    if subtotal_dec is not None and igv_dec is not None:
        total_esperado = (subtotal_dec + igv_dec).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        if total_dec is not None:
            if abs(total_dec - total_esperado) > Decimal('0.05'):
                conf_total = Decimal('50.0000')  # ROJO
                alertas.append(
                    f"Descuadre de total: el total extraído ({total_dec.quantize(Decimal('0.01'))}) no cuadra con subtotal ({subtotal_dec.quantize(Decimal('0.01'))}) + "
                    f"IGV ({igv_dec.quantize(Decimal('0.01'))}) = {total_esperado}."
                )
            else:
                conf_total = Decimal('96.0000')
        else:
            total_dec = total_esperado.quantize(Q8)
            conf_total = Decimal('90.0000')
    else:
        conf_total = Decimal('50.0000') if total_dec is None else Decimal('96.0000')

    # 11. Confianza global: si hay alertas o algún campo crítico < 70, la confianza global es 50%
    confianzas_todas = [
        conf_ruc, conf_serie_num, conf_fecha, conf_moneda, conf_rz,
        conf_subtotal, conf_afectacion, conf_total,
    ] + [d['confianza'] for d in detalles]
    min_conf = min(confianzas_todas) if confianzas_todas else Decimal('95.0000')

    if alertas or min_conf < Decimal('70.0000'):
        confianza_global = Decimal('50.0000')
    else:
        confianza_global = Decimal('95.0000')

    serie_numero_str = f"{serie}-{numero}" if (serie and numero) else ''

    return {
        'tipo': 'OCR',
        'cabecera': {
            'tipo_comprobante': (tipo_comp, conf_tipo),
            'serie': (serie, conf_serie_num),
            'numero': (numero, conf_serie_num),
            'serie_numero': (serie_numero_str, conf_serie_num),
            'fecha_emision': (fecha_emision, conf_fecha),
            'moneda': (moneda, conf_moneda),
            'ruc_emisor': (ruc_emisor, conf_ruc),
            'ruc_cliente': (ruc_cliente, conf_ruc_cliente),
            'razon_social_emisor': (razon_social, conf_rz),
            'subtotal': (_txt(subtotal_dec), conf_subtotal),
            'igv': (_txt(igv_dec), conf_afectacion),
            'total': (_txt(total_dec), conf_total),
        },
        'detalles': detalles,
        'confianza_global': confianza_global,
        'alertas': alertas,
    }


class _CancelacionCapturaError(Exception):
    """Señal interna para abortar extracción OCR cuando el usuario canceló el lote."""


def extraer_ocr_basico(
    content: bytes,
    filename: str,
    texto_ocr: Optional[str] = None,
    *,
    debe_cancelar: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """
    Extracción OCR para comprobantes en PDF, Imagen (.jpg, .jpeg, .png, .webp) o Escáner (.tif/.tiff).
    Arquitectura en cascada:
      - Nivel 1 (explícito): si `texto_ocr` fue provisto (ej. tests unitarios), usar parser local.
      - Nivel 2 (IA multimodal): con `GEMINI_API_KEY` configurada, enviar PDF/imagen/escáner a Gemini.
      - Nivel 3 (fallback local): extracción nativa de texto PDF (si es PDF) o texto plano determinista.
    """
    # Nivel 1: Si texto_ocr fue provisto explícitamente (ej. tests unitarios), usar parser local
    if texto_ocr is not None and texto_ocr.strip():
        return _extraer_ocr_local(texto_ocr)

    nombre_bajo = (filename or '').lower()
    ext = '.' + nombre_bajo.rsplit('.', 1)[-1] if '.' in nombre_bajo else ''

    # Nivel 2: Extracción Multimodal con Gemini (PDF, Imagen o Escáner TIFF→WebP)
    api_key = (
        getattr(settings, 'GEMINI_API_KEY', '') or
        ('' if getattr(settings, 'EJECUTANDO_TESTS', False) else os.environ.get('GEMINI_API_KEY', ''))
    ).strip()
    model = (
        getattr(settings, 'GEMINI_MODEL', '') or
        os.environ.get('GEMINI_MODEL', '') or
        'gemini-2.5-flash'
    ).strip()

    mime_type = MIME_TYPES_OCR.get(ext)
    contenido_ia = content
    if api_key and content and ext in ('.tif', '.tiff'):
        try:
            contenido_ia = convertir_tiff_para_web(content)
            mime_type = 'image/webp'
        except Exception as exc:
            logger.warning("No se pudo convertir TIFF '%s' para IA (%s): %s", filename, type(exc).__name__, exc)
            mime_type = None

    if api_key and mime_type and contenido_ia:
        if debe_cancelar and debe_cancelar():
            raise _CancelacionCapturaError('Importación cancelada por el usuario.')
        try:
            return _extraer_ocr_gemini(
                content=contenido_ia,
                filename=filename,
                mime_type=mime_type,
                api_key=api_key,
                model=model,
                debe_cancelar=debe_cancelar,
            )
        except _CancelacionCapturaError:
            raise
        except Exception as exc:
            logger.warning(
                "Fallo en llamada a Gemini (%s): %s. Procediendo a Nivel 3 (fallback local).",
                type(exc).__name__, exc,
            )
            texto_fallback = _extraer_texto_pdf_nativo(content) if ext == '.pdf' else ''
            res_fallback = _extraer_ocr_local(texto_fallback)
            res_fallback.setdefault('alertas', []).append(
                f"Fallo en extracción multimodal Gemini ({type(exc).__name__}): {exc}"
            )
            return res_fallback

    # Nivel 3: Fallback Local (Sin API Key, texto plano o modo test)
    if ext == '.pdf' and content:
        texto_nativo = _extraer_texto_pdf_nativo(content)
        return _extraer_ocr_local(texto_nativo)

    texto_fallback = ''
    if content:
        try:
            texto_fallback = content.decode('utf-8', errors='ignore')
        except Exception:
            texto_fallback = ''
    return _extraer_ocr_local(texto_fallback)


@transaction.atomic
def procesar_subida_captura(
    *,
    empresa_id: int,
    usuario,
    archivo,
    tipo: str,
    texto_ocr: Optional[str] = None,
    nombre_archivo: Optional[str] = None,
    debe_cancelar: Optional[Callable[[], bool]] = None,
) -> Tuple[DocumentoCaptura, bool]:
    """
    Procesa un archivo XML o PDF/Imagen/Escáner:
    1. Calcula el hash SHA-256 para evitar reprocesar archivos idénticos.
    2. Crea el registro en DocumentoCaptura.
    3. Extrae campos y puebla CapturaCampo con su seccion, numero_linea y nivel de confianza.
    Retorna (captura, fue_creado_nuevo).
    """
    content = archivo.read()
    hash_sha256 = calcular_hash_sha256(content)
    tipo_upper = tipo.upper()
    nombre_limpio = nombre_archivo or nombre_seguro(archivo.name)

    # Verificar si ya existe idéntico en la empresa
    existente = (
        DocumentoCaptura.objects.select_related('documento')
        .filter(empresa_id=empresa_id, hash_sha256=hash_sha256)
        .first()
    )

    if existente is not None:
        # Si es captura activa (pendiente o en BORRADOR) sin archivo físico en disco, restaurarlo.
        if (
            tipo_upper in TIPOS_CON_ARCHIVO_TMP
            and (existente.documento_id is None or existente.documento.estado == 'BORRADOR')
            and not existente.ruta_archivo.startswith(prefijo_captura_tmp_empresa(empresa_id))
        ):
            ruta_restaurada, _ = guardar_archivo_captura_tmp(
                content, nombre_limpio, hash_sha256, empresa_id,
            )
            existente.ruta_archivo = ruta_restaurada
            existente.save(update_fields=['ruta_archivo'])
        return existente, False

    creado_en_disco = False
    if tipo_upper in TIPOS_CON_ARCHIVO_TMP:
        ruta_archivo, creado_en_disco = guardar_archivo_captura_tmp(
            content, nombre_limpio, hash_sha256, empresa_id,
        )
    else:
        ruta_archivo = f"uploads/{tipo.lower()}/{nombre_limpio}"

    try:
        with transaction.atomic():
            captura = DocumentoCaptura.objects.create(
                empresa_id=empresa_id,
                tipo=tipo_upper,
                ruta_archivo=ruta_archivo,
                hash_sha256=hash_sha256,
                estado_proceso='PROCESADO',
                subido_por=usuario,
            )

            if tipo_upper == 'XML':
                datos = parsear_xml_ubl(content)
                # Poblar cabecera (confianza 100% para XML electrónico estructurado)
                conf_xml = Decimal('100.0000')
                for nombre, valor in datos['cabecera'].items():
                    CapturaCampo.objects.create(
                        documento_captura=captura,
                        seccion='CABECERA',
                        numero_linea=None,
                        nombre_campo=nombre,
                        valor_extraido=str(valor) if valor is not None else '',
                        confianza=conf_xml,
                    )

                # Poblar detalle
                for item in datos['detalles']:
                    num_linea = item['numero_linea']
                    for campo_nombre in ('codigo_externo', 'descripcion', 'unidad_medida', 'cantidad', 'precio_unitario',
                                         'valor_total', 'igv', 'codigo_afectacion_igv'):
                        val = item.get(campo_nombre)
                        CapturaCampo.objects.create(
                            documento_captura=captura,
                            seccion='DETALLE',
                            numero_linea=num_linea,
                            nombre_campo=campo_nombre,
                            valor_extraido=str(val) if val is not None else '',
                            confianza=conf_xml,
                        )

            else:
                # OCR para PDF, IMAGEN o ESCANER
                datos = extraer_ocr_basico(content, archivo.name, texto_ocr, debe_cancelar=debe_cancelar)
                for nombre, tupla in datos['cabecera'].items():
                    valor, conf = tupla
                    CapturaCampo.objects.create(
                        documento_captura=captura,
                        seccion='CABECERA',
                        numero_linea=None,
                        nombre_campo=nombre,
                        valor_extraido=str(valor) if valor is not None else '',
                        confianza=conf,
                    )

                for item in datos['detalles']:
                    num_linea = item['numero_linea']
                    conf_det = item.get('confianza', Decimal('80.0000'))
                    for campo_nombre in ('codigo_externo', 'descripcion', 'unidad_medida', 'cantidad', 'precio_unitario',
                                         'valor_total', 'igv', 'afectacion_igv'):
                        val = item.get(campo_nombre)
                        CapturaCampo.objects.create(
                            documento_captura=captura,
                            seccion='DETALLE',
                            numero_linea=num_linea,
                            nombre_campo=campo_nombre,
                            valor_extraido=str(val) if val is not None else '',
                            confianza=item.get('confianzas', {}).get(campo_nombre, conf_det),
                        )

                # Si hay alertas de consistencia o validación, registrarlas para la vista previa
                for alerta in datos.get('alertas', []):
                    CapturaCampo.objects.create(
                        documento_captura=captura,
                        seccion='CABECERA',
                        numero_linea=None,
                        nombre_campo='alerta_validacion',
                        valor_extraido=alerta,
                        confianza=Decimal('50.0000'),
                    )
    except BaseException:
        if creado_en_disco:
            eliminar_archivo_captura_si_huerfano(ruta_archivo, empresa_id)
        raise

    registrar_auditoria(
        empresa_id=empresa_id,
        usuario_id=usuario.id,
        accion='SUBIR_CAPTURA_DOCUMENTO',
        entidad='DOCUMENTO_CAPTURA',
        registro_id=captura.id,
        valor_anterior=None,
        valor_nuevo={'tipo': captura.tipo, 'hash_sha256': hash_sha256, 'archivo': archivo.name},
    )

    return captura, True


@transaction.atomic
def corregir_campo_captura(
    *,
    captura_id: int,
    campo_id: int,
    valor_corregido: str,
    empresa_id: int,
    usuario,
) -> CapturaCampo:
    """Permite al usuario humano corregir el valor de un campo extraído."""
    campo = CapturaCampo.objects.select_for_update().filter(
        pk=campo_id,
        documento_captura_id=captura_id,
        documento_captura__empresa_id=empresa_id,
    ).first()

    if campo is None:
        raise ValidationError({'campo_id': 'Campo de captura no encontrado para esta empresa.'})

    if (
        campo.nombre_campo in ('ruc_emisor', 'ruc_cliente')
        and campo.confianza is not None
        and campo.confianza < Decimal('70.0000')
    ):
        ruc_corr_limpio = ''.join(ch for ch in (valor_corregido or '') if ch.isdigit())
        if len(ruc_corr_limpio) == 11 and not es_ruc_valido(ruc_corr_limpio):
            raise ValidationError({
                'valor_corregido': (
                    f"El RUC corregido '{valor_corregido}' no es válido según el algoritmo de verificación de SUNAT (módulo 11)."
                )
            })

    val_ant = campo.valor_corregido or campo.valor_extraido
    campo.valor_corregido = valor_corregido
    campo.corregido_por = usuario
    campo.save(update_fields=['valor_corregido', 'corregido_por'])

    registrar_auditoria(
        empresa_id=empresa_id,
        usuario_id=usuario.id,
        accion='CORREGIR_CAMPO_CAPTURA',
        entidad='CAPTURA_CAMPO',
        registro_id=campo.id,
        valor_anterior={'valor': val_ant},
        valor_nuevo={'valor_corregido': valor_corregido, 'campo': campo.nombre_campo},
    )
    return campo


@transaction.atomic
def generar_borrador_desde_captura(
    *,
    captura_id: int,
    empresa_id: int,
    usuario,
    almacen_id: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Convierte los campos de CapturaCampo en un Documento y DocumentoDetalle en estado estricto:
    estado = 'BORRADOR' y estado_revision = 'PENDIENTE'.
    REGLA INQUEBRANTABLE: Jamás confirma ni mueve stock en Kardex automáticamente.
    Si algún ítem no tiene equivalencia, genera Incidencia 'PRODUCTO_SIN_HOMOLOGAR'.
    """
    captura = DocumentoCaptura.objects.select_for_update().filter(
        pk=captura_id,
        empresa_id=empresa_id,
    ).first()

    if captura is None:
        raise ValidationError({'captura_id': 'Captura no encontrada para esta empresa.'})

    if captura.documento_id is not None:
        raise ValidationError({
            'documento': f'Esta captura ya generó el documento borrador #{captura.documento_id}.'
        })

    campos = captura.campos.all()
    if not campos.exists():
        raise ValidationError({'captura': 'La captura no contiene campos extraídos para generar un comprobante.'})

    # Valores efectivos (valor_corregido si existe, sino valor_extraido): misma lectura que la
    # vista previa de homologación (QA2-001).
    cabecera, detalles = valores_captura(captura)

    # 1. Clasificación (Bloque 3): COMPRA/VENTA y tipo de operación según RUC
    #    emisor/receptor, tipo de comprobante y motivo de la nota. Sin adivinar.
    empresa = Empresa.objects.get(pk=empresa_id)
    clasificacion = clasificar_comprobante(cabecera=cabecera, ruc_empresa=empresa.ruc)
    clase = clasificacion['clase']
    ruc_emisor = ''.join(ch for ch in cabecera.get('ruc_emisor', '') if ch.isdigit())

    tipo_comp = TipoComprobante.objects.filter(codigo_sunat=clasificacion['tipo_comprobante'], activo=True).first()
    if tipo_comp is None:
        raise ValidationError({
            'tipo_comprobante': f"El tipo de comprobante {clasificacion['tipo_comprobante']} no está registrado en el catálogo."
        })
    tipo_op = TipoOperacion.objects.filter(codigo_interno=clasificacion['codigo_operacion'], activo=True).first()
    if tipo_op is None:
        raise ValidationError({
            'tipo_operacion': (
                f"Falta el tipo de operación '{clasificacion['codigo_operacion']}' en el catálogo "
                '(ejecute seed_catalogos_sunat). No se usará otro tipo en su lugar.'
            )
        })

    # 2. Tercero: proveedor (compra) o cliente (venta).
    doc_tercero = clasificacion['contraparte_documento']
    doc_limpio = ''.join(ch for ch in (doc_tercero or '') if ch.isdigit())

    # Bloqueo por baja confianza / error de IA no corregido:
    # Si el RUC fue extraído por IA con baja confianza (marcado en rojo < 70%) por no pasar
    # módulo 11 o estar observado:
    # a) Si no se corrigió: obliga a revisión y corrección humana antes de convertir a borrador.
    # b) Si se ingresó valor_corregido: valida que el nuevo RUC digitado cumpla con los 11 dígitos y módulo 11.
    campo_ruc = CapturaCampo.objects.filter(
        documento_captura=captura,
        seccion='CABECERA',
        nombre_campo='ruc_emisor',
    ).first()
    if (
        campo_ruc
        and campo_ruc.confianza is not None
        and campo_ruc.confianza < Decimal('70.0000')
    ):
        if not campo_ruc.valor_corregido:
            if len(doc_limpio) == 11 and not es_ruc_valido(doc_limpio):
                raise ValidationError({
                    'ruc_emisor': (
                        f"El RUC '{doc_limpio}' no es válido según el algoritmo de verificación de SUNAT (módulo 11). "
                        "Corrija el RUC en la vista previa antes de generar el comprobante en borrador."
                    )
                })
        else:
            ruc_corr_limpio = ''.join(ch for ch in campo_ruc.valor_corregido if ch.isdigit())
            if len(ruc_corr_limpio) != 11 or not es_ruc_valido(ruc_corr_limpio):
                raise ValidationError({
                    'ruc_emisor': (
                        f"El RUC corregido '{campo_ruc.valor_corregido}' no es válido según el algoritmo de verificación de SUNAT (módulo 11). "
                        "Ingrese un RUC válido de 11 dígitos antes de generar el comprobante en borrador."
                    )
                })
    tercero = tercero_por_documento(
        empresa_id=empresa_id, documento=doc_tercero, crear=True,
        nombre=clasificacion['contraparte_nombre'] or '', clase=clase,
    )
    if tercero is None and clase == 'COMPRA':
        raise ValidationError({'ruc_emisor': 'El RUC del proveedor no es válido.'})
    # Bloque 16: mismas reglas comerciales que el registro manual (rol del tercero, factura con RUC).
    from apps.documentos.services import validar_tercero_comercial
    validar_tercero_comercial(clase=clase, tipo_comprobante=tipo_comp, tercero=tercero)

    # 3. Serie y Número normalizados con función centralizada de documentos (A-06)
    from apps.documentos.services import normalizar_numero, normalizar_serie, validar_duplicado_documento
    serie_raw = cabecera.get('serie', '').strip()
    num_raw = cabecera.get('numero', '').strip()
    if not serie_raw or not num_raw:
        # Bloque 5: sin serie/número no se inventan (antes F001-1); revisión manual.
        raise ValidationError({'serie': 'El comprobante no indica serie y número. Corríjalos antes de generar el borrador.'})
    if captura.tipo != 'XML' and (re.search(r'\D', num_raw) or num_raw == '0' or '-' in num_raw):
        raise ValidationError({
            'numero': (
                f"El número correlativo '{num_raw}' no es válido (debe contener únicamente dígitos sin guiones ni letras). "
                "Corríjalo en la vista previa antes de generar el borrador."
            )
        })
    serie_norm = normalizar_serie(serie_raw)
    num_norm = normalizar_numero(num_raw)

    # Validar duplicados contra la clave lógica oficial de la empresa (A-06)
    validar_duplicado_documento(
        empresa_id=empresa_id,
        ruc_emisor=ruc_emisor,
        tipo_comprobante_id=tipo_comp.id,
        serie_normalizada=serie_norm,
        numero_normalizado=num_norm,
    )

    # 3.1 Documento de origen para notas (NC / ND)
    documento_origen = None
    if tipo_comp.es_nota:
        ref_doc = cabecera.get('doc_modificado') or cabecera.get('documento_modificado')
        if ref_doc:
            ref_serie = ''
            ref_num = ''
            if '-' in ref_doc:
                partes_ref = ref_doc.split('-', 1)
                ref_serie = normalizar_serie(partes_ref[0])
                ref_num = normalizar_numero(partes_ref[1])
            else:
                ref_serie = normalizar_serie(ref_doc[:4])
                ref_num = normalizar_numero(ref_doc[4:])
            documento_origen = Documento.objects.filter(
                empresa_id=empresa_id,
                clase=clase,
                ruc_emisor=ruc_emisor,
                serie_normalizada=ref_serie,
                numero_normalizado=ref_num,
            ).exclude(tipo_comprobante__es_nota=True).exclude(
                estado='ANULADO', importacion_lote__isnull=False,
            ).order_by(
                Case(When(estado='CONFIRMADO', then=0), default=1),
                'id',
            ).first()

    # 4. Fecha de emisión (CON-001): debe ser válida; nunca se reemplaza por "hoy".
    fecha_emision = parsear_fecha_calendario(cabecera.get('fecha_emision'), campo='fecha_emision')

    # 5. Período (CON-001): solo el período ABIERTO que contiene exactamente la fecha.
    #    Sin fallback al "último período abierto".
    periodo = periodo_abierto_para_fecha(empresa_id=empresa_id, fecha=fecha_emision, campo='fecha_emision')

    # 6. Moneda y Tipo de Cambio (CON-006): no se asume PEN ni se inventa un TC.
    from apps.documentos.services import MONEDAS_SOPORTADAS, resolver_tipo_cambio_usd
    moneda_cod = (cabecera.get('moneda') or '').strip().upper()
    if not moneda_cod:
        raise ValidationError({'moneda': 'El comprobante no indica la moneda. Corríjala antes de generar el borrador.'})
    if moneda_cod not in MONEDAS_SOPORTADAS:
        raise ValidationError({
            'moneda': f"La moneda '{moneda_cod}' del comprobante no está soportada para valorizar (solo PEN o USD)."
        })
    moneda = Moneda.objects.filter(codigo=moneda_cod).first()
    if not moneda:
        raise ValidationError({'moneda': f"La moneda '{moneda_cod}' no está registrada en el sistema."})

    tipo_cambio = None
    fecha_tc = None
    monto_tc = None
    fuente_tc = None
    if moneda.codigo == 'USD':
        # Si no hay TC aplicable se rechaza el borrador completo (rollback de esta
        # transacción); la captura y sus campos se conservan para reintentar luego.
        tc = resolver_tipo_cambio_usd(fecha_emision)
        tipo_cambio = tc
        fecha_tc = tc.fecha_publicacion
        monto_tc = tc.venta
        fuente_tc = tc.fuente

    # 7. Totales
    def parse_dec(val: str, default: Decimal = DECIMAL_CERO) -> Decimal:
        try:
            return Decimal(val.replace(',', '')).quantize(Q8, rounding=ROUND_HALF_UP)
        except Exception:
            return default

    subtotal = parse_dec(cabecera.get('subtotal', '0'))
    igv = parse_dec(cabecera.get('igv', '0'))
    total = parse_dec(cabecera.get('total', '0'))
    if total == DECIMAL_CERO:
        total = subtotal + igv

    # Validación estricta de cuadre de totales:
    # Validación estricta de cuadre en OCR / comprobantes digitalizados (evita que errores de IA pasen a Kardex)
    if captura.tipo != 'XML':
        if subtotal > DECIMAL_CERO and igv >= DECIMAL_CERO and total > DECIMAL_CERO:
            if abs((subtotal + igv) - total) > Decimal('0.05'):
                raise ValidationError({
                    'total': (
                        f"Los totales del comprobante no cuadran: subtotal ({subtotal}) + IGV ({igv}) = "
                        f"{(subtotal + igv).quantize(Decimal('0.01'))} ≠ total ({total}). "
                        "Corrija los importes en la captura antes de generar el comprobante en borrador."
                    )
                })

        for num_linea, campos_linea in detalles.items():
            c_cant = parse_dec(campos_linea.get('cantidad', '1'), DECIMAL_UNO)
            c_pu = parse_dec(campos_linea.get('precio_unitario', '0'))
            c_vt = parse_dec(campos_linea.get('valor_total', '0'))
            if c_cant > DECIMAL_CERO and c_vt > DECIMAL_CERO:
                if abs((c_cant * c_pu) - c_vt) > Decimal('0.05'):
                    raise ValidationError({
                        'detalles': (
                            f"La línea #{num_linea} presenta descuadre: cantidad ({c_cant}) × "
                            f"valor unitario ({c_pu}) = {(c_cant * c_pu).quantize(Decimal('0.01'))} ≠ valor total ({c_vt}). "
                            "Corrija los importes en la captura antes de generar el borrador."
                        )
                    })

    # 8. Almacén destino por defecto
    almacen = None
    if almacen_id:
        almacen = Almacen.objects.filter(pk=almacen_id, empresa_id=empresa_id, activo=True).first()
    if not almacen:
        almacen = Almacen.objects.filter(empresa_id=empresa_id, activo=True).first()
    if not almacen:
        raise ValidationError({'almacen': 'La empresa no cuenta con un almacén activo disponible.'})

    # 9. Tipo de operación: ya resuelto por la clasificación (sin tipos "parecidos").
    if detalles and all(es_linea_omitida_kardex(lf) for lf in detalles.values()):
        raise ValidationError({
            'detalles': (
                'Todas las líneas están marcadas como no inventariables (no mueven Kardex). '
                'Descarte la captura o incluya al menos una línea inventariable.'
            )
        })

    # 10. Crear Documento en BORRADOR estricto
    documento = Documento.objects.create(
        empresa_id=empresa_id,
        clase=clase,
        periodo=periodo,
        tercero=tercero,
        ruc_emisor=ruc_emisor,
        tipo_comprobante=tipo_comp,
        serie=serie_raw,
        serie_normalizada=serie_norm,
        numero=num_raw,
        numero_normalizado=num_norm,
        fecha_emision=fecha_emision,
        moneda_codigo=moneda,
        tipo_cambio=tipo_cambio,
        fecha_tc=fecha_tc,
        monto_tc=monto_tc,
        fuente_tc=fuente_tc,
        subtotal=subtotal,
        igv=igv,
        total=total,
        documento_origen=documento_origen,
        origen_captura=captura.tipo,
        estado='BORRADOR',
        estado_revision='PENDIENTE',
        creado_por=usuario,
    )

    incidencias_creadas: List[Dict[str, Any]] = []

    if tipo_comp.es_nota and not documento_origen:
        inc_origen = Incidencia.objects.create(
            empresa_id=empresa_id,
            periodo=periodo,
            documento=documento,
            producto=None,
            tipo='DOCUMENTO_ORIGEN_PENDIENTE',
            severidad='ADVERTENCIA',
            bloquea_cierre=True,
            estado='PENDIENTE',
            descripcion=(
                f"La Nota {serie_norm}-{num_norm} ({clase}) "
                f"{'de ' + tercero.razon_social + ' ' if tercero else ''}"
                f"no tiene un comprobante de origen identificable ({cabecera.get('doc_modificado') or 'sin referencia'}). "
                "Regístrela manualmente o registre primero el documento de origen."
            ),
            detalle={'captura_id': captura.id, 'referencia': cabecera.get('doc_modificado', '')},
        )
        incidencias_creadas.append({
            'incidencia_id': inc_origen.id,
            'tipo': 'DOCUMENTO_ORIGEN_PENDIENTE',
        })

    from apps.documentos.services import obtener_porcentaje_credito_fiscal
    porcentaje_cf = obtener_porcentaje_credito_fiscal(empresa_id, periodo)
    tasa = tasa_igv(empresa_id, fecha_emision)  # Bloque 5: tasa vigente en la fecha del comprobante
    # Bloque 4: evidencia a nivel de documento. Si el IGV total del comprobante es la tasa
    # aplicada a TODO el subtotal, todas sus líneas son gravadas.
    documento_gravado = (
        igv > DECIMAL_CERO and subtotal > DECIMAL_CERO
        and abs(igv - igv_esperado(subtotal, tasa)) <= TOLERANCIA_IGV
    )

    # 11. Crear Líneas de DocumentoDetalle
    for index, (linea_num, line_fields) in enumerate(sorted(detalles.items()), start=1):
        cod_ext = (line_fields.get('codigo_externo') or '').strip()
        desc_ext = (line_fields.get('descripcion') or '').strip()
        if not cod_ext and not desc_ext:
            raise ValidationError({'descripcion': (
                f'Línea {index}: sin código ni descripción del bien (no se inventa un ítem). '
                'Corrija los campos de la línea antes de generar el borrador.'
            )})
        und_ext = (line_fields.get('unidad_medida') or 'NIU').strip()

        cant = parse_dec(line_fields.get('cantidad', '1.0'), default=DECIMAL_UNO)
        precio = parse_dec(line_fields.get('precio_unitario', '0.0'), default=DECIMAL_CERO)
        val_linea = parse_dec(line_fields.get('valor_total', str(cant * precio)), default=cant * precio)

        # Homologación con la regla canónica (apps.inventario.homologacion): la misma que la
        # vista previa de la captura. Compra: equivalencia del proveedor; venta: código interno.
        omitir_kardex = es_linea_omitida_kardex(line_fields)
        if omitir_kardex:
            resultado = {
                'estado': 'NO_INVENTARIABLE',
                'motivo': 'no inventariable',
                'producto': None,
                'producto_unidad': None,
                'equivalencia': None,
                'factor': DECIMAL_UNO,
            }
            motivo_homologacion = 'no inventariable'
            tiene_homologacion = False
            prod = None
            prod_und = None
            factor = DECIMAL_UNO
            cant_base = cant
            afecta_kardex_linea = False
        else:
            resultado = homologar_linea(
                empresa_id=empresa_id, clase=clase, tercero=tercero, codigo=cod_ext, descripcion=desc_ext, unidad=und_ext,
            )
            motivo_homologacion = resultado['motivo']
            tiene_homologacion = resultado['estado'] == 'HOMOLOGADA'
            prod = resultado['producto']
            prod_und = resultado['producto_unidad']
            factor = resultado['factor'] if tiene_homologacion else DECIMAL_UNO
            cant_base = (cant * factor).quantize(Q8, rounding=ROUND_HALF_UP) if tiene_homologacion else cant
            afecta_kardex_linea = bool(tipo_op.afecta_kardex)

        # Bloque 3: afectación e IGV de la línea. XML: los del comprobante, validados igual
        # que en el registro manual. OCR (sin esos datos): gravado al 18 %, como antes.
        codigo_afectacion = (line_fields.get('codigo_afectacion_igv') or '').strip() or None
        afectacion_indicada = (line_fields.get('afectacion_igv') or '').strip().upper() or None
        if 'igv' in line_fields and (line_fields.get('igv') or '').strip():
            igv_linea = parse_dec(line_fields['igv'])
        else:
            igv_linea = None
        # Bloque 4: la afectación nunca se supone. Sin código/afectación indicados, solo un
        # IGV > 0 en el comprobante evidencia una línea gravada; si no, revisión manual.
        if afectacion_indicada is None and codigo_afectacion is None:
            if (igv_linea is not None and igv_linea > DECIMAL_CERO) or (igv_linea is None and documento_gravado):
                afectacion_indicada = 'GRAVADO'
            else:
                raise ValidationError({'afectacion_igv': (
                    f"Línea {index}: el comprobante no permite determinar la afectación del IGV "
                    '(gravado, exonerado, inafecto, exportación o gratuito). Corrija el campo '
                    "'afectacion_igv' o 'codigo_afectacion_igv' de la línea y vuelva a generar el borrador."
                )})
        afectacion_igv, codigo_afectacion = resolver_afectacion(
            afectacion=afectacion_indicada, codigo=codigo_afectacion, es_bonificacion=False, linea_num=index,
        )
        if igv_linea is None and afectacion_igv == 'GRAVADO' and not documento_gravado:
            # Bloque 5: el IGV de la línea solo se calcula si el IGV del documento es la tasa
            # sobre todo el subtotal; si no (líneas mixtas o IGV no leído), revisión manual.
            raise ValidationError({'igv': (
                f"Línea {index}: gravada sin IGV de línea y el IGV del comprobante no corresponde a todo el "
                "subtotal. Indique el campo 'igv' de la línea y vuelva a generar el borrador."
            )})
        if igv_linea is None:
            igv_linea = (val_linea * tasa).quantize(Q8, rounding=ROUND_HALF_UP) if afectacion_igv == 'GRAVADO' else DECIMAL_CERO
        validar_igv_linea(igv=igv_linea, base=val_linea, afectacion=afectacion_igv, linea_num=index, tasa=tasa)

        # Cálculo de Costo Unitario PEN (C-04: factor de empaque, moneda USD e IGV no recuperable)
        valor_linea_calc = cant * precio
        porcentaje_no_recup = (Decimal('100.0000') - porcentaje_cf) / Decimal('100.0000')
        igv_no_recuperable = igv_linea * porcentaje_no_recup
        costo_linea_doc = valor_linea_calc + igv_no_recuperable

        if moneda.codigo == 'USD':
            costo_linea_pen = costo_linea_doc * monto_tc
        else:
            costo_linea_pen = costo_linea_doc

        if clase != 'COMPRA' or omitir_kardex:
            # Venta: el costo lo asigna el motor (CPP o costo del movimiento origen).
            # Línea no inventariable (servicio/gasto): no genera movimiento ni costo unitario en Kardex.
            costo_unitario_pen = None
        elif cant_base > DECIMAL_CERO:
            costo_unitario_pen = (costo_linea_pen / cant_base).quantize(Q8, rounding=ROUND_HALF_UP)
        else:
            costo_unitario_pen = DECIMAL_CERO

        # Devolución física: vincular la línea del documento de origen cuando es inequívoca.
        detalle_origen = None
        if not omitir_kardex and documento_origen is not None and prod is not None and tipo_op.naturaleza in ('ENTRADA', 'SALIDA'):
            candidatas = list(documento_origen.detalles.filter(producto=prod)[:2])
            if len(candidatas) == 1:
                detalle_origen = candidatas[0]

        det = DocumentoDetalle.objects.create(
            documento=documento,
            linea=index,
            producto=prod,
            producto_unidad=prod_und,
            almacen=almacen,
            tipo_operacion=tipo_op,
            afecta_kardex_aplicado=afecta_kardex_linea,
            equivalencia=resultado["equivalencia"],
            descripcion_original=desc_ext or (prod.descripcion if prod else f'Ítem {index}'),
            cantidad_original=cant,
            factor_conversion=factor,
            cantidad_base=cant_base,
            precio_unitario=precio,
            igv=igv_linea,
            porcentaje_credito_fiscal_aplicado=porcentaje_cf,
            costo_unitario_pen=costo_unitario_pen,
            es_bonificacion=False,
            afectacion_igv=afectacion_igv,
            codigo_afectacion_igv=codigo_afectacion,
            detalle_origen=detalle_origen,
        )

        if (not omitir_kardex and tipo_comp.es_nota and documento_origen is not None and prod is not None
                and tipo_op.naturaleza in ('ENTRADA', 'SALIDA') and detalle_origen is None):
            inc_det = Incidencia.objects.create(
                empresa_id=empresa_id, periodo=periodo, documento=documento, documento_detalle=det,
                producto=prod, tipo='DETALLE_ORIGEN_PENDIENTE', severidad='ADVERTENCIA',
                bloquea_cierre=True, estado='PENDIENTE',
                descripcion=(
                    f'Línea #{det.linea}: no se pudo identificar de forma única la línea del documento de origen '
                    f'{documento_origen.serie_normalizada}-{documento_origen.numero_normalizado} para '
                    f'{prod.codigo_interno}. Regístrela manualmente.'
                ),
                detalle={'documento_id': documento.id, 'documento_origen_id': documento_origen.id},
            )
            incidencias_creadas.append({'incidencia_id': inc_det.id, 'tipo': 'DETALLE_ORIGEN_PENDIENTE', 'linea': det.linea})

        if not omitir_kardex and not tiene_homologacion:
            # Regla: Registrar Incidencia bloqueante 'PRODUCTO_SIN_HOMOLOGAR'
            inc = Incidencia.objects.create(
                empresa_id=empresa_id,
                periodo=periodo,
                documento=documento,
                documento_detalle=det,
                producto=None,
                tipo='PRODUCTO_SIN_HOMOLOGAR',
                severidad='ADVERTENCIA',
                bloquea_cierre=True,
                estado='PENDIENTE',
                descripcion=(
                    f"Línea #{det.linea} ({cod_ext or desc_ext}) "
                    f"{'del proveedor ' + tercero.razon_social + ' ' if clase == 'COMPRA' and tercero else ''}"
                    f"no cuenta con equivalencia confirmada en ProductoEquivalencia"
                    f"{' (' + motivo_homologacion + ')' if motivo_homologacion.startswith('existe') else ''}."
                ),
                detalle={
                    'documento_id': documento.id,
                    'documento_detalle_id': det.id,
                    'linea': det.linea,
                    'tercero_id': tercero.id if tercero else None,
                    'codigo_externo': cod_ext,
                    'descripcion_externa': desc_ext,
                    'unidad_externa': und_ext,
                    'cantidad': str(cant),
                    'precio_unitario': str(precio),
                },
            )
            incidencias_creadas.append({
                'incidencia_id': inc.id,
                'linea': det.linea,
                'codigo_externo': cod_ext,
                'descripcion': desc_ext,
            })

    # Vincular captura con el documento y actualizar estado
    captura.documento = documento
    captura.estado_proceso = 'BORRADOR_GENERADO'
    captura.save(update_fields=['documento', 'estado_proceso'])

    registrar_auditoria(
        empresa_id=empresa_id,
        usuario_id=usuario.id,
        accion='GENERAR_BORRADOR_DESDE_CAPTURA',
        entidad='DOCUMENTO',
        registro_id=documento.id,
        valor_anterior=None,
        valor_nuevo={
            'captura_id': captura.id,
            'estado': documento.estado,
            'lineas_totales': len(detalles),
            'lineas_sin_homologar': len(incidencias_creadas),
        },
    )

    return {
        'documento_id': documento.id,
        'clase': documento.clase,
        'tipo_operacion': tipo_op.codigo_interno,
        'serie_numero': f"{documento.serie_normalizada}-{documento.numero_normalizado}",
        'estado': documento.estado,
        'estado_revision': documento.estado_revision,
        'total_lineas': len(detalles),
        'lineas_sin_homologar': len(incidencias_creadas),
        'incidencias': incidencias_creadas,
        'mensaje': 'Comprobante borrador generado exitosamente en estado BORRADOR y PENDIENTE.',
    }


def procesar_lote_xml_captura(
    *,
    empresa_id: int,
    usuario,
    archivos: List[Any],
) -> Dict[str, Any]:
    """
    Procesa un conjunto de archivos subidos (.xml y/o paquetes .zip con XMLs).
    Límites de seguridad:
    - Máximo 100 archivos XML por lote.
    - Tamaño máximo por archivo o paquete .zip: CAPTURA_MAX_BYTES (10 MB).
    - Protección contra Zip Bomb (descomprimido <= 25 MB, <= 100 entradas).
    Tolerancia a fallos parciales:
    - Cada XML se valida y procesa de forma aislada.
    - Si un archivo falla (ValidationError, mal formado), se registra con estado='ERROR'
      sin interrumpir el procesamiento de los demás comprobantes del lote.
    """
    max_bytes = int(getattr(settings, 'CAPTURA_MAX_BYTES', 10 * 1024 * 1024))
    max_mb = max_bytes // (1024 * 1024)
    max_xml_por_lote = 100
    max_uncompressed_bytes = 25 * 1024 * 1024  # 25 MB

    resultados: List[Dict[str, Any]] = []
    items_a_procesar: List[Tuple[str, Any]] = []
    ultima_captura_id: Optional[int] = None

    for f in archivos:
        nombre_f = getattr(f, 'name', '') or 'archivo'
        nombre_lower = nombre_f.lower()

        if nombre_lower.endswith('.zip'):
            # Validación de tamaño del archivo zip
            if getattr(f, 'size', 0) > max_bytes:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': f'El archivo supera el tamaño máximo permitido ({max_mb} MB).',
                })
                continue
            if getattr(f, 'size', 0) == 0:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': 'El archivo ZIP está vacío.',
                })
                continue

            try:
                zip_content = f.read()
                zf = zipfile.ZipFile(io.BytesIO(zip_content))
            except Exception as e:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': f'El archivo no es un archivo ZIP válido o está dañado: {str(e)}',
                })
                continue

            infolist = zf.infolist()
            if len(infolist) > 100:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': 'El archivo ZIP contiene más de 100 archivos (máximo 100 por lote).',
                })
                continue

            total_descomprimido = sum(info.file_size for info in infolist)
            if total_descomprimido > max_uncompressed_bytes:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': 'El archivo ZIP descomprimido supera el límite de seguridad de 25 MB.',
                })
                continue

            xml_entries = []
            for info in infolist:
                if info.is_dir():
                    continue
                base_name = os.path.basename(info.filename.replace('\\', '/'))
                if not base_name or base_name.startswith('.') or '__MACOSX' in info.filename:
                    continue
                if base_name.lower().endswith('.xml'):
                    xml_entries.append((info, base_name))

            if not xml_entries:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': 'El archivo ZIP no contiene comprobantes XML válidos.',
                })
                continue

            for info, base_name in xml_entries:
                if len(items_a_procesar) >= max_xml_por_lote:
                    resultados.append({
                        'nombre_archivo': base_name,
                        'estado': 'ERROR',
                        'captura_id': None,
                        'serie_numero': None,
                        'pendientes_homologacion': None,
                        'detalle': f'Se superó el límite máximo de {max_xml_por_lote} archivos XML por lote.',
                    })
                    continue
                try:
                    xml_bytes = zf.read(info)
                    file_obj = SimpleUploadedFile(name=base_name, content=xml_bytes, content_type='application/xml')
                    items_a_procesar.append((base_name, file_obj))
                except Exception as exc:
                    resultados.append({
                        'nombre_archivo': base_name,
                        'estado': 'ERROR',
                        'captura_id': None,
                        'serie_numero': None,
                        'pendientes_homologacion': None,
                        'detalle': f'Error al extraer entrada del archivo ZIP: {str(exc)}',
                    })

        elif nombre_lower.endswith('.xml'):
            if len(items_a_procesar) >= max_xml_por_lote:
                resultados.append({
                    'nombre_archivo': nombre_f,
                    'estado': 'ERROR',
                    'captura_id': None,
                    'serie_numero': None,
                    'pendientes_homologacion': None,
                    'detalle': f'Se superó el límite máximo de {max_xml_por_lote} archivos XML por lote.',
                })
                continue
            items_a_procesar.append((nombre_f, f))

        else:
            resultados.append({
                'nombre_archivo': nombre_f,
                'estado': 'ERROR',
                'captura_id': None,
                'serie_numero': None,
                'pendientes_homologacion': None,
                'detalle': f"Extensión '{os.path.splitext(nombre_f)[1] or '(sin extensión)'}' no permitida para lote XML (solo .xml o .zip).",
            })

    # Procesar cada comprobante XML aislado
    for nombre_orig, file_obj in items_a_procesar:
        try:
            if getattr(file_obj, 'size', 0) > max_bytes:
                raise ValidationError({'archivo': f'El archivo supera el tamaño máximo permitido ({max_mb} MB).'})

            # 1. Controles y saneado de nombre XML
            nombre_saneado = validar_archivo_captura(file_obj, 'XML')
            file_obj.seek(0)

            # 2. Subida y extracción UBL
            captura, fue_creado = procesar_subida_captura(
                empresa_id=empresa_id,
                usuario=usuario,
                archivo=file_obj,
                tipo='XML',
                nombre_archivo=nombre_saneado,
            )

            # 3. Serie y número extraído
            campo_sn = captura.campos.filter(seccion='CABECERA', nombre_campo='serie_numero').first()
            serie_num = campo_sn.valor_extraido if campo_sn else None

            # 4. Estado de homologación
            pendientes = None
            try:
                from apps.inventario.homologacion import homologacion_de_captura
                homo = homologacion_de_captura(captura)
                pendientes = homo.get('pendientes_homologacion')
            except Exception as e:
                logger.warning(f"No se pudo calcular homologación de captura {captura.id}: {e}")

            estado_item = 'NUEVO' if fue_creado else 'DUPLICADO_REUTILIZADO'
            detalle_item = (
                'Procesado correctamente.'
                if fue_creado
                else 'Archivo idéntico detectado (hash SHA-256 ya existente), reutilizando captura.'
            )

            resultados.append({
                'nombre_archivo': nombre_orig,
                'estado': estado_item,
                'captura_id': captura.id,
                'serie_numero': serie_num,
                'pendientes_homologacion': pendientes,
                'detalle': detalle_item,
            })
            ultima_captura_id = captura.id

        except ValidationError as ve:
            detalle_msg = getattr(ve, 'detail', None) or str(ve)
            if isinstance(detalle_msg, dict):
                msg_txt = '; '.join(f"{k}: {', '.join(v) if isinstance(v, list) else v}" for k, v in detalle_msg.items())
            elif isinstance(detalle_msg, list):
                msg_txt = '; '.join(str(v) for v in detalle_msg)
            else:
                msg_txt = str(detalle_msg)

            resultados.append({
                'nombre_archivo': nombre_orig,
                'estado': 'ERROR',
                'captura_id': None,
                'serie_numero': None,
                'pendientes_homologacion': None,
                'detalle': msg_txt,
            })

        except Exception as exc:
            resultados.append({
                'nombre_archivo': nombre_orig,
                'estado': 'ERROR',
                'captura_id': None,
                'serie_numero': None,
                'pendientes_homologacion': None,
                'detalle': str(exc),
            })

    total_procesados = len(resultados)
    nuevos = sum(1 for r in resultados if r['estado'] == 'NUEVO')
    duplicados = sum(1 for r in resultados if r['estado'] == 'DUPLICADO_REUTILIZADO')
    errores = sum(1 for r in resultados if r['estado'] == 'ERROR')

    return {
        'total_procesados': total_procesados,
        'nuevos': nuevos,
        'duplicados': duplicados,
        'errores': errores,
        'ultima_captura_id': ultima_captura_id,
        'resultados': resultados,
    }


MAX_ARCHIVOS_LOTE_MIXTO = 100
MAX_OCR_POR_LOTE = 30
UMBRAL_OCR_ASINCRONO = 3
MAX_ZIP_DESCOMPRIMIDO_MIXTO_BYTES = 50 * 1024 * 1024
EXTENSION_A_TIPO_CAPTURA = {
    '.xml': 'XML',
    '.pdf': 'PDF',
    '.jpg': 'IMAGEN',
    '.jpeg': 'IMAGEN',
    '.png': 'IMAGEN',
    '.tif': 'ESCANER',
    '.tiff': 'ESCANER',
}


def _texto_validacion(exc: ValidationError) -> str:
    detalle = getattr(exc, 'detail', exc)
    if isinstance(detalle, dict):
        partes = []
        for k, v in detalle.items():
            vals = v if isinstance(v, list) else [v]
            partes.append(f"{k}: {', '.join(str(x) for x in vals)}")
        return '; '.join(partes) or 'Error de validación.'
    if isinstance(detalle, list):
        return '; '.join(str(x) for x in detalle)
    return str(detalle)


def _mensajes_validacion(exc: ValidationError) -> List[str]:
    detalle = getattr(exc, 'detail', exc)
    if isinstance(detalle, dict):
        msgs = []
        for v in detalle.values():
            vals = v if isinstance(v, list) else [v]
            msgs.extend(str(x) for x in vals)
        return msgs or [str(exc)]
    if isinstance(detalle, list):
        return [str(x) for x in detalle]
    return [str(detalle)]


def _parse_dec_captura(val: Any, default: Decimal = DECIMAL_CERO) -> Decimal:
    try:
        return Decimal(str(val or '').replace(',', '').strip()).quantize(Q8, rounding=ROUND_HALF_UP)
    except Exception:
        return default


def _parsear_ref_comprobante(ref_doc: str) -> Optional[Tuple[str, str]]:
    from apps.documentos.services import normalizar_numero, normalizar_serie

    ref_limpia = (ref_doc or '').strip()
    if not ref_limpia:
        return None
    if '-' in ref_limpia:
        partes_ref = ref_limpia.split('-', 1)
        ref_serie = normalizar_serie(partes_ref[0])
        ref_num = normalizar_numero(partes_ref[1])
    elif len(ref_limpia) > 4:
        ref_serie = normalizar_serie(ref_limpia[:4])
        ref_num = normalizar_numero(ref_limpia[4:])
    else:
        return None
    if not ref_serie or not ref_num:
        return None
    return ref_serie, ref_num


def _resolver_nota_origen_captura(
    *, empresa_id: int, clase: str, ruc_emisor: str, cabecera: Dict[str, str],
) -> Optional[Documento]:
    ref_doc = (cabecera.get('doc_modificado') or cabecera.get('documento_modificado') or '').strip()
    par = _parsear_ref_comprobante(ref_doc)
    if par is None:
        return None
    ref_serie, ref_num = par
    return (
        Documento.objects.filter(
            empresa_id=empresa_id,
            clase=clase,
            ruc_emisor=ruc_emisor,
            serie_normalizada=ref_serie,
            numero_normalizado=ref_num,
        )
        .exclude(tipo_comprobante__es_nota=True)
        .exclude(estado='ANULADO', importacion_lote__isnull=False)
        .order_by(
            Case(When(estado='CONFIRMADO', then=0), default=1),
            'id',
        )
        .first()
    )


def construir_indice_origenes_bandeja(
    capturas,
    empresa_ruc: str,
) -> Dict[Tuple[str, str, str, str], int]:
    """
    Índice O(1) de comprobantes no-nota pendientes en la bandeja de la empresa:
    {(clase, ruc_emisor_digitos, serie_norm, num_norm): captura_id}.
    """
    from apps.documentos.services import normalizar_numero, normalizar_serie

    indice: Dict[Tuple[str, str, str, str], int] = {}
    for cap in capturas:
        doc = getattr(cap, 'documento', None) if getattr(cap, 'documento_id', None) else None
        if doc is not None:
            if doc.estado in ('CONFIRMADO', 'ANULADO'):
                continue
            if getattr(doc, 'tipo_comprobante', None) is not None and doc.tipo_comprobante.es_nota:
                continue
            ruc = solo_digitos(doc.ruc_emisor)
            if ruc and doc.serie_normalizada and doc.numero_normalizado:
                indice[(doc.clase, ruc, doc.serie_normalizada, doc.numero_normalizado)] = cap.id
            continue

        cab, _ = valores_captura(cap)
        try:
            clasif = clasificar_comprobante(cabecera=cab, ruc_empresa=empresa_ruc)
        except ValidationError:
            continue
        if clasif['tipo_comprobante'] in ('07', '08'):
            continue
        serie_raw = (cab.get('serie') or '').strip()
        num_raw = (cab.get('numero') or '').strip()
        ruc = solo_digitos(cab.get('ruc_emisor') or '')
        if not serie_raw or not num_raw or not ruc:
            continue
        indice[(clasif['clase'], ruc, normalizar_serie(serie_raw), normalizar_numero(num_raw))] = cap.id
    return indice


def _buscar_origen_en_bandeja(
    *,
    captura_actual_id: int,
    empresa_id: int,
    empresa_ruc: str,
    clase: str,
    ruc_emisor: str,
    ref_doc: str,
    indice_bandeja: Optional[Dict[Tuple[str, str, str, str], int]] = None,
) -> Optional[int]:
    par = _parsear_ref_comprobante(ref_doc)
    if par is None:
        return None
    ref_serie, ref_num = par
    ruc_dig = solo_digitos(ruc_emisor)
    if not ruc_dig:
        return None
    clave = (clase, ruc_dig, ref_serie, ref_num)
    if indice_bandeja is not None:
        encontrado = indice_bandeja.get(clave)
        return encontrado if encontrado != captura_actual_id else None

    candidatas = (
        DocumentoCaptura.objects.filter(empresa_id=empresa_id)
        .exclude(pk=captura_actual_id)
        .filter(Q(documento__isnull=True) | Q(documento__estado='BORRADOR'))
        .select_related('documento', 'documento__tipo_comprobante')
        .prefetch_related('campos')
    )
    indice_local = construir_indice_origenes_bandeja(candidatas, empresa_ruc)
    encontrado = indice_local.get(clave)
    return encontrado if encontrado != captura_actual_id else None


def evaluar_estado_operativo_captura(
    captura: DocumentoCaptura,
    *,
    empresa: Optional[Empresa] = None,
    almacenes_activos: Optional[bool] = None,
    indice_bandeja: Optional[Dict[Tuple[str, str, str, str], int]] = None,
) -> Dict[str, Any]:
    """
    Evalúa en solo lectura el semáforo operativo de una captura para la bandeja:
    CONFIRMADO | ANULADO | LISTO_PARA_CONFIRMAR | PENDIENTE_HOMOLOGACION | REQUIERE_CORRECCION.
    """
    from apps.documentos.services import (
        MONEDAS_SOPORTADAS,
        normalizar_numero,
        normalizar_serie,
        resolver_tipo_cambio_usd,
        validar_duplicado_documento,
    )
    from apps.empresas.periodos import validar_fecha_en_periodo_abierto
    from apps.inventario.homologacion import homologacion_de_captura

    cabecera, detalles = valores_captura(captura)
    homo = homologacion_de_captura(captura)
    pendientes_homo = homo.get('pendientes_homologacion')
    if pendientes_homo is None:
        pendientes_homo = 0

    proveedor_info = homo.get('proveedor') or {}
    serie_cab = (cabecera.get('serie') or '').strip()
    num_cab = (cabecera.get('numero') or '').strip()
    serie_num_cab = (cabecera.get('serie_numero') or '').strip() or (
        f'{serie_cab}-{num_cab}' if serie_cab and num_cab else ''
    )

    resumen = {
        'serie_numero': serie_num_cab,
        'fecha_emision': (cabecera.get('fecha_emision') or '').strip(),
        'moneda': (cabecera.get('moneda') or '').strip().upper(),
        'total': (cabecera.get('total') or '').strip(),
        'clase': homo.get('clase'),
        'contraparte_documento': proveedor_info.get('documento') or '',
        'contraparte_nombre': proveedor_info.get('razon_social') or proveedor_info.get('nombre') or '',
    }

    origen_en_bandeja_id: Optional[int] = None
    aviso_origen_bandeja: Optional[str] = None

    def _extras_origen() -> Dict[str, Any]:
        return {
            'origen_en_bandeja_id': origen_en_bandeja_id,
            'espera_origen_en_bandeja': origen_en_bandeja_id is not None,
            'aviso_origen_bandeja': aviso_origen_bandeja,
        }

    if captura.documento_id is not None and captura.documento is not None:
        doc = captura.documento
        resumen['serie_numero'] = f'{doc.serie_normalizada}-{doc.numero_normalizado}'
        resumen['fecha_emision'] = str(doc.fecha_emision)
        resumen['moneda'] = doc.moneda_codigo_id
        resumen['total'] = str(doc.total)
        resumen['clase'] = doc.clase

        if doc.estado == 'CONFIRMADO':
            return {
                'semaforo': 'CONFIRMADO',
                'puede_confirmar': False,
                'puede_confirmar_en_lote': False,
                'pendientes_homologacion': 0,
                'motivos': [],
                'resumen': resumen,
                **_extras_origen(),
            }
        if doc.estado == 'ANULADO':
            return {
                'semaforo': 'ANULADO',
                'puede_confirmar': False,
                'puede_confirmar_en_lote': False,
                'pendientes_homologacion': 0,
                'motivos': ['El comprobante asociado fue anulado.'],
                'resumen': resumen,
                **_extras_origen(),
            }

        # Documento aún en BORRADOR
        motivos_doc: List[str] = []
        try:
            validar_fecha_en_periodo_abierto(
                empresa_id=captura.empresa_id,
                periodo=doc.periodo,
                fecha=doc.fecha_emision,
            )
        except ValidationError as exc:
            motivos_doc.extend(_mensajes_validacion(exc))

        if doc.moneda_codigo_id == 'USD' and (not doc.monto_tc or doc.monto_tc <= DECIMAL_CERO):
            motivos_doc.append('El comprobante está en USD y no tiene un tipo de cambio válido.')

        detalles_activos = [d for d in doc.detalles.all() if d.revertida_en is None]
        if detalles_activos and not any(d.afecta_kardex_aplicado for d in detalles_activos):
            if detalles and all(es_linea_omitida_kardex(lf) for lf in detalles.values()):
                motivos_doc.append(
                    'Todas las líneas están marcadas como no inventariables (no mueven Kardex). '
                    'Descarte la captura o incluya al menos una línea inventariable.'
                )

        # Nota en borrador aún sin documento_origen confirmado: verificar si existe en bandeja
        if doc.tipo_comprobante.es_nota and doc.documento_origen_id is None:
            ref_doc = (cabecera.get('doc_modificado') or cabecera.get('documento_modificado') or '').strip()
            if empresa is None:
                empresa = Empresa.objects.filter(pk=captura.empresa_id).first()
            if ref_doc and empresa is not None:
                origen_en_bandeja_id = _buscar_origen_en_bandeja(
                    captura_actual_id=captura.id,
                    empresa_id=captura.empresa_id,
                    empresa_ruc=empresa.ruc,
                    clase=doc.clase,
                    ruc_emisor=doc.ruc_emisor,
                    ref_doc=ref_doc,
                    indice_bandeja=indice_bandeja,
                )
                if origen_en_bandeja_id is not None:
                    aviso_origen_bandeja = (
                        f'Comprobante de origen ({ref_doc}) pendiente en bandeja: '
                        'seleccione ambos para confirmar en lote.'
                    )

        lineas_borrador_sin_prod = [
            d for d in detalles_activos
            if d.afecta_kardex_aplicado and d.producto_id is None
        ]
        # Si aún tiene líneas sin producto en el borrador, verificamos si ya existen equivalencias
        # (se re-vincularán automáticamente al confirmar) o si siguen pendientes.
        lineas_homo_por_num = {x['linea']: x for x in (homo.get('lineas') or [])}
        pendientes_reales = 0
        for det in lineas_borrador_sin_prod:
            info_l = lineas_homo_por_num.get(det.linea)
            if not info_l:
                pendientes_reales += 1
            elif info_l.get('estado') not in ('HOMOLOGADA', 'NO_INVENTARIABLE'):
                pendientes_reales += 1

        if motivos_doc:
            return {
                'semaforo': 'REQUIERE_CORRECCION',
                'puede_confirmar': False,
                'puede_confirmar_en_lote': False,
                'pendientes_homologacion': pendientes_reales,
                'motivos': motivos_doc,
                'resumen': resumen,
                **_extras_origen(),
            }
        if pendientes_reales > 0:
            return {
                'semaforo': 'PENDIENTE_HOMOLOGACION',
                'puede_confirmar': False,
                'puede_confirmar_en_lote': False,
                'pendientes_homologacion': pendientes_reales,
                'motivos': [f'Faltan {pendientes_reales} producto(s) por homologar antes de confirmar en Kardex.'],
                'resumen': resumen,
                **_extras_origen(),
            }
        return {
            'semaforo': 'LISTO_PARA_CONFIRMAR',
            'puede_confirmar': origen_en_bandeja_id is None,
            'puede_confirmar_en_lote': True,
            'pendientes_homologacion': 0,
            'motivos': [],
            'resumen': resumen,
            **_extras_origen(),
        }

    # Captura aún sin documento generado
    motivos: List[str] = []
    campos = list(captura.campos.all())
    if not campos:
        return {
            'semaforo': 'REQUIERE_CORRECCION',
            'puede_confirmar': False,
            'puede_confirmar_en_lote': False,
            'pendientes_homologacion': 0,
            'motivos': ['La captura no contiene campos extraídos.'],
            'resumen': resumen,
            **_extras_origen(),
        }

    if empresa is None:
        empresa = Empresa.objects.filter(pk=captura.empresa_id).first()
    if empresa is None:
        return {
            'semaforo': 'REQUIERE_CORRECCION',
            'puede_confirmar': False,
            'puede_confirmar_en_lote': False,
            'pendientes_homologacion': 0,
            'motivos': ['Empresa no encontrada.'],
            'resumen': resumen,
            **_extras_origen(),
        }

    clasificacion = None
    tipo_comp = None
    try:
        clasificacion = clasificar_comprobante(cabecera=cabecera, ruc_empresa=empresa.ruc)
        resumen['clase'] = clasificacion['clase']
        resumen['contraparte_documento'] = clasificacion.get('contraparte_documento') or resumen['contraparte_documento']
        resumen['contraparte_nombre'] = clasificacion.get('contraparte_nombre') or resumen['contraparte_nombre']
        tipo_comp = TipoComprobante.objects.filter(codigo_sunat=clasificacion['tipo_comprobante'], activo=True).first()
        if tipo_comp is None:
            motivos.append(f"El tipo de comprobante {clasificacion['tipo_comprobante']} no está registrado en el catálogo.")
        tipo_op = TipoOperacion.objects.filter(codigo_interno=clasificacion['codigo_operacion'], activo=True).first()
        if tipo_op is None:
            motivos.append(f"Falta el tipo de operación '{clasificacion['codigo_operacion']}' en el catálogo.")
    except ValidationError as exc:
        motivos.extend(_mensajes_validacion(exc))

    # Validación de RUC emisor (baja confianza < 70% o inválido)
    ruc_emisor = ''.join(ch for ch in cabecera.get('ruc_emisor', '') if ch.isdigit())
    campo_ruc = next((c for c in campos if c.seccion == 'CABECERA' and c.nombre_campo == 'ruc_emisor'), None)
    if campo_ruc and campo_ruc.confianza is not None and campo_ruc.confianza < Decimal('70.0000'):
        ruc_efectivo = ''.join(ch for ch in (campo_ruc.valor_corregido or ruc_emisor) if ch.isdigit())
        if len(ruc_efectivo) != 11 or not es_ruc_valido(ruc_efectivo):
            motivos.append(f"El RUC del emisor '{ruc_efectivo or '(vacío)'}' no es válido según módulo 11 de SUNAT.")

    if clasificacion is not None and tipo_comp is not None:
        doc_tercero = ''.join(ch for ch in (clasificacion['contraparte_documento'] or '') if ch.isdigit())
        if clasificacion['clase'] == 'COMPRA' and len(doc_tercero) not in (8, 11):
            motivos.append('El RUC del proveedor no es válido.')
        elif tipo_comp.codigo_sunat == '01' and len(doc_tercero) != 11:
            motivos.append('Una factura requiere que el tercero tenga RUC de 11 dígitos.')

    # Serie / número / duplicado
    serie_raw = (cabecera.get('serie') or '').strip()
    num_raw = (cabecera.get('numero') or '').strip()
    if not serie_raw or not num_raw:
        motivos.append('El comprobante no indica serie y número.')
    elif captura.tipo != 'XML' and (re.search(r'\D', num_raw) or num_raw == '0' or '-' in num_raw):
        motivos.append(f"El número correlativo '{num_raw}' debe contener únicamente dígitos.")
    elif tipo_comp is not None and ruc_emisor:
        serie_norm = normalizar_serie(serie_raw)
        num_norm = normalizar_numero(num_raw)
        resumen['serie_numero'] = f'{serie_norm}-{num_norm}'
        try:
            validar_duplicado_documento(
                empresa_id=captura.empresa_id,
                ruc_emisor=ruc_emisor,
                tipo_comprobante_id=tipo_comp.id,
                serie_normalizada=serie_norm,
                numero_normalizado=num_norm,
            )
        except ValidationError as exc:
            motivos.extend(_mensajes_validacion(exc))

    # Nota de crédito / débito sin documento origen
    if clasificacion is not None and tipo_comp is not None and tipo_comp.es_nota:
        doc_orig = _resolver_nota_origen_captura(
            empresa_id=captura.empresa_id,
            clase=clasificacion['clase'],
            ruc_emisor=ruc_emisor,
            cabecera=cabecera,
        )
        if doc_orig is None:
            ref_doc = (cabecera.get('doc_modificado') or cabecera.get('documento_modificado') or '').strip()
            origen_en_bandeja_id = _buscar_origen_en_bandeja(
                captura_actual_id=captura.id,
                empresa_id=captura.empresa_id,
                empresa_ruc=empresa.ruc,
                clase=clasificacion['clase'],
                ruc_emisor=ruc_emisor,
                ref_doc=ref_doc,
                indice_bandeja=indice_bandeja,
            )
            if origen_en_bandeja_id is not None:
                aviso_origen_bandeja = (
                    f'Comprobante de origen ({ref_doc}) pendiente en bandeja: '
                    'seleccione ambos para confirmar en lote.'
                )
            else:
                motivos.append('La nota no tiene un comprobante de origen identificable en el sistema.')

    # Fecha y período abierto
    fecha_emision = None
    try:
        fecha_emision = parsear_fecha_calendario(cabecera.get('fecha_emision'), campo='fecha_emision')
        periodo_obj = periodo_abierto_para_fecha(empresa_id=captura.empresa_id, fecha=fecha_emision, campo='fecha_emision')
    except ValidationError as exc:
        motivos.extend(_mensajes_validacion(exc))
        periodo_obj = None

    # Moneda y Tipo de cambio
    moneda_cod = (cabecera.get('moneda') or '').strip().upper()
    if not moneda_cod:
        motivos.append('El comprobante no indica la moneda.')
    elif moneda_cod not in MONEDAS_SOPORTADAS:
        motivos.append(f"La moneda '{moneda_cod}' no está soportada (solo PEN o USD).")
    elif not Moneda.objects.filter(codigo=moneda_cod).exists():
        motivos.append(f"La moneda '{moneda_cod}' no está registrada en el sistema.")
    elif moneda_cod == 'USD' and fecha_emision is not None:
        try:
            resolver_tipo_cambio_usd(fecha_emision)
        except ValidationError as exc:
            motivos.extend(_mensajes_validacion(exc))

    # Totales y líneas
    subtotal = _parse_dec_captura(cabecera.get('subtotal', '0'))
    igv = _parse_dec_captura(cabecera.get('igv', '0'))
    total = _parse_dec_captura(cabecera.get('total', '0'))
    if total == DECIMAL_CERO:
        total = subtotal + igv

    if captura.tipo != 'XML' and subtotal > DECIMAL_CERO and igv >= DECIMAL_CERO and total > DECIMAL_CERO:
        if abs((subtotal + igv) - total) > Decimal('0.05'):
            motivos.append(
                f"Los totales no cuadran: subtotal ({subtotal.quantize(Decimal('0.01'))}) + "
                f"IGV ({igv.quantize(Decimal('0.01'))}) ≠ total ({total.quantize(Decimal('0.01'))})."
            )

    tasa = tasa_igv(captura.empresa_id, fecha_emision) if fecha_emision is not None else Decimal('0.18')
    documento_gravado = (
        igv > DECIMAL_CERO and subtotal > DECIMAL_CERO
        and abs(igv - igv_esperado(subtotal, tasa)) <= TOLERANCIA_IGV
    )

    if not detalles:
        motivos.append('El comprobante no tiene líneas de detalle.')
    elif all(es_linea_omitida_kardex(lf) for lf in detalles.values()):
        motivos.append(
            'Todas las líneas están marcadas como no inventariables (no mueven Kardex). '
            'Descarte la captura o incluya al menos una línea inventariable.'
        )
    for idx, (_ln, line_fields) in enumerate(sorted(detalles.items()), start=1):
        cod_ext = (line_fields.get('codigo_externo') or '').strip()
        desc_ext = (line_fields.get('descripcion') or '').strip()
        if not cod_ext and not desc_ext:
            motivos.append(f'Línea {idx}: sin código ni descripción del bien.')
        c_cant = _parse_dec_captura(line_fields.get('cantidad', '1'), DECIMAL_UNO)
        c_pu = _parse_dec_captura(line_fields.get('precio_unitario', '0'))
        c_vt = _parse_dec_captura(line_fields.get('valor_total', '0'))
        if c_cant <= DECIMAL_CERO:
            motivos.append(f'Línea {idx}: la cantidad debe ser mayor a 0.')
        elif captura.tipo != 'XML' and c_vt > DECIMAL_CERO and abs((c_cant * c_pu) - c_vt) > Decimal('0.05'):
            motivos.append(
                f"Línea {idx}: cantidad × valor unitario ≠ valor total ({c_vt.quantize(Decimal('0.01'))})."
            )

        codigo_afec = (line_fields.get('codigo_afectacion_igv') or '').strip() or None
        afec_ind = (line_fields.get('afectacion_igv') or '').strip().upper() or None
        igv_l = _parse_dec_captura(line_fields['igv']) if (line_fields.get('igv') or '').strip() else None
        if afec_ind is None and codigo_afec is None:
            if (igv_l is not None and igv_l > DECIMAL_CERO) or (igv_l is None and documento_gravado):
                afec_ind = 'GRAVADO'
            else:
                motivos.append(f'Línea {idx}: no se puede determinar la afectación del IGV.')
                continue
        try:
            afec_igv, _ = resolver_afectacion(
                afectacion=afec_ind, codigo=codigo_afec, es_bonificacion=False, linea_num=idx,
            )
            if igv_l is None and afec_igv == 'GRAVADO' and not documento_gravado:
                motivos.append(f'Línea {idx}: gravada sin IGV explícito.')
            else:
                igv_check = (
                    (c_vt * tasa).quantize(Q8, rounding=ROUND_HALF_UP)
                    if (igv_l is None and afec_igv == 'GRAVADO')
                    else (igv_l if igv_l is not None else DECIMAL_CERO)
                )
                validar_igv_linea(igv=igv_check, base=c_vt, afectacion=afec_igv, linea_num=idx, tasa=tasa)
        except ValidationError as exc:
            motivos.extend(_mensajes_validacion(exc))

    # Almacén activo
    if almacenes_activos is None:
        almacenes_activos = Almacen.objects.filter(empresa_id=captura.empresa_id, activo=True).exists()
    if not almacenes_activos:
        motivos.append('La empresa no cuenta con un almacén activo disponible.')

    if motivos:
        return {
            'semaforo': 'REQUIERE_CORRECCION',
            'puede_confirmar': False,
            'puede_confirmar_en_lote': False,
            'pendientes_homologacion': pendientes_homo,
            'motivos': list(dict.fromkeys(motivos)),
            'resumen': resumen,
            **_extras_origen(),
        }
    if pendientes_homo > 0:
        return {
            'semaforo': 'PENDIENTE_HOMOLOGACION',
            'puede_confirmar': False,
            'puede_confirmar_en_lote': False,
            'pendientes_homologacion': pendientes_homo,
            'motivos': [f'Faltan {pendientes_homo} producto(s) por homologar.'],
            'resumen': resumen,
            **_extras_origen(),
        }
    return {
        'semaforo': 'LISTO_PARA_CONFIRMAR',
        'puede_confirmar': origen_en_bandeja_id is None,
        'puede_confirmar_en_lote': True,
        'pendientes_homologacion': 0,
        'motivos': [],
        'resumen': resumen,
        **_extras_origen(),
    }


@transaction.atomic
def marcar_linea_omitir_kardex_captura(
    *,
    captura_id: int,
    numero_linea: int,
    omitir_kardex: bool,
    empresa_id: int,
    usuario,
) -> DocumentoCaptura:
    """
    Marca o desmarca una línea de captura como no inventariable (servicio/gasto).
    Se almacena en `captura_campo` (`omitir_kardex`) sin alterar el esquema físico de BD.
    Si la captura ya tiene un `BORRADOR`, sincroniza `afecta_kardex_aplicado` en `documento_detalle`.
    """
    captura = (
        DocumentoCaptura.objects.select_for_update(of=('self',))
        .select_related('documento')
        .filter(pk=captura_id, empresa_id=empresa_id)
        .first()
    )
    if captura is None:
        raise ValidationError({'captura': f'Captura #{captura_id} no encontrada para la empresa activa.'})

    if captura.documento_id is not None and captura.documento is not None and captura.documento.estado != 'BORRADOR':
        raise ValidationError({
            'captura': 'No se puede modificar una captura cuyo comprobante ya fue confirmado o anulado.'
        })

    existe_linea = CapturaCampo.objects.filter(
        documento_captura=captura,
        seccion='DETALLE',
        numero_linea=numero_linea,
    ).exists()
    if not existe_linea:
        raise ValidationError({'numero_linea': f'La línea #{numero_linea} no existe en la captura.'})

    campo, creado = CapturaCampo.objects.get_or_create(
        documento_captura=captura,
        seccion='DETALLE',
        numero_linea=numero_linea,
        nombre_campo='omitir_kardex',
        defaults={
            'valor_extraido': '0',
            'valor_corregido': '1' if omitir_kardex else '0',
            'corregido_por': usuario,
        },
    )
    if not creado:
        campo.valor_corregido = '1' if omitir_kardex else '0'
        campo.corregido_por = usuario
        campo.save(update_fields=['valor_corregido', 'corregido_por'])

    if captura.documento_id is not None and captura.documento is not None:
        numeros_ordenados = sorted({
            int(ln or 1)
            for ln in CapturaCampo.objects.filter(
                documento_captura=captura, seccion='DETALLE',
            ).values_list('numero_linea', flat=True)
        })
        if numero_linea in numeros_ordenados:
            idx_det = numeros_ordenados.index(numero_linea) + 1
            det = (
                captura.documento.detalles.select_related('tipo_operacion')
                .filter(linea=idx_det, revertida_en__isnull=True)
                .first()
            )
            if det is not None:
                if omitir_kardex:
                    det.afecta_kardex_aplicado = False
                    det.producto = None
                    det.producto_unidad = None
                    det.equivalencia = None
                    det.costo_unitario_pen = None
                    det.detalle_origen = None
                    det.save(update_fields=[
                        'afecta_kardex_aplicado', 'producto', 'producto_unidad',
                        'equivalencia', 'costo_unitario_pen', 'detalle_origen',
                    ])
                    Incidencia.objects.filter(
                        empresa_id=empresa_id,
                        documento_id=captura.documento_id,
                        documento_detalle_id=det.id,
                        tipo='PRODUCTO_SIN_HOMOLOGAR',
                        estado='PENDIENTE',
                    ).update(estado='RESUELTA')
                else:
                    det.afecta_kardex_aplicado = bool(det.tipo_operacion.afecta_kardex)
                    det.save(update_fields=['afecta_kardex_aplicado'])
                    try:
                        _rehomologar_detalles_borrador(
                            doc=captura.documento, captura=captura, empresa_id=empresa_id,
                        )
                    except ValidationError:
                        # Permite volver a incluir una línea aunque aún falte homologarla.
                        pass

    registrar_auditoria(
        empresa_id=empresa_id,
        usuario_id=usuario.id,
        accion='MARCAR_LINEA_NO_INVENTARIABLE' if omitir_kardex else 'INCLUIR_LINEA_KARDEX',
        entidad='DOCUMENTO_CAPTURA',
        registro_id=captura.id,
        valor_anterior={'numero_linea': numero_linea, 'omitir_kardex': not omitir_kardex},
        valor_nuevo={'numero_linea': numero_linea, 'omitir_kardex': omitir_kardex},
        motivo=(
            f'Línea #{numero_linea} {"excluida de" if omitir_kardex else "incluida en"} Kardex'
        ),
    )

    return (
        DocumentoCaptura.objects.filter(pk=captura.id, empresa_id=empresa_id)
        .select_related('subido_por', 'documento', 'documento__periodo', 'documento__tipo_comprobante')
        .prefetch_related('campos', 'documento__detalles')
        .get()
    )


def _revincular_origen_borrador_nota(
    *,
    doc: Documento,
    captura: DocumentoCaptura,
    empresa_id: int,
) -> None:
    """
    Si una nota en BORRADOR no tenía documento_origen (o detalle_origen) porque su factura
    recién se confirmó dentro del mismo lote, intenta vincularlos antes de confirmar.
    """
    if not doc.tipo_comprobante.es_nota:
        return
    cabecera, _ = valores_captura(captura)
    if doc.documento_origen_id is None:
        origen = _resolver_nota_origen_captura(
            empresa_id=empresa_id,
            clase=doc.clase,
            ruc_emisor=doc.ruc_emisor,
            cabecera=cabecera,
        )
        if origen is not None:
            doc.documento_origen = origen
            doc.save(update_fields=['documento_origen'])
            Incidencia.objects.filter(
                empresa_id=empresa_id,
                documento_id=doc.id,
                tipo='DOCUMENTO_ORIGEN_PENDIENTE',
                estado='PENDIENTE',
            ).update(estado='RESUELTA')

    if doc.documento_origen_id is not None:
        for det in doc.detalles.select_related('tipo_operacion').filter(
            revertida_en__isnull=True,
            afecta_kardex_aplicado=True,
            producto_id__isnull=False,
            detalle_origen_id__isnull=True,
        ):
            if det.tipo_operacion.naturaleza not in ('ENTRADA', 'SALIDA'):
                continue
            candidatas = list(doc.documento_origen.detalles.filter(producto_id=det.producto_id)[:2])
            if len(candidatas) == 1:
                det.detalle_origen = candidatas[0]
                det.save(update_fields=['detalle_origen'])


def _rehomologar_detalles_borrador(
    *,
    doc: Documento,
    captura: DocumentoCaptura,
    empresa_id: int,
) -> None:
    """
    Si el borrador previo tenía líneas sin producto pero el usuario ya registró sus equivalencias
    (o las marcó como no inventariables), sincroniza `afecta_kardex_aplicado`, vincula el producto,
    recalcula cantidad_base / costo_unitario_pen y marca la incidencia como RESUELTA.
    """
    cabecera, detalles_captura = valores_captura(captura)
    lineas_ordenadas = [fields for _, fields in sorted(detalles_captura.items())]
    detalles_activos = list(doc.detalles.select_related('tipo_operacion').filter(revertida_en__isnull=True).order_by('linea', 'id'))

    for det in detalles_activos:
        idx = det.linea - 1
        lf = lineas_ordenadas[idx] if 0 <= idx < len(lineas_ordenadas) else {}
        omitir = es_linea_omitida_kardex(lf)
        if omitir and det.afecta_kardex_aplicado:
            det.afecta_kardex_aplicado = False
            det.producto = None
            det.producto_unidad = None
            det.equivalencia = None
            det.costo_unitario_pen = None
            det.detalle_origen = None
            det.save(update_fields=[
                'afecta_kardex_aplicado', 'producto', 'producto_unidad',
                'equivalencia', 'costo_unitario_pen', 'detalle_origen',
            ])
            Incidencia.objects.filter(
                empresa_id=empresa_id,
                documento_id=doc.id,
                documento_detalle_id=det.id,
                tipo='PRODUCTO_SIN_HOMOLOGAR',
                estado='PENDIENTE',
            ).update(estado='RESUELTA')
        elif not omitir and not det.afecta_kardex_aplicado and det.tipo_operacion.afecta_kardex:
            det.afecta_kardex_aplicado = True
            det.save(update_fields=['afecta_kardex_aplicado'])

    if detalles_activos and not any(d.afecta_kardex_aplicado for d in detalles_activos):
        if detalles_captura and all(es_linea_omitida_kardex(lf) for lf in detalles_captura.values()):
            raise ValidationError({
                'detalles': (
                    'Todas las líneas están marcadas como no inventariables (no mueven Kardex). '
                    'Descarte la captura o incluya al menos una línea inventariable.'
                )
            })

    detalles_sin_prod = [
        d for d in detalles_activos
        if d.afecta_kardex_aplicado and d.producto_id is None
    ]
    if not detalles_sin_prod:
        return

    tercero = doc.tercero
    if tercero is None:
        from apps.documentos.clasificacion_captura import clasificar_comprobante as _clasif
        clasif = _clasif(cabecera=cabecera, ruc_empresa=doc.empresa.ruc)
        tercero = tercero_por_documento(
            empresa_id=empresa_id,
            documento=clasif['contraparte_documento'],
            crear=False,
            clase=doc.clase,
        )

    pendientes = []
    for det in detalles_sin_prod:
        idx = det.linea - 1
        line_fields = lineas_ordenadas[idx] if 0 <= idx < len(lineas_ordenadas) else {}
        cod_ext = (line_fields.get('codigo_externo') or '').strip()
        desc_ext = (line_fields.get('descripcion') or det.descripcion_original or '').strip()
        und_ext = (line_fields.get('unidad_medida') or 'NIU').strip()

        resultado = homologar_linea(
            empresa_id=empresa_id,
            clase=doc.clase,
            tercero=tercero,
            codigo=cod_ext,
            descripcion=desc_ext,
            unidad=und_ext,
        )
        if resultado['estado'] != 'HOMOLOGADA' or resultado['producto'] is None:
            pendientes.append(det.linea)
            continue

        prod = resultado['producto']
        prod_und = resultado['producto_unidad']
        factor = resultado['factor']
        cant_base = (det.cantidad_original * factor).quantize(Q8, rounding=ROUND_HALF_UP)

        costo_unitario_pen = det.costo_unitario_pen
        if doc.clase != 'COMPRA':
            costo_unitario_pen = None
        elif cant_base > DECIMAL_CERO:
            valor_linea_calc = det.cantidad_original * det.precio_unitario
            porcentaje_no_recup = (Decimal('100.0000') - det.porcentaje_credito_fiscal_aplicado) / Decimal('100.0000')
            costo_linea_doc = valor_linea_calc + (det.igv * porcentaje_no_recup)
            costo_linea_pen = (
                costo_linea_doc * doc.monto_tc
                if doc.moneda_codigo_id == 'USD' and doc.monto_tc
                else costo_linea_doc
            )
            costo_unitario_pen = (costo_linea_pen / cant_base).quantize(Q8, rounding=ROUND_HALF_UP)

        detalle_origen = det.detalle_origen
        if (
            detalle_origen is None
            and doc.tipo_comprobante.es_nota
            and doc.documento_origen is not None
            and det.tipo_operacion.naturaleza in ('ENTRADA', 'SALIDA')
        ):
            candidatas = list(doc.documento_origen.detalles.filter(producto=prod)[:2])
            if len(candidatas) == 1:
                detalle_origen = candidatas[0]

        det.producto = prod
        det.producto_unidad = prod_und
        det.equivalencia = resultado['equivalencia']
        det.factor_conversion = factor
        det.cantidad_base = cant_base
        det.costo_unitario_pen = costo_unitario_pen
        det.detalle_origen = detalle_origen
        det.save(update_fields=[
            'producto', 'producto_unidad', 'equivalencia', 'factor_conversion',
            'cantidad_base', 'costo_unitario_pen', 'detalle_origen',
        ])

        Incidencia.objects.filter(
            empresa_id=empresa_id,
            documento_id=doc.id,
            documento_detalle_id=det.id,
            tipo='PRODUCTO_SIN_HOMOLOGAR',
            estado='PENDIENTE',
        ).update(estado='RESUELTA', producto=prod)

    if pendientes:
        raise ValidationError({
            'homologacion': (
                f"Las líneas {', '.join(str(x) for x in pendientes)} aún no tienen producto homologado. "
                "Registre la equivalencia antes de confirmar en Kardex."
            )
        })


@transaction.atomic
def aprobar_y_confirmar_captura(
    *,
    captura_id: int,
    empresa_id: int,
    usuario,
    almacen_id: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Flujo atómico directo desde Captura hasta Kardex Valorizado:
    1. Si no tiene borrador, lo genera (exigiendo 0 líneas sin homologar).
    2. Si ya tenía borrador, re-vincula equivalencias pendientes si fueron registradas.
    3. Aprueba revisión (REVISADO) si estaba pendiente y confirma en el motor Kardex.
    """
    from apps.documentos.services import confirmar_documento_validacion, revisar_documento

    captura = (
        DocumentoCaptura.objects.select_for_update(of=('self',))
        .select_related('documento')
        .filter(pk=captura_id, empresa_id=empresa_id)
        .first()
    )
    if captura is None:
        raise ValidationError({'captura': f'Captura #{captura_id} no encontrada para la empresa activa.'})

    if captura.documento_id is None:
        res_borrador = generar_borrador_desde_captura(
            captura_id=captura.id,
            empresa_id=empresa_id,
            usuario=usuario,
            almacen_id=almacen_id,
        )
        if res_borrador['lineas_sin_homologar'] > 0:
            raise ValidationError({
                'homologacion': (
                    f"Quedan {res_borrador['lineas_sin_homologar']} incidencia(s) u homologación(es) pendiente(s). "
                    "Resuélvalas antes de confirmar en Kardex."
                )
            })
        captura.refresh_from_db(fields=['documento', 'estado_proceso'])
        documento_id = res_borrador['documento_id']
    else:
        doc = (
            Documento.objects.select_for_update(of=('self',))
            .select_related('empresa', 'tipo_comprobante', 'documento_origen', 'tercero')
            .filter(pk=captura.documento_id, empresa_id=empresa_id)
            .first()
        )
        if doc is None:
            raise ValidationError({'documento': 'El comprobante asociado no existe en la empresa activa.'})
        if doc.estado != 'BORRADOR':
            raise ValidationError({'estado': f'El comprobante ya se encuentra en estado {doc.estado}.'})
        _revincular_origen_borrador_nota(doc=doc, captura=captura, empresa_id=empresa_id)
        _rehomologar_detalles_borrador(doc=doc, captura=captura, empresa_id=empresa_id)
        documento_id = doc.id

    doc_actual = Documento.objects.filter(pk=documento_id, empresa_id=empresa_id).first()
    if doc_actual is None:
        raise ValidationError({'documento': 'No se encontró el comprobante generado.'})

    if doc_actual.estado_revision != 'REVISADO':
        revisar_documento(
            documento_id=documento_id,
            empresa_id=empresa_id,
            usuario_id=usuario.id,
            nuevo_estado_revision='REVISADO',
            motivo='Aprobación y confirmación directa desde Captura y Homologación',
        )

    doc_confirmado = confirmar_documento_validacion(
        documento_id=documento_id,
        empresa_id=empresa_id,
        usuario_id=usuario.id,
    )

    captura.estado_proceso = 'CONFIRMADO'
    captura.save(update_fields=['estado_proceso'])

    return {
        'captura_id': captura.id,
        'documento_id': doc_confirmado.id,
        'serie_numero': f'{doc_confirmado.serie_normalizada}-{doc_confirmado.numero_normalizado}',
        'estado': doc_confirmado.estado,
        'estado_revision': doc_confirmado.estado_revision,
        'mensaje': 'Comprobante aprobado y confirmado en Kardex exitosamente.',
    }


def _ordenar_capturas_para_confirmacion(captura_ids: List[int], empresa_id: int) -> List[int]:
    """
    Ordena las capturas para confirmación en lote:
      0) Compras no-nota (por fecha, id)
      1) Ventas no-nota (por fecha, id)
      2) Notas de compra NC/ND (por fecha, id)
      3) Notas de venta NC/ND (por fecha, id)
      4) Sin clasificar / faltantes (mantienen su error limpio al ejecutarse)
    """
    empresa = Empresa.objects.filter(pk=empresa_id).first()
    if empresa is None:
        return list(captura_ids)

    capturas_map = {
        c.id: c
        for c in (
            DocumentoCaptura.objects.filter(pk__in=captura_ids, empresa_id=empresa_id)
            .select_related('documento', 'documento__tipo_comprobante')
            .prefetch_related('campos')
        )
    }
    codigos_nota = set(
        TipoComprobante.objects.filter(es_nota=True).values_list('codigo_sunat', flat=True)
    ) | {'07', '08'}

    def _clave(cid: int) -> Tuple[int, str, int]:
        cap = capturas_map.get(cid)
        if cap is None:
            return (4, '9999-12-31', cid)
        doc = cap.documento if cap.documento_id is not None else None
        if doc is not None:
            es_nota = bool(doc.tipo_comprobante.es_nota)
            clase = doc.clase
            fecha_str = doc.fecha_emision.isoformat() if doc.fecha_emision else '9999-12-31'
        else:
            cab, _ = valores_captura(cap)
            try:
                clasif = clasificar_comprobante(cabecera=cab, ruc_empresa=empresa.ruc)
                clase = clasif['clase']
                es_nota = clasif['tipo_comprobante'] in codigos_nota
            except ValidationError:
                return (4, '9999-12-31', cid)
            try:
                fecha_str = parsear_fecha_calendario(
                    cab.get('fecha_emision'), campo='fecha_emision',
                ).isoformat()
            except ValidationError:
                fecha_str = '9999-12-31'

        if not es_nota and clase == 'COMPRA':
            grupo = 0
        elif not es_nota and clase == 'VENTA':
            grupo = 1
        elif es_nota and clase == 'COMPRA':
            grupo = 2
        elif es_nota and clase == 'VENTA':
            grupo = 3
        else:
            grupo = 4
        return (grupo, fecha_str, cid)

    return sorted(captura_ids, key=_clave)


def aprobar_y_confirmar_lote_capturas(
    *,
    captura_ids: List[int],
    empresa_id: int,
    usuario,
    almacen_id: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Aplica `aprobar_y_confirmar_captura` en orden contable (Compras → Ventas → NC/ND)
    de forma aislada por cada captura seleccionada.
    Cada captura es todo-o-nada contablemente; si una falla, las demás continúan.
    """
    ids_limpios = list(dict.fromkeys(int(cid) for cid in (captura_ids or [])))
    if not ids_limpios:
        raise ValidationError({'captura_ids': 'Seleccione al menos una captura para aprobar y confirmar.'})
    if len(ids_limpios) > MAX_ARCHIVOS_LOTE_MIXTO:
        raise ValidationError({'captura_ids': f'Máximo {MAX_ARCHIVOS_LOTE_MIXTO} capturas por confirmación en lote.'})

    ids_ordenados = _ordenar_capturas_para_confirmacion(ids_limpios, empresa_id)

    resultados: List[Dict[str, Any]] = []
    confirmados = 0
    errores = 0

    for cid in ids_ordenados:
        try:
            res = aprobar_y_confirmar_captura(
                captura_id=cid,
                empresa_id=empresa_id,
                usuario=usuario,
                almacen_id=almacen_id,
            )
            confirmados += 1
            resultados.append({
                'captura_id': cid,
                'estado': 'CONFIRMADO',
                'documento_id': res['documento_id'],
                'serie_numero': res['serie_numero'],
                'detalle': res['mensaje'],
            })
        except ValidationError as exc:
            errores += 1
            resultados.append({
                'captura_id': cid,
                'estado': 'ERROR',
                'documento_id': None,
                'serie_numero': None,
                'detalle': _texto_validacion(exc),
            })
        except Exception as exc:  # noqa: BLE001
            logger.exception('Error inesperado confirmando captura #%s', cid)
            errores += 1
            resultados.append({
                'captura_id': cid,
                'estado': 'ERROR',
                'documento_id': None,
                'serie_numero': None,
                'detalle': f'Error inesperado: {exc}',
            })

    return {
        'total_solicitados': len(ids_limpios),
        'confirmados': confirmados,
        'errores': errores,
        'orden_ejecucion': ids_ordenados,
        'resultados': resultados,
    }


def contar_archivos_ocr_en_lote(archivos: List[Any]) -> int:
    """Cuenta cuántos archivos requerirán OCR (PDF, imágenes o escáner) sin romper los punteros de lectura."""
    total_ocr = 0
    for f in archivos or []:
        nombre = (getattr(f, 'name', '') or '').lower()
        ext = os.path.splitext(nombre)[1]
        if ext in ('.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff'):
            total_ocr += 1
        elif ext == '.zip':
            try:
                pos = f.tell() if hasattr(f, 'tell') else 0
                raw = f.read()
                if hasattr(f, 'seek'):
                    f.seek(pos)
                with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                    for info in zf.infolist():
                        if info.is_dir() or '__MACOSX' in info.filename:
                            continue
                        base = os.path.basename(info.filename.replace('\\', '/'))
                        if not base or base.startswith('.'):
                            continue
                        ext_entry = os.path.splitext(base.lower())[1]
                        if ext_entry in ('.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff'):
                            total_ocr += 1
            except Exception:
                pass
    return total_ocr


def _resultado_error_lote(nombre: str, detalle: str, tipo: Optional[str] = None) -> Dict[str, Any]:
    return {
        'nombre_archivo': nombre,
        'tipo': tipo,
        'estado': 'ERROR',
        'captura_id': None,
        'serie_numero': None,
        'pendientes_homologacion': None,
        'semaforo': 'REQUIERE_CORRECCION',
        'detalle': detalle,
    }


def _resultado_cancelado_lote(nombre: str, tipo: Optional[str] = None) -> Dict[str, Any]:
    return {
        'nombre_archivo': nombre,
        'tipo': tipo,
        'estado': 'CANCELADO',
        'captura_id': None,
        'serie_numero': None,
        'pendientes_homologacion': None,
        'semaforo': 'ANULADO',
        'detalle': 'Omitido por cancelación del usuario (sin consumo de cuota IA).',
    }


def procesar_lote_capturas_mixto(
    *,
    empresa_id: int,
    usuario,
    archivos: List[Any],
    on_progreso=None,
    debe_cancelar: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """
    Procesa un lote unificado de XML, PDF, Imágenes (.jpg/.png), Escáner (.tif/.tiff) y ZIPs mixtos.
    Tolerante a fallos parciales: un archivo dañado o ilegible se reporta como ERROR sin detener el lote.
    """
    max_bytes = int(getattr(settings, 'CAPTURA_MAX_BYTES', 10 * 1024 * 1024))
    max_mb = max_bytes // (1024 * 1024)

    resultados: List[Dict[str, Any]] = []
    items_a_procesar: List[Tuple[str, str, Any]] = []
    ultima_captura_id: Optional[int] = None
    conteo_ocr = 0

    for f in archivos:
        nombre_f = getattr(f, 'name', '') or 'archivo'
        ext = os.path.splitext(nombre_f.lower())[1]

        if ext == '.zip':
            size_f = getattr(f, 'size', None)
            if size_f is None and hasattr(f, 'seek'):
                f.seek(0, os.SEEK_END)
                size_f = f.tell()
                f.seek(0)
            if size_f and size_f > max_bytes * 5:
                resultados.append(_resultado_error_lote(nombre_f, f'El archivo ZIP supera el tamaño máximo ({max_mb * 5} MB).'))
                continue
            if size_f == 0:
                resultados.append(_resultado_error_lote(nombre_f, 'El archivo ZIP está vacío.'))
                continue

            try:
                if hasattr(f, 'seek'):
                    f.seek(0)
                zip_content = f.read()
                zf = zipfile.ZipFile(io.BytesIO(zip_content))
            except Exception as exc:
                resultados.append(_resultado_error_lote(nombre_f, f'El archivo no es un ZIP válido o está dañado: {exc}'))
                continue

            infolist = zf.infolist()
            if len(infolist) > MAX_ARCHIVOS_LOTE_MIXTO:
                resultados.append(_resultado_error_lote(
                    nombre_f, f'El ZIP contiene más de {MAX_ARCHIVOS_LOTE_MIXTO} entradas.',
                ))
                continue

            total_descomprimido = sum(info.file_size for info in infolist)
            if total_descomprimido > MAX_ZIP_DESCOMPRIMIDO_MIXTO_BYTES:
                resultados.append(_resultado_error_lote(
                    nombre_f, 'El ZIP descomprimido supera el límite de seguridad de 50 MB.',
                ))
                continue

            entradas_validas = []
            for info in infolist:
                if info.is_dir():
                    continue
                base_name = os.path.basename(info.filename.replace('\\', '/'))
                if not base_name or base_name.startswith('.') or '__MACOSX' in info.filename:
                    continue
                ext_e = os.path.splitext(base_name.lower())[1]
                tipo_e = EXTENSION_A_TIPO_CAPTURA.get(ext_e)
                if tipo_e:
                    entradas_validas.append((info, base_name, tipo_e))

            if not entradas_validas:
                resultados.append(_resultado_error_lote(
                    nombre_f, 'El archivo ZIP no contiene comprobantes XML, PDF ni imágenes válidas.',
                ))
                continue

            for info, base_name, tipo_e in entradas_validas:
                if len(items_a_procesar) >= MAX_ARCHIVOS_LOTE_MIXTO:
                    resultados.append(_resultado_error_lote(
                        base_name, f'Se superó el máximo de {MAX_ARCHIVOS_LOTE_MIXTO} archivos por lote.', tipo_e,
                    ))
                    continue
                if tipo_e != 'XML':
                    if conteo_ocr >= MAX_OCR_POR_LOTE:
                        resultados.append(_resultado_error_lote(
                            base_name, f'Se superó el máximo de {MAX_OCR_POR_LOTE} PDFs/imágenes por lote.', tipo_e,
                        ))
                        continue
                    conteo_ocr += 1
                try:
                    entry_bytes = zf.read(info)
                    file_obj = SimpleUploadedFile(name=base_name, content=entry_bytes, content_type='application/octet-stream')
                    items_a_procesar.append((base_name, tipo_e, file_obj))
                except Exception as exc:
                    resultados.append(_resultado_error_lote(
                        base_name, f'Error al extraer del ZIP: {exc}', tipo_e,
                    ))

        elif ext in EXTENSION_A_TIPO_CAPTURA:
            tipo_c = EXTENSION_A_TIPO_CAPTURA[ext]
            if len(items_a_procesar) >= MAX_ARCHIVOS_LOTE_MIXTO:
                resultados.append(_resultado_error_lote(
                    nombre_f, f'Se superó el máximo de {MAX_ARCHIVOS_LOTE_MIXTO} archivos por lote.', tipo_c,
                ))
                continue
            if tipo_c != 'XML':
                if conteo_ocr >= MAX_OCR_POR_LOTE:
                    resultados.append(_resultado_error_lote(
                        nombre_f, f'Se superó el máximo de {MAX_OCR_POR_LOTE} PDFs/imágenes por lote.', tipo_c,
                    ))
                    continue
                conteo_ocr += 1
            items_a_procesar.append((nombre_f, tipo_c, f))
        else:
            resultados.append(_resultado_error_lote(
                nombre_f,
                f"Extensión '{ext or '(sin extensión)'}' no permitida (permitidas: .xml, .pdf, .jpg, .jpeg, .png, .tif, .tiff, .zip).",
            ))

    empresa = Empresa.objects.filter(pk=empresa_id).first()
    tiene_almacen = Almacen.objects.filter(empresa_id=empresa_id, activo=True).exists()
    total_items = len(items_a_procesar)
    cancelado = False

    for idx, (nombre_orig, tipo_captura, file_obj) in enumerate(items_a_procesar, start=1):
        if debe_cancelar and debe_cancelar():
            cancelado = True
            for rem_nombre, rem_tipo, _ in items_a_procesar[idx - 1:]:
                resultados.append(_resultado_cancelado_lote(rem_nombre, rem_tipo))
            break

        if on_progreso is not None:
            on_progreso('PROCESANDO_ARCHIVOS', f'Procesando {idx}/{total_items}: {nombre_orig}', idx - 1, total_items)
        try:
            if hasattr(file_obj, 'seek'):
                file_obj.seek(0)
            nombre_saneado = validar_archivo_captura(file_obj, tipo_captura)
            if hasattr(file_obj, 'seek'):
                file_obj.seek(0)

            captura, fue_creado = procesar_subida_captura(
                empresa_id=empresa_id,
                usuario=usuario,
                archivo=file_obj,
                tipo=tipo_captura,
                nombre_archivo=nombre_saneado,
                debe_cancelar=debe_cancelar,
            )
            estado_op = evaluar_estado_operativo_captura(
                captura, empresa=empresa, almacenes_activos=tiene_almacen,
            )

            estado_item = 'NUEVO' if fue_creado else 'DUPLICADO_REUTILIZADO'
            detalle_item = (
                'Procesado correctamente.'
                if fue_creado
                else 'Archivo idéntico detectado (SHA-256 ya existente), reutilizando captura.'
            )

            resultados.append({
                'nombre_archivo': nombre_orig,
                'tipo': tipo_captura,
                'estado': estado_item,
                'captura_id': captura.id,
                'serie_numero': estado_op['resumen'].get('serie_numero') or None,
                'pendientes_homologacion': estado_op['pendientes_homologacion'],
                'semaforo': estado_op['semaforo'],
                'detalle': detalle_item,
            })
            ultima_captura_id = captura.id
        except _CancelacionCapturaError:
            cancelado = True
            for rem_nombre, rem_tipo, _ in items_a_procesar[idx - 1:]:
                resultados.append(_resultado_cancelado_lote(rem_nombre, rem_tipo))
            break
        except ValidationError as exc:
            resultados.append(_resultado_error_lote(nombre_orig, _texto_validacion(exc), tipo_captura))
        except Exception as exc:  # noqa: BLE001
            resultados.append(_resultado_error_lote(nombre_orig, str(exc), tipo_captura))
        finally:
            if not cancelado and on_progreso is not None:
                on_progreso('PROCESANDO_ARCHIVOS', f'Procesado {idx}/{total_items}: {nombre_orig}', idx, total_items)

    omitidos = sum(1 for r in resultados if r['estado'] == 'CANCELADO')
    return {
        'total_procesados': sum(1 for r in resultados if r['estado'] != 'CANCELADO'),
        'nuevos': sum(1 for r in resultados if r['estado'] == 'NUEVO'),
        'duplicados': sum(1 for r in resultados if r['estado'] == 'DUPLICADO_REUTILIZADO'),
        'errores': sum(1 for r in resultados if r['estado'] == 'ERROR'),
        'omitidos': omitidos,
        'cancelado': cancelado,
        'ultima_captura_id': ultima_captura_id,
        'resultados': resultados,
    }


def descartar_lote_capturas(
    *,
    captura_ids: List[int],
    empresa_id: int,
    usuario,
) -> Dict[str, Any]:
    """
    Descarta en lote capturas pendientes o vinculadas a comprobantes en BORRADOR sin serie asignada.
    Omite de forma segura capturas asociadas a comprobantes CONFIRMADO / ANULADO o con pagos.
    """
    from apps.documentos.services import eliminar_borrador_documento

    ids_limpios = list(dict.fromkeys(int(cid) for cid in (captura_ids or [])))
    if not ids_limpios:
        raise ValidationError({'captura_ids': 'Seleccione al menos una captura para descartar.'})
    if len(ids_limpios) > MAX_ARCHIVOS_LOTE_MIXTO:
        raise ValidationError({'captura_ids': f'Máximo {MAX_ARCHIVOS_LOTE_MIXTO} capturas por descarte en lote.'})

    resultados: List[Dict[str, Any]] = []
    eliminados = 0
    omitidos = 0
    errores = 0
    ids_eliminados: List[int] = []

    for cid in ids_limpios:
        try:
            with transaction.atomic():
                captura = (
                    DocumentoCaptura.objects.select_for_update()
                    .filter(pk=cid, empresa_id=empresa_id)
                    .first()
                )
                if captura is None:
                    errores += 1
                    resultados.append({
                        'captura_id': cid,
                        'estado': 'ERROR',
                        'detalle': 'Captura no encontrada en la empresa activa.',
                    })
                    continue

                if captura.documento_id is not None:
                    doc = (
                        Documento.objects.select_for_update()
                        .filter(pk=captura.documento_id, empresa_id=empresa_id)
                        .first()
                    )
                    if doc is not None:
                        if doc.estado != 'BORRADOR':
                            omitidos += 1
                            resultados.append({
                                'captura_id': cid,
                                'estado': 'OMITIDO',
                                'detalle': f'Vinculada a comprobante en estado {doc.estado}; no se puede eliminar.',
                            })
                            continue
                        try:
                            eliminar_borrador_documento(
                                doc,
                                usuario_id=usuario.id,
                                accion_auditoria='ELIMINAR_BORRADOR_DESDE_CAPTURA',
                            )
                        except ValidationError as exc:
                            omitidos += 1
                            resultados.append({
                                'captura_id': cid,
                                'estado': 'OMITIDO',
                                'detalle': _texto_validacion(exc),
                            })
                            continue

                ruta_previa = captura.ruta_archivo
                captura.delete()
                transaction.on_commit(
                    lambda r=ruta_previa, emp=empresa_id: eliminar_archivo_captura_si_huerfano(r, emp)
                )
                eliminados += 1
                ids_eliminados.append(cid)
                resultados.append({
                    'captura_id': cid,
                    'estado': 'ELIMINADO',
                    'detalle': 'Captura descartada.',
                })
        except Exception as exc:  # noqa: BLE001
            logger.exception('Error inesperado descartando captura #%s', cid)
            errores += 1
            resultados.append({
                'captura_id': cid,
                'estado': 'ERROR',
                'detalle': f'Error inesperado: {exc}',
            })

    if ids_eliminados:
        registrar_auditoria(
            empresa_id=empresa_id,
            usuario_id=usuario.id,
            accion='DESCARTAR_LOTE_CAPTURAS',
            entidad='DOCUMENTO_CAPTURA',
            registro_id=ids_eliminados[0],
            valor_anterior=None,
            valor_nuevo={'cantidad': len(ids_eliminados), 'captura_ids': ids_eliminados},
        )

    return {
        'total_solicitados': len(ids_limpios),
        'eliminados': eliminados,
        'omitidos': omitidos,
        'errores': errores,
        'resultados': resultados,
    }

