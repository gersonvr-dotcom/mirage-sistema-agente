import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsearNumero, formatearNumero, siguienteNumero, esNumeroValido } from '../src/services/cotizacionNumero.js';
import { elegirPrecio, claveLinea, fechaHaceMeses } from '../src/services/cotizacionPrecios.js';

test('número de cotización: formato AAAA-NNN-XX, con 3 dígitos como mínimo', () => {
  assert.deepEqual(parsearNumero('2026-235-AA'), { anio: 2026, consecutivo: 235, vendedor: 'AA' });
  assert.deepEqual(parsearNumero(' 2026-099-ins '), { anio: 2026, consecutivo: 99, vendedor: 'INS' });
  assert.equal(parsearNumero('2026-255-AN/2026-256-AN'), null);
  assert.equal(parsearNumero('N/A'), null);
  assert.equal(formatearNumero({ anio: 2026, consecutivo: 7, vendedor: 'an' }), '2026-007-AN');
  assert.equal(formatearNumero({ anio: 2026, consecutivo: 1000, vendedor: 'AN' }), '2026-1000-AN');
  assert.equal(esNumeroValido('2026-235-AA'), true);
  assert.equal(esNumeroValido('235'), false);
});

test('siguiente número: por vendedor y año, ignorando lo que no tiene el formato', () => {
  const existentes = ['2026-626-AA', '2026-999-AN', '2026-987-AN', '2025-909-AN', '2026-099-INS', '2026-255-AN/2026-256-AN', 'N/A', '2026-632-AA'];
  assert.deepEqual(siguienteNumero(existentes, { anio: 2026, vendedor: 'AA' }), { numero: '2026-633-AA', ultimo: 632 });
  assert.deepEqual(siguienteNumero(existentes, { anio: 2026, vendedor: 'an' }), { numero: '2026-1000-AN', ultimo: 999 });
  assert.deepEqual(siguienteNumero(existentes, { anio: 2026, vendedor: 'INS' }), { numero: '2026-100-INS', ultimo: 99 });
  assert.deepEqual(siguienteNumero(existentes, { anio: 2027, vendedor: 'AA' }), { numero: '2027-001-AA', ultimo: null }, 'año nuevo: empieza en 001');
  assert.deepEqual(siguienteNumero([], { anio: 2026, vendedor: 'IV' }), { numero: '2026-001-IV', ultimo: null });
  assert.throws(() => siguienteNumero([], { anio: 2026, vendedor: '' }), /siglas/);
  assert.throws(() => siguienteNumero([], { anio: 2026, vendedor: 'A1' }), /siglas/);
});

test('siguiente número: ignora un número aislado muy por encima del resto (error de tipeo del Excel)', () => {
  const an = ['2026-999-AN', '2026-987-AN', '2026-972-AN', '2026-1322-AN', '2026-1245-AN'];
  assert.deepEqual(siguienteNumero(an, { anio: 2026, vendedor: 'AN' }), { numero: '2026-1000-AN', ultimo: 999 });
  // Si hay un único número no se puede saber si es un error: se usa.
  assert.deepEqual(siguienteNumero(['2026-500-IV'], { anio: 2026, vendedor: 'IV' }), { numero: '2026-501-IV', ultimo: 500 });
  // Dos bloques del mismo tamaño no permiten decidir cuál es el error: se respeta el más alto.
  assert.deepEqual(siguienteNumero(['2026-010-IV', '2026-011-IV', '2026-400-IV', '2026-401-IV'], { anio: 2026, vendedor: 'IV' }), { numero: '2026-402-IV', ultimo: 401 });
  // Un salto pequeño es normal.
  assert.deepEqual(siguienteNumero(['2026-100-AA', '2026-150-AA'], { anio: 2026, vendedor: 'AA' }), { numero: '2026-151-AA', ultimo: 150 });
});

test('claveLinea: ignora espacios y mayúsculas pero distingue acabado y formato', () => {
  const a = { linea_catalogo: 'Glocal', cod_color: 'GC 07', acabado: 'NAT', formato: '60X60X9MM' };
  assert.equal(claveLinea(a), claveLinea({ ...a, linea_catalogo: 'GLOCAL', cod_color: 'GC07', formato: '60x60x9mm' }));
  assert.notEqual(claveLinea(a), claveLinea({ ...a, acabado: 'ST (R11)' }));
  assert.notEqual(claveLinea(a), claveLinea({ ...a, formato: '60X120X9MM' }));
});

const HOY = new Date('2026-12-02T12:00:00Z');
const h = (id, cliente_id, fecha, precio) => ({ id, cliente_id, fecha, precio_unitario: precio, numero_cotizacion: `2026-${id}-AN` });

test('fechaHaceMeses resta meses calendario', () => {
  assert.equal(fechaHaceMeses(HOY, 12), '2025-12-02');
  assert.equal(fechaHaceMeses(HOY, 1), '2026-11-02');
});

test('precio: el último que se le dio al mismo cliente gana, aunque otros sean más recientes o más baratos', () => {
  const r = elegirPrecio([h(1, 7, '2026-03-01', 24), h(2, 7, '2026-08-10', 26), h(3, 9, '2026-11-20', 18)], { clienteId: 7, hoy: HOY });
  assert.deepEqual(r, { origen: 'cliente', precio: 26, fecha: '2026-08-10', numero_cotizacion: '2026-2-AN' });
});

test('precio: sin historial con ese cliente, el promedio de las últimas 5 cotizaciones de otros', () => {
  const hist = [h(1, 1, '2026-11-01', 20), h(2, 2, '2026-10-01', 22), h(3, 3, '2026-09-01', 24), h(4, 4, '2026-08-01', 26), h(5, 5, '2026-07-01', 28), h(6, 6, '2026-06-01', 100)];
  const r = elegirPrecio(hist, { clienteId: 99, hoy: HOY });
  assert.equal(r.origen, 'promedio');
  assert.equal(r.precio, 24, 'promedio de 20, 22, 24, 26 y 28; el de 100 (la sexta) no entra');
  assert.equal(r.n, 5);
  assert.equal(r.minimo, 20);
  assert.equal(r.maximo, 28);
  assert.equal(r.desde, '2026-07-01');
});

test('precio: fuera de la ventana de 12 meses no se sugiere, pero se muestra el último antiguo', () => {
  const r = elegirPrecio([h(1, 7, '2025-06-01', 30)], { clienteId: 7, hoy: HOY });
  assert.deepEqual(r, { origen: 'sin_precio_reciente', precio: null, ultimo: { precio: 30, fecha: '2025-06-01', numero_cotizacion: '2026-1-AN' } });
  // El precio antiguo del cliente no tapa un promedio reciente de otros clientes.
  const r2 = elegirPrecio([h(1, 7, '2025-06-01', 30), h(2, 8, '2026-10-01', 20)], { clienteId: 7, hoy: HOY });
  assert.equal(r2.origen, 'promedio');
  assert.equal(r2.precio, 20);
});

test('precio: sin historial no hay sugerencia, y los precios 0 o vacíos se ignoran', () => {
  assert.deepEqual(elegirPrecio([], { clienteId: 7, hoy: HOY }), { origen: 'sin_precio', precio: null });
  assert.deepEqual(elegirPrecio([h(1, 7, '2026-10-01', 0), h(2, 7, '2026-10-02', null)], { clienteId: 7, hoy: HOY }), { origen: 'sin_precio', precio: null });
  assert.equal(elegirPrecio([h(1, 8, '2026-10-01', 20)], { hoy: HOY }).origen, 'promedio', 'sin cliente indicado usa el promedio');
});
