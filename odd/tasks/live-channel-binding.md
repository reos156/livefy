# Atar el canal del live a la tienda

El panel del operador acepta hoy cualquier handle de TikTok y el visor carga ese canal, así que
cualquier operador puede mostrar el live de otra tienda. El canal pasa a ser un dato de la tienda,
declarado en su configuración, y en H2 verificado autorizando con TikTok en la misma pantalla.

Issues: #48 (H1, porciones A y B, entregada) y #49 (H2, **desbloqueada el 2026-11-29**: el humano
confirma que la app de TikTok ya está aprobada).

## Specs

- **S1 — El live del panel es el de la tienda y nunca uno libre.** Textual: «la idea es que
  solamente sea el de su tienda y no dejarlo libre». Ningún camino del panel del live acepta un
  handle escrito por el operador.

- **S2 — El nombre de usuario se declara en la configuración de la tienda, no en la pantalla
  principal.** Textual: «cuando se cree la tienda pedirle el nombre de usuario de la tienda y asi
  quede atado y no pedirlo en la pantalla principal» y «en #48 en la configuracion de la tienda yo
  diligencio el "balespi.import1"». El campo vive en la configuración de la tienda; el panel solo lo
  muestra.

- **S3 — La verificación de propiedad ocurre en el acto, en la misma pantalla, y no exige que el
  dueño modifique nada en su cuenta de TikTok.** Textual: «Él lo declara y se verifica en el acto» y
  «no quiero generar friccion y que el dueño de la tienda tenga que modificar algo en su cuenta de
  tiktok o usar tiktok developer». Sin códigos en la bio, sin cambios de ajustes, sin portal de
  desarrolladores para el dueño. La app de TikTok es de Livefy y se configura una sola vez.

- **S4 — Sign-in y login quedan como hoy.** Textual: «dejemos el sigin y login como lo tenemos hoy y
  usar la conexion a tiktok en la configuracion de la tienda». Email/contraseña y Google siguen
  siendo los métodos de entrada; TikTok no se agrega como método de login, solo como conexión.

- **S5 — Una sola cuenta de TikTok por tienda.** Decisión registrada el 2026-11-29: la cuenta que
  transmite el live es la misma que guarda `tiktokBotHandle`, así que se reutiliza esa columna y no
  se agrega otra. Consecuencia aceptada por escrito: al volverse declarable por el dueño, esa columna
  deja de ser platform-owned y el dueño pasa a fijar también la cuenta del bot.

- **S6 — El operador del live no es la cuenta que transmite.** Textual: «la cuenta del operador del
  live no es la misma cuenta del live porque esta cuenta esta haciendo la transmision en vivo». La
  sesión del operador no participa jamás en la resolución del canal.

Los cinco criterios de aceptación de #49 suben a specs al desbloquearse H2, citados verbatim del
cuerpo aprobado de la issue:

- **S7 — El canal no se deriva ni se sugiere de la sesión del operador.** Textual: «El canal del live
  no se puede derivar ni sugerir a partir de la sesión del operador: autenticarse con una cuenta de
  TikTok distinta no cambia el canal de la tienda.»
- **S8 — Solo el dueño de la tienda conecta o cambia la cuenta.** Textual: «Un operador que no es el
  dueño de la tienda no puede conectar ni cambiar la cuenta de TikTok de esa tienda.»
- **S9 — El handle guardado viene de TikTok, no de un campo.** Textual: «El handle guardado proviene
  de la API de TikTok, no de un campo de texto.» Consecuencia ya decidida en la issue: «Un handle que
  no coincide con la cuenta conectada se rechaza.»
- **S10 — Sin el scope, el flujo falla explícito.** Textual: «Si el scope `user.info.profile` no está
  aprobado, el flujo falla de forma explícita y no silenciosa.»
- **S11 — Queda auditoría de la verificación.** Textual: «Quedan registradas la fecha y la identidad
  de la verificación.» Más el ancla estable ya decidida: «Se debe persistir `open_id` como ancla
  estable además del handle.»

## Tasks

- **T1 — Porción A: el panel lee el canal desde la tienda y pierde el campo de texto.** Issue #48. Cubre S1 y
  S6, y la mitad visible de S5. Rutas: renderer del panel y su test. Sin cambios de schema ni de
  backend: `ShopView.tiktokBotHandle` ya existe. La forma visual ya está aceptada en
  `design/panel-marcos/01-superficies-sin-caja.html`, donde el handle es `<p class="handle">` y no un
  input. Estado sin canal: el control queda inerte y explica el motivo con el patrón de Alert que la
  columna ya usa. **Entregada en `92b051f`**: el motivo se pinta en la fila existente
  `live-channel-reason` (la que el botón de encendido ya declaraba en `aria-describedby`), no en el
  `Alert` de esa columna, que es el de fallo de carga y no tiene ese id. El canal se normaliza
  quitando una arroba inicial y espacios, porque hay fixtures que guardan el handle con `@` y el
  proceso principal lo rechaza.
