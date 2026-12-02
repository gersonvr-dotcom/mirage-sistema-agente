import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { crearClienteCrm, usarClienteCrm, ErrorCrm, puntajeNombre, decidirCuenta, rankearCuentas, mapearContacto } from '../src/services/crm.js';
import { buscarCuentaCrm, buscarContactosCrm } from '../src/agent/toolsCrm.js';
import { ejecutarTool, TOOL_DEFINITIONS } from '../src/agent/tools.js';
import { ocultarDatosCrm, RESULTADO_OMITIDO } from '../src/agent/privacidadCrm.js';

afterEach(() => usarClienteCrm(null));

const ENV = { CRM_CLIENT_ID: 'id-prueba', CRM_CLIENT_SECRET: 'secreto-de-prueba', CRM_REFRESH_TOKEN: 'refresh-de-prueba' };
const sinEspera = async () => {};

/** Zoho de mentira: `manejar(url, opciones)` devuelve { status, json }. Registra las llamadas. */
function zohoFalso(manejar) {
  const llamadas = [];
  const f = async (url, opciones = {}) => {
    const u = new URL(String(url));
    llamadas.push({ url: u, metodo: opciones.method ?? 'GET', cuerpo: opciones.body, cabeceras: opciones.headers });
    const r = u.pathname === '/oauth/v2/token' && !manejar.token ? { status: 200, json: { access_token: `tok-${llamadas.length}`, expires_in: 3600 } } : await manejar(u, opciones, llamadas);
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, json: async () => r.json ?? {} };
  };
  f.llamadas = llamadas;
  return f;
}

const crear = (manejar, extra = {}) => {
  const fetchImpl = zohoFalso(manejar);
  return { fetchImpl, crm: crearClienteCrm({ env: ENV, fetchImpl, esperar: sinEspera, ...extra }) };
};

const CUENTA_RM = { id: '1111', Account_Name: 'Richard Müller Arquitectos', Phone: '2222-0000', Website: 'rm.example', Industry: 'Arquitectura', Account_Type: 'Cliente', Owner: { name: 'Ana Vendedora' }, Parent_Account: null };

// --- Coincidencia de nombres ---

test('puntajeNombre: siglas, variantes y nombres distintos', () => {
  assert.equal(puntajeNombre('Richard Müller Arquitectos', 'richard muller arquitectos'), 1);
  assert.ok(puntajeNombre('RM Arquitectura', 'Richard Müller Arquitectos') >= 0.8, 'RM ~ Richard Müller');
  assert.ok(puntajeNombre('Muller Arquitectura', 'Richard Müller Arquitectos') >= 0.85, 'un apellido contenido');
  assert.ok(puntajeNombre('RM Arquitectura', 'Constructora Barrantes S.A.') < 0.6);
  assert.ok(puntajeNombre('Casa Konstantin', 'Casa Elle') < 0.6, 'solo comparten una palabra suelta');
  assert.equal(puntajeNombre('', 'X'), 0);
});

test('rankearCuentas y decidirCuenta: única, ambigua y ninguna', () => {
  const cuentas = [{ nombre: 'Richard Müller Arquitectos' }, { nombre: 'Constructora Barrantes' }];
  const rank = rankearCuentas('RM Arquitectura', cuentas);
  assert.equal(rank.length, 1);
  assert.equal(decidirCuenta(rank).unica.nombre, 'Richard Müller Arquitectos');
  assert.deepEqual(decidirCuenta([]), { ninguna: true });
  const dos = rankearCuentas('Muller', [{ nombre: 'Richard Muller' }, { nombre: 'Ana Muller' }]);
  assert.equal(decidirCuenta(dos).ambiguas.length, 2);
});

// --- Cliente HTTP ---

