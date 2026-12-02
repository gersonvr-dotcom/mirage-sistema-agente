import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { generarCotizacionXlsx } from '../src/services/cotizacionXlsx.js';
import { extraerCotizacion } from '../src/services/cotizacionFolders.js';
import { rangosCombinados, partesRango } from '../src/services/xlsxFilas.js';

const linea = (i, extra = {}) => ({
  tipo: 'linea', area: `AREA ${i}`, fabrica: 'MIRAGE', linea_catalogo: 'GLOCAL', cod_color: `GC 0${i % 9}`, acabado: 'NAT', formato: '60X60X9MM',
  cantidad: 100 + i, unidad: 'M2', m2_por_caja: 1.08, precio_unitario: 20 + i, ...extra,
});

const BASE = {
  numero: '2099-001-AN', fecha: '2099-01-15', moneda: 'USD', anticipo_pct: 50, validez_dias: 15,
  cliente: { nombre: 'CLIENTE DE PRUEBA', telefono: '2222-0000', cedula: '3-101-000000', correo: 'cliente@example.test' },
  proyecto: 'OBRA DE PRUEBA', notas: ['TIEMPO DE ENTREGA DE 8 SEMANAS'], iva: 'iva', descuento_pct: 5, transporte: 1300,
  asesor: { nombre: 'Asesora de Prueba', celular: '8888-0000', correo: 'asesora@example.test' },
  lineas: [{ tipo: 'seccion', titulo: 'PISOS' }, linea(1), linea(2), { tipo: 'seccion', titulo: 'SOBRES' }, linea(3, { m2_por_caja: null, unidad: 'ML' })],
};

async function generarYLeer(cot) {
  const { buffer, calculo } = await generarCotizacionXlsx(cot);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return { ws: wb.worksheets[0], calculo, buffer };
}

function haySuperpuestas(ws) {
  const r = rangosCombinados(ws).map(partesRango);
  for (let i = 0; i < r.length; i++) {
    for (let j = i + 1; j < r.length; j++) {
      const a = r[i], b = r[j];
      if (a.desde.fila <= b.hasta.fila && b.desde.fila <= a.hasta.fila && a.desde.col <= b.hasta.col && b.desde.col <= a.hasta.col) return `${i} con ${j}`;
    }
  }
  return null;
}

test('ida y vuelta: el parser de cotizaciones lee lo que se generó y los totales cuadran (con IVA)', async () => {
  const { ws, calculo } = await generarYLeer(BASE);
  const c = extraerCotizacion(ws, '2099-001-AN-CLIENTE-OBRA.xlsx');
  assert.equal(c.numeroCotizacion, '2099-001-AN');
  assert.equal(c.fecha, '2099-01-15');
  assert.equal(c.moneda, 'USD');
  assert.equal(c.anticipoPct, 50);
  assert.equal(c.lineas.length, 3, 'las secciones no cuentan como líneas');
  assert.deepEqual(c.advertencias, [], 'sin advertencias: el gran total y el valor total cuadran con las líneas');
  assert.equal(c.pie.granTotal, calculo.gran_total);
  assert.equal(c.pie.descuento, calculo.descuento);
  assert.equal(c.pie.transporte, 1300);
  assert.equal(c.pie.iva, calculo.impuesto);
  assert.equal(c.pie.valorTotal, calculo.total);
  assert.deepEqual(
    { cod: c.lineas[0].codColor, ac: c.lineas[0].acabado, f: c.lineas[0].formato, p: c.lineas[0].precioUnitario, i: c.lineas[0].importe, fab: c.lineas[0].fabrica },
    { cod: 'GC 01', ac: 'NAT', f: '60X60X9MM', p: 21, i: calculo.lineas[1].importe, fab: 'MIRAGE' }
  );
  assert.equal(c.lineas[2].unidad, 'ML');
});

test('exonerado: el IVA queda en 0 y el total es subtotal + transporte', async () => {
  const { ws, calculo } = await generarYLeer({ ...BASE, iva: 'exonerado' });
  const c = extraerCotizacion(ws, '2099-001-AN-X.xlsx');
  assert.equal(c.pie.iva, 0);
  assert.equal(c.pie.valorTotal, calculo.total);
  assert.equal(calculo.total, Math.round((calculo.subtotal + 1300) * 100) / 100);
  assert.deepEqual(c.advertencias, []);
});

