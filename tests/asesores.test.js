import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// db/plantillas/asesores.json: siglas del vendedor -> asesor técnico que sale al pie de la cotización.
const asesores = JSON.parse(readFileSync(new URL('../db/plantillas/asesores.json', import.meta.url), 'utf8'));

test('asesores: siglas válidas y datos completos para el pie de la cotización', () => {
  assert.ok(Object.keys(asesores).length >= 1);
  for (const [siglas, a] of Object.entries(asesores)) {
    assert.match(siglas, /^[A-Z]{1,5}$/, `siglas inválidas: ${siglas}`);
    assert.ok(a.nombre?.trim(), `${siglas}: falta el nombre`);
    assert.match(a.celular, /^\d{8}$/, `${siglas}: el celular son 8 dígitos sin guiones (el Excel agrega "Cel")`);
    assert.match(a.correo, /^[^\s@]+@[^\s@]+\.[^\s@]+$/, `${siglas}: correo inválido`);
  }
});

test('asesores: la plantilla de Excel trae a AN, así que AN debe coincidir con ese asesor', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(new URL('../db/plantillas/cotizacion.xlsx', import.meta.url).pathname);
  const ws = wb.worksheets[0];
  const textos = [];
  ws.eachRow((fila) => fila.eachCell((c) => { const v = c.value && typeof c.value === 'object' ? c.value.text : c.value; if (typeof v === 'string') textos.push(v.trim()); }));
  assert.ok(textos.includes(asesores.AN.nombre));
  assert.ok(textos.includes(`Cel ${asesores.AN.celular}`));
  assert.ok(textos.includes(asesores.AN.correo));
});
