import { useState } from 'react';
import { api } from '../api';

/** Prueba de solo lectura de la conexión con el CRM (Zoho): pide un token y lee una cuenta, sin guardar nada. */
export function ConexionCrm() {
  const [probando, setProbando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [error, setError] = useState(null);

  async function probar() {
    setProbando(true);
    setError(null);
    setResultado(null);
    try {
      setResultado(await api.probarCrm());
    } catch (err) {
      setError(err.message);
    } finally {
      setProbando(false);
    }
  }

  return (
    <>
      <h2 style={{ marginTop: 32 }}>Conexión con el CRM (Zoho)</h2>
      <p className="chat-empty">
        Con el CRM conectado, el agente puede responder «¿cuál es el contacto de X?» (cuenta, cargo, correo y teléfono). Solo lee:
        no crea ni modifica nada en el CRM. Las credenciales viven en las variables de entorno del servidor (CRM_CLIENT_ID,
        CRM_CLIENT_SECRET y CRM_REFRESH_TOKEN), nunca en esta pantalla. Esta prueba pide un token y lee una cuenta.
      </p>

      <div className="form-actions" style={{ margin: '16px 0' }}>
        <button type="button" onClick={probar} disabled={probando}>
          {probando ? 'Probando…' : 'Probar conexión'}
        </button>
      </div>

      {error && <p className="error">{error}</p>}
      {resultado && <p className={resultado.ok ? 'chat-empty' : 'error'}>{resultado.ok ? `✓ ${resultado.mensaje}` : `✗ ${resultado.mensaje}`}</p>}
    </>
  );
}