- **T2 — Porción B: campo editable del canal en la configuración de la tienda.** Issue #48. Cubre S2 y completa
  S5. Incluye reescribir el comentario de `apps/desktop/convex/schema.ts:22-24`, que hoy garantiza lo
  contrario, y actualizar los tests del wizard que esperan ver el handle read-only con «pendiente de
  asignación». **Bloqueada por decisión de diseño del humano**: la pantalla ya está aceptada y esto
  agrega un control, así que primero hay que producir láminas y que el humano elija una.
- **T3 — H2, datos: `open_id` y auditoría de la verificación.** Issue #49. Cubre S11. Agrega a
  `shops` las columnas opcionales `tiktokOpenId`, `tiktokVerifiedAt` y `tiktokVerifiedBy`, sin
  backfill (ninguna tienda tiene el dato). Ruta: `convex/schema.ts` y su test. **Reabierta el
  2026-11-29**: el bloqueo externo se despejó.
- **T4 — H2, backend: verificar la cuenta conectada contra TikTok.** Issue #49. Cubre S7, S8, S9 y
  S10. Primera `action` del repo: resuelve el `userId` de Clerk desde `tokenIdentifier`, pide el
  token con `getUserOauthAccessToken(userId, 'oauth_tiktok')`, llama a
  `GET /v2/user/info?fields=username`, y escribe handle + `open_id` + auditoría en una mutation
  interna que sólo acepta al dueño (`shops.ownerId`). El token nunca cruza al renderer. Requiere
  `CLERK_SECRET_KEY` en el deployment y `@clerk/backend` como dependencia.
- **T5 — H2, pantalla: la acción de conectar en la fila del canal.** Issue #49. Cubre S3, S9 y S10 en
  lo visible. Ocupa la fila que T2 dejó reservada (`shop-wizard.tsx:409-411`, entre el valor y
  «Cambiar»). **Dirección elegida el 2026-11-29**: `design/tienda-conexion-tiktok/03-canal-es-una-
  cuenta.html` — el canal se lee como cuenta (retrato, nombre visible y handle de TikTok), conectar
  es la acción principal y declarar a mano queda como camino secundario explícito. **En
  implementación.**
- **T6 — H2, transporte de conexión: cerrar el viaje a TikTok y la vuelta.** Issue #49. Cubre S3 y
  S10 en el camino real. Hoy la pantalla pide la cuenta a Clerk y llama a `verifyChannel`, pero el
  viaje no cierra: `createExternalAccount` devuelve `verification.externalVerificationRedirectURL`,
  que hay que abrir fuera del documento, y nada ejecuta `handleRedirectCallback` al volver, así que
  el backend responde `tiktok-not-connected`. Además `accountRedirectUrl()` devuelve la URL del
  documento (`http://127.0.0.1:5173/` en dev), que no coincide con `livefy://renderer/`. **Bloqueada
  por decisión de transporte**: usar el opener interno del SDK o un canal IPC propio del main.

- **T7 — QR del lado servidor: pedir el QR, vigilarlo y canjear el código.** Issue #49, camino QR. Cubre
  S3, S9, S10 y S11 sin Clerk. Rutas: `convex/tiktok.ts` (acción `startConnection` y `checkConnection`),
  un módulo puro con las llamadas a TikTok, y la tabla de conexiones pendientes. Credenciales
  `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` en el deployment. El token de refresco se guarda cifrado.
- **T8 — Pantalla del QR: mostrar el código, esperar y pintar el resultado.** Issue #49. Reemplaza el
  camino visual de Clerk por el QR (`qrcode` ya instalado en el renderer) con los estados ya diseñados
  en `03-canal-es-una-cuenta.html`: sin conectar, escaneando, verificado, no coincide, permiso faltante,
  vencido, revocado.

- **T9 — Abrir el visor sólo si la cuenta está transmitiendo.** Issue #49, extensión pedida por el humano
  al usar la app: hoy el visor despliega la página de TikTok aunque no haya live y el operador termina
  viendo «El LIVE finalizó» y lives sugeridos de otras cuentas. Antes de montar el visor se consulta
  TikTools `POST /webcast/bulk_live_check` (semántica del proveedor: `live` | `offline` | `unknown`,
  donde `offline` es seguridad de que no transmite y `unknown` conserva el estado anterior). Sin key
  válida o ante un fallo, degrada a abrir como hoy: la comprobación mejora, no bloquea.

## Log

- **L1 — Pedido original del humano, textual:** «tengo un hallazgo en el funcionamiento con la
  opcion de ingresar el usuario del live el usuario podria usarlo para cualquier live y la idea es
  que solamente sea el de su tienda y no dejarlo libre, se me ocurre 2 opciones cuando se cree la
  tienda pedirle el nombre de usuario de la tienda y asi quede atado y no pedirlo en la pantalla
  principal, y la otra opcion es obligarlo a autenticarse con el social provider tiktok que esta
  disponible en clerk y no se si de esta forma ya tomamos directamente el dato del usuario para el
  live asi como lo hacemos con google».
