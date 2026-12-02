// Número de cotización: AAAA-NNN-XX (año, consecutivo y siglas del vendedor, p. ej. 2026-235-AA). Cada vendedor lleva su
// propio contador dentro del año (en 2026: AN va por el 9xx, AA por el 6xx, IV por el 1xx), así que el siguiente número se
// calcula por vendedor y año. Es una sugerencia: se puede editar y solo se valida que no exista ya en la base.

const NUMERO_RE = /^(\d{4})-(\d+)-([A-Z]+)$/;
const SALTO_SOSPECHOSO = 200;

export function parsearNumero(texto) {
  const m = NUMERO_RE.exec(String(texto ?? '').trim().toUpperCase());
  return m ? { anio: Number(m[1]), consecutivo: Number(m[2]), vendedor: m[3] } : null;
}

/** El consecutivo lleva al menos 3 dígitos (2026-099-INS); con más de 3 (1000, 1245) se deja tal cual. */
export const formatearNumero = ({ anio, consecutivo, vendedor }) => `${anio}-${String(consecutivo).padStart(3, '0')}-${String(vendedor).toUpperCase()}`;

export const esNumeroValido = (texto) => parsearNumero(texto) !== null;

/** Siguiente número del vendedor en el año a partir de los números que ya existen (los que no tienen el formato se ignoran). */
export function siguienteNumero(numerosExistentes, { anio, vendedor }) {
  const v = String(vendedor ?? '').trim().toUpperCase();
  if (!/^[A-Z]{1,5}$/.test(v)) throw new Error('Las siglas del vendedor son de 1 a 5 letras (por ejemplo AN, AA, IV).');
  const consecutivos = [];
  for (const n of numerosExistentes) {
    const p = parsearNumero(n);
    if (p && p.anio === Number(anio) && p.vendedor === v) consecutivos.push(p.consecutivo);
  }
  consecutivos.sort((a, b) => b - a);
  // Los números muy por encima del resto son casi siempre errores de tipeo del Excel (por ejemplo "2026-1322-AN" que era
  // "2025-1322-AN"): no se usan como base, o el contador del vendedor saltaría cientos de números.
  // Se descarta el grupo más alto cuando lo separa del resto un hueco grande y es una minoría (en 2026 hay dos: 1245 y 1322).
  for (;;) {
    const hueco = consecutivos.findIndex((n, i) => i < consecutivos.length - 1 && n - consecutivos[i + 1] > SALTO_SOSPECHOSO);
    if (hueco === -1 || hueco + 1 >= consecutivos.length - (hueco + 1)) break;
    consecutivos.splice(0, hueco + 1);
  }
  const ultimo = consecutivos[0] ?? 0;
  return { numero: formatearNumero({ anio: Number(anio), consecutivo: ultimo + 1, vendedor: v }), ultimo: ultimo || null };
}
