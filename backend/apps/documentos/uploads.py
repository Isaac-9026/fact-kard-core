"""
Bloque 6 — controles mínimos de archivos subidos a captura + almacenamiento temporal por empresa
mientras la captura permanezca pendiente o en borrador.

- Tamaño máximo: settings.CAPTURA_MAX_BYTES (10 MB por defecto).
- Extensión y tipo MIME permitidos según el tipo de captura, y firma real del contenido
  (los primeros bytes), porque el MIME lo declara el cliente.
- XML sin DOCTYPE/ENTITY (evita entidades externas y expansión de entidades).
- Nombre seguro: sin rutas, solo caracteres válidos y longitud acotada.
- Archivos temporales (PDF/IMAGEN/ESCANER): MEDIA_ROOT/capturas_tmp/empresa_<id>/<hash><ext>.
"""
import errno
import hashlib
import io
import logging
import os
import re
import time
from pathlib import Path

from django.conf import settings
from django.db.models import Q
from django.http import Http404
from django.utils.text import get_valid_filename
from rest_framework.exceptions import ValidationError

logger = logging.getLogger(__name__)

CAPTURAS_TMP_SUBDIR = 'capturas_tmp'
TIPOS_CON_ARCHIVO_TMP = frozenset({'PDF', 'IMAGEN', 'ESCANER'})
REGEX_SHA256 = re.compile(r'^[0-9a-f]{64}$')

MIME_RESPUESTA_CAPTURA = {
    '.pdf': 'application/pdf',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
}

PERMITIDOS = {
    'XML': {'.xml'},
    'PDF': {'.pdf'},
    'IMAGEN': {'.jpg', '.jpeg', '.png'},
    'ESCANER': {'.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff'},
}
MIME_POR_EXTENSION = {
    '.xml': {'text/xml', 'application/xml'},
    '.pdf': {'application/pdf'},
    '.jpg': {'image/jpeg'}, '.jpeg': {'image/jpeg'},
    '.png': {'image/png'},
    '.tif': {'image/tiff'}, '.tiff': {'image/tiff'},
}
MIME_GENERICO = 'application/octet-stream'  # algunos navegadores/escáneres no informan el tipo


def _firma_valida(extension, inicio):
    if extension == '.xml':
        cuerpo = inicio.lstrip(b'\xef\xbb\xbf').lstrip()
        return cuerpo.startswith(b'<')
    if extension == '.pdf':
        return inicio.startswith(b'%PDF')
    if extension in ('.jpg', '.jpeg'):
        return inicio.startswith(b'\xff\xd8\xff')
    if extension == '.png':
        return inicio.startswith(b'\x89PNG\r\n\x1a\n')
    if extension in ('.tif', '.tiff'):
        return inicio[:4] in (b'II*\x00', b'MM\x00*')
    return False


def nombre_seguro(nombre):
    base = os.path.basename(str(nombre or '').replace('\\', '/'))
    raiz, extension = os.path.splitext(base)
    raiz = get_valid_filename(raiz)[:80] if raiz.strip() else 'archivo'
    return f'{raiz}{extension.lower()[:10]}'


def validar_archivo_captura(archivo, tipo):
    """Devuelve el nombre seguro del archivo o lanza ValidationError (400)."""
    maximo = int(getattr(settings, 'CAPTURA_MAX_BYTES', 10 * 1024 * 1024))
    if archivo.size == 0:
        raise ValidationError({'archivo': 'El archivo está vacío.'})
    if archivo.size > maximo:
        raise ValidationError({'archivo': f'El archivo supera el tamaño máximo permitido ({maximo // (1024 * 1024)} MB).'})

    nombre = nombre_seguro(archivo.name)
    extension = os.path.splitext(nombre)[1]
    permitidas = PERMITIDOS[tipo]
    if extension not in permitidas:
        raise ValidationError({'archivo': (
            f"Extensión '{extension or '(sin extensión)'}' no permitida para {tipo}. "
            f"Permitidas: {', '.join(sorted(permitidas))}."
        )})
    mime = (getattr(archivo, 'content_type', '') or '').split(';')[0].strip().lower()
    if mime and mime != MIME_GENERICO and mime not in MIME_POR_EXTENSION[extension]:
        raise ValidationError({'archivo': f"El tipo MIME '{mime}' no corresponde a un archivo {extension}."})

    inicio = archivo.read(2048)
    archivo.seek(0)
    if not _firma_valida(extension, inicio):
        raise ValidationError({'archivo': f'El contenido no corresponde a un archivo {extension} válido.'})
    if extension == '.xml':
        contenido = archivo.read()
        archivo.seek(0)
        if b'<!DOCTYPE' in contenido.upper() or b'<!ENTITY' in contenido.upper():
            raise ValidationError({'archivo': 'El XML no puede contener declaraciones DOCTYPE/ENTITY.'})
    return nombre


