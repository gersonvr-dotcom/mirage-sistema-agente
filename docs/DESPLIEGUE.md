# Checklist de salida a producción

Producción es Plesk (mirage.gixacr.com), sin SSH, y su base de datos **no es accesible desde desarrollo**. Por eso todo
cambio de esquema viaja como un `.sql` idempotente que se corre a mano en phpMyAdmin, **antes** de reiniciar la app.
Copia esta lista en cada entrega y marca cada paso.

## 0. Antes de empezar
- [ ] `npm test` pasa (y `npm run test:db` si se tocaron consultas; usa una BD desechable `test_<DB_NAME>`, no toca datos).
- [ ] Los commits están en `main` y el `git push` lo hace una persona (Claude Code no puede).
- [ ] Si la entrega trae la migración `migration_proveedores_progress.sql` (borra el proveedor duplicado): exportar antes la
      BD desde phpMyAdmin (Exportar → Rápido). Es la única migración que no se puede deshacer.

## 1. Base de datos (phpMyAdmin → BD de Mirage → pestaña SQL)
1. [ ] Pegar y ejecutar `db/verificar_migraciones.sql` (solo lectura). Muestra por migración qué objetos ya existen:
   `aplicado = 0` en alguna fila → esa migración falta.
2. [ ] Ejecutar las migraciones que falten **en este orden** (todas son idempotentes; correr una de más no daña):

   | # | Archivo | Qué hace |
   |---|---------|----------|
   | 1 | `migration_ops_comercial.sql` | columnas comerciales de `ops` (cotización, fecha pactada, OC, observaciones) |
   | 2 | `migration_op_items_detalle.sql` | acabado, cajas, m²/caja y notas por línea de OP |
   | 3 | `migration_proyectos_jerarquia.sql` | tipo de pedido y `proyecto_alias` (obra matriz) |
   | 4 | `migration_financiero.sql` | precios, descuentos, importes y costos; `cotizacion_items` |
   | 5 | `migration_clientes_tipo.sql` | `clientes.tipo` (MIRAGE = interno) |
   | 6 | `migration_cotizaciones_transporte.sql` | `cotizaciones.transporte` |
   | 7 | `migration_op_items_formato.sql` | formato por línea de OP |
   | 8 | `migration_documentos_op.sql` | índice de documentos de SharePoint |
   | 9 | `migration_ops_fabrica.sql` | `ops.fabrica` |
   | 10 | `migration_proveedores_progress.sql` | unifica PROGRESS en PROGRESS PROFILE (**ajusta datos**) |
   | 11 | `migration_documentos_manuales.sql` | carga manual de PIs (`documentos_op.origen`, `documentos_op_archivos`) |
   | 12 | `migration_cliente_alias.sql` | alias de clientes fusionados (`cliente_alias`) |
| 13 | `migration_cotizaciones_borrador.sql` | columnas para cotizaciones creadas en Mirage (`cotizaciones.condiciones`, `cotizacion_items.seccion/m2_por_caja/desperdicio_pct`) |

3. [ ] Volver a correr `db/verificar_migraciones.sql`: todas las filas en `1`.
4. Escribir siempre desde phpMyAdmin o con `utf8mb4` (un `mysql -e` crudo corrompe tildes y ñ).

## 2. Variables de entorno (Plesk → Node.js → Variables de entorno)
Requeridas (si falta alguna, el servidor o la función correspondiente falla):

| Variable | Para qué |
|----------|----------|
| `JWT_SECRET`, `JWT_EXPIRES_IN` | sesión |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | base de datos |
| `AGENT_PROVIDER` (`gemini` o `claude`), `AGENT_TOKEN_LIMIT` | agente y su límite de uso |
| `GEMINI_API_KEY`, `GEMINI_MODEL` / `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_MAX_TOKENS` | según el proveedor elegido |
| `SHAREPOINT_TENANT_ID`, `SHAREPOINT_CLIENT_ID`, `SHAREPOINT_CLIENT_SECRET`, `SHAREPOINT_SHARE_URL`, `SHAREPOINT_OPS_FOLDER_URL` | lectura de SharePoint (Excel Madre, carpetas de OP, PIs); permisos de la app y verificador en [PERMISOS_AZURE.md](PERMISOS_AZURE.md) |

