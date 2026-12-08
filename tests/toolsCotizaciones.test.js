import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearBorradorCotizacion } from '../src/agent/toolsCotizaciones.js';
import { ejecutarTool, TOOL_DEFINITIONS } from '../src/agent/tools.js';
import { ErrorCotizacion } from '../src/db/cotizaciones.js';

const ADMIN = { rol: 'administrador', usuarioId: 7 };
const CLIENTE = { id: 1, nombre: 'LHC', telefono: '2222-0000', ruc_nit: '3-101-111', email: 'lhc@example.test' };
const PROYECTO = { id: 10, cliente_id: 1, nombre: 'GE 5 ZAPOTAL' };
const ELYSIAN = { fabrica: 'MIRAGE', linea_catalogo: 'ELYSIAN', cod_color: 'EY 01', acabado: 'SP R9', formato: '120X120X9', unidad: 'M2', veces: 4, ultima: '2026-11-05', m2_por_caja: 2.88 };

function deps(sobre = {}) {
  const llamadas = { guardar: [] };
  const base = {
    listarClientes: async () => [CLIENTE],
    listarProyectos: async () => [PROYECTO],
    buscarCatalogo: async () => [ELYSIAN],
    sugerirPrecios: async ({ lineas }) => lineas.map(() => ({ origen: 'cliente', precio: 59, fecha: '2026-11-05', numero_cotizacion: '2026-972-AN' })),
    existeNumero: async () => false,
    vendedoresConocidos: async () => [{ siglas: 'AN' }, { siglas: 'AA' }],
    sugerirNumero: async ({ anio, vendedor }) => ({ numero: `${anio}-1000-${vendedor}` }),
    guardarBorrador: async (datos, opc) => { llamadas.guardar.push({ datos, opc }); return { id: 351 }; },
    hoy: () => new Date('2026-12-02T12:00:00Z'),
  };
  return { ...base, ...sobre, llamadas };
}
const PEDIDO = { cliente: 'LHC', proyecto: 'ZAPOTAL', vendedor: 'an', lineas: [{ producto: 'ELYSIAN EY 01', acabado: 'SP R9', formato: '120X120X9', cantidad: 100 }] };

test('sin confirmar: devuelve el resumen con precio, origen y totales y NO guarda nada', async () => {
  const d = deps();
  const r = await crearBorradorCotizacion(PEDIDO, ADMIN, d);
  assert.equal(r.requiereConfirmacion, true);
  assert.equal(d.llamadas.guardar.length, 0);
  assert.equal(r.resumen.numero, '2026-1000-AN');
  assert.equal(r.resumen.cliente, 'LHC');
  assert.equal(r.resumen.proyecto, 'GE 5 ZAPOTAL');
  assert.equal(r.resumen.asesor, 'Andrea Navarro Mora');
  const l = r.resumen.lineas[0];
  assert.deepEqual([l.cajas, l.m2_finales, l.precio_usd, l.importe_usd], [37, 106.56, 59, 6287.04]);
  assert.match(l.origen_precio, /último precio a este cliente \(2026-11-05, 2026-972-AN\)/);
  assert.equal(r.resumen.totales_usd.total, 7104.36); // 6287.04 + IVA 13%
  assert.match(r.mensaje, /"numero": "2026-1000-AN"/);
});

test('confirmado: guarda el borrador con los datos validados y devuelve el enlace', async () => {
  const d = deps();
  const r = await crearBorradorCotizacion({ ...PEDIDO, numero: '2026-1000-AN', confirmado: true, descuento_pct: 5, transporte: 100, notas: ['ENTREGA INMEDIATA, STOCK'] }, ADMIN, d);
  assert.equal(r.creado, true);
  assert.equal(r.enlace, '/cotizaciones/351');
  assert.equal(d.llamadas.guardar.length, 1);
  const { datos, opc } = d.llamadas.guardar[0];
  assert.equal(opc.usuarioId, 7);
  assert.equal(datos.numero, '2026-1000-AN');
  assert.equal(datos.cliente_id, 1);
  assert.equal(datos.proyecto_id, 10);
  assert.equal(datos.descuento_pct, 5);
  assert.deepEqual(datos.notas, ['ENTREGA INMEDIATA, STOCK']);
  assert.equal(datos.contacto.cedula, '3-101-111');
  assert.equal(datos.asesor.nombre, 'Andrea Navarro Mora');
  assert.equal(datos.lineas[0].precio_unitario, 59);
  assert.equal(datos.lineas[0].m2_por_caja, 2.88);
});

