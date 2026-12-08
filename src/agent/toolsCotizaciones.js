import { listarClientes, listarProyectos } from '../db/queries.js';
import { buscarCatalogo, sugerirPrecios, existeNumero, guardarBorrador, vendedoresConocidos, sugerirNumero, ErrorCotizacion } from '../db/cotizaciones.js';
import { puedeVerPrecios } from '../services/permisosPrecios.js';
import { validarCotizacion } from '../services/cotizacionValidacion.js';
import { calcularCotizacion } from '../services/cotizacionCalculo.js';
import { claveLinea } from '../services/cotizacionPrecios.js';
import { asesorDe } from '../services/asesores.js';

export const TOOL_CREAR_BORRADOR = 'crear_borrador_cotizacion';

const MAX_LINEAS = 40;
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

const SIN_PERMISO = {
  error: 'sin_permiso',
  mensaje: 'Solo los administradores pueden crear cotizaciones (llevan precios). Díselo al usuario con claridad; no estimes ni inventes precios.',
};

const DEPS_POR_DEFECTO = { listarClientes, listarProyectos, buscarCatalogo, sugerirPrecios, existeNumero, guardarBorrador, vendedoresConocidos, sugerirNumero, hoy: () => new Date() };

/** Elige un registro por nombre: si hay uno exacto lo usa; si hay varios parecidos pide aclarar. */
function elegirPorNombre(candidatos, texto, tipo) {
  if (candidatos.length === 0) return { problema: `No se encontró ningún ${tipo} que coincida con "${texto}".` };
  const exactos = candidatos.filter((c) => norm(c.nombre) === norm(texto));
  if (exactos.length === 1) return { elegido: exactos[0] };
  if (candidatos.length === 1) return { elegido: candidatos[0] };
  return { ambiguo: candidatos.slice(0, 8).map((c) => c.nombre), problema: `Hay ${candidatos.length} ${tipo}s que coinciden con "${texto}".` };
}

const textoOrigen = (info) => {
  switch (info?.origen) {
    case 'cliente': return `último precio a este cliente (${info.fecha}, ${info.numero_cotizacion})`;
    case 'promedio': return `promedio de ${info.n} cotización(es) de otros clientes (de ${info.minimo} a ${info.maximo}): revisar`;
    case 'sin_precio_reciente': return `sin precio de los últimos 12 meses (el último fue ${info.ultimo.precio} el ${info.ultimo.fecha})`;
    case 'indicado': return 'precio indicado por el usuario';
    default: return 'sin historial de precios';
  }
};

/**
 * Crea un BORRADOR de cotización a partir de lo que pide el usuario en el chat. Sigue el patrón de las demás herramientas de escritura:
 * sin "confirmado" solo prepara y devuelve el resumen (líneas encontradas, precio sugerido y su origen, totales) y no crea nada;
 * con "confirmado": true lo guarda y devuelve el enlace al formulario, donde se revisa y se descarga el Excel.
 */
