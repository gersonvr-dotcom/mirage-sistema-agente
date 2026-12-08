import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { hayBD, prepararBDPrueba, borrarBDPrueba } from './helpers/bdPrueba.js';

// Crear cotizaciones (borradores), precios sugeridos, catálogo y numeración contra una BD desechable (npm run test:db).
const FIXTURES = `
SET NAMES utf8mb4;
INSERT INTO clientes (id, nombre, ruc_nit, telefono, email) VALUES (1, 'CLIENTE A', '3-101-111', '2222-1111', 'a@example.test'), (2, 'CLIENTE B', NULL, NULL, NULL);
INSERT INTO proyectos (id, cliente_id, nombre) VALUES (1, 1, 'OBRA A'), (2, 2, 'OBRA B');
INSERT INTO productos (id, codigo, nombre, formato) VALUES (1, 'GLOCAL-GC 07', 'GLOCAL GC 07', '60X60X9MM');
INSERT INTO ops (id, numero_op, proyecto_id, cliente_id, fecha_emision) VALUES (1, 'T-1', 1, 1, '2026-06-01');
INSERT INTO op_items (op_id, producto_id, formato, m2_x_caja, cantidad) VALUES (1, 1, '60X60X9MM', 1.08, 100);
INSERT INTO cotizaciones (id, numero_cotizacion, proyecto_id, cliente_id, fecha, estado, moneda) VALUES
  (1, '2026-100-AN', 1, 1, '2026-05-01', 'aprobada', 'USD'),
  (2, '2026-101-AN', 2, 2, '2026-10-15', 'aprobada', 'USD'),
  (3, '2026-632-AA', 2, 2, '2026-11-20', 'aprobada', 'USD'),
  (4, '2026-102-AN', 1, 1, '2026-11-25', 'borrador', 'USD');
INSERT INTO cotizacion_items (cotizacion_id, orden, fabrica, producto_id, linea_catalogo, cod_color, acabado, formato, cantidad, unidad_medida, cantidad_final, precio_unitario, concepto_precio) VALUES
  (1, 1, 'MIRAGE', 1, 'GLOCAL', 'GC 07', 'NAT', '60X60X9MM', 100, 'M2', 100, 24.00, 'material'),
  (2, 1, 'MIRAGE', 1, 'GLOCAL', 'GC 07', 'NAT', '60X60X9MM', 50, 'M2', 50, 22.00, 'material'),
  (3, 1, 'MIRAGE', 1, 'GLOCAL', 'GC 07', 'NAT', '60X60X9MM', 60, 'M2', 60, 26.00, 'material'),
  (3, 2, 'MIRAGE', NULL, 'GLOCAL', 'GC 07', 'ST (R11)', '60X60X9MM', 10, 'M2', 10, 30.00, 'material'),
  (4, 1, 'MIRAGE', 1, 'GLOCAL', 'GC 07', 'NAT', '60X60X9MM', 10, 'M2', 10, 99.00, 'material');
`;

let nombreBD;
let db;
let pool;
before(async () => {
  if (!hayBD) return;
  nombreBD = await prepararBDPrueba(FIXTURES);
  db = await import('../src/db/cotizaciones.js');
  ({ pool } = await import('../src/db/pool.js'));
});
after(async () => {
  if (!hayBD) return;
  await pool.end();
  await borrarBDPrueba(nombreBD);
});
const saltar = { skip: hayBD ? false : 'sin credenciales de BD (usa npm run test:db)' };
const HOY = new Date('2026-12-02T12:00:00Z');

test('numeración: el siguiente número es por vendedor y cuenta también los borradores', saltar, async () => {
  assert.deepEqual(await db.sugerirNumero({ anio: 2026, vendedor: 'AN' }), { numero: '2026-103-AN', ultimo: 102 });
  assert.deepEqual(await db.sugerirNumero({ anio: 2026, vendedor: 'AA' }), { numero: '2026-633-AA', ultimo: 632 });
  assert.deepEqual(await db.sugerirNumero({ anio: 2026, vendedor: 'IV' }), { numero: '2026-001-IV', ultimo: null });
  assert.equal(await db.existeNumero('2026-632-AA'), true);
  assert.equal(await db.existeNumero('2026-632-AA', 3), false, 'la misma cotización no cuenta como repetida al editarla');
  assert.equal(await db.existeNumero('2026-777-AA'), false);
  assert.deepEqual((await db.vendedoresConocidos()).map((v) => v.siglas).sort(), ['AA', 'AN']);
});

