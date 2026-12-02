// Canjea el código del Self Client de Zoho (api-console.zoho.com → Self Client → Generate Code) por el refresh token y lo
// guarda en el .env local como CRM_REFRESH_TOKEN. El código caduca en pocos minutos y sirve una sola vez.
// El token NO se imprime: solo se muestra cómo termina. Después hay que copiar el valor del .env a las variables de Plesk.
//
// Uso (pide el código sin mostrarlo en pantalla, zsh):
//   read -s "C?Código: "
//   node --env-file=.env scripts/zoho_canjear_codigo.mjs "$C"
//   unset C
// Requiere CRM_CLIENT_ID y CRM_CLIENT_SECRET en el .env (y CRM_ACCOUNTS_URL si la cuenta no es de EE. UU.).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const codigo = process.argv[2];
const { CRM_CLIENT_ID, CRM_CLIENT_SECRET } = process.env;
const cuentasUrl = (process.env.CRM_ACCOUNTS_URL || 'https://accounts.zoho.com').replace(/\/+$/, '');
const ARCHIVO_ENV = '.env';

if (!codigo || !CRM_CLIENT_ID || !CRM_CLIENT_SECRET) {
  console.error('Falta el código como argumento, o CRM_CLIENT_ID / CRM_CLIENT_SECRET en el .env.');
  process.exit(2);
}

const res = await fetch(`${cuentasUrl}/oauth/v2/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', client_id: CRM_CLIENT_ID, client_secret: CRM_CLIENT_SECRET, code: codigo }),
});
const data = await res.json().catch(() => ({}));

if (!res.ok || !data.refresh_token) {
  console.error(`Zoho no entregó el refresh token (${data.error ?? res.status}).`);
  console.error('Causas habituales: el código ya caducó o ya se usó (generar otro), o la región no coincide con CRM_ACCOUNTS_URL.');
  process.exit(1);
}

const linea = `CRM_REFRESH_TOKEN=${data.refresh_token}`;
let contenido = existsSync(ARCHIVO_ENV) ? readFileSync(ARCHIVO_ENV, 'utf8') : '';
if (/^CRM_REFRESH_TOKEN=.*$/m.test(contenido)) contenido = contenido.replace(/^CRM_REFRESH_TOKEN=.*$/m, linea);
else contenido = contenido.replace(/\n*$/, '\n') + linea + '\n';
writeFileSync(ARCHIVO_ENV, contenido);

console.log(`Refresh token guardado en ${ARCHIVO_ENV} (termina en …${data.refresh_token.slice(-4)}).`);
if (data.api_domain) console.log(`Servidor de la API de tu región: ${data.api_domain} (poner en CRM_API_URL si es distinto del de .env).`);
console.log('Copia ahora el valor de CRM_REFRESH_TOKEN a las variables de entorno de Plesk. No lo pegues en chats.');