test('solo administradores: un operador no crea ni ve nada', async () => {
  const d = deps();
  const r = await crearBorradorCotizacion({ ...PEDIDO, confirmado: true }, { rol: 'operador', usuarioId: 2 }, d);
  assert.equal(r.error, 'sin_permiso');
  assert.equal(d.llamadas.guardar.length, 0);
  assert.equal((await ejecutarTool('crear_borrador_cotizacion', PEDIDO, { rol: 'operador' })).error, 'sin_permiso');
});

test('pide lo que falta en vez de inventarlo: cliente, líneas, vendedor, proyecto, cantidad', async () => {
  assert.match((await crearBorradorCotizacion({ lineas: PEDIDO.lineas }, ADMIN, deps())).mensaje, /Falta el cliente/);
  assert.match((await crearBorradorCotizacion({ cliente: 'LHC' }, ADMIN, deps())).mensaje, /Faltan las líneas/);
  const sinVend = await crearBorradorCotizacion({ ...PEDIDO, vendedor: undefined }, ADMIN, deps());
  assert.equal(sinVend.falta, 'vendedor');
  assert.deepEqual(sinVend.vendedores_conocidos, ['AN', 'AA']);
  const varios = await crearBorradorCotizacion({ ...PEDIDO, proyecto: undefined }, ADMIN, deps({ listarProyectos: async () => [PROYECTO, { id: 11, cliente_id: 1, nombre: 'OTRA' }] }));
  assert.match(varios.mensaje, /2 proyectos/);
  assert.deepEqual(varios.opciones, ['GE 5 ZAPOTAL', 'OTRA']);
  const sinCant = await crearBorradorCotizacion({ ...PEDIDO, lineas: [{ producto: 'ELYSIAN', cantidad: 0 }] }, ADMIN, deps());
  assert.match(sinCant.problemas[0].problema, /cantidad/);
});

test('un cliente con un solo proyecto no necesita que se indique; uno inexistente o ambiguo se aclara', async () => {
  const r = await crearBorradorCotizacion({ ...PEDIDO, proyecto: undefined }, ADMIN, deps());
  assert.equal(r.resumen.proyecto, 'GE 5 ZAPOTAL');
  const inexistente = await crearBorradorCotizacion({ ...PEDIDO, proyecto: 'NO EXISTE' }, ADMIN, deps());
  assert.match(inexistente.mensaje, /No se encontró ningún proyecto/);
  const clientes = await crearBorradorCotizacion(PEDIDO, ADMIN, deps({ listarClientes: async () => [CLIENTE, { ...CLIENTE, id: 2, nombre: 'LHC INTERNACIONAL' }, { ...CLIENTE, id: 3, nombre: 'ALHCO' }] }));
  assert.equal(clientes.resumen.cliente, 'LHC', 'si hay un nombre exacto se usa aunque otros contengan el texto');
  const ambiguo = await crearBorradorCotizacion({ ...PEDIDO, cliente: 'LH' }, ADMIN, deps({ listarClientes: async () => [CLIENTE, { ...CLIENTE, id: 2, nombre: 'LHC INTERNACIONAL' }] }));
  assert.deepEqual(ambiguo.opciones, ['LHC', 'LHC INTERNACIONAL']);
});

