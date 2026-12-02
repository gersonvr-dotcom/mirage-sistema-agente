// Cliente de solo lectura de Zoho CRM (R3-02). Autenticación OAuth con refresh token de un "Self Client"; la API de Zoho no
// acepta usuario y contraseña. Nada aquí escribe en el CRM: solo hay GET y consultas COQL (SELECT).
//
// Variables de entorno (en .env y en Plesk; nunca en el repositorio):
//   CRM_CLIENT_ID, CRM_CLIENT_SECRET, CRM_REFRESH_TOKEN   credenciales del Self Client
//   CRM_ACCOUNTS_URL   servidor de OAuth de la región (por defecto https://accounts.zoho.com)
//   CRM_API_URL        servidor de la API de la región (por defecto https://www.zohoapis.com)
//   CRM_API_VERSION    versión de la API (por defecto v6)

const CACHE_TTL_MS = 10 * 60 * 1000;
const INDICE_TTL_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 15000;
const MAX_REINTENTOS = 3;
const MAX_PAGINAS_INDICE = 10; // 10 × 200 = 2000 cuentas como máximo
const MAX_CONTACTOS = 5;
const MAX_CANDIDATOS = 5;
const UMBRAL_CANDIDATA = 0.6;

const CAMPOS_CUENTA = ['Account_Name', 'Phone', 'Website', 'Industry', 'Account_Type', 'Owner', 'Parent_Account'];

export class ErrorCrm extends Error {
  constructor(codigo, message) {
    super(message);
    this.codigo = codigo; // no_configurado | autenticacion | limite | respuesta | red
  }
}

// --- Coincidencia tolerante de nombres ---------------------------------------------------------------------------

const PALABRAS_VACIAS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'the', 'and', 'sa', 's', 'a', 'srl', 'ltda', 'ltd', 'inc', 'llc', 'cia', 'co', 'corp']);
const PALABRAS_GENERICAS = new Set([
  'arquitectura', 'arquitecto', 'arquitectos', 'constructora', 'construccion', 'construcciones', 'ingenieria', 'ingenieros',
  'estudio', 'studio', 'taller', 'grupo', 'group', 'desarrollos', 'desarrollo', 'inmobiliaria', 'diseno', 'design',
  'interiores', 'interior', 'consultores', 'consultora',
]);

