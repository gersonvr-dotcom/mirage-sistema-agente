import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validarCotizacion } from '../src/services/cotizacionValidacion.js';

const OK = {
  numero: '2026-235-aa', fecha: '2026-12-02', cliente_id: 3, proyecto_id: 9, anticipo_pct: 50, descuento_pct: 5, transporte: 1300, iva: 'iva',
  notas: ['  TIEMPO DE ENTREGA DE 8 SEMANAS  ', ''], asesor: { nombre: ' Ana ' },
  lineas: [{ tipo: 'seccion', titulo: 'PISOS' }, { tipo: 'linea', linea_catalogo: 'GLOCAL', cod_color: 'GC 07', cantidad: '120.5', precio_unitario: '24', m2_por_caja: '1.08' }],
};

test('una cotización válida se normaliza (número en mayúsculas, textos recortados, valores por defecto)', () => {
  const { errores, datos } = validarCotizacion(OK);
  assert.deepEqual(errores, []);
  assert.equal(datos.numero, '2026-235-AA');
  assert.deepEqual(datos.notas, ['TIEMPO DE ENTREGA DE 8 SEMANAS']);
  assert.equal(datos.asesor.nombre, 'Ana');
  assert.equal(datos.validez_dias, 15);
  assert.equal(datos.lineas[1].cantidad, 120.5);
  assert.equal(datos.lineas[1].unidad, 'M2');
  assert.equal(datos.lineas[1].desperdicio_pct, 5);
  assert.equal(datos.lineas[1].precio_unitario, 24);
});

test('los errores salen en español y todos juntos', () => {
  const { errores, datos } = validarCotizacion({
    numero: '235', fecha: '02/12/2026', cliente_id: null, proyecto_id: 'x', moneda: 'CRC', descuento_pct: 150, iva: 'otro',
    lineas: [{ tipo: 'seccion', titulo: ' ' }, { tipo: 'linea', cantidad: 0, precio_unitario: -1, m2_por_caja: 0, desperdicio_pct: 101 }],
  });
  assert.equal(datos, null);
  for (const parte of ['AAAA-NNN-XX', 'AAAA-MM-DD', 'cliente', 'proyecto', 'USD', 'descuento', 'IVA', 'título', 'cantidad', 'precio', 'm² por caja', 'desperdicio', 'línea o una descripción']) {
    assert.ok(errores.some((e) => e.toLowerCase().includes(parte.toLowerCase())), `falta el error sobre "${parte}": ${errores.join(' | ')}`);
  }
});

test('sin líneas de producto (solo secciones) se rechaza; el precio es opcional', () => {
  assert.ok(validarCotizacion({ ...OK, lineas: [{ tipo: 'seccion', titulo: 'X' }] }).errores.some((e) => e.includes('al menos una línea')));
  const sinPrecio = validarCotizacion({ ...OK, lineas: [{ tipo: 'linea', linea_catalogo: 'X', cantidad: 5 }] });
  assert.deepEqual(sinPrecio.errores, []);
  assert.equal(sinPrecio.datos.lineas[0].precio_unitario, null);
});