test('precios: el último del cliente, o el promedio de otros; los borradores no cuentan', saltar, async () => {
  const linea = { linea_catalogo: 'Glocal', cod_color: 'GC07', acabado: 'nat', formato: '60x60x9mm' };
  const [delCliente, deOtro] = await Promise.all([db.sugerirPrecios({ clienteId: 1, lineas: [linea], hoy: HOY }), db.sugerirPrecios({ clienteId: 2, lineas: [linea], hoy: HOY })]);
  assert.equal(delCliente[0].origen, 'cliente');
  assert.equal(delCliente[0].precio, 24, 'el borrador de 99 no se toma como precio dado al cliente');
  assert.equal(deOtro[0].origen, 'cliente');
  assert.equal(deOtro[0].precio, 26, 'cliente B: su última cotización es la de 26');
  const sinHistorial = await db.sugerirPrecios({ clienteId: 99, lineas: [linea, { ...linea, acabado: 'PULIDO' }], hoy: HOY });
  assert.equal(sinHistorial[0].origen, 'promedio');
  assert.equal(sinHistorial[0].precio, 24, 'promedio de 24, 22 y 26');
  assert.equal(sinHistorial[0].n, 3);
  assert.equal(sinHistorial[1].origen, 'sin_precio', 'otro acabado = otra línea');
});

test('catálogo: líneas ya cotizadas con su m² por caja (de la OP), sin borradores', saltar, async () => {
  const r = await db.buscarCatalogo('glocal gc07'.replace('gc07', 'GC 07'));
  const nat = r.find((x) => x.acabado === 'NAT');
  assert.ok(nat);
  assert.equal(nat.veces, 3, 'los tres precios de cotizaciones reales; el borrador no cuenta');
  assert.equal(nat.m2_por_caja, 1.08);
  assert.ok(r.find((x) => x.acabado === 'ST (R11)'));
  assert.deepEqual(await db.buscarCatalogo('no-existe-xyz'), []);
});

const DATOS = {
  numero: '2026-200-AN', fecha: '2026-12-02', cliente_id: 1, proyecto_id: 1, moneda: 'USD', anticipo_pct: 50, descuento_pct: 5, transporte: 100, validez_dias: 30, iva: 'iva',
  notas: ['ENTREGA INMEDIATA, STOCK'], contacto: { telefono: '2222-1111', cedula: '3-101-111', correo: 'a@example.test' }, asesor: { nombre: 'Asesor Prueba', celular: '8888-0000', correo: null },
  lineas: [
    { tipo: 'seccion', titulo: 'PISOS' },
    { tipo: 'linea', area: 'SALA', fabrica: 'MIRAGE', linea_catalogo: 'GLOCAL', cod_color: 'GC 07', acabado: 'NAT', formato: '60X60X9MM', cantidad: 100, unidad: 'M2', desperdicio_pct: 5, m2_por_caja: 1.08, precio_unitario: 24 },
    { tipo: 'seccion', titulo: 'SOBRES' },
    { tipo: 'linea', area: 'COCINA', descripcion: 'SOBRE A MEDIDA', cantidad: 3, unidad: 'ML', desperdicio_pct: 0, m2_por_caja: null, precio_unitario: 150 },
  ],
};

