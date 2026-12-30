import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTURA_MAX_BYTES, DESCRIPCION_TIPO_CAPTURA, PASOS_CAPTURA, acceptCaptura, acceptCapturaLoteMixto,
  contarPorSemaforo, esCapturaDescartable, esTrabajoCapturaActivo, filtrarCapturasBandeja, formatearTamanoKB,
  formatosVisibles, idsConfirmablesEnSeleccion, idsListosParaLote, nombreArchivoCaptura, pasoActualCaptura,
  resumirColaLoteMixto, tipoSugerido, validarArchivoCaptura, validarArchivoLoteMixto,
} from './capturaArchivos.ts';

test('formatos visibles y accept iguales a los del backend (uploads.PERMITIDOS)', () => {
  assert.equal(acceptCaptura('XML'), '.xml');
  assert.equal(acceptCaptura('IMAGEN'), '.jpg,.jpeg,.png');
  assert.equal(acceptCaptura('ESCANER'), '.pdf,.jpg,.jpeg,.png,.tif,.tiff');
  assert.equal(formatosVisibles('PDF'), '.pdf · máx. 10 MB');
  assert.equal(CAPTURA_MAX_BYTES, 10 * 1024 * 1024);
});

test('ESCÁNER explica que es un comprobante físico digitalizado y que el sistema no controla el escáner', () => {
  const t = DESCRIPCION_TIPO_CAPTURA.ESCANER.texto;
  assert.match(t, /papel/);
  assert.match(t, /no controla el escáner/);
  assert.match(t, /PDF, JPG, PNG o TIFF/);
});

test('tipo sugerido por extensión, sin cambiar un tipo que ya admite el archivo', () => {
  assert.equal(tipoSugerido('F001-1.XML', 'PDF'), 'XML');
  assert.equal(tipoSugerido('factura.pdf', 'XML'), 'PDF');
  assert.equal(tipoSugerido('factura.pdf', 'ESCANER'), 'ESCANER');
  assert.equal(tipoSugerido('foto.jpeg', 'XML'), 'IMAGEN');
  assert.equal(tipoSugerido('scan.tiff', 'PDF'), 'ESCANER');
  assert.equal(tipoSugerido('raro.exe', 'PDF'), 'PDF');
});

test('validación previa: extensión, vacío y tamaño (el backend vuelve a validar el contenido)', () => {
  assert.equal(validarArchivoCaptura({ name: 'f.xml', size: 10 }, 'XML'), null);
  assert.equal(validarArchivoCaptura({ name: 'scan.tif', size: 10 }, 'ESCANER'), null);
  assert.match(validarArchivoCaptura({ name: 'scan.tif', size: 10 }, 'IMAGEN') ?? '', /Formatos permitidos: \.jpg, \.jpeg, \.png/);
  assert.match(validarArchivoCaptura({ name: 'virus.exe', size: 10 }, 'PDF') ?? '', /no es válido/);
  assert.match(validarArchivoCaptura({ name: 'sinextension', size: 10 }, 'PDF') ?? '', /no es válido/);
  assert.match(validarArchivoCaptura({ name: '../../etc/passwd', size: 10 }, 'XML') ?? '', /no es válido/);
  assert.equal(validarArchivoCaptura({ name: 'v.xml', size: 0 }, 'XML'), 'El archivo está vacío.');
  assert.equal(validarArchivoCaptura({ name: 'g.pdf', size: CAPTURA_MAX_BYTES }, 'PDF'), null);
  assert.match(validarArchivoCaptura({ name: 'g.pdf', size: CAPTURA_MAX_BYTES + 1 }, 'PDF') ?? '', /tamaño máximo permitido \(10 MB\)/);
});

test('flujo: Archivo → … → Crear comprobante; con borrador queda en el último paso', () => {
  assert.deepEqual([...PASOS_CAPTURA], ['Archivo', 'Extracción', 'Vista previa', 'Validación', 'Homologación', 'Crear comprobante']);
  assert.equal(pasoActualCaptura(null), 0);
  assert.equal(pasoActualCaptura({ documento_id: null }), 3);
  assert.equal(pasoActualCaptura({ documento_id: 157 }), 5);
});

