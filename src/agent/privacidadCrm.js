import { TOOLS_CRM } from './toolsCrm.js';

// Los datos de contacto del CRM (correos, teléfonos) no se guardan en el historial de la conversación de la base de datos:
// el modelo los usa en el turno en que se consultan, pero lo que se persiste es solo que hubo una consulta. Si el usuario
// hace otra pregunta que los necesite, el agente vuelve a consultar el CRM (las lecturas se guardan unos minutos en caché).
// La respuesta escrita del agente sí queda en el historial: es lo que el usuario pidió ver.
export const RESULTADO_OMITIDO = { omitido: 'Datos del CRM no guardados en el historial; si se necesitan de nuevo, volver a consultar.' };

const esCrm = (nombre) => TOOLS_CRM.includes(nombre);

function ocultarGemini(historial) {
  return historial.map((turno) => {
    if (!Array.isArray(turno?.parts)) return turno;
    return {
      ...turno,
      parts: turno.parts.map((p) =>
        p?.functionResponse && esCrm(p.functionResponse.name)
          ? { ...p, functionResponse: { ...p.functionResponse, response: { result: RESULTADO_OMITIDO } } }
          : p
      ),
    };
  });
}

function ocultarClaude(historial) {
  // En Claude el resultado no trae el nombre de la herramienta: se relaciona por el id del tool_use anterior.
  const idsCrm = new Set();
  for (const turno of historial) {
    if (!Array.isArray(turno?.content)) continue;
    for (const b of turno.content) if (b?.type === 'tool_use' && esCrm(b.name)) idsCrm.add(b.id);
  }
  return historial.map((turno) => {
    if (!Array.isArray(turno?.content)) return turno;
    return {
      ...turno,
      content: turno.content.map((b) => (b?.type === 'tool_result' && idsCrm.has(b.tool_use_id) ? { ...b, content: JSON.stringify(RESULTADO_OMITIDO) } : b)),
    };
  });
}

/** Devuelve una copia del historial del proveedor sin los resultados de las herramientas del CRM. */
export function ocultarDatosCrm(provider, historial = []) {
  return provider === 'claude' ? ocultarClaude(historial) : ocultarGemini(historial);
}
