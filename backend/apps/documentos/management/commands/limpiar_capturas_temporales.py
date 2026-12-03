"""Limpieza de archivos temporales huérfanos en MEDIA_ROOT/capturas_tmp/."""
from django.core.management.base import BaseCommand

from apps.documentos.uploads import limpiar_capturas_tmp_antiguas


class Command(BaseCommand):
    help = 'Elimina archivos temporales en capturas_tmp/ con más de N días sin captura pendiente o borrador activo.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--dias',
            type=int,
            default=30,
            help='Antigüedad mínima en días para considerar un archivo huérfano como expirado (por defecto: 30).',
        )

    def handle(self, *args, **options):
        dias = max(1, int(options['dias'] or 30))
        eliminados = limpiar_capturas_tmp_antiguas(dias=dias)
        self.stdout.write(f'[capturas_tmp] Archivos huérfanos eliminados (> {dias} días): {eliminados}.')
