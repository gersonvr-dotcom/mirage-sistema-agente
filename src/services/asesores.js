import { readFileSync } from 'node:fs';

// Asesor técnico que sale al pie de la cotización según las siglas del vendedor (db/plantillas/asesores.json).
function leer() {
  try {
    return JSON.parse(readFileSync(new URL('../../db/plantillas/asesores.json', import.meta.url), 'utf8'));
  } catch {
    return {};
  }
}

export const asesores = leer();

/** { nombre, celular, correo } del vendedor, o null si no está cargado. */
export const asesorDe = (siglas) => asesores[String(siglas ?? '').trim().toUpperCase()] ?? null;