Opcionales (tienen valor por defecto):

| Variable | Por defecto | Para qué |
|----------|-------------|----------|
| `EXTRACTOR_PROVIDER` | el de `AGENT_PROVIDER` | quién lee los PDF de PIs |
| `GEMINI_EXTRACTOR_MODEL` / `ANTHROPIC_EXTRACTOR_MODEL` | el modelo del agente | modelo de lectura de PIs |
| `EXTRACCION_ESPERA_MS` | 25000 | cuánto espera el agente una lectura de PI antes de decir "procesando" (menor que el timeout del proxy) |
| `CRON_TOKEN` | (sin definir: la sincronización diaria por token queda desactivada) | clave larga (mínimo 24 caracteres) que la tarea programada de Plesk envía en el encabezado `X-Cron-Token` (ver §4b). Generar una aleatoria, por ejemplo `openssl rand -hex 32` |

- [ ] Variables nuevas de la entrega cargadas y guardadas. Nunca se pegan claves en chats ni en el repo.
- La lectura de PIs gasta cuota de la API del modelo, pero **no** cuenta contra `AGENT_TOKEN_LIMIT` (se registra en `meta.usage` de cada documento).

## 3. Código en Plesk
1. [ ] Git → **Pull ahora**.
2. [ ] Node.js → **NPM install** (el `postinstall` compila el cliente).
3. [ ] Node.js → **Restart App**.
4. [ ] `https://mirage.gixacr.com/api/health` responde `{"status":"ok"}` y el login funciona.

## 4. Sincronizaciones (Configuración, como administrador)
Cada botón corre en segundo plano y se consulta con polling: el proxy de Plesk corta con 504 las peticiones largas,
así que **no** hay que quedarse esperando una sola petición. En este orden, esperando a que cada una termine:
1. [ ] **Sincronización con Excel Madre 2026** → Sincronizar ahora (OPs, clientes, proyectos, anuladas).
2. [ ] **Cotizaciones y productos por OP** → Sincronizar ahora (líneas, formato, fábrica, proveedor por línea). Tarda varios minutos.
3. [ ] **Precios de cotizaciones** → Sincronizar ahora (precios, descuentos, monedas).
4. [ ] **Documentos de las OPs** → Indexar ahora (índice de PIs, facturas, etc.; no descarga nada). Las PIs se leen al
   preguntar al agente o al validarlas, no aquí.

Antes de dar por buenas las métricas, comprobar que la cantidad de OPs de la BD coincide con las carpetas de SharePoint
(ahí hay más carpetas que OPs si el Excel Madre aún no las trae: eso es esperable).

## 4b. Sincronización automática diaria (7:00 a. m.)
Las cuatro sincronizaciones del §4 se pueden correr juntas, en ese orden, con un solo llamado. Plesk lo hace cada
mañana con una tarea programada; el administrador también puede lanzarlo desde Configuración → **Ejecutar todo ahora**.
No usa el modelo de IA (no gasta cuota de la API). Un paso que falla no detiene los siguientes.

1. [ ] Plesk → Node.js → Variables de entorno: agregar `CRON_TOKEN` con una clave larga y aleatoria (mínimo 24 caracteres).
       Guardar y **Restart App**. Sin esta variable el acceso por token queda desactivado (responde 401).
2. [ ] Plesk → Tareas programadas (Scheduled Tasks) → Agregar tarea, tipo **Ejecutar un comando**, y programarla todos los días:
       ```
       curl -fsS -X POST -H "X-Cron-Token: LA_CLAVE_DE_CRON_TOKEN" https://mirage.gixacr.com/api/config/sincronizar-todo
       ```
       La respuesta es `202` con el estado: el trabajo sigue en segundo plano en la app (por eso no choca con el 504 del proxy).
