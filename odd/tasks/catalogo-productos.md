# P2 — La pantalla del catálogo de productos (issue #75)

El ítem «Productos» de la navegación lateral deja de estar «pronto» y se convierte en la pantalla principal del catálogo. La columna del panel queda para el alta rápida durante un live.
Dirección de diseño elegida: `design/productos-catalogo/03-lista-y-detalle.html` — lista maestra a la izquierda, detalle editable a la derecha.

## Specs

**S1 — «Productos» abre el catálogo.** El ítem de la navegación lateral (`apps/desktop/src/panel.tsx:117`, hoy `soon`) navega a una pantalla propia en una ruta hermana de `/app/store`, con deep link y marcándose como actual. Pedido textual del humano: «podemos agregar la funcionalidad de catalogo de productos habilitando la opcion del panel izquierdo … la idea es que desde aqui sea la parte principal del catalogo de los productos».

**S2 — La pantalla es lista maestra y detalle.** A la izquierda, la lista de productos con nombre, precio con su moneda y estado; a la derecha, el detalle editable del elegido con nombre, descripción, precio y cantidad, y sus acciones. Editar es el acto principal: no se abre un diálogo para corregir un campo.

**S3 — Tres estados, en lectura, y una vista para los archivados.** Cada producto se lee como «Ofreciéndose», «En catálogo» o «Archivado». Los archivados se pueden ver en la misma pantalla y vuelven al catálogo sin reescribir su fila. Hoy `products:list` no los devuelve: hace falta una consulta que los incluya.

**S4 — Las acciones del catálogo, y las que no le pertenecen.** El catálogo administra: crear, editar, archivar y restaurar. **Ofrecer y dejar de ofrecer son del panel del live**, no de esta pantalla (L7): lo que se ofrece se decide durante la transmisión. La pantalla puede leer el estado, pero no cambiarlo. Ninguna pantalla duplica validación de negocio.

**S5 — Precio con moneda y cantidad visible.** Todo precio termina con el código de su moneda, que sigue siendo dato de la tienda y de la creación del producto; la cantidad es un campo editable y se ve en la lista.

**S6 — La creación rápida del panel vive dentro del live.** Pedido textual: «dejar el crear productos de aqui … que solamente se active cuando se este en un live y sea una forma rapida y funcional de agregar un producto». Decisión del humano: cuenta como live **sólo una transmisión conectada y leyendo**, y fuera de un live el botón queda **deshabilitado con la explicación al lado**, remitiendo al catálogo.

**S7 — Aislamiento por tienda.** Un operador no ve ni toca el catálogo de otra tienda desde la pantalla nueva; el intento devuelve error y no altera datos.

**S8 — Aceptación humana.** La pantalla se ejercita en la app de escritorio después del espejo a Windows; un test no cuenta como aceptación. Contrato visual: tokens de `apps/desktop/src/styles.css`, primitivas instaladas, sin controles hechos a mano.

## Tasks

| ID | Tarea | Specs | Ruta | Commit |
|----|-------|-------|------|--------|
| T1 | Backend: consulta del catálogo con archivados y `restore` | S3, S4, S7 | writer | — |
| T2 | Ruta `/app/products` y el ítem de navegación habilitado | S1 | writer | — |
| T3 | La pantalla: lista maestra, detalle editable y acciones | S2–S5 | writer | — |
| T4 | La columna del panel: crear sólo con un live conectado y leyendo | S6 | writer | — |
| T5 | Tests de las cuatro piezas | S1–S7 | writer | — |
| T6 | Verificación del padre, deploy a dev, espejo y aceptación | S8 | padre | — |

## Log

