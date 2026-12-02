# P3 — La lista del live (issue #76)

El catálogo administra y la lista del live elige. La pantalla del catálogo pasa a ser un tablero kanban de dos carriles —catálogo y «En este live», con la oferta fijada arriba del carril del live— y la columna del panel deja de mostrar el catálogo entero y deja de editar.
Dirección de diseño elegida: `design/lista-del-live/02-dos-carriles-oferta-fijada.html`.

## Specs

**S1 — La lista pertenece a un live.** Cada transmisión tiene su propia lista de productos, con orden. Arranca vacía cuando el live empieza y **se vacía cuando termina**. Decisiones del humano: «Es de cada live» y «Se vacía con el live».

**S2 — La columna del panel muestra sólo la lista.** Nada del catálogo entero: sólo los productos elegidos para esta transmisión, en su orden, y desde ahí se ofrece.

**S3 — «Editar» desaparece de la columna.** Editar es del catálogo. La columna ofrece y deja de ofrecer; para cambiar un producto hay un camino al catálogo que no interrumpe el live (verificado: entrar al catálogo no detiene la lectura, L6 del issue #76).

**S4 — Sólo lo que está en la lista se puede ofrecer.** Ofrecer un producto que no está en la lista de este live se rechaza con su propio código. Sin esto, la lista sería decorativa.

**S5 — El alta rápida sigue sirviendo.** Crear un producto durante un live lo deja en el catálogo **y** en la lista de ese live.

**S6 — Kanban de dos carriles.** El catálogo y la lista del live se ven a la vez, se mueven productos entre ambos, y la oferta se lee fijada arriba del carril del live en vez de ser una columna propia. Arrastrar no es el único camino: cada tarjeta lleva su acción.

**S7 — Aceptación humana.** La pantalla se ejercita en la app de escritorio después del espejo; un test no cuenta como aceptación.

## Tasks

| ID | Tarea | Specs | Ruta | Commit |
|----|-------|-------|------|--------|
| L1 | Backend: tabla de la lista, consulta, sumar y quitar, ofrecer sólo lo listado, y limpieza al terminar el live | S1, S2, S4, S5 | writer | — |
| L2 | La pantalla kanban de dos carriles con el detalle del producto | S6 | writer | — |
| L3 | La columna del panel: sólo la lista, sin «Editar», con camino al catálogo | S2, S3 | writer | — |
| L4 | Tests de las tres piezas | S1–S6 | writer | — |
| L5 | Verificación del padre, deploy, espejo y aceptación | S7 | padre | — |

## Log

- L1 — Humano, textual: «quiero que cambiemos el boton de editar porque solo se puede editar desde el catalogo. Te pregunto porque cuando se esta en el live si se entra al catalogo se termina el live, tambien no todo el catalogo deberia mostrarse en el live sino desde el catalogo poder mover a una lista de productos para el live, dame unos diseños me gusta el estilo kanban para que lo tengas en cuentas asi aprovechamos todo el espacio de esta pantalla».
- L2 — Respuesta verificada a su pregunta: entrar al catálogo **no** termina el live. No hay limpieza de desmontaje que detenga la lectura (`apps/desktop/src/live.tsx`, sin `return () =>` que pare), la única parada por acción es `toggle()` (`live.tsx:161-172`) y el socket vive en el proceso principal detrás de `window.livefyIngest` (`src/lib/ingest-client.ts:92-101`).
- L3 — Issue #76 abierto y aprobado antes de cualquier código.
- L4 — Decisiones del humano: lista **de cada live**; **se vacía** al terminar.
- L5 — Dirección elegida: `02-dos-carriles-oferta-fijada.html` (dos carriles con la oferta fijada arriba), entre tres propuestas kanban en el canvas.
- L6 — Humano, textual: «de aqui tome el ejemplo que te pase https://shadcnstudio.com/docs/components/kanban?base=base recuerda usar los componentes de shadcn, y debe tener la opcion drag and drop y de un boton de enviar todos tambien». Tres consecuencias:
  1. **La tarjeta sigue la forma del ejemplo** (precio + chip de estado arriba, título, descripción, chips, hairline y acciones al pie), ya aplicada al artboard en L5.
  2. **El tablero necesita arrastrar y soltar** de verdad. Decisión del padre: `@dnd-kit/core` + `@dnd-kit/sortable` (peer `react >=16.8`, compatible con el React 19 del proyecto), no eventos nativos de HTML5 ni un `div` arrastrable hecho a mano; la premisa del repo prohíbe inventar el control cuando existe la pieza. **Esto cambia `package.json` y el lockfile: el lado Windows necesita instalar antes de correr.**
  3. **«Enviar todos»**: una acción de bloque en el carril del catálogo que suma al live todo lo que falta. Se agregó al contrato del backend como `lineup:addAll` (sin argumentos, con `lineup-no-live`, no-op si no falta nada, en orden de presentación).
- L7 — El arrastre nunca es el único camino: cada tarjeta conserva su botón, y «Editar» abre el detalle sobre el tablero en vez de sacar al operador de la pantalla.
- L8 — Humano, textual: «y en el esquema de la bd no seria ideal crear una tabla aparte donde este relacionado la tienda, el live y los productos, o no se como lo planteaste». Respuesta: `lineupItems` **es** esa tabla, con dos de las tres claves — `liveId` + `productId` + `order` — porque la tienda se alcanza por `lives.shopId` y `products.shopId` y cada mutación la verifica (`shopOf` → `currentLive` → `ownedProduct`). Guardar `shopId` habría dado una segunda verdad que la base no puede validar, con el costo real de una migración futura si se desincroniza. Humano: «dejemoslo asi, era una consulta solamente». Decisión registrada: la tabla queda sin `shopId`; si alguna vez hace falta el historial de listas por tienda, se agrega con una única función que escriba la fila y un índice por tienda.
- L9 — Toda la feature entregada. Evidencia observada por el padre: `bunx vitest run` completo en `apps/desktop` → 50 archivos, **1229 tests**, exit 0; `bun run typecheck` → exit 0; `convex/` 477 tests. Deploy a `polite-parrot-887`: tabla `lineupItems` con sus dos índices, funciones listas en 2,05 s. Espejo a Windows aplicado — `package.json` y `bun.lock` viajaron, así que **Windows necesita `bun install`** por `@dnd-kit/core`, `@dnd-kit/sortable` y el `sheet` del registro.
- L10 — Cortes: `f9ced60` backend de la lista, `377bd5f` el tablero con arrastre y hoja, `871df07` la columna, `8665442` documento, contrato y diseño. Rama `feat/productos-columna`: **24 commits, 9599 líneas autoradas** — tres features (P1, P2, P3) en una sola rama por decisión del humano (L6 de `catalogo-productos.md`). Es la revisión más grande del proyecto y conviene cortarla al publicar, no al revisar.
- L11 — Lo que ninguna prueba automática cubre, y por eso la aceptación es del humano: el arrastre real (jsdom no tiene layout; se probó el mapeo de destinos y el camino de teclado), el resaltado del destino, el reflujo a 1100 px, la hoja sobre el tablero y el recorrido completo con un live de verdad.
- L12 — Humano, textual, con captura del tablero sin live: «En el catalogo no tiene sentido estas restricciones justamente en el catalogo preparamos la lista de los productos para el live: No hay un live en curso, así que nada se puede ofrecer: la oferta se fija arriba de este carril durante un live. Sin live no hay lista: el catálogo sigue disponible para administrar tus productos.» Reabre S1: se entregó «sin live no hay lista», y la lista es justamente lo que se prepara **antes** del live desde el catálogo.

**S8 — La lista se prepara sin live; la oferta no.** Corregido en L12:
1. Con o sin live, el catálogo permite sumar y quitar productos de la lista, y «Enviar todos» funciona. Armar la lista es preparación, no transmisión.
2. Sin live, la lista es la **lista preparada de la tienda** y la pantalla la muestra entera: es la que el próximo live va a usar.
3. Cuando un live empieza, la lista preparada pasa a ser la de ese live; cuando el live termina, la lista se vacía (S1, decisión L4 del humano). Consecuencia asumida: cada live se arma de nuevo, y la pantalla lo dice en vez de sorprender.
4. **Ofrecer sigue exigiendo live.** Lo que no se puede sin transmisión es poner un producto al aire, no elegirlo.
5. El modelo cambia por necesidad: las filas pasan a tener `shopId` —una fila preparada no tiene live del cual deducir la tienda— y `liveId` opcional (ausente = preparada). Se revierte la decisión L8 sobre no guardar la tienda, y por el mismo motivo que la fundaba: la tienda ya no es deducible del live en ese estado.

| ID | Tarea | Specs | Ruta | Commit |
|----|-------|-------|------|--------|
| L6 | Backend: lista preparada (`shopId` + `liveId` opcional), adopción al empezar el live, limpieza al terminar | S8 | writer | — |
| L7 | Tablero: sumar/quitar/enviar todos habilitados sin live, con los textos al día | S8 | writer | — |
- L13 — Corrección entregada y verificada. Evidencia observada por el padre: `bunx vitest run` completo en `apps/desktop` → 50 archivos, **1245 tests**, exit 0; `bun run typecheck` → exit 0; `convex/` 489. Deploy a `polite-parrot-887`: índices `by_shop_order` y `by_shop_product` creados y `by_live_product` borrado en 1,97 s — antes de empujar verifiqué con `bunx convex run --inline-query` que `lineupItems` tenía **0 filas**, porque el `shopId` requerido habría rechazado documentos viejos. Espejo a Windows aplicado (16 archivos, sin dependencias nuevas).
- L14 — Cortes de la corrección: `8642740` backend, `b3d22b1` tablero y tests, `0295ce0` documento y contrato. Rama `feat/productos-columna`: **28 commits, 10277 líneas**.
- L15 — Copia en pantalla, para revisar con ojo crítico: sin live el carril se llama «Lista preparada» y dice que el próximo live arranca con ella y la vacía al terminar; vacío dice «Tu lista preparada está vacía: sumá productos del catálogo y el próximo live arranca con ellos.»; la oferta explica que sin live nada se ofrece y cierra con «Preparar la lista no necesita live.». Con live: «En este live» y «N de M · se vacía al terminar». Mientras la lista no llegó, el carril se llama sólo «La lista», porque nombrarlo de una u otra forma sería afirmar algo que todavía no se sabe.
- L16 — Interpretación que quiero dejar visible: «Enviar todos» tuvo que ganar un segundo título de rechazo, porque un envío fallido sin live hablaba de un live que no existe. Es el tipo de copia que sólo se descubre usando la pantalla.
- L17 — Humano, textual, sobre el tablero de tarjetas: «Esto es lo que tenemos hoy … pero primero quiero algo mas funcional cuando sean muchos productos en el catalogo por eso quiero algo mas a este estilo …, puedes buscar si shadcn tiene componentes para este comportamiento ? y genera unos diseños con ese estilo». Investigado: **shadcn/ui no tiene `Transfer List`** (pedido cerrado sin implementar en shadcn-ui/ui#2114); lo oficial que sirve para componerlo es `scroll-area`, `command`, `checkbox` y `table` con selección de filas. Se descartaron los registros de terceros (`@drift-ui/transfer-list`, `harshj/transfer-list`) por no ser oficiales.
- L18 — Humano, textual, con la captura del diálogo de Word: «me parecen muchos botones de "Sumar Live" por cada producto mejor una opcion asi, recuerda que debe ser minimalista y funcional la UI, no te olvides de la opcion de "Editar"». Consecuencia de diseño: ninguna acción por fila; casillas + acciones en bloque, y «Editar» en el pie de la zona marcada. Aplicado a las tres direcciones del canvas antes de elegir.
- L19 — Dirección elegida por el handoff: `design/catalogo-transferencia/02-tabla-con-seleccion.html` — tabla con selección, barra de acciones y la lista del live como riel al costado. Reemplaza como pantalla la dirección anterior (`design/lista-del-live/02-…`), que el humano descartó por no escalar a muchos productos. Lo que **no** cambia: la lista por live, su preparación sin live, su adopción al empezar, su vaciado al terminar y que ofrecer exige live (S1, S4, S8).
- L20 — Humano, textual, sobre la tabla: «porque no ponemos un icono de editar en cada producto este si tiene sentido que sea por cada uno, mantengamos este estilo al editar …, saca del package los componentes que ya no vamos a usar». Consecuencias: el lápiz vuelve a ser la única acción por fila; la hoja del detalle no se rediseña; y se retira el arrastre con su dependencia.
- L21 — Se retiraron `@dnd-kit/core` y `@dnd-kit/sortable` del manifiesto y del lockfile, y con ellos todo el andamiaje de arrastre. Auditoría de `src/components/ui/`: **ninguno huérfano** — se probó con una búsqueda de importadores sobre los 16 archivos y todos tienen al menos uno (`textarea` lo usa `input-group`). El `checkbox` entró sin tocar `package.json` porque se apoya en `@base-ui/react`, que ya estaba. Saldo: **-2 dependencias**.
- L22 — El worker se negó a poner ↑/↓ como apariencia y tuvo razón: sin escritura de orden, un control así promete guardar y no guarda. Se agregó `lineup:reorder` (`{productId, direction}`), que intercambiaba dos `order` y nada más. **Retirada en L28**: el humano decidió que la lista no se reordena a mano, y se borraron la mutación, el helper y sus tests.
- L23 — Evidencia observada por el padre: `bunx vitest run` → 50 archivos, **1270 tests**, exit 0; `bun run typecheck` → exit 0; deploy a `polite-parrot-887` con `lineup:reorder` (2,09 s; comprobado que responde validación de argumentos, o sea que existe). Espejo a Windows aplicado (10 archivos). Cortes: `707b157` backend del orden, `31b98e2` la tabla, `6deec85` documento y diseño. Rama: **32 commits, 11 449 líneas**.
- L24 — Deuda de copia que quiero revisar con uso: la tabla conserva «Enviar todos» en el encabezado aunque la barra de selección ya tiene «Sumar N». Puede ser redundante o puede ser la acción que evita seleccionar 48 casillas; se decide probándolo.
- L25 — Humano, textual: «espera» (freno antes de implementar), y después: «omite lo del dialog eso lo estaba pensando por la accion de eliminar que es destructivo pero ya lo quitamos y dejamos solamente archivar que no es destructivo y se puede restaurar». Consecuencia: **no se instala `dialog` ni ningún sustituto**. Sin acción destructiva no hay fricción que justificar, y archivar se deshace restaurando desde la misma fila.
- L26 — Corrección entregada: archivar/restaurar como ícono por fila (con el nombre del producto en la etiqueta accesible), la barra de selección sólo con lo que actúa sobre un conjunto, y el riel con quitar-por-entrada y «Vaciar la lista». Decisión de copia: «Limpiar» limpia la selección y «Vaciar la lista» vacía la lista — dos botones con nombres distintos porque significan cosas distintas y se ven juntos.
- L27 — Evidencia observada por el padre: `bunx vitest run` → 50 archivos, **1275 tests**, exit 0; `bun run typecheck` → exit 0; espejo a Windows aplicado (3 archivos). Sin deploy (`convex/` no se tocó) y sin dependencias nuevas. Commit `18648e8`. Rama: **34 commits, 11 613 líneas**.


- L28 — Humano, textual: «Ahora puedes activar que con el doble click de cada elemento de la tabla de productos se envie hacia la lista del live, y elimina la funcionalidad del backend del lineup:reorder y lineupFunctions.reorder». Entregado: el doble clic envía el producto por el mismo camino de escritura, rechazo y pendiente que el botón —y no dispara desde el lápiz, la casilla ni los íconos, ni envía lo que ya está en la lista o está archivado—; y el reordenamiento se borró del backend (mutación, `moveInLineup`, 9 casos) y del cliente. Deploy a `polite-parrot-887`: `lineup:reorder` respondió «Could not find public function», o sea que ya no existe en el entorno.
- L29 — Evidencia: `bunx vitest run` → 50 archivos, **1262 tests**, exit 0; `convex/` 489; `bunx tsc -p convex/tsconfig.json` y `bun run typecheck` → exit 0. Búsqueda de `reorder` en el repo: sin referencias de código, sólo prosa que dice que se quitó.