- **L2 — Corrección del humano, textual:** «la cuenta del operador del live no es la misma cuenta del
  live porque esta cuenta esta haciendo la transmision en vivo». La cuenta con la que se entra a la
  app no se usa para el live, solo para extraer el `open_id`; cuando el operador quiere comentar se
  le pide login con su propia cuenta. Esto invalida «obligarlo a autenticarse» como fuente del canal.
- **L3 — Decisión de campo, textual:** el humano eligió reutilizar `tiktokBotHandle` porque la cuenta
  que transmite es la misma que la del bot.
- **L4 — Pedido de validación, textual:** «validemos si el loguearnos con clerk en tiktok es util y
  podemos obtener lo necesario, sino dejemos el sigin y login como lo tenemos hoy y usar la conexion
  a tiktok en la configuracion de la tienda y usar el token y la api de tiktok para sacar el valor
  del live de la tienda». Resultado: el login no aporta capacidad sobre la conexión; Clerk permite
  vincular sin habilitar sign-in, y con credenciales propias aparece el campo de scopes adicionales.
- **L5 — Fricción y momento de la verificación, textual:** «no quiero generar friccion y que el dueño
  de la tienda tenga que modificar algo en su cuenta de tiktok o usar tiktok developer». El humano
  eligió «Él lo declara y se verifica en el acto».
- **L6 — Riesgo aceptado, textual:** el humano eligió reutilizar `tiktokBotHandle` aun sabiendo que el
  dueño pasa a fijar también la cuenta del bot. Se registra como decisión, no como descuido.
- **L8 — Evidencia de código:** el handle del live es estado de sesión en React, nunca persistido
  (`apps/desktop/src/live.tsx`, «Session state, not persisted»); `ShopView` ya expone
  `tiktokBotHandle`; el validador del handle vive en `apps/desktop/electron/live-surface.cjs`.
- **L9 — T1 entregada en `92b051f`** (rama `fix/live-channel-binding`, sin push). RED observado
  antes del cambio en `panel.test.tsx`: 4 fallos de 73. Verde: 73/73 exit 0, suite completa 605/605
  exit 0, typecheck exit 0. Sincronizada a Windows.
- **L10 — Estado conocido después de T1:** nada escribe `tiktokBotHandle` todavía, así que la tienda
  existente muestra el estado «sin canal» hasta que el valor se cargue por back-office o hasta que
  llegue T2. No es un defecto: es el productor que falta.- **L11 — Tamaño de la rebanada:** `61f1be2` son 437 líneas cambiadas, por encima de la guía de
  ~400. Se deja en un solo commit a propósito: 225 de esas líneas son `panel.test.tsx`, que se
  reescribió porque el comportamiento cambió; separar la prueba de lo que prueba daría una rebanada
  falsa. La rama `fix/live-channel-binding` tiene un solo commit sobre `https-origin/main` y no se
  publicó.
- **L12 — Decisión del humano (2026-11-29), textual:** «Esperar a T2 con el campo editable». No se
  escribe `tiktokBotHandle` por back-office. El canal de la tienda existente entra cuando exista el
  campo editable de T2, así que la pantalla de configuración no es un lujo: es el único productor.
  Siguiente paso: láminas de diseño para T2 y elección del humano antes de implementar.
- **L13 — Láminas de T2 entregadas (2026-11-29):** `design/tienda-canal-tiktok/` con tres
  direcciones para el campo del canal en la configuración de la tienda —
  `01-canal-en-el-paso.html`, `02-declaracion-con-consecuencia.html`, `03-declarado-como-valor.html`.
  El campo se ubica en el paso 1 «Tu tienda» del wizard real (`/app/store`). Las tres reservan, sin
  dibujarlo, el lugar donde T3 pondrá «Conectar con TikTok». Antes de dibujar se sincronizó el
  sistema de diseño: ningún valor de token había derivado contra `styles.css`, pero el inventario de
  primitivas y las reglas de movimiento y carga estaban viejas y el stack de componentes en oscuro
  era ilegible; ambos corregidos en `design/system.md` y `design/system.html`.
- **L14 — Rebanadas en la rama:** `2d4403d` es el código de T1 (445 líneas, 225 de ellas el test
  reescrito: separar la prueba de lo que prueba daría una rebanada falsa). `d7fbae8` es el diseño de
  T2 (láminas y sincronización del sistema), grande en líneas porque son tableros HTML que se revisan
  en el canvas, no línea por línea. Metí el diseño en el commit del código por error y lo separé antes
  de publicar nada.
- **L15 — Dirección elegida (2026-11-29):** el humano eligió
  `design/tienda-canal-tiktok/03-declarado-como-valor.html` — «Declarado como valor, edición a
  pedido». T2 se reabre con esa forma: la tienda con canal lo ve como valor con una acción
  «Cambiar», y la tienda sin canal ve el campo abierto. El tradeoff aceptado: dos formas del mismo
  campo, y la más frecuente al principio —tienda nueva— es la más cara de mantener.