def convertir_tiff_para_web(content: bytes) -> bytes:
    """
    Convierte un TIFF escaneado a WebP lossless para renderizado nativo en navegador.
    Normaliza el modo de color a RGB o RGBA si llega en CMYK, 1-bit, L, P o 16-bit.
    """
    from PIL import Image

    try:
        with Image.open(io.BytesIO(content)) as img:
            img.load()
            if img.mode in ('I', 'I;16', 'I;16B', 'I;16L'):
                img = img.point(lambda x: x >> 8).convert('L').convert('RGB')
            elif 'A' in img.mode or img.mode == 'LA' or (img.mode == 'P' and 'transparency' in img.info):
                if img.mode != 'RGBA':
                    img = img.convert('RGBA')
            elif img.mode != 'RGB':
                img = img.convert('RGB')

            salida = io.BytesIO()
            img.save(salida, format='WEBP', lossless=True)
            return salida.getvalue()
    except Exception as exc:
        raise ValidationError({'archivo': 'No se pudo procesar la imagen TIFF para vista previa.'}) from exc


def prefijo_captura_tmp_empresa(empresa_id: int) -> str:
    return f'{CAPTURAS_TMP_SUBDIR}/empresa_{int(empresa_id)}/'


def _ruta_absoluta_segura_captura(ruta_relativa: str, empresa_id: int) -> Path:
    prefijo = prefijo_captura_tmp_empresa(empresa_id)
    if not ruta_relativa or not ruta_relativa.startswith(prefijo):
        raise Http404('El archivo de captura no pertenece a la empresa activa o la ruta es inválida.')

    media_root = Path(settings.MEDIA_ROOT).resolve()
    ruta_absoluta = (media_root / ruta_relativa).resolve()
    try:
        ruta_absoluta.relative_to(media_root)
    except ValueError as exc:
        raise Http404('Ruta de archivo de captura inválida.') from exc
    return ruta_absoluta


def guardar_archivo_captura_tmp(
    content: bytes,
    nombre_seguro_str: str,
    hash_sha256: str,
    empresa_id: int,
) -> tuple[str, bool]:
    """
    Guarda el archivo temporalmente en MEDIA_ROOT/capturas_tmp/empresa_<id>/<hash><ext>.
    Si es TIFF (.tif/.tiff), lo convierte a WebP compatible con navegadores.
    Retorna (ruta_relativa, fue_creado_en_disco).
    """
    digest = (hash_sha256 or hashlib.sha256(content).hexdigest()).lower()
    if not REGEX_SHA256.match(digest):
        raise ValidationError({'archivo': 'Hash SHA-256 inválido para almacenamiento temporal.'})

    ext = os.path.splitext(nombre_seguro_str or '')[1].lower()
    if ext in ('.tif', '.tiff'):
        bytes_a_guardar = convertir_tiff_para_web(content)
        ext_final = '.webp'
    else:
        if ext not in MIME_RESPUESTA_CAPTURA:
            raise ValidationError({'archivo': f"Extensión '{ext}' no soportada para almacenamiento temporal."})
        bytes_a_guardar = content
        ext_final = ext

    ruta_relativa = f'{prefijo_captura_tmp_empresa(empresa_id)}{digest}{ext_final}'
    media_root = Path(settings.MEDIA_ROOT).resolve()
    ruta_absoluta = (media_root / ruta_relativa).resolve()
    try:
        ruta_absoluta.relative_to(media_root)
    except ValueError as exc:
        raise ValidationError({'archivo': 'Ruta de archivo no permitida.'}) from exc

    if ruta_absoluta.is_file():
        return ruta_relativa, False

    ruta_absoluta.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = ruta_absoluta.with_name(f'.{ruta_absoluta.name}.{os.getpid()}.tmp')
    try:
        with open(tmp_path, 'wb') as f:
            f.write(bytes_a_guardar)
        os.replace(tmp_path, ruta_absoluta)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

    return ruta_relativa, True