export async function crearBorradorCotizacion(input = {}, ctx = {}, deps = DEPS_POR_DEFECTO) {
  if (!puedeVerPrecios(ctx)) return SIN_PERMISO;

  const pedidas = Array.isArray(input.lineas) ? input.lineas : [];
  if (!String(input.cliente ?? '').trim()) return { sin_crear: true, mensaje: 'Falta el cliente. Pregúntaselo al usuario.' };
  if (pedidas.length === 0) return { sin_crear: true, mensaje: 'Faltan las líneas (producto y cantidad en m²). Pregúntaselas al usuario.' };
  if (pedidas.length > MAX_LINEAS) return { sin_crear: true, mensaje: `Máximo ${MAX_LINEAS} líneas por cotización desde el chat; el resto se agrega en el formulario.` };

  // 1) Cliente y proyecto
  const rc = elegirPorNombre(await deps.listarClientes({ q: input.cliente }), input.cliente, 'cliente');
  if (!rc.elegido) return { sin_crear: true, mensaje: `${rc.problema} Muéstrale las opciones al usuario y pídele que aclare.`, opciones: rc.ambiguo };
  const cliente = rc.elegido;

  const proyectos = await deps.listarProyectos({ clienteId: cliente.id });
  let proyecto = null;
  if (String(input.proyecto ?? '').trim()) {
    const rp = elegirPorNombre(proyectos.filter((p) => norm(p.nombre).includes(norm(input.proyecto))), input.proyecto, 'proyecto');
    if (!rp.elegido) {
      return { sin_crear: true, mensaje: `${rp.problema} Proyectos de "${cliente.nombre}": ${proyectos.map((p) => p.nombre).join(', ') || '(ninguno)'}. Pídele al usuario que aclare.`, opciones: rp.ambiguo ?? proyectos.map((p) => p.nombre) };
    }
    proyecto = rp.elegido;
  } else if (proyectos.length === 1) {
    proyecto = proyectos[0];
  } else {
    return { sin_crear: true, mensaje: `"${cliente.nombre}" tiene ${proyectos.length} proyectos: pregúntale al usuario para cuál es la cotización.`, opciones: proyectos.map((p) => p.nombre) };
  }

  // 2) Vendedor (siglas) y número
  const vendedor = String(input.vendedor ?? '').trim().toUpperCase();
  if (!/^[A-Z]{1,5}$/.test(vendedor)) {
    const conocidos = (await deps.vendedoresConocidos()).map((v) => v.siglas);
    return { sin_crear: true, falta: 'vendedor', mensaje: 'Falta el vendedor (siglas del número de cotización). Pregúntale al usuario con cuáles siglas va.', vendedores_conocidos: conocidos };
  }
  const hoy = deps.hoy();
  let numero = String(input.numero ?? '').trim().toUpperCase();
  if (numero) {
    if (await deps.existeNumero(numero)) return { sin_crear: true, mensaje: `Ya existe la cotización ${numero}. Pide otro número o no indiques ninguno para que se sugiera.` };
  } else {
    numero = (await deps.sugerirNumero({ anio: hoy.getUTCFullYear(), vendedor })).numero;
  }

  // 3) Líneas: cada producto pedido se busca entre las líneas ya cotizadas
  const problemas = [];
  const elegidas = [];
  for (let i = 0; i < pedidas.length; i++) {
    const p = pedidas[i] ?? {};
    const pos = i + 1;
    const cantidad = Number(p.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0) {
      problemas.push({ fila: pos, producto: p.producto, problema: 'Falta la cantidad en m² (mayor que 0).' });
      continue;
    }
    const consulta = [p.producto, p.acabado, p.formato].filter(Boolean).join(' ');
    const encontradas = await deps.buscarCatalogo(consulta, 12);
    const porClave = new Map();
    for (const e of encontradas) {
      const k = claveLinea(e);
      if (!porClave.has(k) || e.veces > porClave.get(k).veces) porClave.set(k, e);
    }
    const candidatas = [...porClave.values()];
    if (candidatas.length === 0) {
      problemas.push({ fila: pos, producto: p.producto, problema: 'No hay ninguna línea ya cotizada con ese nombre; el usuario puede agregarla a mano en el formulario.' });
    } else if (candidatas.length > 1) {
      problemas.push({
        fila: pos, producto: p.producto, problema: 'Hay varias líneas que coinciden: pregúntale al usuario cuál (acabado y formato).',
        candidatas: candidatas.slice(0, 6).map((c) => `${c.linea_catalogo} ${c.cod_color ?? ''} · ${c.acabado ?? 's/acabado'} · ${c.formato ?? 's/formato'}`.replace(/\s+/g, ' ')),
      });
    } else {
      elegidas.push({ c: candidatas[0], cantidad, pedido: p });
    }
  }
  if (problemas.length) return { sin_crear: true, mensaje: 'No se pudieron resolver todas las líneas. Explícaselo al usuario, pídele lo que falta y vuelve a llamar con las líneas completas.', problemas };

  // 4) Precios sugeridos (o el que indique el usuario)
  const lineasBase = elegidas.map(({ c, cantidad, pedido }) => ({
    tipo: 'linea', area: null, fabrica: c.fabrica, linea_catalogo: c.linea_catalogo, cod_color: c.cod_color, acabado: c.acabado, formato: c.formato, descripcion: null,
    cantidad, unidad: c.unidad ?? 'M2', desperdicio_pct: pedido.desperdicio_pct ?? 5, m2_por_caja: c.m2_por_caja ?? null, precio_unitario: null,
  }));
  const sugeridos = await deps.sugerirPrecios({ clienteId: cliente.id, lineas: lineasBase });
  const origenes = [];
  const lineas = lineasBase.map((l, i) => {
    const indicado = Number(elegidas[i].pedido.precio_unitario);
    if (Number.isFinite(indicado) && indicado > 0) {
      origenes.push({ origen: 'indicado' });
      return { ...l, precio_unitario: indicado };
    }
    origenes.push(sugeridos[i]);
    return { ...l, precio_unitario: sugeridos[i].precio };
  });

  // 5) Datos completos validados y cálculo
  const datosEntrada = {
    numero, fecha: hoy.toISOString().slice(0, 10), cliente_id: cliente.id, proyecto_id: proyecto.id, moneda: 'USD', anticipo_pct: 50, validez_dias: 15,
    descuento_pct: input.descuento_pct ?? 0, transporte: input.transporte ?? 0, iva: input.iva === 'exonerado' ? 'exonerado' : 'iva',
    notas: Array.isArray(input.notas) ? input.notas : [], contacto: { telefono: cliente.telefono, cedula: cliente.ruc_nit, correo: cliente.email },
    asesor: asesorDe(vendedor) ?? {}, lineas,
  };
  const { errores, datos } = validarCotizacion(datosEntrada);
  if (errores.length) return { sin_crear: true, mensaje: `Los datos no son válidos: ${errores.join(' ')}`, errores };
  const calculo = calcularCotizacion({ lineas: datos.lineas, descuento_pct: datos.descuento_pct, transporte: datos.transporte, iva: datos.iva });

  const advertencias = [];
  if (calculo.lineas_sin_precio > 0) advertencias.push(`${calculo.lineas_sin_precio} línea(s) sin precio: no suman al total; se completan en el formulario.`);
  if (origenes.some((o) => o.origen === 'promedio')) advertencias.push('Hay precios que son un promedio de otros clientes: pídele al usuario que los revise.');
  calculo.lineas.forEach((l, i) => { if (l.tipo === 'linea' && !l.m2_por_caja) advertencias.push(`Fila ${i + 1}: sin m² por caja, no se redondea a cajas.`); });
  if (!asesorDe(vendedor)) advertencias.push(`Las siglas ${vendedor} no tienen asesor técnico cargado: en el Excel saldría el de la plantilla (Andrea Navarro); conviene completarlo en el formulario.`);

  const resumen = {
    numero, fecha: datos.fecha, cliente: cliente.nombre, proyecto: proyecto.nombre, vendedor, asesor: asesorDe(vendedor)?.nombre ?? null,
    lineas: calculo.lineas.map((l, i) => ({
      fila: i + 1, linea: l.linea_catalogo, codigo: l.cod_color, acabado: l.acabado, formato: l.formato, m2_pedidos: l.cantidad, cajas: l.cajas, m2_finales: l.cantidad_final,
      precio_usd: l.precio_unitario, origen_precio: textoOrigen(origenes[i]), importe_usd: l.importe,
    })),
    totales_usd: { gran_total: calculo.gran_total, descuento: calculo.descuento, subtotal: calculo.subtotal, transporte: calculo.transporte, iva: calculo.impuesto, total: calculo.total },
    iva: datos.iva === 'exonerado' ? 'exonerado' : '13%',
    condiciones: 'Desperdicio 5%, anticipo 50%, oferta válida 15 días, dólares.',
    advertencias,
  };

  if (!input.confirmado) {
    return {
      requiereConfirmacion: true,
      resumen,
      mensaje:
        'No se creó nada todavía. Muéstrale al usuario este resumen (una tabla corta de líneas con su precio y de dónde sale, y los totales), menciona las advertencias, ' +
        'dile que quedará como BORRADOR y pídele confirmación. Solo después de que confirme, vuelve a llamar con los mismos datos, "numero": "' + numero + '" y "confirmado": true.',
    };
  }

  try {
    const r = await deps.guardarBorrador(datos, { usuarioId: ctx.usuarioId ?? null });
    return { creado: true, id: r.id, numero, enlace: `/cotizaciones/${r.id}`, resumen, mensaje: 'Borrador creado. Dale al usuario el enlace para revisarlo y descargar el Excel (Mirage no lo envía ni lo sube a SharePoint).' };
  } catch (err) {
    if (err instanceof ErrorCotizacion) return { sin_crear: true, error: err.codigo, mensaje: err.message };
    throw err;
  }
}