- **L16 — T2 entregada (2026-11-29).** `completeWizard` acepta `tiktokBotHandle` del dueño: normaliza
  (trim y una `@` inicial, igual que el panel), valida con `^(?=.*[A-Za-z0-9])[A-Za-z0-9._]{2,24}$`
  antes de escribir, guarda `undefined` cuando el campo no viene y borra el canal cuando llega vacío.
  `whatsappBotNumber` sigue platform-owned. El comentario del schema se partió por identificador y ya
  no promete que ninguno se acepta del cliente. La pantalla implementa la dirección 03: fila de valor
  con «Cambiar» cuando hay canal, campo abierto cuando no, y «pendiente de asignación» en ninguna
  parte. Se corrigieron dos documentos que quedaban contradiciendo al código: el comentario de
  `convex/migrations.ts` y la decisión D-D de `odd/tasks/config-wizard.md`, esta última marcada como
  superada sin reescribir su historia.
- **L17 — Verificación independiente de T2: todo MET, sin defectos bloqueantes.** Confirmó por lectura
  del código, no por nombres de tests, que `ownerId` sigue derivado del servidor, que un handle
  rechazado no escribe nada ni en alta ni en edición, que los tres significados del campo están
  clavados por tests separados y que el renderer coincide con la lámina elegida. Suite 622/622 exit 0 y
  typecheck exit 0 en una copia de trabajo aparte. Avisos no bloqueantes aceptados: un `@` solo
  normaliza a vacío y limpia el canal; un handle viejo que no cumpla la regla nueva bloquea el guardado
  hasta reemplazarse (el error sí se muestra).
- **L18 — Incidente del paso 3 (2026-11-29): era el deployment, no el código.** El humano reportó que
  guardar en el paso 3 «no hacía nada». El error real, en devtools: `ArgumentValidationError: Object
  contains extra field 'tiktokBotHandle' that is not in the validator`. El deployment de desarrollo
  (`polite-parrot-887`) seguía corriendo el `shops:completeWizard` anterior a T2, sin ese argumento;
  se confirmó leyendo el validador desplegado, no adivinando. Se desplegaron las funciones al
  deployment de desarrollo (`bunx convex dev --once`, «Convex functions ready!», exit 0). Producción
  no se tocó. Lección: un cambio de argumentos en una mutación necesita desplegar las funciones; el
  espejo de Windows copia archivos, no despliega nada.
- **L19 — Dos correcciones que el incidente dejó a la vista (2026-11-29).** (1) El canal pasa a ser
  obligatorio en el paso 1, por decisión del humano: la tienda no avanza sin un handle válido, así que
  el wizard nunca manda uno vacío y una tienda guardada siempre tiene canal; vaciar deja de ser
  posible y cambiar es reemplazar. (2) Un guardado que falla por una razón no reconocida ahora pinta
  una frase propia —«No pudimos guardar la tienda. No se perdió nada de lo que cargaste: probá de
  nuevo.»— y `submit` pasó a `async` con `try/catch/finally`, que cubre también un fallo lanzado antes
  de que exista la promesa. Honestidad sobre el alcance: no se logró reproducir la invisibilidad
  original; lo que se probó es que un rechazo desconocido queda visible y que los códigos conocidos
  conservan su frase.
- **L20 — Banner falso sobre un live que sí carga (2026-11-29).** Con el canal guardado y andando,
  apareció «TikTok no cargó: load-rejected» encima de un visor que mostraba el live real. Causa: TikTok
  redirige camino al live y Chromium reporta el documento abandonado como `ERR_ABORTED` (-3); el
  proceso principal trataba ese aborto como fallo, tanto en `did-fail-load` como en el `catch` del
  `loadURL`. Arreglo: el aborto deja de ser un fallo y el resto sigue siéndolo, con un test que lo
  fija en las dos direcciones para que el perdón no se coma los fallos de verdad.
- **L21 — Cierre del alcance (2026-11-29).** El humano dio por cerrados los ajustes de esta feature.
  Entregado en `fix/live-channel-binding`, 5 commits y 24 archivos, **sin publicar**: T1 (el panel lee
  el canal de la tienda), el diseño de T2 con su sistema sincronizado, T2 (el dueño declara el canal,
  dirección 03) y los dos arreglos que el uso real destapó —el canal obligatorio en el paso 1 con el
  guardado que ya no falla en silencio, y el banner falso por `ERR_ABORTED` sobre un live que sí
  cargaba—.
  Verificación final del bloque: suite 628/628 exit 0, typecheck exit 0, sin cambios de `package.json`,
  espejo de Windows sincronizado.
  Estado de tareas: **T1 y T2 cerradas. T3 sigue pendiente y bloqueada** por la aprobación de la app
  en TikTok para una app no publicada; nada de lo entregado depende de ella, porque el canal funciona
  con el valor declarado.
  Nota operativa para el release: el deployment de desarrollo (`polite-parrot-887`) ya corre las
  funciones nuevas; **producción sigue atrás** y se despliega al publicar.
- **L22 — H2 se desbloquea (2026-11-29).** Pedido del humano, textual: «podemos retomar el issue
  #49». Consultados el estado de la issue y su bloqueo, el humano eligió la opción «La app de TikTok
  ya está aprobada — retomar H2 de verdad». Queda despejada la dependencia externa que la feature doc
  registraba desde L21; el resto de las precondiciones no se infiere, se verifica (L23).