- L1 — Humano, textual: «podemos agregar la funcionalidad de catalogo de productos habilitando la opcion del panel izquierdo …, la idea es que desde aqui sea la parte principal del catalogo de los productos, y dejar el crear productos de aqui … que solamente se active cuando se este en un live y sea una forma rapida y funcional de agregar un producto». Con dos capturas: la navegación lateral con «Productos · PRONTO» y la columna del panel con su botón «Crear».
- L2 — Issue #75 abierto con el alcance y aprobado antes de cualquier código, como exige `AGENTS.md`.
- L3 — Decisiones del humano, textuales: rama — «Seguir sobre feat/productos-columna»; qué cuenta como live — «Sólo transmisión conectada y leyendo»; el botón fuera de un live — «Deshabilitado con la explicación».
- L4 — Dirección de diseño elegida al lanzar el handoff del artboard `design/productos-catalogo/03-lista-y-detalle.html` (lista maestra y detalle), entre tres propuestas abiertas en el canvas.
- L5 — Hecho que condiciona el backend: `products:list` no devuelve archivados y no existe forma de restaurar uno. Por eso T1 agrega la consulta del catálogo completo y la transición de restauración: sin eso, «Archivados» en la pantalla sería una vista vacía o una mentira.
- L6 — P2 continúa sobre la rama de P1 (`feat/productos-columna`) por decisión del humano, aceptando que la revisión sea una sola y grande en vez de dos secuenciales. La premisa de Git del repositorio prefiere merges secuenciales: queda registrado como excepción elegida, no como olvido.- L7 — Humano, textual, comentando el artboard elegido sobre el encabezado del detalle («Ofreciéndose · Dejar de ofrecer»): «Esto sobra, estas opciones son del panel del live». Consecuencia de alcance: la pantalla del catálogo **no ofrece ni deja de ofrecer**. Administra (crear, editar, archivar, restaurar) y lee el estado; la oferta se decide en la columna del panel, durante el live, que es lo que ya hace. Aplicado al artboard: el chip de estado queda como lectura y el botón de oferta desaparece del detalle. T3 se ajusta a eso; T1 no cambia (la consulta sigue necesitando los archivados, y deja de necesitar nada para activar).
- L8 — Humano, textual, sobre la duda que quedó abierta en L7 (si el estado también salía de la pantalla): «dejalo como informativo me parece bien». El estado queda como lectura —«Ofreciéndose» junto al producto, y el estado en cada fila de la lista— y la única cosa que la pantalla no hace es cambiarlo.
- L9 — Humano, textual, con captura del conmutador y del botón: «Puedes agregar esto aqui» sobre la cabecera de la lista maestra. Aplicado al artboard y convertido en T3b: la vista del catálogo se parte con un conmutador «En catálogo / Archivados» en la cabecera de la lista, y «Nuevo producto» pasa a ser la acción primaria al lado. Consecuencia: el producto archivado deja de convivir atenuado en la lista vigente (sería una lista que dice ser el catálogo y muestra lo archivado) y vive en su propia vista, donde se restaura. El conteo de la cabecera dice «5 en catálogo», no el total.
- L10 — Defecto corregido por el padre tras la entrega de T2/T3: `PanelSurface` en `app-entry.tsx` quedó exportado y sin ningún consumidor cuando la ruta empezó a componer la superficie. Código muerto y una segunda forma de montar el panel; eliminado junto con su import. `app-entry.test.tsx` y `routes.test.tsx` verdes después.
- L11 — Evidencia observada por el padre, no sólo reportada: `bunx vitest run` completo en `apps/desktop` → 49 archivos, **1133 tests**, exit 0; `bun run typecheck` en la raíz → exit 0; backend `bunx vitest run convex/` → 405 tests. Deploy a `polite-parrot-887` con `bunx convex dev --once`: funciones listas en 1,8 s. Existencia comprobada en el deployment: `products:catalogue` responde `Unauthorized` desde `requireUser`, y `products:restore` responde `ArgumentValidationError` sobre `productId` — ambas resueltas por el runtime, no ausentes. Espejo a Windows aplicado: `catalogue.tsx` y su test viajaron como nuevos.
- L12 — Cortes: `103ccf3` backend, `2fe7083` la pantalla, `2267630` la ruta y el gate del live, `d253698` documento, contrato y diseño. Rama `feat/productos-columna`: **17 commits, 5801 líneas autoradas**. Es una revisión grande y única por decisión del humano (L6); el revisor tiene que saberlo antes de abrir el PR, y cortarla después del hecho no la haría más revisable.
- L13 — Humano, textual, con captura de la app sin live: «[Image#7] mientras no haya un live no puede haber un producto ofreciendose». En la captura el visor dice «Ningún live conectado» y la ficha de la columna muestra «En vivo» y «Dejar de ofrecer» sobre un producto activo. Es un defecto de la regla, no de la pintura: se entregó un estado que el dominio no permite.

**S9 — Sin live no hay oferta.** Pedido textual (L13): mientras no haya un live no puede haber un producto ofreciéndose. Consecuencias, todas verificables:
1. Activar un producto sin una transmisión conectada y leyendo se rechaza con su propio código, antes de escribir.
2. Cuando una transmisión termina —deja de leer, se desconecta o llega su fin—, el producto que se estaba ofreciendo deja de ofrecerse en la misma transición: la oferta no sobrevive al live.
3. Las pantallas no dibujan «En vivo» ni «Dejar de ofrecer» si no hay live: la columna del panel muestra el producto como «En catálogo» y sus acciones de oferta quedan deshabilitadas con la razón al lado; la pantalla del catálogo lee el mismo estado.
4. Una oferta que ya existiera sin live (dato previo a esta regla) se limpia una vez, no se disimula: el dato se corrige en la base.

**Tasks agregadas**

| ID | Tarea | Specs | Ruta | Commit |
|----|-------|-------|------|--------|
| T7 | Backend: la oferta exige live, termina con el live, y limpia la oferta previa | S9.1–S9.2, S9.4 | writer | — |
| T8 | Pantallas: sin live no se dibuja «En vivo» ni la acción de ofrecer | S9.3 | writer | — |
- L14 — Humano, textual, con dos capturas: «[Image#8] es repetitivo, quitarlo. [Image#9] se sobre entiende que es un nuevo producto, dejar solo "Nuevo"». Aplicado: el encabezado del detalle ya no repite nombre, precio ni unidades —son los campos del formulario de abajo, un hecho leído dos veces— y queda sólo el título, que además nombra la región; el botón dice «Nuevo». Artboard, README y tests alineados. Commit `4fd34b5`; 141 tests de las dos suites verdes.
- L15 — T7 volvió sin implementar y con razón: las superficies que le di incluían `liveProducer.ts`, **que ya no existe** (se retiró en `4fe6eee`), y los finales de transmisión reales —`liveIngest:finish` y las escrituras terminales de `liveIngestWrites`, más `lives:stopReading`— quedaban fuera. Autorizado con superficies ampliadas (A): la oferta se limpia dentro de cada escritura que termina una transmisión, con un predicado único de «terminada» en `lib/liveConnection.ts` que reconcilia las dos definiciones encontradas (`suspended-risk` estaba en una y no en la otra). Cubrir sólo la parada del operador (B) habría dejado reproducible el defecto reportado.