test('borrador: se guarda, se vuelve a leer igual (secciones y condiciones incluidas) y se puede editar', saltar, async () => {
  const { id, calculo } = await db.guardarBorrador(DATOS, { usuarioId: 7 });
  assert.ok(id > 0);
  // 100 m² + 5% = 105 → 98 cajas de 1.08 = 105.84 m² × 24 = 2540.16; más 3 ML × 150 = 450.
  assert.equal(calculo.gran_total, 2990.16);
  const c = await db.obtenerCotizacion(id);
  assert.equal(c.estado, 'borrador');
  assert.equal(c.numero, '2026-200-AN');
  assert.equal(c.cliente_nombre, 'CLIENTE A');
  assert.equal(c.validez_dias, 30);
  assert.equal(c.iva, 'iva');
  assert.deepEqual(c.notas, ['ENTREGA INMEDIATA, STOCK']);
  assert.equal(c.asesor.nombre, 'Asesor Prueba');
  assert.deepEqual(c.lineas.map((l) => l.tipo), ['seccion', 'linea', 'seccion', 'linea']);
  assert.equal(c.lineas[0].titulo, 'PISOS');
  assert.equal(c.lineas[1].precio_unitario, 24);
  assert.equal(c.lineas[1].m2_por_caja, 1.08);
  assert.equal(c.lineas[3].descripcion, 'SOBRE A MEDIDA');
  const [[fila]] = await pool.query('SELECT estado, gran_total, total FROM cotizaciones WHERE id = ?', [id]);
  assert.equal(fila.estado, 'borrador');
  assert.equal(Number(fila.gran_total), calculo.gran_total);
  assert.equal(Number(fila.total), calculo.total);

  // Editar: cambia una cantidad y el descuento; las líneas se reescriben.
  const editado = { ...DATOS, descuento_pct: 0, lineas: [DATOS.lineas[0], { ...DATOS.lineas[1], cantidad: 200 }] };
  const r2 = await db.guardarBorrador(editado, { id });
  assert.equal(r2.id, id);
  const c2 = await db.obtenerCotizacion(id);
  assert.equal(c2.lineas.length, 2);
  assert.equal(c2.lineas[1].cantidad, 200);
  assert.equal(c2.descuento_pct, 0);
});

test('un borrador creado en Mirage genera un Excel que el parser real lee con los mismos totales', saltar, async () => {
  const { generarCotizacionXlsx } = await import('../src/services/cotizacionXlsx.js');
  const { extraerCotizacion } = await import('../src/services/cotizacionFolders.js');
  const [[q]] = await pool.query("SELECT id FROM cotizaciones WHERE numero_cotizacion = '2026-200-AN'");
  const c = await db.obtenerCotizacion(q.id);
  const { buffer, calculo } = await generarCotizacionXlsx({ ...c, cliente: { nombre: c.cliente_nombre, ...c.contacto }, proyecto: c.proyecto_nombre });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const leida = extraerCotizacion(wb.worksheets[0], '2026-200-AN-CLIENTE-OBRA.xlsx');
  assert.equal(leida.numeroCotizacion, '2026-200-AN');
  assert.deepEqual(leida.advertencias, []);
  assert.equal(leida.pie.valorTotal, calculo.total);
});

test('reglas: número repetido, proyecto de otro cliente y cotizaciones que no son borrador', saltar, async () => {
  await assert.rejects(db.guardarBorrador({ ...DATOS, numero: '2026-100-AN' }), (e) => e.codigo === 'DUPLICADA');
  await assert.rejects(db.guardarBorrador({ ...DATOS, numero: '2026-201-AN', proyecto_id: 2 }), (e) => e.codigo === 'DATOS');
  await assert.rejects(db.guardarBorrador({ ...DATOS, numero: '2026-202-AN', proyecto_id: 999 }), (e) => e.codigo === 'DATOS');
  await assert.rejects(db.guardarBorrador({ ...DATOS, numero: '2026-100-AN' }, { id: 1 }), (e) => e.codigo === 'NO_EDITABLE', 'una cotización de SharePoint no se edita');
  await assert.rejects(db.guardarBorrador(DATOS, { id: 9999 }), (e) => e.codigo === 'NO_ENCONTRADA');
  await assert.rejects(db.obtenerCotizacion(9999), (e) => e.codigo === 'NO_ENCONTRADA');
});