def resolver_ruta_captura_tmp(ruta_relativa: str, empresa_id: int) -> Path:
    """Valida pertenencia multiempresa, anti path-traversal y existencia en disco."""
    ruta_absoluta = _ruta_absoluta_segura_captura(ruta_relativa, empresa_id)
    if not ruta_absoluta.is_file():
        raise Http404('El archivo original de la captura ya no está disponible en el servidor.')
    return ruta_absoluta


def _captura_activa_referencia_ruta(ruta_relativa: str, empresa_id: int | None = None) -> bool:
    from apps.documentos.models import DocumentoCaptura

    qs = DocumentoCaptura.objects.filter(ruta_archivo=ruta_relativa)
    if empresa_id is not None:
        qs = qs.filter(empresa_id=empresa_id)
    return qs.filter(Q(documento__isnull=True) | Q(documento__estado='BORRADOR')).exists()


def eliminar_archivo_captura_si_huerfano(ruta_relativa: str | None, empresa_id: int) -> bool:
    """
    Elimina físicamente el archivo en capturas_tmp/ si ninguna captura activa
    (pendiente o ligada a un documento en BORRADOR) de esa empresa lo sigue referenciando.
    """
    if not ruta_relativa or not ruta_relativa.startswith(prefijo_captura_tmp_empresa(empresa_id)):
        return False

    try:
        ruta_absoluta = _ruta_absoluta_segura_captura(ruta_relativa, empresa_id)
    except Http404:
        return False

    if _captura_activa_referencia_ruta(ruta_relativa, empresa_id=empresa_id):
        return False

    try:
        if ruta_absoluta.is_file():
            ruta_absoluta.unlink(missing_ok=True)
            return True
    except OSError as exc:
        logger.warning('No se pudo eliminar archivo temporal de captura %s: %s', ruta_relativa, exc)
    return False


def limpiar_capturas_tmp_antiguas(dias: int = 30) -> int:
    """
    Elimina archivos en MEDIA_ROOT/capturas_tmp/ con más de `dias` días de antigüedad
    que ya no correspondan a una captura pendiente o borrador activo.
    Tolera montaje de solo lectura (:ro) sin interrumpir el servicio.
    """
    media_root = Path(settings.MEDIA_ROOT).resolve()
    raiz_tmp = (media_root / CAPTURAS_TMP_SUBDIR).resolve()
    try:
        raiz_tmp.relative_to(media_root)
    except ValueError:
        return 0
    if not raiz_tmp.is_dir():
        return 0

    limite = time.time() - (max(1, int(dias)) * 86400)
    eliminados = 0

    for actual, _, nombres in os.walk(raiz_tmp, followlinks=False):
        actual_path = Path(actual)
        for nombre in nombres:
            ruta = actual_path / nombre
            if ruta.is_symlink() or not ruta.is_file():
                continue
            try:
                if ruta.stat().st_mtime >= limite:
                    continue
                relativa = ruta.relative_to(media_root).as_posix()
                if _captura_activa_referencia_ruta(relativa):
                    continue
                ruta.unlink(missing_ok=True)
                eliminados += 1
            except OSError as exc:
                if exc.errno in (errno.EROFS, errno.EACCES, errno.EPERM):
                    logger.info('Omitiendo limpieza de capturas_tmp en sistema de solo lectura: %s', exc)
                    return eliminados
                logger.warning('Error al limpiar captura temporal %s: %s', ruta, exc)

    return eliminados


def limpiar_capturas_tmp_periodico(dias: int = 30) -> None:
    """Ejecuta limpieza de capturas temporales como máximo una vez cada 24h en entorno productivo."""
    if getattr(settings, 'EJECUTANDO_TESTS', False):
        return
    try:
        from django.core.cache import cache
        if not cache.add('fk_capturas_tmp_limpieza_24h', 1, timeout=86400):
            return
    except Exception:
        pass
    try:
        limpiar_capturas_tmp_antiguas(dias=dias)
    except Exception as exc:
        logger.warning('No se pudo ejecutar limpieza periódica de capturas_tmp: %s', exc)
