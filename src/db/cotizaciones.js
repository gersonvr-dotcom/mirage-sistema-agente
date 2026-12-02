import { pool } from './pool.js';
import { codigoProducto } from '../services/syncProductos.js';
import { claveLinea, elegirPrecio } from '../services/cotizacionPrecios.js';
import { siguienteNumero } from '../services/cotizacionNumero.js';
import { calcularCotizacion } from '../services/cotizacionCalculo.js';

export class ErrorCotizacion extends Error {
  constructor(codigo, message) {
    super(message);
    this.codigo = codigo; // NO_ENCONTRADA | NO_EDITABLE | DUPLICADA | DATOS
  }
}

// Expresión SQL con la misma clave que claveLinea() de cotizacionPrecios.js (línea|código|acabado|formato, mayúsculas, sin espacios).
const CLAVE_SQL = "REPLACE(UPPER(CONCAT_WS('|', COALESCE(ci.linea_catalogo,''), COALESCE(ci.cod_color,''), COALESCE(ci.acabado,''), COALESCE(ci.formato,''))),' ','')";

export async function vendedoresConocidos() {
  const [rows] = await pool.query(
    `SELECT SUBSTRING_INDEX(numero_cotizacion, '-', -1) AS siglas, COUNT(*) AS cotizaciones
       FROM cotizaciones WHERE numero_cotizacion REGEXP '^[0-9]{4}-[0-9]+-[A-Z]+$'
      GROUP BY siglas ORDER BY cotizaciones DESC`
  );
  return rows.map((r) => ({ siglas: r.siglas, cotizaciones: Number(r.cotizaciones) }));
}

export async function sugerirNumero({ anio, vendedor }) {
  const v = String(vendedor ?? '').trim().toUpperCase();
  const [rows] = await pool.query('SELECT numero_cotizacion FROM cotizaciones WHERE numero_cotizacion LIKE ?', [`${Number(anio)}-%-${v.replace(/[%_]/g, '')}`]);
  return siguienteNumero(rows.map((r) => r.numero_cotizacion), { anio, vendedor: v });
}

export async function existeNumero(numero, exceptoId = null) {
  const [rows] = await pool.query('SELECT id FROM cotizaciones WHERE numero_cotizacion = ?', [numero]);
  return rows.some((r) => r.id !== Number(exceptoId));
}

/** m² por caja de una línea: el que traiga una cotización creada en Mirage o, si no, el de la última OP con ese producto y formato. */
async function m2PorCajaDe(productoId, formato) {
  if (!productoId) return null;
  const [rows] = await pool.query(
    `SELECT m2_x_caja FROM op_items WHERE producto_id = ? AND m2_x_caja > 0 AND (formato <=> ? OR ? IS NULL) ORDER BY (formato <=> ?) DESC, id DESC LIMIT 1`,
    [productoId, formato ?? null, formato ?? null, formato ?? null]
  );
  return rows[0] ? Number(rows[0].m2_x_caja) : null;
}