test('duplicar: una cotización existente se carga con sus líneas y el m² por caja de la OP', saltar, async () => {
  const buscadas = await db.buscarCotizacionesParaDuplicar('CLIENTE B');
  assert.ok(buscadas.some((b) => b.numero_cotizacion === '2026-632-AA' && b.lineas === 2));
  const c = await db.obtenerCotizacion(3);
  assert.equal(c.estado, 'aprobada');
  assert.equal(c.lineas.length, 2);
  assert.equal(c.lineas[0].m2_por_caja, 1.08, 'sale de la última OP con ese producto y formato');
  assert.equal(c.lineas[0].precio_unitario, 26);
  assert.equal(c.lineas[0].desperdicio_pct, 5);
  assert.equal(c.contacto.cedula, null, 'sin condiciones guardadas usa los datos del cliente');
});

test('el agente no ve los borradores como cotizaciones dadas al cliente', saltar, async () => {
  const { buscarCotizaciones, historialPreciosProducto } = await import('../src/db/queries.js');
  const visibles = await buscarCotizaciones({ cliente: 'CLIENTE A' });
  assert.ok(!visibles.some((q) => q.estado === 'borrador'));
  assert.ok(visibles.some((q) => q.numero_cotizacion === '2026-100-AN'));
  const historial = await historialPreciosProducto({ producto: 'GLOCAL GC 07' });
  assert.ok(!historial.some((h) => Number(h.precio_unitario) === 99), 'el precio del borrador no aparece');
  assert.ok(!historial.some((h) => h.numero_cotizacion === '2026-200-AN'));
});

test('herramienta del agente con la BD real: resumen sin guardar y, al confirmar, un borrador que se vuelve a abrir', saltar, async () => {
  const { crearBorradorCotizacion } = await import('../src/agent/toolsCotizaciones.js');
  const pedido = { cliente: 'CLIENTE A', proyecto: 'OBRA A', vendedor: 'AN', lineas: [{ producto: 'GLOCAL GC 07', acabado: 'NAT', formato: '60X60X9MM', cantidad: 100 }] };
  const antes = (await pool.query("SELECT COUNT(*) AS n FROM cotizaciones WHERE estado = 'borrador'"))[0][0].n;

  const previa = await crearBorradorCotizacion(pedido, { rol: 'administrador', usuarioId: 1 });
  assert.equal(previa.requiereConfirmacion, true);
  assert.equal(previa.resumen.lineas[0].precio_usd, 24, 'último precio dado a CLIENTE A');
  assert.match(previa.resumen.lineas[0].origen_precio, /último precio a este cliente/);
  assert.equal(previa.resumen.lineas[0].cajas, 98, '105 m² con desperdicio en cajas de 1.08 (m² por caja de la OP)');
  assert.equal((await pool.query("SELECT COUNT(*) AS n FROM cotizaciones WHERE estado = 'borrador'"))[0][0].n, antes, 'sin confirmar no se guarda nada');

  const creada = await crearBorradorCotizacion({ ...pedido, numero: previa.resumen.numero, confirmado: true }, { rol: 'administrador', usuarioId: 1 });
  assert.equal(creada.creado, true);
  assert.equal(creada.enlace, `/cotizaciones/${creada.id}`);
  const c = await db.obtenerCotizacion(creada.id);
  assert.equal(c.estado, 'borrador');
  assert.equal(c.numero, previa.resumen.numero);
  assert.equal(c.asesor.nombre, 'Andrea Navarro Mora');
  assert.equal(c.lineas[0].cantidad, 100);
  assert.equal(c.lineas[0].precio_unitario, 24);

  const ambigua = await crearBorradorCotizacion({ ...pedido, lineas: [{ producto: 'GLOCAL GC 07', cantidad: 10 }] }, { rol: 'administrador' });
  assert.equal(ambigua.sin_crear, true, 'sin acabado hay dos líneas (NAT y ST) y se pide aclarar');
  assert.equal(ambigua.problemas[0].candidatas.length, 2);
});
