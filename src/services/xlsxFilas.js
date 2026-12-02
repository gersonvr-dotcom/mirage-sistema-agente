// Utilidades para mover bloques de filas en una hoja de ExcelJS conservando valores, estilos, alturas, celdas combinadas y
// listas desplegables. ExcelJS (spliceRows) no actualiza bien las celdas combinadas ni las validaciones al insertar o
// borrar filas, y un archivo con combinadas superpuestas hace que Excel pida "reparar" el libro: por eso se hace aquí a mano.

const MAX_COLUMNAS = 30;

const aDireccion = (fila, col) => {
  let n = col;
  let letras = '';
  while (n > 0) {
    const resto = (n - 1) % 26;
    letras = String.fromCharCode(65 + resto) + letras;
    n = Math.floor((n - 1) / 26);
  }
  return `${letras}${fila}`;
};

const colANumero = (letras) => letras.split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0);

/** 'B66' -> { col: 2, fila: 66 } */
export function partesDireccion(direccion) {
  const m = /^([A-Z]+)(\d+)$/.exec(direccion);
  return { col: colANumero(m[1]), fila: Number(m[2]) };
}

/** 'A32:O32' -> { desde: {col,fila}, hasta: {col,fila} } */
export function partesRango(rango) {
  const [a, b] = rango.split(':');
  return { desde: partesDireccion(a), hasta: partesDireccion(b ?? a) };
}

export const rangoTexto = (desde, hasta) => `${aDireccion(desde.fila, desde.col)}:${aDireccion(hasta.fila, hasta.col)}`;

const clonar = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));

/** Suma `delta` a los números de fila de las referencias de un texto ("$B$66:$B$78") que están en `desde` o más abajo. */
function desplazarReferencias(texto, desde, delta) {
  return String(texto).replace(/(\$?[A-Z]{1,3}\$?)(\d+)/g, (todo, prefijo, fila) => {
    const n = Number(fila);
    // Todo lo que está desde `desde` hacia abajo se mueve, incluso si la lista llega más allá de la última fila con datos.
    return n >= desde ? `${prefijo}${n + delta}` : todo;
  });
}

/** Rangos combinados de la hoja (texto 'A1:B2'). */
export const rangosCombinados = (ws) => [...(ws.model.merges ?? [])];

/**
 * Mueve las filas [desde..hasta] `delta` filas hacia abajo (delta > 0) o hacia arriba (delta < 0): valores, estilos, alturas,
 * combinadas y validaciones de lista. Las filas que quedan libres quedan vacías y sin estilo. Las fórmulas NO se reescriben:
 * quien llama debe volver a escribir las que dependan de filas movidas. Las combinadas que cruzan el borde del bloque no se admiten.
 */
export function moverFilas(ws, desde, hasta, delta) {
  if (delta === 0 || hasta < desde) return;

  // 1) Combinadas: las del bloque se desarman y se vuelven a armar desplazadas; si una cruza el borde, es un error de plantilla.
  const dentro = [];
  for (const r of rangosCombinados(ws)) {
    const { desde: a, hasta: b } = partesRango(r);
    const cruza = (a.fila < desde && b.fila >= desde) || (a.fila <= hasta && b.fila > hasta);
    if (cruza) throw new Error(`La celda combinada ${r} cruza el borde del bloque de filas ${desde}-${hasta}.`);
    if (a.fila >= desde && b.fila <= hasta) dentro.push(r);
  }
  for (const r of dentro) ws.unMergeCells(r);

  // La zona a la que llega el bloque (filas que hoy no son del bloque) se vacía primero: sus combinadas y validaciones
  // se descartan para que no choquen con las que llegan.
  const zonaDesde = delta > 0 ? hasta + 1 : desde + delta;
  const zonaHasta = delta > 0 ? hasta + delta : desde - 1;
  for (const r of rangosCombinados(ws)) {
    const { desde: a, hasta: b } = partesRango(r);
    if (b.fila < zonaDesde || a.fila > zonaHasta) continue;
    if (a.fila < zonaDesde || b.fila > zonaHasta) throw new Error(`La celda combinada ${r} cruza el borde de la zona destino ${zonaDesde}-${zonaHasta}.`);
    ws.unMergeCells(r);
  }
  for (const dir of Object.keys(ws.dataValidations.model)) {
    const { fila } = partesDireccion(dir);
    if (fila >= zonaDesde && fila <= zonaHasta) delete ws.dataValidations.model[dir];
  }
  for (let f = zonaDesde; f <= zonaHasta; f++) {
    const fila = ws.getRow(f);
    for (let c = 1; c <= MAX_COLUMNAS; c++) {
      const celda = fila.getCell(c);
      celda.value = null;
      celda.style = {};
    }
    fila.height = undefined;
  }

  // 2) Validaciones del bloque: se guardan y se quitan de su lugar.
  const modelo = ws.dataValidations.model;
  const validaciones = [];
  for (const [dir, v] of Object.entries(modelo)) {
    const { fila } = partesDireccion(dir);
    if (fila >= desde && fila <= hasta) {
      validaciones.push([dir, v]);
      delete modelo[dir];
    }
  }

  // 3) Copia de celdas: de abajo hacia arriba si se baja, de arriba hacia abajo si se sube, para no pisar lo que falta mover.
  const filas = [];
  for (let f = desde; f <= hasta; f++) filas.push(f);
  if (delta > 0) filas.reverse();
  for (const f of filas) {
    const origen = ws.getRow(f);
    const destino = ws.getRow(f + delta);
    destino.height = origen.height;
    for (let c = 1; c <= MAX_COLUMNAS; c++) {
      const co = origen.getCell(c);
      const cd = destino.getCell(c);
      cd.value = co.value === undefined ? null : co.value;
      cd.style = clonar(co.style) ?? {};
    }
  }

  // Las filas que quedaron libres (dentro del bloque original pero fuera del bloque ya movido) se vacían.
  for (let f = desde; f <= hasta; f++) {
    if (f >= desde + delta && f <= hasta + delta) continue;
    const fila = ws.getRow(f);
    for (let c = 1; c <= MAX_COLUMNAS; c++) {
      const celda = fila.getCell(c);
      celda.value = null;
      celda.style = {};
    }
    fila.height = undefined;
  }

  // 4) Combinadas y validaciones, ya en su lugar nuevo.
  for (const r of dentro) {
    const { desde: a, hasta: b } = partesRango(r);
    ws.mergeCells(rangoTexto({ col: a.col, fila: a.fila + delta }, { col: b.col, fila: b.fila + delta }));
  }
  for (const [dir, v] of validaciones) {
    const { col, fila } = partesDireccion(dir);
    const nueva = clonar(v);
    if (Array.isArray(nueva.formulae)) nueva.formulae = nueva.formulae.map((f) => desplazarReferencias(f, desde, delta));
    modelo[aDireccion(fila + delta, col)] = nueva;
  }
}
