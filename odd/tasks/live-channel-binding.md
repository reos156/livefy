# Atar el canal del live a la tienda

El panel del operador acepta hoy cualquier handle de TikTok y el visor carga ese canal, así que
cualquier operador puede mostrar el live de otra tienda. El canal pasa a ser un dato de la tienda,
declarado en su configuración, y en H2 verificado autorizando con TikTok en la misma pantalla.

Issues: #48 (H1, porciones A y B) y #49 (H2, bloqueada por aprobación de app en TikTok).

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
- **T3 — H2: conectar TikTok en esa misma pantalla y verificar el handle declarado.** Issue #49. Cubre
  S3. Escribe el handle verificado y el `open_id` como ancla estable. **Bloqueada por aprobación
  externa de la app en TikTok.**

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