for (const filas of [1, 2, 12, 13, 40]) {
  test(`con ${filas} línea(s) el pie se desplaza sin romper combinadas ni totales`, async () => {
    const lineas = Array.from({ length: filas }, (_, i) => linea(i + 1));
    const { ws, calculo } = await generarYLeer({ ...BASE, lineas: [{ tipo: 'seccion', titulo: 'PISOS' }, ...lineas] });
    assert.equal(haySuperpuestas(ws), null, 'sin celdas combinadas superpuestas (Excel pediría reparar el archivo)');
    const c = extraerCotizacion(ws, '2099-001-AN-X.xlsx');
    assert.equal(c.lineas.length, filas);
    assert.deepEqual(c.advertencias, []);
    assert.equal(c.pie.granTotal, calculo.gran_total);
    assert.equal(c.pie.valorTotal, calculo.total);
    // Los términos y condiciones y las cuentas bancarias siguen debajo del pie.
    const textos = [];
    ws.eachRow((row) => row.eachCell((cell) => { if (typeof cell.value === 'string') textos.push(cell.value); }));
    assert.ok(textos.some((t) => t.includes('TÉRMINOS Y CONDICIONES')));
    assert.ok(textos.some((t) => t.includes('CUENTAS BANCARIAS')));
    assert.ok(textos.some((t) => t.includes('ASESOR TECNICO')));
  });
}

test('una sola fila de línea y sin secciones: el pie sube en vez de bajar y todo sigue cuadrando', async () => {
  const { ws, calculo } = await generarYLeer({ ...BASE, lineas: [linea(1)] });
  assert.equal(haySuperpuestas(ws), null);
  const c = extraerCotizacion(ws, '2099-001-AN-X.xlsx');
  assert.equal(c.lineas.length, 1);
  assert.deepEqual(c.advertencias, []);
  assert.equal(c.pie.valorTotal, calculo.total);
  assert.equal(ws.getCell('P20').value?.toString().trim(), 'GRAN TOTAL', 'el GRAN TOTAL queda en la fila 20 (una fila de línea desde la 19)');
});

test('pie: notas, validez, anticipo y asesor se escriben en su lugar', async () => {
  const { ws } = await generarYLeer({ ...BASE, validez_dias: 30, anticipo_pct: 70, notas: ['ENTREGA INMEDIATA, STOCK', 'INSTALACION INCLUIDA'] });
  const valores = new Map();
  ws.eachRow((row) => row.eachCell((cell) => { const v = cell.value && typeof cell.value === 'object' ? (cell.value.text ?? cell.value.result) : cell.value; if (v !== null && v !== undefined) valores.set(cell.address, v); }));
  const todos = [...valores.values()].map(String);
  assert.ok(todos.includes('OFERTA VÁLIDA POR 30 DÍAS'));
  assert.ok(todos.includes('ENTREGA INMEDIATA, STOCK\nINSTALACION INCLUIDA'));
  assert.ok(todos.includes('Asesora de Prueba'));
  assert.ok(todos.includes('Cel 8888-0000'));
  assert.ok(todos.includes('asesora@example.test'));
  assert.ok([...valores.entries()].some(([dir, v]) => dir.startsWith('E') && v === 0.7), 'anticipo 70%');
  assert.ok([...valores.entries()].some(([dir, v]) => dir.startsWith('F') && Math.abs(Number(v) - 0.3) < 1e-9), 'previo a entrega 30%');
  assert.ok([...valores.values()].includes('CLIENTE DE PRUEBA'));
});

test('sin asesor indicado se conserva el de la plantilla; sin líneas se rechaza; moneda no soportada también', async () => {
  const { ws } = await generarYLeer({ ...BASE, asesor: undefined });
  const textos = [];
  ws.eachRow((row) => row.eachCell((cell) => { if (typeof cell.value === 'string') textos.push(cell.value); }));
  assert.ok(textos.some((t) => t.startsWith('Cel ')));
  await assert.rejects(generarCotizacionXlsx({ ...BASE, lineas: [{ tipo: 'seccion', titulo: 'X' }] }), /al menos una línea/);
  await assert.rejects(generarCotizacionXlsx({ ...BASE, moneda: 'CRC' }), /Moneda no soportada/);
});

test('la plantilla del repositorio no trae datos de ningún cliente', async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(new URL('../db/plantillas/cotizacion.xlsx', import.meta.url).pathname);
  const ws = wb.worksheets[0];
  for (const dir of ['A13', 'E13', 'F13', 'K13', 'E15', 'F15', 'K15']) assert.equal(ws.getCell(dir).value, null, `${dir} debe estar vacío`);
  assert.equal(ws.getCell('P21').value?.toString().trim(), 'GRAN TOTAL');
});
