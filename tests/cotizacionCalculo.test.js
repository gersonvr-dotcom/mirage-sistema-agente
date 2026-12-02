import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularCantidades, calcularCotizacion, redondear2 } from '../src/services/cotizacionCalculo.js';

test('redondear2 redondea la mitad hacia arriba y tolera la coma flotante', () => {
  assert.equal(redondear2(1.005), 1.01); // Excel también da 1.01
  assert.equal(redondear2(2.675), 2.68);
  assert.equal(redondear2(-1.005), -1.01);
  assert.equal(redondear2(0.1 + 0.2), 0.3);
  assert.equal(redondear2(null), null);
});

test('línea real de una cotización (383.75 m² en cajas de 1.08, sin desperdicio): igual al Excel', () => {
  const c = calcularCantidades({ cantidad: 383.75, desperdicio_pct: 0, m2_por_caja: 1.08 });
  assert.deepEqual(c, { desperdicio: 0, total_con_desperdicio: 383.75, cajas: 356, cantidad_final: 384.48 });
  const t = calcularCotizacion({ lineas: [{ tipo: 'linea', cantidad: 383.75, desperdicio_pct: 0, m2_por_caja: 1.08, precio_unitario: 24 }] });
  assert.equal(t.lineas[0].importe, 9227.52);
});

test('desperdicio por defecto 5%: 100 m² en cajas de 1.44 -> 105 m², 73 cajas, 105.12 m²', () => {
  const c = calcularCantidades({ cantidad: 100, m2_por_caja: 1.44 });
  assert.deepEqual(c, { desperdicio: 5, total_con_desperdicio: 105, cajas: 73, cantidad_final: 105.12 });
});

test('un múltiplo exacto de cajas no sube una caja por error de coma flotante', () => {
  // 108 / 1.08 = 100.00000000000001 en coma flotante: son 100 cajas, no 101.
  const c = calcularCantidades({ cantidad: 108, desperdicio_pct: 0, m2_por_caja: 1.08 });
  assert.equal(c.cajas, 100);
  assert.equal(c.cantidad_final, 108);
});

test('sin m² por caja no hay redondeo a cajas; sin cantidad no hay nada que calcular', () => {
  assert.deepEqual(calcularCantidades({ cantidad: 10, desperdicio_pct: 0 }), { desperdicio: 0, total_con_desperdicio: 10, cajas: null, cantidad_final: 10 });
  assert.deepEqual(calcularCantidades({ cantidad: 0, m2_por_caja: 1 }), { desperdicio: null, total_con_desperdicio: null, cajas: null, cantidad_final: null });
  assert.deepEqual(calcularCantidades({ cantidad: '', m2_por_caja: 1 }), { desperdicio: null, total_con_desperdicio: null, cajas: null, cantidad_final: null });
});

const LINEAS = [
  { tipo: 'seccion', titulo: 'PISOS' },
  { tipo: 'linea', cantidad: 100, m2_por_caja: 1.44, precio_unitario: 20 }, // 105.12 m² × 20 = 2102.40
];

test('pie: descuento, transporte e IVA 13% sobre (subtotal + transporte)', () => {
  const t = calcularCotizacion({ lineas: LINEAS, descuento_pct: 10, transporte: 100 });
  assert.equal(t.gran_total, 2102.4);
  assert.equal(t.descuento, 210.24);
  assert.equal(t.subtotal, 1892.16);
  assert.equal(t.transporte, 100);
  assert.equal(t.impuesto, 258.98); // (1892.16 + 100) × 13%
  assert.equal(t.total, 2251.14);
  assert.equal(t.total_m2, 105.12);
  assert.equal(t.lineas[0].tipo, 'seccion');
});

test('exonerado: sin IVA; el total es subtotal + transporte', () => {
  const t = calcularCotizacion({ lineas: LINEAS, transporte: 1300, iva: 'exonerado' });
  assert.equal(t.impuesto, 0);
  assert.equal(t.iva, 'exonerado');
  assert.equal(t.total, 3402.4);
});

test('las líneas sin precio no suman, se cuentan y no rompen el cálculo', () => {
  const t = calcularCotizacion({
    lineas: [...LINEAS, { tipo: 'linea', cantidad: 50, m2_por_caja: 1, precio_unitario: null }, { tipo: 'linea', cantidad: 0, precio_unitario: 5 }],
  });
  assert.equal(t.lineas_sin_precio, 1, 'solo cuenta la que tiene cantidad pero no precio');
  assert.equal(t.gran_total, 2102.4);
  assert.equal(t.lineas[2].importe, null);
  assert.equal(calcularCotizacion().total, 0);
});
