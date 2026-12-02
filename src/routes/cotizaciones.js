import { Router } from 'express';
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import {
  ErrorCotizacion, vendedoresConocidos, sugerirNumero, existeNumero, buscarCatalogo, sugerirPrecios, buscarCotizacionesParaDuplicar,
  obtenerCotizacion, guardarBorrador,
} from '../db/cotizaciones.js';
import { validarCotizacion } from '../services/cotizacionValidacion.js';
import { calcularCotizacion, DESPERDICIO_POR_DEFECTO } from '../services/cotizacionCalculo.js';
import { generarCotizacionXlsx, RUTA_PLANTILLA } from '../services/cotizacionXlsx.js';
import { esNumeroValido } from '../services/cotizacionNumero.js';

/** Crear cotizaciones: solo administradores (se montan con requireRole('administrador') en server.js). */
export const cotizacionesRouter = Router();

const asesores = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../db/plantillas/asesores.json', import.meta.url), 'utf8'));
  } catch {
    return {};
  }
})();

// Las notas que se ofrecen salen de la propia plantilla (la lista desplegable que ya usan los vendedores).
let notasSugeridas = null;
async function leerNotasSugeridas() {
  if (notasSugeridas) return notasSugeridas;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(decodeURIComponent(RUTA_PLANTILLA.pathname));
  const ws = wb.worksheets[0];
  const lista = [];
  ws.eachRow((fila, n) => {
    if (n < 53) return; // las notas viven debajo de la zona de impresión
    const v = fila.getCell(2).value;
    const texto = v && typeof v === 'object' ? (v.richText ? v.richText.map((t) => t.text).join('') : v.text) : v;
    if (typeof texto === 'string' && texto.trim()) lista.push(texto.replace(/\s+/g, ' ').trim());
  });
  notasSugeridas = lista;
  return lista;
}

function enviarError(res, err) {
  if (err instanceof ErrorCotizacion) {
    const estado = { NO_ENCONTRADA: 404, NO_EDITABLE: 409, DUPLICADA: 409, DATOS: 400 }[err.codigo] ?? 400;
    return res.status(estado).json({ error: err.message, codigo: err.codigo });
  }
  console.error(err);
  return res.status(500).json({ error: 'No se pudo completar la operación con la cotización.', detail: err.message });
}

const aEntero = (v) => (Number.isInteger(Number(v)) ? Number(v) : null);

cotizacionesRouter.get('/opciones', async (req, res) => {
  try {
    res.json({
      vendedores: await vendedoresConocidos(),
      asesores,
      notas_sugeridas: await leerNotasSugeridas(),
      valores_por_defecto: { anticipo_pct: 50, validez_dias: 15, descuento_pct: 0, desperdicio_pct: DESPERDICIO_POR_DEFECTO, iva: 'iva', moneda: 'USD' },
    });
  } catch (err) {
    enviarError(res, err);
  }
});

cotizacionesRouter.get('/siguiente-numero', async (req, res) => {
  try {
    const anio = aEntero(req.query.anio) ?? new Date().getFullYear();
    res.json(await sugerirNumero({ anio, vendedor: req.query.vendedor }));
  } catch (err) {
    if (/siglas/.test(err.message)) return res.status(400).json({ error: err.message });
    enviarError(res, err);
  }
});

cotizacionesRouter.get('/numero-existe', async (req, res) => {
  try {
    const numero = String(req.query.numero ?? '').trim().toUpperCase();
    res.json({ valido: esNumeroValido(numero), existe: esNumeroValido(numero) ? await existeNumero(numero, aEntero(req.query.excepto)) : false });
  } catch (err) {
    enviarError(res, err);
  }
});

cotizacionesRouter.get('/catalogo', async (req, res) => {
  try {
    res.json({ lineas: await buscarCatalogo(req.query.q) });
  } catch (err) {
    enviarError(res, err);
  }
});

cotizacionesRouter.get('/buscar', async (req, res) => {
  try {
    res.json({ cotizaciones: await buscarCotizacionesParaDuplicar(req.query.q) });
  } catch (err) {
    enviarError(res, err);
  }
});

cotizacionesRouter.post('/sugerir-precios', async (req, res) => {
  try {
    const lineas = Array.isArray(req.body?.lineas) ? req.body.lineas.slice(0, 200) : [];
    res.json({ precios: await sugerirPrecios({ clienteId: aEntero(req.body?.cliente_id), lineas }) });
  } catch (err) {
    enviarError(res, err);
  }
});

// Cálculo en vivo para el formulario: una sola fuente de las fórmulas (las del Excel), sin guardar nada.
cotizacionesRouter.post('/calcular', (req, res) => {
  const b = req.body ?? {};
  const lineas = (Array.isArray(b.lineas) ? b.lineas : []).slice(0, 200).map((l) => (l?.tipo === 'seccion' ? { tipo: 'seccion', titulo: l.titulo } : { ...l, tipo: 'linea' }));
  res.json(calcularCotizacion({ lineas, descuento_pct: b.descuento_pct, transporte: b.transporte, iva: b.iva }));
});

cotizacionesRouter.post('/', async (req, res) => {
  const { errores, datos } = validarCotizacion(req.body);
  if (errores.length) return res.status(400).json({ error: errores[0], errores });
  try {
    const r = await guardarBorrador(datos, { usuarioId: req.user?.sub ?? null });
    res.status(201).json({ id: r.id, calculo: r.calculo });
  } catch (err) {
    enviarError(res, err);
  }
});

cotizacionesRouter.get('/:id', async (req, res) => {
  const id = aEntero(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  try {
    res.json(await obtenerCotizacion(id));
  } catch (err) {
    enviarError(res, err);
  }
});

cotizacionesRouter.put('/:id', async (req, res) => {
  const id = aEntero(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const { errores, datos } = validarCotizacion(req.body);
  if (errores.length) return res.status(400).json({ error: errores[0], errores });
  try {
    const r = await guardarBorrador(datos, { id, usuarioId: req.user?.sub ?? null });
    res.json({ id: r.id, calculo: r.calculo });
  } catch (err) {
    enviarError(res, err);
  }
});

// Excel de la cotización guardada (borrador o ya existente) con el formato de la plantilla.
cotizacionesRouter.get('/:id/excel', async (req, res) => {
  const id = aEntero(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  try {
    const c = await obtenerCotizacion(id);
    const { buffer } = await generarCotizacionXlsx({
      ...c,
      cliente: { nombre: c.cliente_nombre, telefono: c.contacto?.telefono, cedula: c.contacto?.cedula, correo: c.contacto?.correo },
      proyecto: c.proyecto_nombre,
    });
    const nombre = `${c.numero}-${c.cliente_nombre}-${c.proyecto_nombre}`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').slice(0, 120);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nombre}.xlsx"`);
    res.send(buffer);
  } catch (err) {
    enviarError(res, err);
  }
});
