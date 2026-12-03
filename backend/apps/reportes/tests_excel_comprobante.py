from django.test import SimpleTestCase

from apps.reportes.excel_exporter import partir_documento_referencia


class PartirDocumentoReferenciaTests(SimpleTestCase):
    def test_comprobante_sunat(self):
        self.assertEqual(partir_documento_referencia('03 BS01-00042521'), ('03', 'BS01', '00042521', False))
        self.assertEqual(partir_documento_referencia('01 F035-00001081'), ('01', 'F035', '00001081', False))

    def test_extorno_conserva_el_comprobante_original(self):
        self.assertEqual(partir_documento_referencia('EXTORNO 03 BS01-00042521'), ('03', 'BS01', '00042521', True))

    def test_referencias_internas_van_con_tipo_00(self):
        self.assertEqual(partir_documento_referencia('SI-000001'), ('00', 'SI', '000001', False))
        self.assertEqual(partir_documento_referencia('NI-000012'), ('00', 'NI', '000012', False))
        self.assertEqual(partir_documento_referencia('TR-000003'), ('00', 'TR', '000003', False))

    def test_sin_tipo_ni_guion(self):
        self.assertEqual(partir_documento_referencia('F001-123'), ('', 'F001', '123', False))
        self.assertEqual(partir_documento_referencia(''), ('', '', '', False))