test('sin credenciales: no_configurado y probarConexion lo dice sin llamar a Zoho', async () => {
  const fetchImpl = zohoFalso(() => ({}));
  const crm = crearClienteCrm({ env: {}, fetchImpl });
  assert.equal(crm.configurado(), false);
  await assert.rejects(crm.buscarCuentas('X'), (e) => e instanceof ErrorCrm && e.codigo === 'no_configurado');
  const p = await crm.probarConexion();
  assert.equal(p.ok, false);
  assert.equal(p.codigo, 'no_configurado');
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('el token se pide una vez y las lecturas iguales salen de la caché hasta que vence', async () => {
  let t = 0;
  const { fetchImpl, crm } = crear(() => ({ json: { data: [CUENTA_RM], info: {} } }), { ahora: () => t });
  await crm.buscarCuentas('Richard Müller Arquitectos');
  const trasPrimera = fetchImpl.llamadas.length;
  await crm.buscarCuentas('Richard Müller Arquitectos');
  assert.equal(fetchImpl.llamadas.length, trasPrimera, 'la segunda consulta igual no llama a Zoho');
  assert.equal(fetchImpl.llamadas.filter((l) => l.url.pathname === '/oauth/v2/token').length, 1);
  t += 11 * 60 * 1000;
  await crm.buscarCuentas('Richard Müller Arquitectos');
  assert.ok(fetchImpl.llamadas.length > trasPrimera, 'vencida la caché vuelve a consultar');
  assert.ok(fetchImpl.llamadas.every((l) => l.url.pathname === '/oauth/v2/token' || l.cabeceras.Authorization.startsWith('Zoho-oauthtoken ')));
});

test('un 401 renueva el token y reintenta; un 429 reintenta con espera', async () => {
  let intentos = 0;
  const { fetchImpl, crm } = crear((u) => {
    intentos++;
    if (intentos === 1) return { status: 401, json: { code: 'INVALID_TOKEN' } };
    if (intentos === 2) return { status: 429, json: {} };
    return { json: { data: [CUENTA_RM], info: {} } };
  });
  const r = await crm.buscarCuentas('Richard Müller Arquitectos');
  assert.equal(r[0].nombre, 'Richard Müller Arquitectos');
  assert.equal(fetchImpl.llamadas.filter((l) => l.url.pathname === '/oauth/v2/token').length, 2, 'se pidió un token nuevo tras el 401');
});

test('429 persistente da el error de límite; credenciales rechazadas no filtran el secreto', async () => {
  const limitado = crear(() => ({ status: 429, json: {} })).crm;
  await assert.rejects(limitado.buscarCuentas('X Y'), (e) => e.codigo === 'limite');

  const fetchImpl = zohoFalso(() => ({}));
  fetchImpl.llamadas; // el manejo del token se sustituye:
  const malo = crearClienteCrm({
    env: ENV,
    fetchImpl: async () => ({ status: 400, ok: false, json: async () => ({ error: 'invalid_client' }) }),
    esperar: sinEspera,
  });
  await assert.rejects(malo.buscarCuentas('X Y'), (e) => {
    assert.equal(e.codigo, 'autenticacion');
    assert.match(e.message, /invalid_client/);
    assert.ok(!e.message.includes('secreto-de-prueba') && !e.message.includes('refresh-de-prueba'));
    return true;
  });
});

test('204 sin resultados se trata como lista vacía', async () => {
  const { crm } = crear((u) => (u.pathname.endsWith('/Accounts/search') ? { status: 204 } : { json: { data: [], info: {} } }));
  assert.deepEqual(await crm.buscarCuentas('Nada Parecido'), []);
});

test('"RM Arquitectura" encuentra "Richard Müller Arquitectos" por siglas usando el índice de nombres', async () => {
  const { fetchImpl, crm } = crear((u) => {
    if (u.pathname.endsWith('/Accounts/search')) return { status: 204 }; // la palabra "rm" no aparece en el nombre
    if (u.pathname.endsWith('/Accounts/1111')) return { json: { data: [CUENTA_RM] } };
    if (u.pathname.endsWith('/Accounts')) return { json: { data: [{ id: '1111', Account_Name: 'Richard Müller Arquitectos' }, { id: '2222', Account_Name: 'Constructora Barrantes' }], info: { more_records: false } } };
    return { status: 404, json: {} };
  });
  const r = await crm.buscarCuentas('RM Arquitectura');
  assert.equal(r.length, 1);
  assert.equal(r[0].nombre, 'Richard Müller Arquitectos');
  assert.equal(r[0].telefono, '2222-0000');
  assert.equal(r[0].responsable, 'Ana Vendedora');
  assert.ok(fetchImpl.llamadas.every((l) => l.metodo === 'GET' || l.url.pathname.endsWith('/coql') || l.url.pathname === '/oauth/v2/token'));
});

test('contactos de una cuenta: COQL de solo lectura, máximo 5, y se rechaza un id raro', async () => {
  const contactos = Array.from({ length: 7 }, (_, i) => ({ Full_Name: `Persona ${i}`, Title: 'Gerente', Email: `p${i}@x.com`, Phone: '1', Mobile: '2', Account_Name: { id: '1111', name: 'Richard Müller Arquitectos' } }));
  const { fetchImpl, crm } = crear(() => ({ json: { data: contactos } }));
  const r = await crm.contactosDeCuenta('1111');
  assert.equal(r.length, 5);
  assert.deepEqual(r[0], { nombre: 'Persona 0', cargo: 'Gerente', email: 'p0@x.com', telefono: '1', movil: '2', cuenta: 'Richard Müller Arquitectos' });
  const consulta = JSON.parse(fetchImpl.llamadas.at(-1).cuerpo).select_query;
  assert.match(consulta, /^select .* from Contacts where Account_Name = '1111' limit 5$/);
  await assert.rejects(crm.contactosDeCuenta("1' or '1'='1"), (e) => e instanceof ErrorCrm);
  assert.equal(mapearContacto({ First_Name: 'Ana', Last_Name: 'Mora' }).nombre, 'Ana Mora');
});

test('probarConexion: correcta, y con permiso faltante explica qué revisar', async () => {
  const bien = crear(() => ({ json: { data: [{ id: '1', Account_Name: 'X' }] } })).crm;
  assert.deepEqual(await bien.probarConexion(), { ok: true, mensaje: 'Conexión correcta: el CRM respondió y se pueden leer cuentas.' });
  const sinPermiso = crear(() => ({ status: 403, json: { code: 'OAUTH_SCOPE_MISMATCH' } })).crm;
  const r = await sinPermiso.probarConexion();
  assert.equal(r.ok, false);
  assert.match(r.mensaje, /scope/);
});

// --- Herramientas del agente (con un cliente de CRM de mentira) ---

function crmDeMentira(sobre = {}) {
  return {
    configurado: () => true,
    buscarCuentas: async () => [],
    contactosDeCuenta: async () => [],
    buscarContactosPorNombre: async () => [],
    ...sobre,
  };
}
const cuenta = (nombre, puntaje) => ({ id: '1111', nombre, telefono: '1', sitio_web: null, industria: null, tipo: null, responsable: null, cuenta_padre: null, puntaje });

test('herramientas: CRM sin conectar responde crm_no_configurado (el agente lo dice sin inventar)', async () => {
  usarClienteCrm(crmDeMentira({ configurado: () => false }));
  assert.equal((await buscarCuentaCrm({ nombre: 'RM' })).error, 'crm_no_configurado');
  assert.equal((await buscarContactosCrm({ cuenta: 'RM' })).error, 'crm_no_configurado');
});

test('herramientas: coincidencia aproximada única, con contactos y sin el id interno', async () => {
  usarClienteCrm(crmDeMentira({
    buscarCuentas: async () => [cuenta('Richard Müller Arquitectos', 0.8)],
    contactosDeCuenta: async (id) => { assert.equal(id, '1111'); return [{ nombre: 'Richard Müller', cargo: 'Socio', email: 'r@rm.com', telefono: '1', movil: null, cuenta: 'Richard Müller Arquitectos' }]; },
  }));
  const c = await ejecutarTool('buscar_contactos_crm', { cuenta: 'RM Arquitectura' }, { rol: 'operador' });
  assert.equal(c.coincidencia, 'aproximada');
  assert.equal(c.cuenta, 'Richard Müller Arquitectos');
  assert.equal(c.contactos[0].email, 'r@rm.com');
  const a = await ejecutarTool('buscar_cuenta_crm', { nombre: 'RM Arquitectura' }, { rol: 'operador' });
  assert.equal(a.encontrada, true);
  assert.equal(a.cuenta.id, undefined);
  assert.equal(a.cuenta.puntaje, undefined);
});

test('herramientas: ambigua, ninguna, sin contactos y filtro por persona', async () => {
  usarClienteCrm(crmDeMentira({ buscarCuentas: async () => [cuenta('Ana Muller', 0.85), cuenta('Richard Muller', 0.85)] }));
  const amb = await buscarContactosCrm({ cuenta: 'Muller' });
  assert.equal(amb.ambiguo, true);
  assert.equal(amb.candidatos.length, 2);

  usarClienteCrm(crmDeMentira());
  const ninguna = await buscarCuentaCrm({ nombre: 'Inexistente' });
  assert.equal(ninguna.encontrada, false);
  assert.match(ninguna.mensaje, /no inventes/i);

  usarClienteCrm(crmDeMentira({
    buscarCuentas: async () => [cuenta('Acme', 1)],
    contactosDeCuenta: async () => [{ nombre: 'Ana Mora', cargo: null, email: 'a@acme.com', telefono: null, movil: null, cuenta: 'Acme' }],
  }));
  assert.equal((await buscarContactosCrm({ cuenta: 'Acme', persona: 'Ana' })).contactos.length, 1);
  const otra = await buscarContactosCrm({ cuenta: 'Acme', persona: 'Pedro' });
  assert.deepEqual(otra.contactos, []);
  assert.match(otra.mensaje, /no inventes/i);
  assert.match((await buscarContactosCrm({})).error, /Indica/);
});

test('herramientas: un error del CRM se traduce a un mensaje y no rompe el chat', async () => {
  usarClienteCrm(crmDeMentira({ buscarCuentas: async () => { throw new ErrorCrm('limite', 'Zoho limitó las consultas.'); } }));
  const r = await buscarContactosCrm({ cuenta: 'X' });
  assert.equal(r.error, 'crm_error');
  assert.match(r.mensaje, /limitó/);
  usarClienteCrm(crmDeMentira({ buscarCuentas: async () => { throw new TypeError('bug'); } }));
  await assert.rejects(buscarCuentaCrm({ nombre: 'X' }), TypeError, 'los errores que no son del CRM no se esconden');
});

test('las dos herramientas están declaradas para el modelo', () => {
  const nombres = TOOL_DEFINITIONS.map((t) => t.name);
  assert.ok(nombres.includes('buscar_cuenta_crm') && nombres.includes('buscar_contactos_crm'));
});

// --- Privacidad del historial ---

test('el historial guardado no lleva los resultados del CRM (Gemini)', () => {
  const historial = [
    { role: 'user', parts: [{ text: '¿contacto de RM?' }] },
    { role: 'model', parts: [{ functionCall: { name: 'buscar_contactos_crm', args: { cuenta: 'RM' } } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'buscar_contactos_crm', response: { result: { contactos: [{ email: 'secreto@rm.com' }] } } } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'consultar_op', response: { result: [{ cliente: 'X' }] } } }] },
  ];
  const copia = ocultarDatosCrm('gemini', historial);
  assert.ok(!JSON.stringify(copia).includes('secreto@rm.com'));
  assert.deepEqual(copia[2].parts[0].functionResponse.response.result, RESULTADO_OMITIDO);
  assert.deepEqual(copia[3], historial[3], 'otras herramientas no se tocan');
  assert.ok(JSON.stringify(historial).includes('secreto@rm.com'), 'no muta el original');
});

test('el historial guardado no lleva los resultados del CRM (Claude)', () => {
  const historial = [
    { role: 'user', content: '¿contacto de RM?' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'buscar_contactos_crm', input: {} }, { type: 'tool_use', id: 't2', name: 'consultar_op', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: JSON.stringify({ contactos: [{ email: 'secreto@rm.com' }] }) }, { type: 'tool_result', tool_use_id: 't2', content: '[{"cliente":"X"}]' }] },
  ];
  const copia = ocultarDatosCrm('claude', historial);
  assert.ok(!JSON.stringify(copia).includes('secreto@rm.com'));
  assert.equal(copia[2].content[1].content, '[{"cliente":"X"}]');
  assert.deepEqual(JSON.parse(copia[2].content[0].content), RESULTADO_OMITIDO);
});