test('líneas: no encontrada y ambigua se devuelven sin crear nada; las duplicadas por fábrica se unifican', async () => {
  const d = deps({ buscarCatalogo: async () => [] });
  const r = await crearBorradorCotizacion({ ...PEDIDO, confirmado: true }, ADMIN, d);
  assert.equal(r.sin_crear, true);
  assert.match(r.problemas[0].problema, /No hay ninguna línea ya cotizada/);
  assert.equal(d.llamadas.guardar.length, 0);

  const amb = await crearBorradorCotizacion(PEDIDO, ADMIN, deps({ buscarCatalogo: async () => [ELYSIAN, { ...ELYSIAN, acabado: 'ST R11' }] }));
  assert.equal(amb.problemas[0].candidatas.length, 2);

  const dup = await crearBorradorCotizacion(PEDIDO, ADMIN, deps({ buscarCatalogo: async () => [ELYSIAN, { ...ELYSIAN, fabrica: 'VITACER', veces: 1 }] }));
  assert.equal(dup.requiereConfirmacion, true, 'la misma línea con otra fábrica no es ambigüedad');
  assert.equal(dup.resumen.lineas[0].fila, 1);
});

test('precios: un promedio se advierte, sin historial queda sin precio y el que indique el usuario manda', async () => {
  const prom = await crearBorradorCotizacion(PEDIDO, ADMIN, deps({ sugerirPrecios: async () => [{ origen: 'promedio', precio: 55, n: 3, minimo: 50, maximo: 60, desde: '2026-08-01' }] }));
  assert.match(prom.resumen.lineas[0].origen_precio, /promedio de 3.*revisar/);
  assert.ok(prom.resumen.advertencias.some((a) => /promedio/.test(a)));

  const sin = await crearBorradorCotizacion(PEDIDO, ADMIN, deps({ sugerirPrecios: async () => [{ origen: 'sin_precio', precio: null }] }));
  assert.equal(sin.resumen.lineas[0].precio_usd, null);
  assert.ok(sin.resumen.advertencias.some((a) => /sin precio/.test(a)));
  assert.equal(sin.resumen.totales_usd.total, 0);

  const mano = await crearBorradorCotizacion({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], precio_unitario: 40 }] }, ADMIN, deps());
  assert.equal(mano.resumen.lineas[0].precio_usd, 40);
  assert.match(mano.resumen.lineas[0].origen_precio, /indicado por el usuario/);
});

test('número: uno que ya existe se rechaza; vendedor sin asesor cargado se advierte', async () => {
  const rep = await crearBorradorCotizacion({ ...PEDIDO, numero: '2026-100-AN' }, ADMIN, deps({ existeNumero: async () => true }));
  assert.match(rep.mensaje, /Ya existe la cotización 2026-100-AN/);
  const sinAsesor = await crearBorradorCotizacion({ ...PEDIDO, vendedor: 'ZZ' }, ADMIN, deps());
  assert.ok(sinAsesor.resumen.advertencias.some((a) => /ZZ.*asesor/.test(a)));
});

test('un error de la base (número repetido en el último momento) se explica y no rompe el chat', async () => {
  const d = deps({ guardarBorrador: async () => { throw new ErrorCotizacion('DUPLICADA', 'Ya existe la cotización 2026-1000-AN.'); } });
  const r = await crearBorradorCotizacion({ ...PEDIDO, confirmado: true }, ADMIN, d);
  assert.equal(r.sin_crear, true);
  assert.equal(r.error, 'DUPLICADA');
  const d2 = deps({ guardarBorrador: async () => { throw new TypeError('bug'); } });
  await assert.rejects(crearBorradorCotizacion({ ...PEDIDO, confirmado: true }, ADMIN, d2), TypeError);
});

test('la herramienta está declarada para el modelo con sus campos obligatorios', () => {
  const t = TOOL_DEFINITIONS.find((x) => x.name === 'crear_borrador_cotizacion');
  assert.ok(t);
  assert.deepEqual(t.parametersJsonSchema.required, ['cliente', 'lineas']);
  assert.deepEqual(t.parametersJsonSchema.properties.lineas.items.required, ['producto', 'cantidad']);
});
