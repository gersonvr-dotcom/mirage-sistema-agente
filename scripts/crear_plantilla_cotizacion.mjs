// Crea db/plantillas/cotizacion.xlsx (el molde de las cotizaciones que genera Mirage) a partir de UNA cotización real en XLSX:
// conserva el formato (logo, combinadas, anchos, textos de la empresa, términos y condiciones, cuentas bancarias) y le quita
// los datos del cliente, las líneas y los totales. Deja una fila de sección, una fila de línea y el pie, que el generador
// (src/services/cotizacionXlsx.js) copia tantas veces como haga falta.
// Uso: node scripts/crear_plantilla_cotizacion.mjs <cotizacion-real.xlsx> [salida.xlsx]
// La cotización de entrada NO se guarda en el repositorio (tiene datos de un cliente). Hay que revisar el resultado antes de commitearlo.
import ExcelJS from 'exceljs';
import { moverFilas, partesDireccion } from '../src/services/xlsxFilas.js';

const entrada = process.argv[2];
const salida = process.argv[3] ?? 'db/plantillas/cotizacion.xlsx';
if (!entrada) {
  console.error('Uso: node scripts/crear_plantilla_cotizacion.mjs <cotizacion-real.xlsx> [salida.xlsx]');
  process.exit(2);
}

const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(entrada);
const ws = wb.worksheets[0];

// Posiciones de la plantilla de Mirage (ver docs de la tarea): encabezado en 12-15, títulos de columnas en 18 y líneas desde la 19.
const FILA_TITULOS = 18;
const buscarFila = (pred, desde = 1) => {
  for (let r = desde; r <= ws.rowCount; r++) if (pred(String(ws.getCell(`P${r}`).value ?? '').trim().toUpperCase())) return r;
  return null;
};
const filaGranTotal = buscarFila((t) => t === 'GRAN TOTAL', FILA_TITULOS + 1);
if (!filaGranTotal) throw new Error('No se encontró la fila GRAN TOTAL: ¿es una cotización con la plantilla de Mirage?');

// 1) Datos del cliente y de la cotización
for (const dir of ['A13', 'E13', 'F13', 'K13', 'E15', 'F15', 'K15']) ws.getCell(dir).value = null;

// 2) Líneas: se conserva la fila de sección (19) y una fila de línea (20); el resto se descarta moviendo el pie hacia arriba.
const PRIMERA_LINEA = FILA_TITULOS + 1; // 19: sección
const exceso = filaGranTotal - (PRIMERA_LINEA + 2); // filas entre la línea modelo (20) y el pie
for (const r of [PRIMERA_LINEA, PRIMERA_LINEA + 1]) {
  for (let c = 1; c <= 17; c++) {
    const celda = ws.getRow(r).getCell(c);
    if (!celda.isMerged || celda.address === celda.master.address) celda.value = null;
  }
}
if (exceso > 0) moverFilas(ws, filaGranTotal, ws.rowCount, -exceso);
const f0 = PRIMERA_LINEA + 2; // fila del GRAN TOTAL en la plantilla

// 3) Valores del pie que dependen del cliente o de los datos de la cotización (el generador los vuelve a escribir)
for (const [dir, valor] of Object.entries({ [`Q${f0}`]: null, [`Q${f0 + 1}`]: null, [`Q${f0 + 2}`]: null, [`Q${f0 + 3}`]: null, [`Q${f0 + 5}`]: null, [`Q${f0 + 7}`]: null, [`K${f0 + 3}`]: null, [`A${f0 + 4}`]: null })) {
  ws.getCell(dir).value = valor;
}
ws.getCell(`A${f0 + 8}`).value = null; // restos de edición ("}") que traía la cotización de origen

// 4) Ruido: columna Z con listas auxiliares y listas de validación rotas (#REF!)
for (let r = 1; r <= ws.rowCount; r++) for (const col of ['Z', 'AA', 'AB']) ws.getCell(`${col}${r}`).value = null;
for (const [dir, v] of Object.entries(ws.dataValidations.model)) {
  const rota = (v.formulae ?? []).some((f) => /#REF!/.test(String(f)) || /\$Z\$/.test(String(f)));
  if (rota || partesDireccion(dir).fila < f0) delete ws.dataValidations.model[dir];
}

// 5) Zona de impresión
const FILA_ASESOR_FIN = f0 + 31; // correo del asesor técnico: última fila impresa (las listas de notas de más abajo no se imprimen)
ws.pageSetup.printArea = `A1:Q${FILA_ASESOR_FIN}`;

await wb.xlsx.writeFile(salida);
console.log(`Plantilla escrita en ${salida}: ${ws.rowCount} filas, pie en la fila ${f0}.`);