- **L23 — Evidencia de precondiciones, medida en el repo (2026-11-29), antes de escribir código.**
  Lo que ya existe: `@clerk/electron/react` reexporta `@clerk/react`, así que `useUser` y
  `UserResource.createExternalAccount` están tipados para el renderer de escritorio
  (`@clerk/shared/dist/types/user.d.ts:273`); `createExternalAccount` y
  `ExternalAccountResource.reauthorize` existen en los tipos (`clerk-js/dist/types/core/resources/`
  `User.d.ts:50` y `ExternalAccount.d.ts:19`). Lo que falta: **no hay ninguna `action` en `convex/`**
  (sólo `query`/`mutation`; `http.ts` es un router vacío), **`@clerk/backend` no está instalado**, **no
  hay `CLERK_SECRET_KEY` en el deployment de desarrollo** (sus claves son sólo
  `CLERK_JWT_ISSUER_DOMAIN`, `JWKS` y `JWT_PRIVATE_KEY`) y **`requireUser` devuelve sólo
  `tokenIdentifier`**, no el `userId` de Clerk que pide `getUserOauthAccessToken`. La pantalla ya está
  resuelta: el wizard es alcanzable después de completado (`/app/store`, `app-entry.tsx:118`), así que
  no hace falta superficie nueva. Incidente de proceso: `bunx convex env list` imprime los valores y
  volcó el PEM de `JWT_PRIVATE_KEY` en la conversación de desarrollo; de acá en adelante sólo se
  listan nombres de claves, nunca valores.
- **L24 — Decisión de orden (2026-11-29).** La pantalla de T5 es un cambio de UI, así que por la
  premisa del repo primero se producen láminas y el humano elige; la implementación de T3 y T4 no
  depende de esa elección y puede avanzar antes, pero no se implementa nada del renderer hasta que
  haya dirección elegida.
- **L25 — Láminas de T5 entregadas (2026-11-29):** `design/tienda-conexion-tiktok/` con tres
  direcciones para la conexión y verificación del canal en el paso 1 «Tu tienda» —
  `01-linea-de-estado.html` (el estado en una frase con su acción al final, huella mínima),
  `02-bloque-de-verificacion.html` (sub-superficie propia con badge y auditoría como dato etiquetado)
  y `03-canal-es-una-cuenta.html` (el canal como cuenta: retrato, nombre visible y handle de TikTok,
  conectar como acción principal). Las tres dibujan los seis estados que H2 necesita: sin verificar,
  autorizando, verificado, la cuenta conectada no coincide con la declarada, falta
  `user.info.profile`, y acceso revocado. `design/system.md` estaba al día, así que no hubo
  sincronización previa.
- **L26 — Dirección elegida y handoff de T5 (2026-11-29).** El humano eligió
  `design/tienda-conexion-tiktok/03-canal-es-una-cuenta.html` — «El canal es una cuenta, no un
  campo» — y pidió implementarla en el stack real, tomando del artboard la especificación visual y
  no su HTML. Tradeoff aceptado: es el cambio más grande sobre la pantalla ya aceptada y vuelve más
  lento el camino de sólo declarar. Las otras dos direcciones del mismo diseño quedan como
  alternativas. T5 pasa a «en implementación».
- **L27 — T5 entregada (2026-11-29), con el viaje a TikTok todavía abierto.** La pantalla del paso 1
  es la dirección 03: retrato con la inicial, `@handle`, el nombre que TikTok confirmó y badge de
  estado, conectar como acción principal, «Cambiar» como secundaria y el camino de declarar a mano
  intacto. Los diez códigos de la verificación tienen su frase propia en un mapa cerrado y tipado.
  `display_name` viaja desde `user.info.basic` (sin scope nuevo) y cae al handle cuando TikTok no lo
  manda. Checks: suite 673/673 exit 0, typecheck exit 0. Se corrigieron dos cosas en el camino: el
  doble de `main.test.tsx` tuvo que aprender `useAction`/`useUser` (superficie derivada, aprobada por
  el padre, sin tocar aserciones), y el worker se detuvo honestamente en ese bloqueo en vez de
  aflojar un test.
- **L28 — El hueco real del transporte, medido (2026-11-29).** El OAuth de Clerk en Electron es
  genérico pero su consumidor no: `@clerk/shared` expone `oauthTransport.open(url)` como «abrí esta
  URL afuera y esperá el callback», y `@clerk/electron` ya lo registra en el main con el esquema
  `livefy://renderer/` y los canales `clerk:oauth-transport:open|get-redirect-url`. Pero el transporte
  de clerk-js solo lo consumen `SignIn`/`SignUp`, y `CreateExternalAccountParams` no tiene campo de
  transporte: su documentación pide completar en una ruta de callback con
  `handleRedirectCallback`. En la app no existe esa llamada ni esa ruta, y el deep link nunca entra
  al documento. Navegación: no hay que tocar el allowlist de `electron/security.cjs`, porque el deep
  link se captura en el main; sí hay que abrir la URL de verificación con el opener, porque el
  renderer tiene `window.open` bloqueado. Consecuencia: `verifyChannel` responde
  `tiktok-not-connected` hasta que T6 cierre el viaje.
