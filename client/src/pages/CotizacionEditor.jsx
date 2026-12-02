import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';

const hoyISO = () => new Date().toISOString().slice(0, 10);
const dinero = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const numero = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

const LINEA_VACIA = (extra = {}) => ({
  tipo: 'linea', area: '', fabrica: '', linea_catalogo: '', cod_color: '', acabado: '', formato: '', descripcion: '', cantidad: '', unidad: 'M2',
  desperdicio_pct: 5, m2_por_caja: '', precio_unitario: '', precio_info: null, ...extra,
});

/** Texto que explica de dónde salió el precio sugerido de una línea. */
function textoPrecio(info) {
  if (!info) return '';
  switch (info.origen) {
    case 'cliente': return `Último precio a este cliente (${info.fecha}, ${info.numero_cotizacion})`;
    case 'promedio': return `Promedio de ${info.n} cotización(es) desde ${info.desde}: de ${dinero(info.minimo)} a ${dinero(info.maximo)}. Revisar`;
    case 'sin_precio_reciente': return `Sin precio de los últimos 12 meses. El último fue ${dinero(info.ultimo.precio)} (${info.ultimo.fecha}, ${info.ultimo.numero_cotizacion})`;
    case 'sin_precio': return 'Sin historial de precios para esta línea';
    case 'original': return 'Precio de la cotización original (sin sugerencia nueva)';
    case 'manual': return 'Precio editado a mano';
    default: return '';
  }
}

