// Precio sugerido de una línea de cotización a partir de las cotizaciones anteriores (R: "el último precio que se le dio al
// cliente o el promedio"). Reglas:
//   1. El último precio dado al MISMO cliente para esa línea exacta (línea, código, acabado y formato), si es reciente.
//   2. Si no hay, el promedio de las últimas cotizaciones de esa línea a cualquier cliente (hasta 5), si son recientes.
//   3. Si no, sin precio: se muestra el último antiguo (si existe) para que la persona decida.
// "Reciente" = dentro de la ventana de meses (12 por defecto). Los borradores nunca cuentan: no se le dieron a ningún cliente.
import { redondear2 } from './cotizacionCalculo.js';

export const VENTANA_MESES = 12;
export const MAX_PROMEDIO = 5;

const compacta = (s) => String(s ?? '').toUpperCase().replace(/\s+/g, '');

/** Identifica una línea de catálogo: línea | código | acabado | formato, sin espacios y en mayúsculas. */
export const claveLinea = ({ linea_catalogo, cod_color, acabado, formato }) => [linea_catalogo, cod_color, acabado, formato].map(compacta).join('|');

/** Fecha ISO (AAAA-MM-DD) de hace `meses` meses. */
export function fechaHaceMeses(hoy, meses) {
  const d = new Date(hoy);
  d.setUTCMonth(d.getUTCMonth() - meses);
  return d.toISOString().slice(0, 10);
}

/**
 * Elige el precio sugerido de UNA línea. `historial`: filas de cotizaciones anteriores de esa línea
 * { id, cliente_id, fecha: 'AAAA-MM-DD', precio_unitario, numero_cotizacion }.
 */
export function elegirPrecio(historial, { clienteId, hoy = new Date(), ventanaMeses = VENTANA_MESES, maxPromedio = MAX_PROMEDIO } = {}) {
  const limite = fechaHaceMeses(hoy, ventanaMeses);
  const ordenadas = historial
    .filter((r) => Number(r.precio_unitario) > 0)
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || (b.id ?? 0) - (a.id ?? 0));
  const recientes = ordenadas.filter((r) => String(r.fecha) >= limite);

  const delCliente = clienteId == null ? null : recientes.find((r) => String(r.cliente_id) === String(clienteId));
  if (delCliente) {
    return { origen: 'cliente', precio: Number(delCliente.precio_unitario), fecha: delCliente.fecha, numero_cotizacion: delCliente.numero_cotizacion };
  }
  if (recientes.length > 0) {
    const ultimas = recientes.slice(0, maxPromedio);
    const precios = ultimas.map((r) => Number(r.precio_unitario));
    return {
      origen: 'promedio',
      precio: redondear2(precios.reduce((s, p) => s + p, 0) / precios.length),
      n: ultimas.length,
      minimo: Math.min(...precios),
      maximo: Math.max(...precios),
      desde: ultimas[ultimas.length - 1].fecha,
    };
  }
  if (ordenadas.length > 0) {
    const u = ordenadas[0];
    return { origen: 'sin_precio_reciente', precio: null, ultimo: { precio: Number(u.precio_unitario), fecha: u.fecha, numero_cotizacion: u.numero_cotizacion } };
  }
  return { origen: 'sin_precio', precio: null };
}
