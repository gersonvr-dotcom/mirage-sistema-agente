// Genera el Excel de una cotización con el mismo formato de las que están en la carpeta de SharePoint: parte de la plantilla
// db/plantillas/cotizacion.xlsx (logo, combinadas, términos, cuentas bancarias) y escribe encabezado, líneas, pie y asesor.
// Las líneas llevan las fórmulas de la plantilla (J=H+I, M=J/L, N=REDONDEAR.MAS, O, Q) con su resultado ya calculado, y el pie
// se reescribe para la cantidad de líneas pedida. Lo que genera lo puede leer el mismo parser que lee las cotizaciones reales.
import ExcelJS from 'exceljs';
import { moverFilas } from './xlsxFilas.js';
import { calcularCotizacion } from './cotizacionCalculo.js';

export const RUTA_PLANTILLA = new URL('../../db/plantillas/cotizacion.xlsx', import.meta.url);

// Posiciones de la plantilla (ver scripts/crear_plantilla_cotizacion.mjs): la fila 19 es la sección modelo, la 20 la línea modelo
// y el pie empieza en la 21. Los demás números son filas relativas a la del GRAN TOTAL.
const FILA_INICIO = 19;
const FILAS_MODELO = 2;
const PIE = { gran: 0, etiquetas: 1, descuento: 1, subtotal: 2, valores: 3, transporte: 3, notas: 4, iva: 5, total: 7, asesor: 29 };
const COLUMNAS_LINEA = 17; // A..Q
const MONEDAS = { USD: 'DOLARES' };

const textoONulo = (v) => {
  const t = v === undefined || v === null ? '' : String(v).trim();
  return t === '' ? null : t;
};

function clonarEstilo(celda) {
  return JSON.parse(JSON.stringify(celda.style ?? {}));
}

function capturarModelo(ws, fila) {
  const r = ws.getRow(fila);
  return { altura: r.height, estilos: Array.from({ length: COLUMNAS_LINEA }, (_, i) => clonarEstilo(r.getCell(i + 1))) };
}

function aplicarModelo(ws, fila, modelo) {
  const r = ws.getRow(fila);
  r.height = modelo.altura;
  modelo.estilos.forEach((estilo, i) => {
    const c = r.getCell(i + 1);
    c.value = null;
    c.style = JSON.parse(JSON.stringify(estilo));
  });
}

const formula = (f, resultado) => ({ formula: f, result: resultado ?? null });

/**
 * @param {object} cot  { numero, fecha ('AAAA-MM-DD'), cliente: {nombre, telefono, cedula, correo}, proyecto, moneda, anticipo_pct,
 *   validez_dias, notas: [texto], asesor: {nombre, celular, correo}, iva ('iva'|'exonerado'), descuento_pct, transporte,
 *   lineas: [{tipo:'seccion', titulo} | {tipo:'linea', area, fabrica, linea_catalogo, cod_color, acabado, formato, descripcion,
 *   cantidad, unidad, desperdicio_pct, m2_por_caja, precio_unitario}] }
 * @returns {Promise<{ buffer: Buffer, calculo: object }>}
 */