export function CotizacionEditor() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const [opciones, setOpciones] = useState(null);
  const [clientes, setClientes] = useState([]);
  const [proyectos, setProyectos] = useState([]);
  const [estado, setEstado] = useState('borrador');
  const [cotizacionId, setCotizacionId] = useState(id ? Number(id) : null);
  const [d, setD] = useState({
    vendedor: '', numero: '', numeroManual: false, fecha: hoyISO(), cliente_id: '', proyecto_id: '', contacto: { telefono: '', cedula: '', correo: '' },
    anticipo_pct: 50, validez_dias: 15, descuento_pct: 0, transporte: 0, iva: 'iva', notas: '', asesor: { nombre: '', celular: '', correo: '' }, lineas: [],
  });
  const [calculo, setCalculo] = useState(null);
  const [numeroInfo, setNumeroInfo] = useState(null);
  const [error, setError] = useState(null);
  const [aviso, setAviso] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [cargando, setCargando] = useState(true);

  const [busquedaCatalogo, setBusquedaCatalogo] = useState('');
  const [resultadosCatalogo, setResultadosCatalogo] = useState([]);
  const [busquedaDuplicar, setBusquedaDuplicar] = useState('');
  const [resultadosDuplicar, setResultadosDuplicar] = useState([]);

  const set = (campo, valor) => setD((x) => ({ ...x, [campo]: valor }));
  const setAnidado = (grupo, campo, valor) => setD((x) => ({ ...x, [grupo]: { ...x[grupo], [campo]: valor } }));
  const soloLectura = estado !== 'borrador';

  // --- Carga inicial ---
  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const [op, { clientes: cs }] = await Promise.all([api.opcionesCotizacion(), api.clientes()]);
        if (!vivo) return;
        setOpciones(op);
        setClientes(cs);
        if (id) {
          const c = await api.cotizacion(id);
          if (!vivo) return;
          setEstado(c.estado);
          setProyectos((await api.proyectos({ cliente_id: c.cliente_id })).proyectos);
          setD((x) => ({
            ...x, vendedor: c.numero.split('-').pop(), numero: c.numero, numeroManual: true, fecha: c.fecha, cliente_id: c.cliente_id, proyecto_id: c.proyecto_id,
            contacto: { telefono: c.contacto?.telefono ?? '', cedula: c.contacto?.cedula ?? '', correo: c.contacto?.correo ?? '' },
            anticipo_pct: c.anticipo_pct, validez_dias: c.validez_dias, descuento_pct: c.descuento_pct, transporte: c.transporte, iva: c.iva, notas: (c.notas ?? []).join('\n'),
            asesor: { nombre: c.asesor?.nombre ?? '', celular: c.asesor?.celular ?? '', correo: c.asesor?.correo ?? '' },
            lineas: c.lineas.map((l) => (l.tipo === 'seccion' ? l : LINEA_VACIA({ ...l, cantidad: l.cantidad ?? '', m2_por_caja: l.m2_por_caja ?? '', precio_unitario: l.precio_unitario ?? '' }))),
          }));
        } else {
          const clienteId = params.get('cliente_id');
          const proyectoId = params.get('proyecto_id');
          let cid = clienteId;
          if (!cid && proyectoId) cid = String((await api.proyecto(proyectoId)).proyecto.cliente_id);
          if (cid) await elegirCliente(cid, proyectoId);
          const origen = params.get('duplicar');
          if (origen) await cargarLineasDe(origen, cid);
        }
      } catch (err) {
        if (vivo) setError(err.message);
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function elegirCliente(clienteId, proyectoId = '') {
    set('cliente_id', clienteId);
    if (!clienteId) {
      setProyectos([]);
      set('proyecto_id', '');
      return;
    }
    const [{ cliente }, { proyectos: ps }] = await Promise.all([api.cliente(clienteId), api.proyectos({ cliente_id: clienteId })]);
    setProyectos(ps);
    setD((x) => ({
      ...x, cliente_id: clienteId, proyecto_id: proyectoId || (ps.length === 1 ? ps[0].id : ''),
      contacto: { telefono: cliente.telefono ?? '', cedula: cliente.ruc_nit ?? '', correo: cliente.email ?? '' },
    }));
  }

  // --- Número de cotización: se sugiere por vendedor y se avisa si ya existe ---
  const sugerirNumero = useCallback(async (vendedor) => {
    if (!/^[A-Za-z]{1,5}$/.test(vendedor)) return;
    try {
      const { numero: n } = await api.siguienteNumeroCotizacion(vendedor.toUpperCase());
      setD((x) => (x.numeroManual ? x : { ...x, numero: n }));
    } catch (err) {
      setError(err.message);
    }
  }, []);

  function cambiarVendedor(v) {
    const siglas = v.toUpperCase();
    setD((x) => ({ ...x, vendedor: siglas, asesor: x.asesor.nombre ? x.asesor : { nombre: opciones?.asesores?.[siglas]?.nombre ?? '', celular: opciones?.asesores?.[siglas]?.celular ?? '', correo: opciones?.asesores?.[siglas]?.correo ?? '' } }));
    if (!soloLectura && !id) sugerirNumero(siglas);
  }

  useEffect(() => {
    if (!d.numero) {
      setNumeroInfo(null);
      return undefined;
    }
    const t = setTimeout(() => {
      api.numeroCotizacionExiste(d.numero, cotizacionId).then(setNumeroInfo).catch(() => setNumeroInfo(null));
    }, 400);
    return () => clearTimeout(t);
  }, [d.numero, cotizacionId]);

  // --- Cálculo en vivo (las fórmulas viven en el servidor, las mismas del Excel) ---
  const entradaCalculo = useMemo(
    () => ({
      lineas: d.lineas.map((l) => (l.tipo === 'seccion' ? l : { ...l, cantidad: numero(l.cantidad), m2_por_caja: numero(l.m2_por_caja), precio_unitario: numero(l.precio_unitario), desperdicio_pct: numero(l.desperdicio_pct) ?? 0 })),
      descuento_pct: numero(d.descuento_pct) ?? 0, transporte: numero(d.transporte) ?? 0, iva: d.iva,
    }),
    [d.lineas, d.descuento_pct, d.transporte, d.iva]
  );
  useEffect(() => {
    const t = setTimeout(() => {
      api.calcularCotizacion(entradaCalculo).then(setCalculo).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [entradaCalculo]);

  // --- Líneas ---
  const setLinea = (i, campo, valor) =>
    setD((x) => ({
      ...x,
      lineas: x.lineas.map((l, j) => (j === i ? { ...l, [campo]: valor, ...(campo === 'precio_unitario' ? { precio_info: { origen: 'manual' } } : {}) } : l)),
    }));
  const quitarLinea = (i) => setD((x) => ({ ...x, lineas: x.lineas.filter((_, j) => j !== i) }));
  const moverLinea = (i, delta) =>
    setD((x) => {
      const j = i + delta;
      if (j < 0 || j >= x.lineas.length) return x;
      const copia = [...x.lineas];
      [copia[i], copia[j]] = [copia[j], copia[i]];
      return { ...x, lineas: copia };
    });

  async function sugerirParaLineas(lineas, clienteId, { sobrescribir = true } = {}) {
    if (!lineas.length) return lineas;
    const { precios } = await api.sugerirPreciosCotizacion({ cliente_id: clienteId || null, lineas: lineas.map((l) => (l.tipo === 'seccion' ? {} : l)) });
    let i = 0;
    return lineas.map((l) => {
      if (l.tipo === 'seccion') return l;
      const s = precios[i++];
      if (s.precio !== null && (sobrescribir || l.precio_unitario === '' || l.precio_unitario === null)) return { ...l, precio_unitario: s.precio, precio_info: s };
      return { ...l, precio_info: l.precio_unitario !== '' && l.precio_unitario !== null ? { origen: 'original' } : s };
    });
  }

  async function agregarDesdeCatalogo(r) {
    setError(null);
    const nueva = LINEA_VACIA({ fabrica: r.fabrica ?? '', linea_catalogo: r.linea_catalogo ?? '', cod_color: r.cod_color ?? '', acabado: r.acabado ?? '', formato: r.formato ?? '', unidad: r.unidad ?? 'M2', m2_por_caja: r.m2_por_caja ?? '' });
    try {
      const [conPrecio] = await sugerirParaLineas([nueva], d.cliente_id);
      setD((x) => ({ ...x, lineas: [...x.lineas, conPrecio] }));
    } catch (err) {
      setError(err.message);
    }
  }

  async function actualizarPrecios() {
    setError(null);
    try {
      const lineas = await sugerirParaLineas(d.lineas, d.cliente_id);
      setD((x) => ({ ...x, lineas }));
      setAviso('Precios actualizados con el último dado al cliente o el promedio. Revisá los que dicen "Revisar".');
    } catch (err) {
      setError(err.message);
    }
  }

  async function cargarLineasDe(cotId, clienteId = d.cliente_id) {
    const c = await api.cotizacion(cotId);
    const lineas = c.lineas.map((l) => (l.tipo === 'seccion' ? l : LINEA_VACIA({ ...l, cantidad: l.cantidad ?? '', m2_por_caja: l.m2_por_caja ?? '', precio_unitario: l.precio_unitario ?? '' })));
    const conPrecios = await sugerirParaLineas(lineas, clienteId);
    setD((x) => ({ ...x, lineas: [...x.lineas, ...conPrecios] }));
    setAviso(`Se cargaron las líneas de ${c.numero}. Los precios son los sugeridos para este cliente; donde no hay historial queda el de la cotización original.`);
  }

  // Búsquedas con espera para no consultar en cada tecla
  const temporizador = useRef({});
  function buscar(clave, texto, fn, setResultados) {
    clearTimeout(temporizador.current[clave]);
    if (texto.trim().length < 2) {
      setResultados([]);
      return;
    }
    temporizador.current[clave] = setTimeout(() => fn(texto.trim()).then(setResultados).catch(() => setResultados([])), 350);
  }

  // --- Guardar ---
  const payload = () => ({
    numero: d.numero, fecha: d.fecha, cliente_id: numero(d.cliente_id), proyecto_id: numero(d.proyecto_id), moneda: 'USD', anticipo_pct: numero(d.anticipo_pct) ?? 50,
    validez_dias: numero(d.validez_dias) ?? 15, descuento_pct: numero(d.descuento_pct) ?? 0, transporte: numero(d.transporte) ?? 0, iva: d.iva,
    notas: d.notas.split('\n'), contacto: d.contacto, asesor: d.asesor,
    lineas: d.lineas.map((l) => (l.tipo === 'seccion' ? l : { ...l, precio_unitario: numero(l.precio_unitario), cantidad: numero(l.cantidad), m2_por_caja: numero(l.m2_por_caja), desperdicio_pct: numero(l.desperdicio_pct) })),
  });

  async function guardar(descargar) {
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      const r = cotizacionId ? await api.actualizarCotizacion(cotizacionId, payload()) : await api.crearCotizacion(payload());
      setCotizacionId(r.id);
      setAviso(`Borrador ${d.numero} guardado.`);
      if (!id) navigate(`/cotizaciones/${r.id}`, { replace: true });
      if (descargar) window.location.href = api.urlExcelCotizacion(r.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  }

  if (cargando || !opciones) return <div className="page"><h1>Crear cotización</h1>{error ? <p className="error">{error}</p> : <p>Cargando…</p>}</div>;

  const calc = calculo?.lineas ?? [];
  const vendedores = opciones.vendedores.map((v) => v.siglas);

  return (
    <div className="page cot-editor">
      <h1>{id ? `Cotización ${d.numero}` : 'Crear cotización'}</h1>
      {soloLectura && (
        <p className="chat-empty">
          Esta cotización ya no es un borrador (viene de SharePoint) y no se puede modificar aquí.{' '}
          <Link to={`/cotizaciones/nueva?duplicar=${id}&cliente_id=${d.cliente_id}&proyecto_id=${d.proyecto_id}`} className="btn-row-action">Duplicarla como cotización nueva</Link>
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {aviso && <p className="chat-empty">{aviso}</p>}

      <fieldset disabled={soloLectura} className="cot-fieldset">
        <h2>Datos de la cotización</h2>
        <div className="cot-grid">
          <label>Vendedor (siglas)
            <input list="vendedores" value={d.vendedor} onChange={(e) => cambiarVendedor(e.target.value)} placeholder="AN" maxLength={5} />
            <datalist id="vendedores">{vendedores.map((v) => <option key={v} value={v} />)}</datalist>
          </label>
          <label>Número
            <input value={d.numero} onChange={(e) => setD((x) => ({ ...x, numero: e.target.value.toUpperCase(), numeroManual: true }))} placeholder="2026-001-AN" />
            {numeroInfo && !numeroInfo.valido && <small className="error">Formato AAAA-NNN-XX</small>}
            {numeroInfo?.existe && <small className="error">Ya existe una cotización con este número</small>}
          </label>
          <label>Fecha<input type="date" value={d.fecha} onChange={(e) => set('fecha', e.target.value)} /></label>
          <label>Cliente
            <select value={d.cliente_id} onChange={(e) => elegirCliente(e.target.value).catch((err) => setError(err.message))}>
              <option value="">Elegí un cliente</option>
              {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </label>
          <label>Proyecto
            <select value={d.proyecto_id} onChange={(e) => set('proyecto_id', e.target.value)} disabled={!d.cliente_id}>
              <option value="">Elegí un proyecto</option>
              {proyectos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
          </label>
          <label>Teléfono<input value={d.contacto.telefono} onChange={(e) => setAnidado('contacto', 'telefono', e.target.value)} /></label>
          <label>Cédula jurídica<input value={d.contacto.cedula} onChange={(e) => setAnidado('contacto', 'cedula', e.target.value)} /></label>
          <label>Correo<input value={d.contacto.correo} onChange={(e) => setAnidado('contacto', 'correo', e.target.value)} /></label>
        </div>

        <h2>Líneas</h2>
        <div className="cot-agregar">
          <div>
            <label>Agregar un producto ya cotizado
              <input value={busquedaCatalogo} onChange={(e) => { setBusquedaCatalogo(e.target.value); buscar('cat', e.target.value, async (q) => (await api.catalogoCotizacion(q)).lineas, setResultadosCatalogo); }} placeholder="Escribí línea, código, acabado o formato (ej. GLOCAL GC 07)" />
            </label>
            {resultadosCatalogo.length > 0 && (
              <ul className="cot-resultados">
                {resultadosCatalogo.map((r, i) => (
                  <li key={i}>
                    <button type="button" onClick={() => { agregarDesdeCatalogo(r); setResultadosCatalogo([]); setBusquedaCatalogo(''); }}>
                      <b>{r.linea_catalogo}</b> {r.cod_color} · {r.acabado || 'sin acabado'} · {r.formato || 'sin formato'} <small>({r.fabrica || 's/f'}; cotizada {r.veces}× , última {r.ultima})</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <label>Cargar las líneas de otra cotización
              <input value={busquedaDuplicar} onChange={(e) => { setBusquedaDuplicar(e.target.value); buscar('dup', e.target.value, async (q) => (await api.buscarCotizaciones(q)).cotizaciones, setResultadosDuplicar); }} placeholder="Número, cliente o proyecto" />
            </label>
            {resultadosDuplicar.length > 0 && (
              <ul className="cot-resultados">
                {resultadosDuplicar.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => { cargarLineasDe(r.id).catch((err) => setError(err.message)); setResultadosDuplicar([]); setBusquedaDuplicar(''); }}>
                      <b>{r.numero_cotizacion}</b> · {r.cliente} · {r.proyecto} <small>({r.lineas} líneas, {r.fecha})</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="form-actions">
          <button type="button" className="btn-row-action" onClick={() => set('lineas', [...d.lineas, LINEA_VACIA()])}>+ Línea en blanco</button>
          <button type="button" className="btn-row-action" onClick={() => set('lineas', [...d.lineas, { tipo: 'seccion', titulo: 'PISOS' }])}>+ Sección</button>
          <button type="button" className="btn-row-action" onClick={actualizarPrecios} disabled={!d.lineas.some((l) => l.tipo === 'linea')}>Actualizar todos los precios</button>
        </div>

        <div className="table-scroll">
          <table className="cot-lineas">
            <thead>
              <tr><th>#</th><th>Área</th><th>Fábrica</th><th>Línea</th><th>Código</th><th>Acabado</th><th>Formato</th><th>Cantidad</th><th>Desp. %</th><th>m²/caja</th><th>Unid.</th><th>Precio</th><th>Cajas</th><th>m² finales</th><th>Importe</th><th /></tr>
            </thead>
            <tbody>
              {d.lineas.map((l, i) => {
                const c = calc[i] ?? {};
                const acciones = (
                  <td className="cot-acciones">
                    <button type="button" onClick={() => moverLinea(i, -1)} aria-label="Subir">↑</button>
                    <button type="button" onClick={() => moverLinea(i, 1)} aria-label="Bajar">↓</button>
                    <button type="button" onClick={() => quitarLinea(i)} aria-label="Quitar">✕</button>
                  </td>
                );
                if (l.tipo === 'seccion') {
                  return (
                    <tr key={i} className="cot-seccion">
                      <td colSpan={15}><input value={l.titulo} onChange={(e) => setLinea(i, 'titulo', e.target.value)} aria-label="Título de la sección" /></td>
                      {acciones}
                    </tr>
                  );
                }
                const n = d.lineas.slice(0, i + 1).filter((x) => x.tipo === 'linea').length;
                const campo = (nombre, ancho) => <td><input style={{ width: ancho }} value={l[nombre] ?? ''} onChange={(e) => setLinea(i, nombre, e.target.value)} aria-label={`${nombre} de la fila ${n}`} /></td>;
                return (
                  <tr key={i} title={textoPrecio(l.precio_info)}>
                    <td>{n}</td>
                    {campo('area', 130)}{campo('fabrica', 80)}{campo('linea_catalogo', 110)}{campo('cod_color', 80)}{campo('acabado', 70)}{campo('formato', 100)}
                    <td><input type="number" step="any" style={{ width: 80 }} value={l.cantidad} onChange={(e) => setLinea(i, 'cantidad', e.target.value)} aria-label={`Cantidad de la fila ${n}`} /></td>
                    <td><input type="number" step="any" style={{ width: 55 }} value={l.desperdicio_pct} onChange={(e) => setLinea(i, 'desperdicio_pct', e.target.value)} /></td>
                    <td><input type="number" step="any" style={{ width: 70 }} value={l.m2_por_caja} onChange={(e) => setLinea(i, 'm2_por_caja', e.target.value)} /></td>
                    {campo('unidad', 50)}
                    <td>
                      <input type="number" step="any" style={{ width: 80 }} value={l.precio_unitario} onChange={(e) => setLinea(i, 'precio_unitario', e.target.value)} aria-label={`Precio de la fila ${n}`} />
                      {l.precio_info && <small className={`cot-origen cot-origen-${l.precio_info.origen}`}>{textoPrecio(l.precio_info)}</small>}
                    </td>
                    <td>{c.cajas ?? '—'}</td>
                    <td>{c.cantidad_final !== undefined && c.cantidad_final !== null ? dinero(c.cantidad_final) : '—'}</td>
                    <td>{dinero(c.importe)}</td>
                    {acciones}
                  </tr>
                );
              })}
              {d.lineas.length === 0 && <tr><td colSpan={16} className="chat-empty">Todavía no hay líneas: buscá un producto ya cotizado, cargá las de otra cotización o agregá una en blanco.</td></tr>}
            </tbody>
          </table>
        </div>

        <h2>Condiciones</h2>
        <div className="cot-grid">
          <label>Anticipo %<input type="number" value={d.anticipo_pct} onChange={(e) => set('anticipo_pct', e.target.value)} /></label>
          <label>Oferta válida (días)<input type="number" value={d.validez_dias} onChange={(e) => set('validez_dias', e.target.value)} /></label>
          <label>Descuento %<input type="number" step="any" value={d.descuento_pct} onChange={(e) => set('descuento_pct', e.target.value)} /></label>
          <label>Transporte (USD)<input type="number" step="any" value={d.transporte} onChange={(e) => set('transporte', e.target.value)} /></label>
          <label>IVA
            <select value={d.iva} onChange={(e) => set('iva', e.target.value)}>
              <option value="iva">IVA 13%</option>
              <option value="exonerado">Exonerado</option>
            </select>
          </label>
          <label>Moneda<input value="USD (dólares)" disabled /></label>
        </div>
        <label className="cot-notas">Notas bajo el pie (una por línea)
          <textarea rows={3} value={d.notas} onChange={(e) => set('notas', e.target.value)} />
        </label>
        <div className="cot-chips">
          {opciones.notas_sugeridas.map((n) => (
            <button key={n} type="button" className="btn-row-action" onClick={() => set('notas', d.notas ? `${d.notas}\n${n}` : n)}>+ {n.length > 60 ? `${n.slice(0, 60)}…` : n}</button>
          ))}
        </div>
        <h2>Asesor técnico</h2>
        <div className="cot-grid">
          <label>Nombre<input value={d.asesor.nombre} onChange={(e) => setAnidado('asesor', 'nombre', e.target.value)} placeholder="Si lo dejás vacío queda el de la plantilla" /></label>
          <label>Celular<input value={d.asesor.celular} onChange={(e) => setAnidado('asesor', 'celular', e.target.value)} /></label>
          <label>Correo<input value={d.asesor.correo} onChange={(e) => setAnidado('asesor', 'correo', e.target.value)} /></label>
        </div>
      </fieldset>

      <h2>Totales</h2>
      <div className="stat-row">
        {[['Gran total', calculo?.gran_total], ['Descuento', calculo?.descuento], ['Subtotal', calculo?.subtotal], ['Transporte', calculo?.transporte], [d.iva === 'exonerado' ? 'IVA (exonerado)' : 'IVA 13%', calculo?.impuesto], ['Valor total', calculo?.total]].map(([etiqueta, valor]) => (
          <div className="stat-tile" key={etiqueta}><span className="stat-label">{etiqueta} (USD)</span><span className="stat-value">{dinero(valor)}</span></div>
        ))}
        <div className="stat-tile"><span className="stat-label">Total m²</span><span className="stat-value">{dinero(calculo?.total_m2)}</span></div>
      </div>
      {calculo?.lineas_sin_precio > 0 && <p className="error">{calculo.lineas_sin_precio} línea(s) sin precio: no suman al total.</p>}

      {!soloLectura && (
        <div className="form-actions">
          <button type="button" onClick={() => guardar(false)} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar borrador'}</button>
          <button type="button" onClick={() => guardar(true)} disabled={guardando}>Guardar y descargar Excel</button>
        </div>
      )}
      {soloLectura && cotizacionId && <div className="form-actions"><a className="button-link" href={api.urlExcelCotizacion(cotizacionId)}>Descargar Excel</a></div>}
      <p className="chat-empty">Después de descargar el Excel, subilo a la carpeta de la OP en SharePoint: Mirage no escribe en SharePoint.</p>
    </div>
  );
}