/** Palabras en minúscula, sin tildes ni signos. */
export function tokensNombre(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Las palabras que distinguen un nombre: sin conectores ni palabras genéricas (arquitectura, constructora…). */
export function tokensDistintivos(texto) {
  const sinVacias = tokensNombre(texto).filter((t) => !PALABRAS_VACIAS.has(t));
  const distintivos = sinVacias.filter((t) => !PALABRAS_GENERICAS.has(t));
  return distintivos.length ? distintivos : sinVacias;
}

const siglas = (tokens) => tokens.map((t) => t[0]).join('');

/**
 * Parecido entre dos nombres, de 0 a 1: 1 = iguales; 0.95 = mismas palabras distintivas; 0.85 = una contiene a la otra;
 * 0.8 = las siglas coinciden ("RM" ~ "Richard Müller"); menos = parecido parcial.
 */
export function puntajeNombre(buscado, candidato) {
  const completoA = tokensNombre(buscado).join(' ');
  const completoB = tokensNombre(candidato).join(' ');
  if (!completoA || !completoB) return 0;
  if (completoA === completoB) return 1;

  const a = tokensDistintivos(buscado);
  const b = tokensDistintivos(candidato);
  if (a.length === 0 || b.length === 0) return 0;
  const enB = new Set(b);
  const comunes = a.filter((t) => enB.has(t)).length;

  if (a.length === b.length && comunes === a.length) return 0.95;
  if (comunes > 0 && (comunes === a.length || comunes === b.length)) return 0.85;
  if (a.length === 1 && a[0].length <= 4 && a[0] === siglas(b)) return 0.8;
  if (b.length === 1 && b[0].length <= 4 && b[0] === siglas(a)) return 0.8;

  // Solo las palabras que no coinciden exactamente pueden contar como prefijo ("construc" ~ "constructora"); si no, se contarían dos veces.
  const porPrefijo = a.filter((t) => !enB.has(t) && t.length >= 4 && b.some((u) => u.length >= 4 && (u.startsWith(t) || t.startsWith(u)))).length;
  const base = (comunes + porPrefijo * 0.5) / Math.max(a.length, b.length);
  return Math.min(0.75, base * 0.8);
}

/** Ordena las cuentas por parecido con el nombre buscado y descarta las que no se parecen. */
export function rankearCuentas(buscado, cuentas) {
  return cuentas
    .map((c) => ({ ...c, puntaje: Math.round(puntajeNombre(buscado, c.nombre) * 100) / 100 }))
    .filter((c) => c.puntaje >= UMBRAL_CANDIDATA)
    .sort((x, y) => y.puntaje - x.puntaje)
    .slice(0, MAX_CANDIDATOS);
}

/** Decide si el mejor candidato es claro o hay que pedir que aclaren: { unica } | { ambiguas } | { ninguna: true }. */
export function decidirCuenta(rankeadas) {
  if (rankeadas.length === 0) return { ninguna: true };
  const [mejor, segundo] = rankeadas;
  if (!segundo) return { unica: mejor };
  if (mejor.puntaje >= 0.95 && segundo.puntaje < 0.85) return { unica: mejor };
  return { ambiguas: rankeadas };
}

// --- Mapeo de los registros de Zoho --------------------------------------------------------------------------------

const texto = (v) => (v === null || v === undefined || v === '' ? null : String(v));
const nombreDeLookup = (v) => (v && typeof v === 'object' ? texto(v.name) : texto(v));

export function mapearCuenta(a) {
  return {
    id: String(a.id),
    nombre: texto(a.Account_Name),
    telefono: texto(a.Phone),
    sitio_web: texto(a.Website),
    industria: texto(a.Industry),
    tipo: texto(a.Account_Type),
    responsable: nombreDeLookup(a.Owner),
    cuenta_padre: nombreDeLookup(a.Parent_Account),
  };
}

export function mapearContacto(c) {
  const completo = texto(c.Full_Name) ?? texto([c.First_Name, c.Last_Name].filter(Boolean).join(' '));
  return {
    nombre: completo,
    cargo: texto(c.Title),
    email: texto(c.Email),
    telefono: texto(c.Phone),
    movil: texto(c.Mobile),
    cuenta: nombreDeLookup(c.Account_Name),
  };
}

// --- Cliente HTTP -------------------------------------------------------------------------------------------------

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fábrica del cliente. `env`, `fetchImpl` y `esperar` se inyectan en las pruebas; en producción se usan los valores del
 * proceso. El token de acceso se guarda hasta que expira (Zoho limita cuántos se pueden pedir por refresh token) y las
 * consultas de solo lectura se guardan en memoria unos minutos para cuidar el límite diario de la API.
 */
export function crearClienteCrm({ env = process.env, fetchImpl = (...args) => fetch(...args), esperar = dormir, ahora = () => Date.now() } = {}) {
  let token = { valor: null, expiraEn: 0 };
  let cache = new Map();
  let indice = { cuentas: null, expiraEn: 0, truncado: false };

  const conf = () => ({
    clientId: env.CRM_CLIENT_ID,
    clientSecret: env.CRM_CLIENT_SECRET,
    refreshToken: env.CRM_REFRESH_TOKEN,
    cuentasUrl: (env.CRM_ACCOUNTS_URL || 'https://accounts.zoho.com').replace(/\/+$/, ''),
    apiUrl: (env.CRM_API_URL || 'https://www.zohoapis.com').replace(/\/+$/, ''),
    version: env.CRM_API_VERSION || 'v6',
  });

  const configurado = () => {
    const c = conf();
    return Boolean(c.clientId && c.clientSecret && c.refreshToken);
  };

  async function obtenerToken() {
    if (token.valor && ahora() < token.expiraEn) return token.valor;
    if (!configurado()) throw new ErrorCrm('no_configurado', 'El CRM no está conectado: faltan las variables CRM_CLIENT_ID, CRM_CLIENT_SECRET y CRM_REFRESH_TOKEN.');
    const c = conf();

    let res;
    try {
      res = await fetchImpl(`${c.cuentasUrl}/oauth/v2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ refresh_token: c.refreshToken, client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token' }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new ErrorCrm('red', `No se pudo contactar al servidor de acceso de Zoho: ${err.message}`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      // Nunca se incluye el cuerpo completo: solo el código de error de Zoho (invalid_client, invalid_code…).
      throw new ErrorCrm('autenticacion', `Zoho rechazó las credenciales del CRM (${data.error ?? res.status}). Revisa CRM_CLIENT_ID, CRM_CLIENT_SECRET, CRM_REFRESH_TOKEN y la región (CRM_ACCOUNTS_URL).`);
    }
    token = { valor: data.access_token, expiraEn: ahora() + Math.max((data.expires_in ?? 3600) - 60, 60) * 1000 };
    return token.valor;
  }

  /** Una petición a la API con renovación de token (401), reintentos con espera (429/5xx) y caché de lecturas. */
  async function pedir(metodo, ruta, { query = {}, cuerpo = null } = {}) {
    const c = conf();
    const url = new URL(`${c.apiUrl}/crm/${c.version}${ruta}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const cuerpoJson = cuerpo ? JSON.stringify(cuerpo) : undefined;

    const clave = `${metodo} ${url.href} ${cuerpoJson ?? ''}`;
    const enCache = cache.get(clave);
    if (enCache && ahora() < enCache.expiraEn) return enCache.valor;

    let tokenRenovado = false;
    let ultimoEstado = null;
    for (let intento = 0; intento < MAX_REINTENTOS; intento++) {
      const accessToken = await obtenerToken();
      let res;
      try {
        res = await fetchImpl(url, {
          method: metodo,
          headers: { Authorization: `Zoho-oauthtoken ${accessToken}`, 'Content-Type': 'application/json' },
          body: cuerpoJson,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        if (intento === MAX_REINTENTOS - 1) throw new ErrorCrm('red', `No se pudo contactar al CRM: ${err.message}`);
        await esperar(500 * 2 ** intento);
        continue;
      }
      ultimoEstado = res.status;

      if (res.status === 401 && !tokenRenovado) {
        token = { valor: null, expiraEn: 0 };
        tokenRenovado = true;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        if (intento < MAX_REINTENTOS - 1) {
          await esperar(1000 * 2 ** intento);
          continue;
        }
        throw new ErrorCrm(res.status === 429 ? 'limite' : 'respuesta', res.status === 429 ? 'Zoho limitó las consultas (límite de la API del plan). Intenta de nuevo en unos minutos.' : `Zoho respondió con un error ${res.status}.`);
      }

      let valor;
      if (res.status === 204) valor = { data: [], info: {} }; // Zoho responde 204 sin cuerpo cuando no hay resultados
      else {
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          const motivo = data?.code ?? data?.message ?? res.status;
          throw new ErrorCrm(res.status === 401 || res.status === 403 ? 'autenticacion' : 'respuesta', `Zoho respondió ${res.status} (${motivo}).${res.status === 403 ? ' Puede faltar un permiso (scope) en el Self Client.' : ''}`);
        }
        valor = data ?? { data: [], info: {} };
      }
      cache.set(clave, { valor, expiraEn: ahora() + CACHE_TTL_MS });
      return valor;
    }
    throw new ErrorCrm('respuesta', `Zoho no respondió correctamente (${ultimoEstado ?? 'sin respuesta'}).`);
  }

  /** Todas las cuentas (solo id y nombre) para comparar nombres aquí, con tope y caché de 30 minutos. */
  async function indiceCuentas() {
    if (indice.cuentas && ahora() < indice.expiraEn) return indice;
    const cuentas = [];
    let truncado = false;
    for (let pagina = 1; pagina <= MAX_PAGINAS_INDICE; pagina++) {
      const r = await pedir('GET', '/Accounts', { query: { fields: 'Account_Name', per_page: 200, page: pagina } });
      for (const a of r.data ?? []) cuentas.push({ id: String(a.id), nombre: texto(a.Account_Name) });
      if (!r.info?.more_records) break;
      if (pagina === MAX_PAGINAS_INDICE) truncado = true;
    }
    indice = { cuentas, expiraEn: ahora() + INDICE_TTL_MS, truncado };
    return indice;
  }

  /**
   * Cuentas que se parecen al nombre dado, de la más parecida a la menos. Primero busca por palabra (barato y preciso);
   * si no hay un candidato claro, compara contra el índice completo de nombres (siglas, variantes, errores de tipeo).
   */
  async function buscarCuentas(nombre) {
    const palabras = tokensDistintivos(nombre).filter((t) => t.length >= 2).slice(0, 3);
    const porId = new Map();
    for (const word of palabras) {
      const r = await pedir('GET', '/Accounts/search', { query: { word, fields: CAMPOS_CUENTA.join(','), per_page: 20 } });
      for (const a of r.data ?? []) porId.set(String(a.id), mapearCuenta(a));
    }
    let rankeadas = rankearCuentas(nombre, [...porId.values()]);

    if (!rankeadas.length || rankeadas[0].puntaje < 0.85) {
      const { cuentas } = await indiceCuentas();
      const extra = rankearCuentas(nombre, cuentas).filter((c) => !porId.has(c.id));
      if (extra.length) {
        // El índice solo trae el nombre: se completan los datos de las que entran al resultado.
        const completas = [];
        for (const e of extra) {
          const r = await pedir('GET', `/Accounts/${e.id}`, { query: { fields: CAMPOS_CUENTA.join(',') } });
          if (r.data?.[0]) completas.push(mapearCuenta(r.data[0]));
        }
        rankeadas = rankearCuentas(nombre, [...porId.values(), ...completas]);
      }
    }
    return rankeadas;
  }

  /** Hasta 5 contactos de una cuenta (COQL de solo lectura). */
  async function contactosDeCuenta(cuentaId) {
    if (!/^\d+$/.test(String(cuentaId))) throw new ErrorCrm('respuesta', 'Identificador de cuenta inválido.');
    const r = await pedir('POST', '/coql', {
      cuerpo: { select_query: `select Full_Name, First_Name, Last_Name, Title, Email, Phone, Mobile, Account_Name from Contacts where Account_Name = '${cuentaId}' limit ${MAX_CONTACTOS}` },
    });
    return (r.data ?? []).slice(0, MAX_CONTACTOS).map(mapearContacto);
  }

  /** Hasta 5 contactos cuyo nombre coincide con el texto (búsqueda por palabra de Zoho). */
  async function buscarContactosPorNombre(persona) {
    const r = await pedir('GET', '/Contacts/search', { query: { word: persona, per_page: MAX_CONTACTOS } });
    return (r.data ?? []).slice(0, MAX_CONTACTOS).map(mapearContacto);
  }

  /** Comprueba credenciales y permisos con una consulta mínima (Configuración → Probar conexión). */
  async function probarConexion() {
    if (!configurado()) return { ok: false, codigo: 'no_configurado', mensaje: 'Faltan las variables CRM_CLIENT_ID, CRM_CLIENT_SECRET y CRM_REFRESH_TOKEN.' };
    try {
      const r = await pedir('GET', '/Accounts', { query: { fields: 'Account_Name', per_page: 1 } });
      const hayCuentas = (r.data ?? []).length > 0;
      return { ok: true, mensaje: hayCuentas ? 'Conexión correcta: el CRM respondió y se pueden leer cuentas.' : 'Conexión correcta, pero el CRM no devolvió cuentas (¿está vacío o falta el permiso de cuentas?).' };
    } catch (err) {
      if (err instanceof ErrorCrm) return { ok: false, codigo: err.codigo, mensaje: err.message };
      throw err;
    }
  }

  const reiniciar = () => {
    token = { valor: null, expiraEn: 0 };
    cache = new Map();
    indice = { cuentas: null, expiraEn: 0, truncado: false };
  };

  return { configurado, buscarCuentas, contactosDeCuenta, buscarContactosPorNombre, probarConexion, reiniciar };
}

// Instancia compartida que usan el agente y Configuración. Las pruebas la reemplazan con usarClienteCrm().
let compartido = crearClienteCrm();
export const clienteCrm = () => compartido;
export function usarClienteCrm(cliente) {
  compartido = cliente ?? crearClienteCrm();
}