test('errores de captura/homologación en lista (DRF) se muestran completos y con etiqueta legible', async () => {
  const { mensajesDeErrorApi } = await import('./errores.ts');
  const err = (data: unknown) => ({ response: { data } });
  // Duplicado: el backend responde una lista sin clave; antes mensajeDeError(['detail','periodo']) lo perdía.
  assert.deepEqual(mensajesDeErrorApi(err(["Ya existe un comprobante registrado con RUC emisor '20555000111', serie 'F001' y número '7001'."]), 'x'),
    ["Ya existe un comprobante registrado con RUC emisor '20555000111', serie 'F001' y número '7001'."]);
  assert.deepEqual(mensajesDeErrorApi(err({ codigo_externo: ['Ya existe una equivalencia activa para este proveedor'] }), 'x'),
    ['Código externo: Ya existe una equivalencia activa para este proveedor']);
  assert.deepEqual(mensajesDeErrorApi(err({ archivo: ['El contenido no corresponde a un archivo .pdf válido.'] }), 'x'),
    ['Archivo: El contenido no corresponde a un archivo .pdf válido.']);
  assert.deepEqual(mensajesDeErrorApi(err({ ruc_cliente: 'El comprobante no corresponde a la empresa activa' }), 'x'),
    ['RUC cliente: El comprobante no corresponde a la empresa activa']);
});

test('lote mixto unificado: formatos, validación de archivos y tamaño sin float', () => {
  assert.equal(acceptCapturaLoteMixto(), '.xml,.pdf,.jpg,.jpeg,.png,.tif,.tiff,.zip');
  assert.equal(validarArchivoLoteMixto({ name: 'a.xml', size: 100 }), null);
  assert.equal(validarArchivoLoteMixto({ name: 'b.pdf', size: 100 }), null);
  assert.equal(validarArchivoLoteMixto({ name: 'c.png', size: 100 }), null);
  assert.equal(validarArchivoLoteMixto({ name: 'd.zip', size: CAPTURA_MAX_BYTES * 2 }), null);
  assert.match(validarArchivoLoteMixto({ name: 'mal.exe', size: 100 }) ?? '', /no es válido/);
  assert.match(validarArchivoLoteMixto({ name: 'vacio.pdf', size: 0 }) ?? '', /vacío/);
  assert.equal(formatearTamanoKB(512), '1 KB');
  assert.equal(formatearTamanoKB(2048), '2 KB');
  assert.equal(formatearTamanoKB(1572864), '1.5 MB');
});

test('semáforo de bandeja: conteos, filtrado y estado de trabajo activo', () => {
  const lista = [
    { id: 1, tipo: 'XML', estado_operativo: { semaforo: 'LISTO_PARA_CONFIRMAR' as const, resumen: { serie_numero: 'F001-1', contraparte_nombre: 'ACME SAC' } } },
    { id: 2, tipo: 'PDF', estado_operativo: { semaforo: 'PENDIENTE_HOMOLOGACION' as const, resumen: { serie_numero: 'F002-9', contraparte_nombre: 'BETA SAC' } } },
    { id: 3, tipo: 'IMAGEN', estado_operativo: { semaforo: 'REQUIERE_CORRECCION' as const, resumen: { serie_numero: 'B001-3', contraparte_nombre: 'GAMMA' } } },
    { id: 4, tipo: 'XML', estado_operativo: { semaforo: 'CONFIRMADO' as const, resumen: { serie_numero: 'F001-2', contraparte_nombre: 'ACME SAC' } } },
  ];
  const conteos = contarPorSemaforo(lista);
  assert.equal(conteos.TODOS, 4);
  assert.equal(conteos.LISTO_PARA_CONFIRMAR, 1);
  assert.equal(conteos.PENDIENTE_HOMOLOGACION, 1);
  assert.equal(conteos.REQUIERE_CORRECCION, 1);
  assert.equal(conteos.CONFIRMADO, 1);

  assert.deepEqual(filtrarCapturasBandeja(lista, 'LISTO_PARA_CONFIRMAR', '').map((x) => x.id), [1]);
  assert.deepEqual(filtrarCapturasBandeja(lista, 'TODOS', 'acme').map((x) => x.id), [1, 4]);
  assert.equal(esTrabajoCapturaActivo({ estado: 'EN_COLA' }), true);
  assert.equal(esTrabajoCapturaActivo({ estado: 'PROCESANDO' }), true);
  assert.equal(esTrabajoCapturaActivo({ estado: 'COMPLETADO' }), false);
  assert.equal(esTrabajoCapturaActivo({ estado: 'CANCELADO' }), false);
});