export async function generarCotizacionXlsx(cot, { plantilla = RUTA_PLANTILLA } = {}) {
  if (!Array.isArray(cot.lineas) || !cot.lineas.some((l) => l.tipo === 'linea')) throw new Error('La cotización necesita al menos una línea.');
  const moneda = cot.moneda ?? 'USD';
  if (!MONEDAS[moneda]) throw new Error(`Moneda no soportada en la plantilla: ${moneda}. Por ahora solo USD.`);

  const calculo = calcularCotizacion({ lineas: cot.lineas, descuento_pct: cot.descuento_pct, transporte: cot.transporte, iva: cot.iva });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(fileURLToPathSeguro(plantilla));
  const ws = wb.worksheets[0];

  // 1) Modelos de fila (antes de mover nada) y espacio para las líneas: el pie baja o sube según la cantidad de filas.
  const modeloSeccion = capturarModelo(ws, FILA_INICIO);
  const modeloLinea = capturarModelo(ws, FILA_INICIO + 1);
  const totalFilas = calculo.lineas.length;
  const delta = totalFilas - FILAS_MODELO;
  const filaPieOriginal = FILA_INICIO + FILAS_MODELO;
  ws.unMergeCells(`A${FILA_INICIO}:Q${FILA_INICIO}`); // la sección modelo viene combinada
  moverFilas(ws, filaPieOriginal, Math.max(ws.rowCount, filaPieOriginal), delta);
  const f0 = FILA_INICIO + totalFilas; // fila del GRAN TOTAL

  // 2) Encabezado
  const fecha = cot.fecha ? new Date(`${cot.fecha}T00:00:00Z`) : null;
  ws.getCell('A13').value = textoONulo(cot.numero);
  ws.getCell('E13').value = fecha;
  ws.getCell('F13').value = textoONulo(cot.cliente?.nombre);
  ws.getCell('K13').value = textoONulo(cot.proyecto);
  ws.getCell('E15').value = textoONulo(cot.cliente?.telefono);
  ws.getCell('F15').value = textoONulo(cot.cliente?.cedula);
  ws.getCell('K15').value = textoONulo(cot.cliente?.correo);

  // 3) Líneas y secciones
  let n = 0;
  const primera = FILA_INICIO;
  const ultima = FILA_INICIO + totalFilas - 1;
  calculo.lineas.forEach((l, i) => {
    const r = FILA_INICIO + i;
    if (l.tipo === 'seccion') {
      aplicarModelo(ws, r, modeloSeccion);
      ws.mergeCells(`A${r}:Q${r}`);
      ws.getCell(`A${r}`).value = textoONulo(l.titulo);
      return;
    }
    n++;
    aplicarModelo(ws, r, modeloLinea);
    const c = (col) => ws.getCell(`${col}${r}`);
    const pct = l.desperdicio_pct ?? 5;
    c('A').value = n;
    c('B').value = textoONulo(l.area);
    c('C').value = textoONulo(l.fabrica);
    c('D').value = textoONulo(l.linea_catalogo ?? l.descripcion);
    c('E').value = textoONulo(l.cod_color);
    c('F').value = textoONulo(l.acabado);
    c('G').value = textoONulo(l.formato);
    c('H').value = l.cantidad ?? null;
    c('I').value = formula(`ROUND(H${r}*${pct}/100,2)`, l.desperdicio);
    c('J').value = formula(`H${r}+I${r}`, l.total_con_desperdicio);
    c('K').value = textoONulo(l.unidad) ?? 'M2';
    const tieneCaja = Number(l.m2_por_caja) > 0;
    if (tieneCaja) {
      c('L').value = Number(l.m2_por_caja);
      c('M').value = formula(`J${r}/L${r}`, l.total_con_desperdicio / Number(l.m2_por_caja));
      c('N').value = formula(`ROUNDUP(M${r},0)`, l.cajas);
      c('O').value = formula(`ROUND(L${r}*N${r},2)`, l.cantidad_final);
    } else {
      c('O').value = formula(`J${r}`, l.cantidad_final);
    }
    if (l.precio_unitario !== null && l.precio_unitario !== undefined) {
      c('P').value = l.precio_unitario;
      c('Q').value = formula(`ROUND(P${r}*O${r},2)`, l.importe);
    }
  });

  // 4) Pie
  const f = (desplazamiento) => f0 + desplazamiento;
  ws.getCell(`Q${f(PIE.gran)}`).value = formula(`ROUND(SUM(Q${primera}:Q${ultima}),2)`, calculo.gran_total);
  ws.getCell(`Q${f(PIE.descuento)}`).value = formula(`ROUND(Q${f(PIE.gran)}*${calculo.descuento_pct}/100,2)`, calculo.descuento);
  ws.getCell(`Q${f(PIE.subtotal)}`).value = formula(`Q${f(PIE.gran)}-Q${f(PIE.descuento)}`, calculo.subtotal);
  ws.getCell(`Q${f(PIE.transporte)}`).value = calculo.transporte;
  if (calculo.iva === 'exonerado') {
    ws.getCell(`Q${f(PIE.iva)}`).value = 'EXONERADO';
    ws.getCell(`Q${f(PIE.total)}`).value = formula(`Q${f(PIE.subtotal)}+Q${f(PIE.transporte)}`, calculo.total);
  } else {
    ws.getCell(`Q${f(PIE.iva)}`).value = formula(`ROUND((Q${f(PIE.subtotal)}+Q${f(PIE.transporte)})*$I$17,2)`, calculo.impuesto);
    ws.getCell(`Q${f(PIE.total)}`).value = formula(`Q${f(PIE.subtotal)}+Q${f(PIE.transporte)}+Q${f(PIE.iva)}`, calculo.total);
  }
  ws.getCell(`K${f(PIE.valores)}`).value = formula(`SUM(O${primera}:O${ultima})`, calculo.total_m2);

  const anticipo = Number.isFinite(Number(cot.anticipo_pct)) ? Number(cot.anticipo_pct) : 50;
  ws.getCell(`D${f(PIE.valores)}`).value = MONEDAS[moneda];
  ws.getCell(`E${f(PIE.valores)}`).value = anticipo / 100;
  ws.getCell(`F${f(PIE.valores)}`).value = (100 - anticipo) / 100;
  const dias = Number(cot.validez_dias) > 0 ? Number(cot.validez_dias) : 15;
  ws.getCell(`A${f(PIE.etiquetas)}`).value = `OFERTA VÁLIDA POR ${dias} DÍAS`;

  const notas = (cot.notas ?? []).map(textoONulo).filter(Boolean);
  const celdaNotas = ws.getCell(`A${f(PIE.notas)}`);
  celdaNotas.value = notas.length ? notas.join('\n') : null;
  celdaNotas.alignment = { ...(celdaNotas.alignment ?? {}), wrapText: true, vertical: 'top' };

  // 5) Asesor técnico (si no se indica, queda el de la plantilla)
  if (textoONulo(cot.asesor?.nombre)) ws.getCell(`A${f(PIE.asesor)}`).value = cot.asesor.nombre.trim();
  if (textoONulo(cot.asesor?.celular)) ws.getCell(`A${f(PIE.asesor + 1)}`).value = `Cel ${String(cot.asesor.celular).trim()}`;
  const correo = textoONulo(cot.asesor?.correo);
  if (correo) ws.getCell(`A${f(PIE.asesor + 2)}`).value = { text: correo, hyperlink: `mailto:${correo}` };

  ws.pageSetup.printArea = `A1:Q${f(PIE.asesor + 2)}`;

  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), calculo };
}

function fileURLToPathSeguro(ruta) {
  return ruta instanceof URL ? decodeURIComponent(ruta.pathname) : ruta;
}
