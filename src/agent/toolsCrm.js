import { clienteCrm, ErrorCrm, decidirCuenta, tokensNombre } from '../services/crm.js';

export const TOOLS_CRM = ['buscar_cuenta_crm', 'buscar_contactos_crm'];

const NO_CONECTADO = {
  error: 'crm_no_configurado',
  mensaje:
    'El CRM (Zoho) todavía no está conectado en este sistema. Díselo al usuario en una frase; no inventes datos de contacto y ofrécele las OPs y proyectos del cliente, que sí están.',
};

function resultadoDeError(err) {
  if (!(err instanceof ErrorCrm)) throw err;
  if (err.codigo === 'no_configurado') return NO_CONECTADO;
  return {
    error: 'crm_error',
    mensaje: `No se pudo consultar el CRM: ${err.message} Explícaselo al usuario en una frase y no intentes otra ruta para obtener el dato.`,
  };
}

// Lo que se le muestra al modelo de una cuenta: sin el id interno de Zoho ni el puntaje de parecido.
const vistaCuenta = ({ id, puntaje, ...resto }) => resto;

/** Resuelve la cuenta del CRM que corresponde al nombre dado, o devuelve el resultado que se le muestra al modelo. */
async function resolverCuenta(nombre) {
  const decision = decidirCuenta(await clienteCrm().buscarCuentas(nombre));
  if (decision.ninguna) {
    return { respuesta: { encontrada: false, mensaje: `No hay ninguna cuenta parecida a "${nombre}" en el CRM. Díselo al usuario y no inventes datos.` } };
  }
  if (decision.ambiguas) {
    return {
      respuesta: {
        ambiguo: true,
        mensaje: `Hay ${decision.ambiguas.length} cuentas del CRM que se parecen a "${nombre}". Muéstrale esta lista al usuario y pídele que aclare cuál.`,
        candidatos: decision.ambiguas.map(({ nombre: n, industria, tipo, sitio_web }) => ({ nombre: n, industria, tipo, sitio_web })),
      },
    };
  }
  const cuenta = decision.unica;
  return { cuenta, coincidencia: cuenta.puntaje >= 0.95 ? 'exacta' : 'aproximada' };
}

export async function buscarCuentaCrm({ nombre } = {}) {
  if (!nombre?.trim()) return { error: 'Indica el nombre de la cuenta (empresa o cliente) que quieres buscar.' };
  if (!clienteCrm().configurado()) return NO_CONECTADO;
  try {
    const r = await resolverCuenta(nombre);
    if (r.respuesta) return r.respuesta;
    return { encontrada: true, nombre_buscado: nombre, coincidencia: r.coincidencia, cuenta: vistaCuenta(r.cuenta) };
  } catch (err) {
    return resultadoDeError(err);
  }
}

const contieneTodas = (nombreCompleto, persona) => {
  const tokens = new Set(tokensNombre(nombreCompleto));
  return tokensNombre(persona).every((t) => tokens.has(t));
};

export async function buscarContactosCrm({ cuenta, persona } = {}) {
  if (!cuenta?.trim() && !persona?.trim()) return { error: 'Indica la cuenta (empresa) y/o el nombre de la persona.' };
  const crm = clienteCrm();
  if (!crm.configurado()) return NO_CONECTADO;
  try {
    if (!cuenta?.trim()) {
      const contactos = await crm.buscarContactosPorNombre(persona);
      if (contactos.length === 0) return { encontrados: false, mensaje: `No hay ningún contacto llamado "${persona}" en el CRM. Díselo al usuario y no inventes datos.` };
      return { encontrados: true, contactos };
    }

    const r = await resolverCuenta(cuenta);
    if (r.respuesta) return r.respuesta;

    let contactos = await crm.contactosDeCuenta(r.cuenta.id);
    if (persona?.trim()) contactos = contactos.filter((c) => contieneTodas(c.nombre ?? '', persona));

    const base = { cuenta: r.cuenta.nombre, nombre_buscado: cuenta, coincidencia: r.coincidencia };
    if (contactos.length === 0) {
      return {
        ...base,
        contactos: [],
        mensaje: persona?.trim()
          ? `La cuenta existe en el CRM pero no tiene un contacto llamado "${persona}". No inventes datos.`
          : 'La cuenta existe en el CRM pero no tiene contactos cargados. No inventes datos.',
      };
    }
    return { ...base, contactos };
  } catch (err) {
    return resultadoDeError(err);
  }
}