test('pre-flight cuota IA, filtrado avanzado, ordenamiento y nombre limpio de archivo', () => {
  const soloXml = resumirColaLoteMixto([
    { name: 'a.xml', size: 100 },
    { name: 'b.xml', size: 100 },
  ]);
  assert.deepEqual(soloXml, {
    total: 2,
    xml: 2,
    ocr: 0,
    zip: 0,
    debeForzarAsincrono: false,
    requiereConfirmacionIa: false,
  });

  const dosPdf = resumirColaLoteMixto([
    { name: 'a.pdf', size: 100 },
    { name: 'b.png', size: 100 },
  ]);
  assert.equal(dosPdf.debeForzarAsincrono, true);
  assert.equal(dosPdf.requiereConfirmacionIa, false);

  const conZip = resumirColaLoteMixto([{ name: 'lote.zip', size: 100 }]);
  assert.equal(conZip.debeForzarAsincrono, true);
  assert.equal(conZip.requiereConfirmacionIa, true);

  assert.equal(nombreArchivoCaptura('uploads/xml/F001-123.xml'), 'F001-123.xml');
  assert.equal(
    nombreArchivoCaptura('capturas_tmp/empresa_1/' + 'a'.repeat(64) + '.pdf'),
    'aaaaaaaa….pdf'
  );

  assert.equal(esCapturaDescartable({ documento_id: null }), true);
  assert.equal(esCapturaDescartable({ documento_id: 10, documento_estado: 'BORRADOR' }), true);
  assert.equal(esCapturaDescartable({ documento_id: 10, documento_estado: 'CONFIRMADO' }), false);

  const caps = [
    {
      id: 1,
      tipo: 'XML',
      ruta_archivo: 'uploads/xml/f1.xml',
      estado_operativo: {
        semaforo: 'CONFIRMADO' as const,
        resumen: { serie_numero: 'F001-1', total: '50.00', fecha_emision: '2026-01-01', contraparte_nombre: 'ZETA' },
      },
    },
    {
      id: 2,
      tipo: 'PDF',
      ruta_archivo: 'capturas_tmp/empresa_1/scan.pdf',
      estado_operativo: {
        semaforo: 'REQUIERE_CORRECCION' as const,
        resumen: { serie_numero: '', total: '300.00', fecha_emision: '2026-02-10', contraparte_nombre: 'ALFA' },
      },
    },
    {
      id: 3,
      tipo: 'PDF',
      ruta_archivo: 'capturas_tmp/empresa_1/doc3.pdf',
      estado_operativo: {
        semaforo: 'LISTO_PARA_CONFIRMAR' as const,
        resumen: { serie_numero: 'F002-9', total: '120.50', fecha_emision: '2026-01-20', contraparte_nombre: 'BETA' },
      },
    },
  ];

  assert.deepEqual(
    filtrarCapturasBandeja(caps, 'TODOS', '', { tipoFiltro: 'PDF', orden: 'ESTADO' }).map((x) => x.id),
    [2, 3]
  );
  assert.deepEqual(
    filtrarCapturasBandeja(caps, 'TODOS', '', { orden: 'TOTAL_DESC' }).map((x) => x.id),
    [2, 3, 1]
  );
  assert.deepEqual(
    filtrarCapturasBandeja(caps, 'TODOS', '', { soloIds: new Set([1, 3]) }).map((x) => x.id),
    [1, 3]
  );
});

test('idsListosParaLote e idsConfirmablesEnSeleccion incluyen notas junto a su comprobante de origen', () => {
  const caps = [
    {
      id: 10,
      tipo: 'XML',
      estado_operativo: {
        semaforo: 'LISTO_PARA_CONFIRMAR' as const,
        puede_confirmar: true,
        puede_confirmar_en_lote: true,
      },
    },
    {
      id: 11,
      tipo: 'XML',
      estado_operativo: {
        semaforo: 'LISTO_PARA_CONFIRMAR' as const,
        puede_confirmar: false,
        puede_confirmar_en_lote: true,
        espera_origen_en_bandeja: true,
        origen_en_bandeja_id: 10,
      },
    },
    {
      id: 12,
      tipo: 'XML',
      estado_operativo: {
        semaforo: 'LISTO_PARA_CONFIRMAR' as const,
        puede_confirmar: false,
        puede_confirmar_en_lote: true,
        espera_origen_en_bandeja: true,
        origen_en_bandeja_id: 99, // origen no está listo
      },
    },
    {
      id: 99,
      tipo: 'XML',
      estado_operativo: {
        semaforo: 'PENDIENTE_HOMOLOGACION' as const,
        puede_confirmar: false,
        puede_confirmar_en_lote: false,
      },
    },
  ];

  assert.deepEqual(idsListosParaLote(caps), [10, 11]);
  assert.deepEqual(idsConfirmablesEnSeleccion(caps, [11]), []);
  assert.deepEqual(idsConfirmablesEnSeleccion(caps, [11, 10]), [11, 10]);
  assert.deepEqual(idsConfirmablesEnSeleccion(caps, [10, 11, 12, 99]), [10, 11]);
});