- **L29 — T6 entregada (2026-11-29), con dos partes no probadas y declaradas.** El viaje cierra en
  código: el redirect sale del transporte del shell (`getRedirectUrl()` → `livefy://renderer/`) en
  escritorio y de la URL del documento en web; se abre `externalVerificationRedirectURL` con el
  opener existente del preload; se completa con los parámetros del callback
  (`handleRedirectCallback(params)`) más `user.reload({ rotatingTokenNonce })`; y recién entonces se
  llama a `tiktok:verifyChannel`. Un efecto de montaje gasta el callback que trajo el navegador, una
  sola vez. Dos códigos nuevos entraron al conjunto cerrado con su frase:
  `tiktok-opener-unavailable` y `tiktok-connect-pending`.
  Corrección de firma medida en el SDK instalado: `open` toma un string, no un `URL`.
  **No probado, y por eso no se afirma**: que `handleRedirectCallback` complete por sí solo la
  verificación de una cuenta externa de un usuario ya logueado (sus estados viven en `client.signIn`
  y `signUp.verifications.externalAccount`, que `createExternalAccount` no crea; de ahí el reload con
  nonce como segundo paso); si FAPI pide el nonce en el `/me` para este caso; qué parámetros trae el
  deep link real (si no trae nonce, se completa sin él y nunca se inventa uno); y el camino de
  navegación del build web, que jsdom no puede ejecutar. Checks: suite 679/679 exit 0, typecheck exit
  0. Sigue sin correrse nada contra un TikTok real.
- **L30 — Verificación independiente de H2 (2026-11-29): un bloqueante, encontrado y cerrado.**
  Veredicto inicial: **no aceptable tal como estaba**. S7, S8, S9 y S10 quedaron MET con evidencia de
  código y sondas propias (dos identidades aisladas, cliente rechazado al intentar escribir
  `ownerId`/`tiktokOpenId`/`tiktokVerifiedAt`/`tiktokVerifiedBy`, handle inválido rechazado sin tocar
  la fila, mismatch que no escribe, `scope-missing` distinto de `mismatch`, y `CLERK_SECRET_KEY`
  confinada a `convex/tiktok.ts`). El bloqueante fue **D1 / S11**: `completeWizard` escribía el handle
  nuevo y dejaba vivas las cuatro columnas de auditoría, así que la pantalla pintaba «Verificado» con
  la fecha y el nombre de la cuenta anterior. Arreglado en `2d46fc5` con dos tests primero en rojo
  (reemplazar y vaciar el canal) y un tercero que preserva la auditoría cuando el mismo handle vuelve
  con otro casing. Advisory D2 (`@` suelto que vacía el canal) queda cerrado por el mismo arreglo, que
  ahora también limpia la auditoría al vaciar. D3 (vuelta real a TikTok sin probar) sigue declarado en
  L29. Checks posteriores: suite 682/682 exit 0, typecheck exit 0.
- **L31 — Re-verificación del arreglo (2026-11-29): MET en todos los puntos.** El mismo verificador
  independiente revisó sólo `2d46fc5` y confirmó, con sondas propias, que las cuatro columnas de
  auditoría desaparecen de la fila al reemplazar o vaciar el canal, que quedan intactas cuando el
  campo se omite y cuando el mismo handle vuelve con otro casing (incluida una `@` inicial), que la
  reproducción original de D1 ya no muestra la auditoría vieja ni el nombre de la otra cuenta, y que
  ninguna regla antes MET se rompió: el handle inválido sigue rechazándose sin escribir nada y la
  regla del schema («ausente = el canal declarado no fue probado») ahora se cumple en todos los
  caminos. Checks: suite 682/682 exit 0, typecheck exit 0. Sin defectos pendientes de este lado.
- **L32 — Clerk validado con el CLI 3.4.0 autenticado (2026-11-29).** La app «Livefy» existe con una
  única instancia de desarrollo (`app_3KIbxIkDWq0jwZSzWrleQYbbJZb`), y su publishable key
  (`pk_test_…`, que decodifica a `organic-snake-7233.clerk.accounts.dev`) es la misma que la app ya
  espera. La conexión de TikTok está **sin configurar**: `connection_oauth_tiktok` trae
  `enabled: false`, `client_id: ""`, `client_secret: ""` y `authenticatable: true`. El schema de la
  instancia para esa conexión tiene sólo cinco campos —`authenticatable`, `block_email_subaddresses`,
  `client_id`, `client_secret`, `enabled`— y **ninguno de scopes**, así que la nota de la issue sobre
  un campo «Scopes» en el dashboard no se corresponde con la API de configuración: los scopes se
  piden **por llamada**, con `additionalScopes` en `CreateExternalAccountParams`
  (`@clerk/shared/dist/types/user.d.ts`), y `OAuthScope` es `string`, no una unión cerrada.
  Consecuencia: faltaba pasar `additionalScopes: ['user.info.profile']` en el connect, y sin eso
  TikTok concede sólo los scopes por defecto y el backend sólo podía responder `tiktok-scope-missing`.
  Arreglado en `7ccd3c6` con su test primero en rojo. Sigue vigente que las credenciales compartidas
  de desarrollo no sirven para este camino: Clerk las documenta como provistas por él, pero
  `getUserOauthAccessToken` no puede leer tokens emitidos con ellas.
