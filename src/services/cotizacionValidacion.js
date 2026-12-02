import { esNumeroValido } from './cotizacionNumero.js';

export const MAX_LINEAS = 200;
const IVA_VALIDOS = new Set(['iva', 'exonerado']);
const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const numero = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * Valida y normaliza lo que llega del formulario de cotización. Devuelve { errores: [texto], datos } (datos solo si no hay errores).
 * Es una validación de entrada: las reglas del negocio (cálculo) están en cotizacionCalculo.js.
 */
export function validarCotizacion(entrada) {
  const errores = [];
  const e = entrada ?? {};

  const numeroCot = String(e.numero ?? '').trim().toUpperCase();
  if (!esNumeroValido(numeroCot)) errores.push('El número de cotización debe tener el formato AAAA-NNN-XX (por ejemplo 2026-235-AA).');
  if (!esFecha(e.fecha)) errores.push('La fecha debe tener el formato AAAA-MM-DD.');
  if (!Number.isInteger(Number(e.cliente_id)) || Number(e.cliente_id) <= 0) errores.push('Falta elegir el cliente.');
  if (!Number.isInteger(Number(e.proyecto_id)) || Number(e.proyecto_id) <= 0) errores.push('Falta elegir el proyecto.');
  if ((e.moneda ?? 'USD') !== 'USD') errores.push('Por ahora solo se pueden crear cotizaciones en USD.');

  const rango = (valor, nombre, min, max) => {
    const n = numero(valor);
    if (n === null) return 0;
    if (!Number.isFinite(n) || n < min || n > max) errores.push(`${nombre} debe estar entre ${min} y ${max}.`);
    return n;
  };
  const anticipo = rango(e.anticipo_pct ?? 50, 'El anticipo', 0, 100);
  const descuento = rango(e.descuento_pct, 'El descuento', 0, 100);
  const transporte = rango(e.transporte, 'El transporte', 0, 10_000_000);
  const validez = rango(e.validez_dias ?? 15, 'La validez (días)', 1, 365);
  const iva = e.iva ?? 'iva';
  if (!IVA_VALIDOS.has(iva)) errores.push('El IVA debe ser "iva" (13%) o "exonerado".');

  const lineasEntrada = Array.isArray(e.lineas) ? e.lineas : [];
  if (lineasEntrada.length > MAX_LINEAS) errores.push(`Máximo ${MAX_LINEAS} filas por cotización.`);
  const lineas = [];
  lineasEntrada.slice(0, MAX_LINEAS).forEach((l, i) => {
    const pos = `Fila ${i + 1}`;
    if (l?.tipo === 'seccion') {
      const titulo = String(l.titulo ?? '').trim().slice(0, 80);
      if (!titulo) errores.push(`${pos}: la sección necesita un título.`);
      else lineas.push({ tipo: 'seccion', titulo });
      return;
    }
    const cantidad = numero(l?.cantidad);
    if (cantidad === null || !Number.isFinite(cantidad) || cantidad <= 0) errores.push(`${pos}: la cantidad debe ser mayor que 0.`);
    const precio = numero(l?.precio_unitario);
    if (precio !== null && (!Number.isFinite(precio) || precio < 0)) errores.push(`${pos}: el precio no puede ser negativo.`);
    const caja = numero(l?.m2_por_caja);
    if (caja !== null && (!Number.isFinite(caja) || caja <= 0)) errores.push(`${pos}: los m² por caja deben ser mayores que 0.`);
    const desperdicio = numero(l?.desperdicio_pct);
    if (desperdicio !== null && (!Number.isFinite(desperdicio) || desperdicio < 0 || desperdicio > 100)) errores.push(`${pos}: el desperdicio debe estar entre 0 y 100.`);
    const texto = (v, max) => {
      const t = String(v ?? '').trim();
      return t ? t.slice(0, max) : null;
    };
    if (!texto(l?.linea_catalogo, 150) && !texto(l?.descripcion, 255)) errores.push(`${pos}: indica la línea o una descripción.`);
    lineas.push({
      tipo: 'linea',
      area: texto(l?.area, 150), fabrica: texto(l?.fabrica, 80), linea_catalogo: texto(l?.linea_catalogo, 150), cod_color: texto(l?.cod_color, 80),
      acabado: texto(l?.acabado, 60), formato: texto(l?.formato, 100), descripcion: texto(l?.descripcion, 255),
      cantidad, unidad: texto(l?.unidad, 30)?.toUpperCase() ?? 'M2', desperdicio_pct: desperdicio ?? 5, m2_por_caja: caja, precio_unitario: precio,
    });
  });
  if (!lineas.some((l) => l.tipo === 'linea')) errores.push('Agrega al menos una línea de producto.');

  if (errores.length) return { errores, datos: null };

  const notas = (Array.isArray(e.notas) ? e.notas : []).map((n) => String(n ?? '').trim().slice(0, 300)).filter(Boolean).slice(0, 6);
  const t = (v, max) => {
    const s = String(v ?? '').trim();
    return s ? s.slice(0, max) : null;
  };
  return {
    errores: [],
    datos: {
      numero: numeroCot,
      fecha: e.fecha,
      cliente_id: Number(e.cliente_id),
      proyecto_id: Number(e.proyecto_id),
      moneda: 'USD',
      anticipo_pct: anticipo,
      descuento_pct: descuento,
      transporte,
      validez_dias: validez,
      iva,
      notas,
      contacto: { telefono: t(e.contacto?.telefono, 40), cedula: t(e.contacto?.cedula, 40), correo: t(e.contacto?.correo, 120) },
      asesor: { nombre: t(e.asesor?.nombre, 80), celular: t(e.asesor?.celular, 30), correo: t(e.asesor?.correo, 120) },
      lineas,
    },
  };
}