/** Líneas que ya se han cotizado (sin borradores), para elegirlas al armar una cotización nueva. */
export async function buscarCatalogo(texto, limite = 30) {
  const tokens = String(texto ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const params = [];
  const condiciones = tokens.map((t) => {
    params.push(`%${t.replace(/[%_]/g, '')}%`);
    return "CONCAT_WS(' ', ci.linea_catalogo, ci.cod_color, ci.acabado, ci.formato, ci.fabrica) LIKE ?";
  });
  const [rows] = await pool.query(
    `SELECT ci.fabrica, ci.linea_catalogo, ci.cod_color, ci.acabado, ci.formato, MAX(ci.unidad_medida) AS unidad, MAX(ci.producto_id) AS producto_id,
            MAX(ci.m2_por_caja) AS m2_por_caja_cot, COUNT(*) AS veces, DATE_FORMAT(MAX(q.fecha), '%Y-%m-%d') AS ultima
       FROM cotizacion_items ci JOIN cotizaciones q ON q.id = ci.cotizacion_id
      WHERE q.estado <> 'borrador' AND ci.linea_catalogo IS NOT NULL ${condiciones.length ? 'AND ' + condiciones.join(' AND ') : ''}
      GROUP BY ci.fabrica, ci.linea_catalogo, ci.cod_color, ci.acabado, ci.formato
      ORDER BY veces DESC, ultima DESC LIMIT ?`,
    [...params, Math.min(Math.max(Number(limite) || 30, 1), 60)]
  );
  const salida = [];
  for (const r of rows) {
    salida.push({
      fabrica: r.fabrica, linea_catalogo: r.linea_catalogo, cod_color: r.cod_color, acabado: r.acabado, formato: r.formato,
      unidad: r.unidad ?? 'M2', veces: Number(r.veces), ultima: r.ultima,
      m2_por_caja: r.m2_por_caja_cot ? Number(r.m2_por_caja_cot) : await m2PorCajaDe(r.producto_id, r.formato),
    });
  }
  return salida;
}

/** Historial de precios de venta (material, USD, sin borradores) de varias líneas: Map clave -> filas. */
export async function historialPorClaves(claves) {
  const unicas = [...new Set(claves)];
  const mapa = new Map(unicas.map((c) => [c, []]));
  if (unicas.length === 0) return mapa;
  const [rows] = await pool.query(
    `SELECT ci.id, q.cliente_id, DATE_FORMAT(q.fecha, '%Y-%m-%d') AS fecha, ci.precio_unitario, q.numero_cotizacion, ${CLAVE_SQL} AS clave
       FROM cotizacion_items ci JOIN cotizaciones q ON q.id = ci.cotizacion_id
      WHERE q.estado <> 'borrador' AND ci.concepto_precio = 'material' AND ci.precio_unitario > 0 AND (q.moneda = 'USD' OR q.moneda IS NULL)
        AND ${CLAVE_SQL} IN (?)`,
    [unicas]
  );
  for (const r of rows) mapa.get(r.clave)?.push({ ...r, precio_unitario: Number(r.precio_unitario) });
  return mapa;
}

/** Precio sugerido por línea (mismo orden que `lineas`): { origen, precio, ... } según las reglas de cotizacionPrecios.js. */
export async function sugerirPrecios({ clienteId, lineas, hoy = new Date() }) {
  const claves = lineas.map((l) => claveLinea(l));
  const historial = await historialPorClaves(claves);
  return claves.map((clave) => elegirPrecio(historial.get(clave) ?? [], { clienteId, hoy }));
}

/** Cotizaciones existentes (o borradores) que coinciden con el texto: para duplicar una. */
export async function buscarCotizacionesParaDuplicar(texto, limite = 15) {
  const t = `%${String(texto ?? '').trim().replace(/[%_]/g, '')}%`;
  const [rows] = await pool.query(
    `SELECT q.id, q.numero_cotizacion, DATE_FORMAT(q.fecha, '%Y-%m-%d') AS fecha, q.estado, c.nombre AS cliente, p.nombre AS proyecto,
            (SELECT COUNT(*) FROM cotizacion_items ci WHERE ci.cotizacion_id = q.id) AS lineas
       FROM cotizaciones q JOIN clientes c ON c.id = q.cliente_id JOIN proyectos p ON p.id = q.proyecto_id
      WHERE q.numero_cotizacion LIKE ? OR c.nombre LIKE ? OR p.nombre LIKE ?
      ORDER BY q.fecha DESC, q.id DESC LIMIT ?`,
    [t, t, t, Math.min(Math.max(Number(limite) || 15, 1), 40)]
  );
  return rows.map((r) => ({ ...r, lineas: Number(r.lineas) }));
}

async function lineasDeCotizacion(cotizacionId) {
  const [items] = await pool.query(
    `SELECT seccion, area, fabrica, producto_id, linea_catalogo, cod_color, acabado, formato, descripcion, cantidad, unidad_medida,
            m2_por_caja, desperdicio_pct, precio_unitario
       FROM cotizacion_items WHERE cotizacion_id = ? ORDER BY orden, id`,
    [cotizacionId]
  );
  const lineas = [];
  for (const it of items) {
    if (it.seccion) lineas.push({ tipo: 'seccion', titulo: it.seccion });
    lineas.push({
      tipo: 'linea', area: it.area, fabrica: it.fabrica, linea_catalogo: it.linea_catalogo, cod_color: it.cod_color, acabado: it.acabado, formato: it.formato,
      descripcion: it.descripcion, cantidad: it.cantidad === null ? null : Number(it.cantidad), unidad: it.unidad_medida ?? 'M2',
      m2_por_caja: it.m2_por_caja ? Number(it.m2_por_caja) : await m2PorCajaDe(it.producto_id, it.formato),
      desperdicio_pct: it.desperdicio_pct === null ? 5 : Number(it.desperdicio_pct),
      precio_unitario: it.precio_unitario === null ? null : Number(it.precio_unitario),
    });
  }
  return lineas;
}

/** Cotización (de SharePoint o borrador) con sus líneas, lista para cargarla en el formulario. */
export async function obtenerCotizacion(id) {
  const [[q]] = await pool.query(
    `SELECT q.id, q.numero_cotizacion, DATE_FORMAT(q.fecha, '%Y-%m-%d') AS fecha, q.estado, q.cliente_id, q.proyecto_id, q.moneda, q.anticipo_pct,
            q.descuento_pct, q.transporte, q.impuesto, q.condiciones, c.nombre AS cliente_nombre, c.ruc_nit, c.telefono, c.email, p.nombre AS proyecto_nombre
       FROM cotizaciones q JOIN clientes c ON c.id = q.cliente_id JOIN proyectos p ON p.id = q.proyecto_id WHERE q.id = ?`,
    [id]
  );
  if (!q) throw new ErrorCotizacion('NO_ENCONTRADA', 'No existe esa cotización.');
  let extra = {};
  try {
    extra = q.condiciones ? JSON.parse(q.condiciones) : {};
  } catch {
    extra = {};
  }
  return {
    id: q.id,
    estado: q.estado,
    numero: q.numero_cotizacion,
    fecha: q.fecha,
    cliente_id: q.cliente_id,
    proyecto_id: q.proyecto_id,
    cliente_nombre: q.cliente_nombre,
    proyecto_nombre: q.proyecto_nombre,
    moneda: q.moneda ?? 'USD',
    anticipo_pct: q.anticipo_pct === null ? 50 : Number(q.anticipo_pct),
    descuento_pct: q.descuento_pct === null ? 0 : Number(q.descuento_pct),
    transporte: q.transporte === null ? 0 : Number(q.transporte),
    validez_dias: extra.validez_dias ?? 15,
    // Las que vienen de SharePoint no traen condiciones: sin impuesto en la cotización original se trata como exonerada.
    iva: extra.iva ?? (q.impuesto === null || Number(q.impuesto) > 0 ? 'iva' : 'exonerado'),
    notas: extra.notas ?? [],
    contacto: extra.contacto ?? { telefono: q.telefono, cedula: q.ruc_nit, correo: q.email },
    asesor: extra.asesor ?? {},
    lineas: await lineasDeCotizacion(id),
  };
}

async function escribirLineas(conn, cotizacionId, lineas) {
  await conn.query('DELETE FROM cotizacion_items WHERE cotizacion_id = ?', [cotizacionId]);
  const calculo = calcularCotizacion({ lineas });
  let orden = 0;
  let seccionPendiente = null;
  for (const l of calculo.lineas) {
    if (l.tipo === 'seccion') {
      seccionPendiente = l.titulo;
      continue;
    }
    orden++;
    let productoId = null;
    if (l.linea_catalogo) {
      const [p] = await conn.query('SELECT id FROM productos WHERE codigo = ?', [codigoProducto(l.linea_catalogo, l.cod_color)]);
      productoId = p[0]?.id ?? null;
    }
    await conn.query(
      `INSERT INTO cotizacion_items
         (cotizacion_id, orden, seccion, area, fabrica, producto_id, linea_catalogo, cod_color, acabado, formato, descripcion, cantidad, unidad_medida,
          cantidad_final, m2_por_caja, desperdicio_pct, precio_unitario, concepto_precio, importe)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'material', ?)`,
      [cotizacionId, orden, seccionPendiente, l.area, l.fabrica, productoId, l.linea_catalogo, l.cod_color, l.acabado, l.formato, l.descripcion, l.cantidad,
        l.unidad, l.cantidad_final, l.m2_por_caja, l.desperdicio_pct, l.precio_unitario, l.importe]
    );
    seccionPendiente = null;
  }
  return calculo;
}

function condicionesJson(datos, usuarioId) {
  return JSON.stringify({ validez_dias: datos.validez_dias, iva: datos.iva, notas: datos.notas, contacto: datos.contacto, asesor: datos.asesor, creado_por: usuarioId ?? null });
}

/**
 * Crea (id = null) o actualiza un borrador con los datos ya validados (cotizacionValidacion.js). Un número que ya existe se rechaza;
 * solo se pueden editar borradores: las cotizaciones que vienen de SharePoint no se tocan.
 */
export async function guardarBorrador(datos, { id = null, usuarioId = null } = {}) {
  const conn = await pool.getConnection();
  try {
    const [pro] = await conn.query('SELECT cliente_id FROM proyectos WHERE id = ?', [datos.proyecto_id]);
    if (!pro[0]) throw new ErrorCotizacion('DATOS', 'El proyecto no existe.');
    if (pro[0].cliente_id !== datos.cliente_id) throw new ErrorCotizacion('DATOS', 'El proyecto no pertenece al cliente elegido.');

    await conn.beginTransaction();
    if (id !== null) {
      const [[actual]] = await conn.query('SELECT estado FROM cotizaciones WHERE id = ? FOR UPDATE', [id]);
      if (!actual) throw new ErrorCotizacion('NO_ENCONTRADA', 'No existe esa cotización.');
      if (actual.estado !== 'borrador') throw new ErrorCotizacion('NO_EDITABLE', 'Solo se pueden editar los borradores; esta cotización ya no lo es.');
    }
    const [repetida] = await conn.query('SELECT id FROM cotizaciones WHERE numero_cotizacion = ? AND id <> ?', [datos.numero, id ?? 0]);
    if (repetida.length) throw new ErrorCotizacion('DUPLICADA', `Ya existe la cotización ${datos.numero}.`);

    const calculo = calcularCotizacion({ lineas: datos.lineas, descuento_pct: datos.descuento_pct, transporte: datos.transporte, iva: datos.iva });
    const valores = [datos.numero, datos.proyecto_id, datos.cliente_id, datos.fecha, calculo.total, datos.moneda, calculo.gran_total, calculo.descuento, datos.descuento_pct,
      calculo.subtotal, calculo.impuesto, calculo.transporte, datos.anticipo_pct, condicionesJson(datos, usuarioId)];
    let cotizacionId = id;
    if (id === null) {
      const [res] = await conn.query(
        `INSERT INTO cotizaciones (numero_cotizacion, proyecto_id, cliente_id, fecha, estado, total, moneda, gran_total, descuento_total, descuento_pct, subtotal,
                                   impuesto, transporte, anticipo_pct, condiciones)
         VALUES (?, ?, ?, ?, 'borrador', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        valores
      );
      cotizacionId = res.insertId;
    } else {
      await conn.query(
        `UPDATE cotizaciones SET numero_cotizacion = ?, proyecto_id = ?, cliente_id = ?, fecha = ?, total = ?, moneda = ?, gran_total = ?, descuento_total = ?,
                descuento_pct = ?, subtotal = ?, impuesto = ?, transporte = ?, anticipo_pct = ?, condiciones = ? WHERE id = ?`,
        [...valores, id]
      );
    }
    await escribirLineas(conn, cotizacionId, datos.lineas);
    await conn.commit();
    return { id: cotizacionId, calculo };
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (err?.code === 'ER_DUP_ENTRY') throw new ErrorCotizacion('DUPLICADA', `Ya existe la cotización ${datos.numero}.`);
    throw err;
  } finally {
    conn.release();
  }
}