- **L33 — Pivote decidido por el humano (2026-11-29): flujo QR propio, sin Clerk en el camino del canal.**
  Textual: «me parece interesante este enfoque para la autenticacion
  https://developers.tiktok.com/docs/en/login-kit-qr-code-authorization». Leído ese documento el
  2026-11-29: TikTok expone `POST /v2/oauth/get_qrcode/` (devuelve `scan_qrcode_url` + `token`),
  polling a `POST /v2/oauth/check_qrcode/` con estados `new | scanned | confirmed | expired |
  utilised` y `client_ticket` para verificar integridad, y al `confirmed` llega el `code`. El humano
  eligió la opción «Flujo QR propio en el backend». Consecuencias registradas: desaparece
  `createExternalAccount`, la URL de verificación que abrir, `handleRedirectCallback`, el deep link
  `livefy://renderer/` y la dependencia de credenciales compartidas de Clerk; el token pasa a vivir
  en Convex por tienda (access 24 h, refresh 365 d) y eso **agrega superficie sensible**, además de
  una dependencia para dibujar el QR. Verificado además que **no existe CLI** para el portal de
  TikTok: ni `@tiktok-minis/cli` (otro producto) ni el portal de TikTok API for Business sirven, así
  que las credenciales se cargan a mano. Reemplaza T4 (backend Clerk) y T6 (transporte OAuth); T5
  se conserva en su forma visual y cambia el mecanismo de conexión.
- **L34 — Contrato del QR medido en vivo contra el sandbox (2026-11-29).** Con el client key y secret
  del sandbox leídos de `docs/credentials_tiktok_developers.txt` (archivo local, ignorado por git):
  `get_qrcode` devuelve `scan_qrcode_url` con `authType=1` y `client_ticket=tobefilled` —hay que
  sustituir el ticket— más un `token` de 93 caracteres. Con los scopes sin declarar en la app respondía
  `invalid_scope` incluso para `user.info.basic`; declarados `user.info.basic` y `user.info.profile`,
  ambos se aceptan en el sandbox sin aprobación previa. **La ventana del QR dura 183 segundos** (creado
  20:48:09, `expired` a las 20:51:12), dato que la doc no publica. `check_qrcode` puede responder
  `server_error` a los pocos segundos de creado el QR: es transitorio y hay que reintentar, no abortar
  — un spike mío abortó por eso y perdió un escaneo real. Método de prueba que quedó: correr
  `node scripts/tiktok-qr-spike.mjs 2>&1 | tee /tmp/spike.log` desde `apps/desktop`, que dibuja el QR
  en la terminal además de `/tmp/tiktok-qr.png`. Aún **no verificado**: el canje del código, si
  `redirect_uri` es exigido, y el `username` real que devuelve `/v2/user/info/`. Se agregó la
  dependencia `qrcode@1.5.4` a `apps/desktop` (para el spike y para el renderer de T8); eso cambia
  `package.json` y el lockfile, así que el espejo de Windows necesita su propio install.
- **L35 — T7 entregada (2026-11-29): el QR corre del lado servidor y Clerk sale del camino.** Módulo puro
  `convex/lib/tiktokQr.ts` con transporte inyectado (`requestQrCode`, `checkQrCode`, `exchangeCode`,
  `refreshAccessToken`, `readTikTokUser`, `sealRefreshToken`, `QR_TTL_MS` = 183 s medidos) y conjunto
  cerrado de 14 códigos; `convex/tiktok.ts` reescrito con `startConnection` / `checkConnection` sobre una
  tabla de intentos pendientes por tienda, más un `record` interno que revalida dueño y canal en la misma
  transacción que escribe la auditoría. El access token no se guarda, no se devuelve y no se registra; el
  refresh token se guarda **sellado** (AES-GCM con `TIKTOK_TOKEN_KEY`) y se borra junto con la auditoría
  cuando el canal cambia. Se eliminaron `convex/lib/tiktokVerification.ts` y sus 16 tests, y
  `requireClerkUser`. Los errores transitorios (`server_error`) llevan `retryable: true`, que es lo que
  L34 mostró que hay que hacer. Checks: suite 719/719 exit 0, `tsc --noEmit` exit 0 y además
  `tsc -p convex` exit 0 — este último es necesario porque el tsconfig de la app solo incluye `src` y el
  backend no se typechequeaba. Pendiente inmediato: el renderer todavía llama a `tiktok:verifyChannel`,
  que ya no existe, así que el connect está roto hasta T8.