3. [ ] **Hora:** el servidor suele estar en UTC. 7:00 a. m. de Costa Rica (UTC-6, sin horario de verano) = **13:00 UTC**.
       Confirmar la zona horaria del servidor en Plesk antes de fijar la hora. Elegir una hora en que nadie esté sincronizando a mano.
4. [ ] Probar una vez a mano con el mismo comando y mirar Configuración → *Sincronización automática diaria*: debe mostrar
       "Última ejecución … (automática)" con los cuatro pasos.

Si la tarea con `curl` falla con `curl: (77) error setting certificate verify locations` (el shell de la tarea no ve el archivo de
certificados) y el plan no permite cambiar el acceso SSH (Hosting y DNS → Acceso al alojamiento web → "Prohibido"), usar el script
PHP del repositorio en vez del comando:
1. [ ] En Plesk → Archivos, crear en la carpeta que **contiene** `httpdocs` (nunca dentro de `httpdocs`, ni dentro de la carpeta del
       repositorio, para que un `git pull` no la pise) un archivo, por ejemplo `mirage_sincronizar.php`, con el contenido de
       `scripts/plesk_sincronizar.php`, y reemplazar `PEGA_AQUI_LA_CLAVE` por la clave de `CRON_TOKEN`. Esa copia con la clave no se sube al repo.
2. [ ] Tareas programadas → editar la tarea: tipo **Ejecutar un script PHP**, elegir ese archivo, versión de PHP 7.4 (la instalada),
       diaria a la hora del paso 3. Sin argumentos.
3. [ ] **Ejecutar ahora**: la salida debe ser `HTTP 202 - estado: corriendo`. Un `HTTP 401` es la clave distinta a la de `CRON_TOKEN`;
       "ERROR de conexion" indica el problema de certificados (el mensaje dice qué archivo de CAs usó).
La verificación del certificado queda siempre activa; no usar `curl -k`.
El script ignora las peticiones web (responde 404 sin hacer nada), pero si Plesk solo permite crearlo dentro de la carpeta pública del
sitio, comprobar abriendo su URL en el navegador que muestra 404 o la pantalla de Mirage, nunca su código ni "Falta poner la clave".
Mejor colocarlo un nivel por encima de la carpeta pública si el panel lo permite.

