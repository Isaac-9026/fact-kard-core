import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  construirComandos,
  filtrarComandos,
  normalizarBusqueda,
} from './paletaComandos.ts';

const EMPRESAS = [
  { id: 1, ruc: '20100070970', razon_social: 'EMPRESA INDUSTRIAL ANDINA S.A.C.' },
  { id: 2, ruc: '20555111222', razon_social: 'DISTRIBUIDORA LOGÍSTICA SUR E.I.R.L.' },
];

test('normalizarBusqueda elimina tildes y espacios extra', () => {
  assert.equal(normalizarBusqueda('  Períodos e IGV  '), 'periodos e igv');
  assert.equal(normalizarBusqueda('Crédito Fiscal'), 'credito fiscal');
});

test('construirComandos respeta permisos soloConsulta y soloAdminGlobal', () => {
  const consultaComandos = construirComandos({
    esAdminGlobal: false,
    esAdminEmpresa: false,
    soloConsulta: true,
    empresas: EMPRESAS,
    empresaActivaId: 1,
  });
  assert.equal(consultaComandos.some((c) => c.categoria === 'ACCION'), false);
  assert.equal(consultaComandos.some((c) => c.ruta === '/usuarios'), false);
  assert.equal(consultaComandos.some((c) => c.ruta === '/comprobantes/importar'), false);

  const adminComandos = construirComandos({
    esAdminGlobal: true,
    esAdminEmpresa: true,
    soloConsulta: false,
    empresas: EMPRESAS,
    empresaActivaId: 1,
  });
  assert.ok(adminComandos.some((c) => c.id === 'accion:nuevo-comprobante'));
  assert.ok(adminComandos.some((c) => c.id === 'accion:importar-excel'));
  assert.ok(adminComandos.some((c) => c.ruta === '/usuarios'));
});

test('filtrarComandos encuentra módulos sin tildes y empresas por RUC', () => {
  const comandos = construirComandos({
    esAdminGlobal: false,
    esAdminEmpresa: true,
    soloConsulta: false,
    empresas: EMPRESAS,
    empresaActivaId: 1,
  });

  const porModulo = filtrarComandos(comandos, 'credito debito');
  assert.ok(porModulo.some((c) => c.ruta === '/notas'));

  const porRuc = filtrarComandos(comandos, '20555111222');
  assert.equal(porRuc.length, 1);
  assert.equal(porRuc[0].empresaId, 2);

  // Sin consulta oculta la empresa actualmente activa para priorizar el cambio rápido
  const sinQuery = filtrarComandos(comandos, '');
  assert.equal(sinQuery.some((c) => c.empresaId === 1), false);
  assert.ok(sinQuery.some((c) => c.empresaId === 2));
});