- **L36 — T9 entregada (2026-11-29): el visor pregunta antes de abrir.** `convex/lib/tiktools.ts` consulta
  `POST /webcast/bulk_live_check` con transporte inyectado y resultado cerrado (`live` | `offline` |
  `unknown` con motivo); `lives:checkStatus` deriva tienda y canal del llamante, sin argumentos, y
  devuelve sólo el estado. En el panel, `open()` consulta primero: **sólo un `offline` seguro mantiene
  el visor cerrado** con su motivo en la fila que el botón ya declaraba; `live`, `unknown`, una key
  ausente, una key vencida o una consulta caída abren como antes, así la comprobación mejora el panel en
  lugar de ser una forma nueva de perderlo. Checks: 786/786 exit 0, `tsc --noEmit` y `tsc -p convex`
  exit 0. **La key se validó en vivo** antes de escribir nada: la del entorno respondía
  `Invalid API key`, la del archivo local `docs/credentials_tiktools.txt` (que además vino como texto
  con etiquetas y hubo que extraer el `tk_…` de 51 caracteres) responde `status_code: 0`, y
  `mundokawaii.col` estaba `offline` en ese momento. `TIKTOOLS_API_KEY` quedó cargada en el deployment
  de desarrollo. Eso desbloquea también la lectura de comentarios (#45), que esperaba la misma key.
- **L37 — Verificación independiente del bloque QR + estado de live (2026-11-29): sin bloqueantes.** MET en
  S1/S7, S8, S9, S10, S11 parcial y en las reglas del gate de live (una caída, una key rechazada, una
  respuesta ilegible o una acción que lanza **nunca** cierran el visor; sólo un `offline` literal lo hace).
  Secretos: `TIKTOK_CLIENT_SECRET` y `TIKTOOLS_API_KEY` no aparecen en el bundle ni en ninguna consulta que
  el cliente pueda llamar; el access token no se guarda, no se devuelve y no se registra. Dos avisos se
  cerraron en `f594baf`: **D1**, el sobre AES-GCM no estaba atado a la tienda y una copia entre filas
  abría igual (ahora la tienda y el `open_id` viajan como `additionalData`, con test); **D2**, dos polls
  solapados permitían que una respuesta lenta repintara el bloque como vencido después de una verificación
  real (ahora hay una sola consulta en vuelo, con test). Quedan como avisos aceptados: **D3** la llave AES
  es SHA-256 sin sal de `TIKTOK_TOKEN_KEY` (aceptable con la llave de 32 bytes generada); **D4** el token
  sellado todavía no tiene consumidor — nada lo lee, y por eso no hay rotación ni revocación más allá de
  reemplazar el canal (ver T10); **D5** faltan tres tests que el verificador dejó escritos (columnas de
  auditoría no escribibles por `completeWizard`, dos polls en vuelo — ya cubierto — y el binding); **D6**
  re-guardar el mismo handle con otro casing conserva la auditoría pero reescribe el casing del dueño.
  Checks: 788/788 exit 0, `tsc --noEmit` y `tsc -p convex` exit 0.
- **T10 — Decidir qué hace la tienda cuando el acceso se revoca (abierta, no bloquea).** Hoy el estado
  «hay que reconectar» sólo aparece si una lectura falla; no queda persistido en la tienda, y el token
  sellado no tiene quien lo use. Si se quiere avisar sin que el dueño entre, hace falta un consumidor
  (releer el handle periódicamente) y un campo de estado; si no, conviene **dejar de guardar** el token,
  que hoy es una credencial de 365 días sin lector.
- **L38 — T10-a entregada (2026-11-29): el token sellado tiene lector, sin cron.** Objeción del humano al
  cron diario, aceptada con razón: el costo no era el consumo (2 llamadas HTTP y ~1 s de acción por
  tienda) sino que **cada refresco invalida el refresh token anterior**, así que un cron diario son 365
  oportunidades por año y por tienda de perder el vínculo para enterarse de algo que nadie puede accionar
  hasta abrir la app. Diseño elegido por el humano: releer **al abrir la app**, con compuerta de 24 h
  (`tiktokCheckedAt`) y fuera del camino crítico — el panel se pinta primero y la relectura corre después.
  `convex/recheck.ts` con `recheck` sin argumentos: sin token o con la comprobación fresca devuelve
  `{ checked: false }` sin red; si relee, refresca, sigue un renombre **sólo si el `open_id` coincide**,
  re-sella el token rotado, actualiza el nombre y limpia el aviso; con `invalid_grant` marca
  `tiktokReconnectRequired`, borra el token y no intenta de nuevo. En la pantalla, el aviso aparece como
  Alert destructivo con «Reconectar» y conserva el handle y la fecha: la prueba es fechada, no se borra.
  Además, una verificación nueva ahora limpia el aviso guardado y fecha la comprobación (`record`), porque
  la verificación ya leyó la cuenta de TikTok. Checks: 822/822 exit 0, typecheck en las dos configuraciones
  y build en 0. Sigue sin ejercitarse contra un TikTok real: la forma de una revocación no se midió.
