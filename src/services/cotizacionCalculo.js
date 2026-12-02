// Cálculo de una cotización con las mismas fórmulas de la plantilla de Excel (y por tanto del parser de cotizaciones):
//   J = H + I                 total con desperdicio (I = H × desperdicio%)
//   M = J / L                 cajas necesarias (L = m² por caja o pieza)
//   N = REDONDEAR.MAS(M, 0)   cajas enteras
//   O = REDONDEAR(L × N, 2)   m² finales
//   Q = REDONDEAR(P × O, 2)   importe de la línea (P = precio unitario)
// Pie: gran total = suma de importes; descuento = gran total × %; subtotal = gran total − descuento;
// IVA 13% = (subtotal + transporte) × 13%, o exonerado; valor total = subtotal + transporte + IVA.

export const IVA_PCT = 13;
export const DESPERDICIO_POR_DEFECTO = 5;

/** REDONDEAR(n, 2) de Excel: mitad hacia arriba (en valor absoluto), con tolerancia a los errores de coma flotante. */
export function redondear2(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return null;
  const x = Number(n);
  return (Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-7)) / 100;
}

const aNumero = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Cantidades de una línea: desperdicio, total con desperdicio, cajas enteras y m² finales. */
export function calcularCantidades({ cantidad, desperdicio_pct = DESPERDICIO_POR_DEFECTO, m2_por_caja }) {
  const h = aNumero(cantidad);
  if (h === null || h <= 0) return { desperdicio: null, total_con_desperdicio: null, cajas: null, cantidad_final: null };
  const pct = aNumero(desperdicio_pct) ?? 0;
  const desperdicio = redondear2((h * pct) / 100);
  const j = h + desperdicio;
  const l = aNumero(m2_por_caja);
  if (l === null || l <= 0) {
    // Sin m² por caja no hay redondeo a cajas: los m² finales son el total con desperdicio.
    return { desperdicio, total_con_desperdicio: redondear2(j), cajas: null, cantidad_final: redondear2(j) };
  }
  // El 1e-9 evita que 12.000000000001 (error de coma flotante) pase a 13 cajas.
  const cajas = Math.ceil(j / l - 1e-9);
  return { desperdicio, total_con_desperdicio: redondear2(j), cajas, cantidad_final: redondear2(l * cajas) };
}

/**
 * Calcula todas las líneas y el pie. Una línea es { tipo: 'linea', cantidad, desperdicio_pct, m2_por_caja, precio_unitario, … }
 * o una sección { tipo: 'seccion', titulo } (por ejemplo "PISOS", "SOBRES"). Las líneas sin precio no suman al total.
 */
export function calcularCotizacion({ lineas = [], descuento_pct = 0, transporte = 0, iva = 'iva' } = {}) {
  let sumaImportes = 0;
  let totalM2 = 0;
  let sinPrecio = 0;

  const calculadas = lineas.map((l) => {
    if (l.tipo === 'seccion') return { ...l };
    const q = calcularCantidades(l);
    const precio = aNumero(l.precio_unitario);
    const importe = q.cantidad_final !== null && precio !== null ? redondear2(precio * q.cantidad_final) : null;
    if (q.cantidad_final !== null) totalM2 += q.cantidad_final;
    if (importe !== null) sumaImportes += importe;
    else if (q.cantidad_final !== null) sinPrecio++;
    return { ...l, ...q, precio_unitario: precio, importe };
  });

  const granTotal = redondear2(sumaImportes) ?? 0;
  const pct = aNumero(descuento_pct) ?? 0;
  const descuento = redondear2((granTotal * pct) / 100);
  const subtotal = redondear2(granTotal - descuento);
  const trans = redondear2(aNumero(transporte) ?? 0);
  const exonerado = iva === 'exonerado';
  const impuesto = exonerado ? 0 : redondear2(((subtotal + trans) * IVA_PCT) / 100);
  const total = redondear2(subtotal + trans + impuesto);

  return {
    lineas: calculadas,
    gran_total: granTotal,
    descuento_pct: pct,
    descuento,
    subtotal,
    transporte: trans,
    iva: exonerado ? 'exonerado' : 'iva',
    impuesto,
    total,
    total_m2: redondear2(totalM2),
    lineas_sin_precio: sinPrecio,
  };
}