Notas:
- El estado de la última ejecución vive en memoria: un **Restart App** lo borra (la pantalla dirá "Sin ejecuciones desde el último
  reinicio"). El resultado de cada paso también queda en el log de la app (líneas `[sincronización completa]`).
- Si una ejecución ya está en curso, un segundo llamado no lanza otra; devuelve el estado actual.
- Si la app se reinicia a mitad de una ejecución (por ejemplo, un despliegue), se corta; la del día siguiente la repone.
- La clave viaja en el comando de la tarea: no pegarla en chats ni en el repositorio. Para rotarla, cambiar `CRON_TOKEN`,
  reiniciar la app y actualizar el comando de la tarea.
- Lo que revisa el sync del Excel Madre (clientes y proyectos con nombres nuevos) sigue siendo trabajo de las pantallas
  *Normalizar clientes* y *Normalizar proyectos*: un nombre duplicado nuevo aparece cada mañana sin aviso hasta que se revise.

## 4c. Conexión con Zoho CRM (solo lectura)
Con el CRM conectado, el agente responde «¿cuál es el contacto de X?» con buscar_contactos_crm / buscar_cuenta_crm (cuenta, cargo,
correo, teléfono). Sin las variables, responde que el CRM no está conectado y ofrece las OPs y proyectos. La API de Zoho **no usa
usuario y contraseña**: solo OAuth con un Self Client. Quien administre el CRM hace los pasos 1 y 2; las credenciales nunca se pegan
en chats ni en el repositorio.

1. [ ] Confirmar la región: la URL del CRM dice cuál (`crm.zoho.com` = EE. UU.; `.eu`, `.com.mx`, `.in`… cambian las direcciones de
       `CRM_ACCOUNTS_URL` y `CRM_API_URL`). Si es posible, usar un usuario de integración con perfil de solo lectura: el token hereda
       los permisos de quien crea el Self Client.
2. [ ] En `api-console.zoho.com` → **Self Client**: copiar el *Client ID* y el *Client Secret*; en *Generate Code* poner los permisos
       (todos de lectura) `ZohoCRM.modules.accounts.READ,ZohoCRM.modules.contacts.READ,ZohoCRM.modules.deals.READ,ZohoCRM.coql.READ`
       y generar el código (caduca en pocos minutos y sirve una vez).
3. [ ] En el `.env` local poner `CRM_CLIENT_ID`, `CRM_CLIENT_SECRET` (y `CRM_ACCOUNTS_URL` / `CRM_API_URL` si no es EE. UU.). Canjear el
       código sin mostrarlo en pantalla (zsh); guarda `CRM_REFRESH_TOKEN` en el `.env` y no lo imprime:
       ```
       read -s "C?Código: "
       node --env-file=.env scripts/zoho_canjear_codigo.mjs "$C"
       unset C
       ```
4. [ ] Copiar `CRM_CLIENT_ID`, `CRM_CLIENT_SECRET`, `CRM_REFRESH_TOKEN`, `CRM_ACCOUNTS_URL` y `CRM_API_URL` a Plesk → Node.js → Variables de
       entorno y **Restart App**.
5. [ ] Configuración → **Conexión con el CRM (Zoho)** → *Probar conexión*: debe decir "Conexión correcta". Un error de *scope* indica
       que falta un permiso en el paso 2; "credenciales rechazadas", el Client ID/Secret, el refresh token o la región.
6. [ ] En el chat: «¿Cuál es el contacto de RM Arquitectura?» → devuelve el contacto (si la coincidencia es aproximada, dice con qué
       cuenta del CRM la encontró). Verificar con administrador y operador.

Notas:
- Solo lectura: el código no tiene ninguna llamada que cree o modifique datos en Zoho.
- Los datos de contacto que devuelve el CRM **no se guardan** en el historial de la conversación de la base de datos; la respuesta escrita
  del agente sí queda (es lo que el usuario pidió ver). Si otra pregunta los necesita, el agente vuelve a consultar (hay caché de 10 minutos).
- Las lecturas se guardan 10 minutos en memoria para cuidar el límite diario de llamadas del plan de Zoho; un Restart App la vacía.
- Los nombres de campo de Zoho (`Account_Name`, `Title`, `Email`, `Phone`, `Mobile`…) están en `src/services/crm.js`. Si la cuenta usa campos
  personalizados o nombres distintos, se ajustan ahí.

## 4d. Crear cotizaciones (botón "Crear Cotización")
Solo administradores. Arma una cotización con el mismo formato Excel de las de SharePoint, con los precios sugeridos de las cotizaciones
anteriores, y la guarda como **borrador**. El Excel se descarga desde Mirage y se sube a mano a la carpeta de la OP: la app **no escribe en
SharePoint**. Botón en la pantalla de un proyecto, de un cliente y en el chat.

**Antes de reiniciar:** correr `db/migration_cotizaciones_borrador.sql` (migración #13; agrega 4 columnas nullable y es idempotente). Sin ella
el chat y el resto siguen funcionando, pero guardar un borrador falla con `ER_BAD_FIELD_ERROR`.

Cómo funciona y sus reglas:
- **Precio sugerido** por línea (línea + código + acabado + formato): el último precio dado a **ese cliente**; si no hay, el promedio de las últimas 5
  cotizaciones de esa línea a otros clientes (se marca "Revisar"); si no, queda en blanco. Solo cuentan precios de los últimos 12 meses, en USD y de
  cotizaciones que no sean borrador. Todo se puede editar.
- **Cálculo** igual al del Excel: desperdicio 5% por defecto, cajas enteras por m² por caja, importe = precio × m² finales, descuento %, transporte e IVA 13%
  sobre (subtotal + transporte) o exonerado. Los totales del formulario los calcula el servidor con esas mismas fórmulas.
- **Número**: AAAA-NNN-XX. Cada vendedor lleva su propio contador en el año; se sugiere el siguiente (ignorando números aislados muy por encima del resto,
  que suelen ser errores de tipeo del Excel) y avisa si ya existe. Es editable.
- **Borradores**: quedan en la tabla de cotizaciones con estado `borrador`. No cuentan como "lo que se le cotizó al cliente": el agente y las sugerencias de
  precio los ignoran. Si luego se sube el Excel a SharePoint con el mismo número, la sincronización de cotizaciones lo reemplaza por el real.
- **Plantilla**: `db/plantillas/cotizacion.xlsx` (logo, términos, cuentas bancarias y asesor por defecto de la empresa; sin datos de clientes). Se rehace con
  `node scripts/crear_plantilla_cotizacion.mjs <cotización-real.xlsx>` y hay que revisar el resultado antes de commitearlo. El asesor técnico de cada
  vendedor está en `db/plantillas/asesores.json` (siglas → nombre, celular, correo); agregar ahí a los demás.
- Solo USD por ahora.

**Desde el chat** (solo administradores): «Créale una cotización a LHC, proyecto GE 5 ZAPOTAL, vendedor AN: 100 m² de ELYSIAN EY 01 SP R9 120X120X9».
La herramienta `crear_borrador_cotizacion` busca cada producto entre las líneas ya cotizadas, sugiere el precio y primero muestra un **resumen** (líneas, de dónde
sale cada precio, totales) sin guardar nada; solo si el usuario confirma crea el **borrador** y da el enlace. Si falta el cliente, el proyecto, las siglas del
vendedor o la cantidad, pregunta; si un producto no existe o es ambiguo, lo dice. Queda en la auditoría del agente como cualquier acción de escritura.

Verificación tras el despliegue:
1. [ ] Como administrador, abrir un proyecto → **Crear Cotización**: cliente y proyecto vienen elegidos; al escribir las siglas del vendedor aparece el número.
2. [ ] "Cargar las líneas de otra cotización" con una cotización del mismo cliente: los precios dicen "Último precio a este cliente (fecha, número)".
3. [ ] **Guardar y descargar Excel**: abrir el archivo en Excel y compararlo con una cotización real (formato, totales, términos, cuentas bancarias).
4. [ ] Como operador, el botón no aparece y `/api/cotizaciones` responde 403.
5. [ ] En el chat como administrador: pedir una cotización con una frase, confirmar el resumen y abrir el enlace del borrador; como operador, el agente dice que no tiene permiso.

## 5. Verificación con una consulta real
- [ ] Como **administrador**, en el chat: «¿Qué constructora compró más m² en 2026?» → responde con el criterio (solo M2, sin
      anuladas ni internos) y coincide con el ranking del Dashboard.
- [ ] Como administrador: «Valida la PI de la OP 2026-001» → `coincide`, sin errores de lectura.
- [ ] Como **operador**: pedirle precios o PIs → responde que no tiene permiso (solo el administrador ve precios y costos).
- [ ] Detalle de una OP como administrador: aparece **Documentos** con **Subir PI (PDF)**; como operador, no.
- [ ] Revisar el log de la app en Plesk: sin errores `ER_BAD_FIELD_ERROR` (señal de una migración sin correr).

## 6. Si algo sale mal
- Las migraciones solo **agregan** columnas y tablas (salvo la 10): se puede volver al commit anterior sin deshacer la BD.
- Error `Unknown column ...` al arrancar o al abrir una pantalla → falta correr una migración (paso 1).
- `504` en una sincronización → ya corre en segundo plano; recargar Configuración y mirar el estado, no relanzarla.
- Después de cualquier despliegue hay que **reiniciar** la app: el código nuevo no se carga solo.

## Datos que no pertenecen al repositorio
No se suben PDFs de clientes ni de proveedores, CSV con clientes, ni archivos `.env`. Los CSV de carga inicial
(`scripts/tipos_clientes.mjs`) se generan fuera del repo.
