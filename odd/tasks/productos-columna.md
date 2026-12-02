# P1 — La columna Productos del panel (issue #74)

Catálogo de productos propio de la tienda, persistido en Convex, que llena la columna Productos del panel. No depende de TikTok Shop: Colombia no lo tiene y el endpoint de reconciliación de TikTools es PRO+.
Dirección de diseño elegida: `design/productos-columna/02-ficha-del-activo.html`.

## Specs

**S1 — La columna deja de ser un placeholder.** La columna `Productos` del panel lista los productos de la tienda del operador, tomados de Convex. Hoy sólo hay un recuadro que dice «Sin productos cargados. Se persisten en Convex.» y un botón «Crear» deshabilitado (`apps/desktop/src/panel.tsx`).

**S2 — El radio es el control principal de la oferta; arrastrar es el atajo.** Pedido textual del humano sobre el artboard 02: «me gusta la opcion de arrastrar el producto  a activo pero cuando haya muchos productos puede ser un poco dificil por eso me gustaria la opcion de un radio button». Un grupo de radios `producto-activo`, uno por producto (la ficha lleva el marcado del activo, cada fila de la lista lleva el suyo), cambia la oferta. El radio es alcanzable con teclado (`Tab` entra al grupo, flechas mueven la selección) y el arrastre no es el único camino.

**S3 — La ficha del producto activo.** Muestra el nombre, el precio, el detalle y dos acciones: «Dejar de ofrecer» y «Editar». Su encabezado dice «En vivo» junto al control del radio con la etiqueta «Activo».

**S4 — La lista de respaldo.** Debajo de la ficha, un encabezado «Otros productos» con el conteo, y una fila por producto con nombre y precio. El activo no se repite en la lista.

**S5 — Los estados vacíos dicen la consecuencia.** Ficha vacía: título «Nada se está ofreciendo», explicación «Un live sin producto activo no avisa a los leads de ningún cambio.» y la acción «Crear el primer producto». Catálogo vacío: «Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.»

**S6 — Un solo producto activo por tienda.** Activar un producto desactiva el anterior en la misma transacción: nunca dos activos ni cero por un fallo a medias (criterio de aceptación del issue #74).

**S7 — Validación en la frontera, sin escritura parcial.** Nombre no vacío con tope de longitud; precio guardado como entero en unidades menores dentro de rango, nunca como decimal de punto flotante; moneda de una lista cerrada. Un valor inválido se rechaza sin dejar fila ni modificar la existente (criterio del issue #74).

**S8 — Aislamiento por tienda.** Un operador no puede leer ni mutar los productos de otra tienda: el intento devuelve error y no altera datos (criterio del issue #74).

**S9 — Archivar conserva la fila.** Sacar un producto del catálogo es una marca, no un borrado: la fila queda y se distingue de una vigente.

**S10 — La aceptación es humana.** La pantalla se ejercita en la app de escritorio después del espejo a Windows; un test automatizado no cuenta como aceptación. Contrato visual: tokens de `apps/desktop/src/styles.css`, primitivas instaladas en `apps/desktop/src/components/ui`, columna de panel sin superficie ni borde (sólo la hairline bajo su rótulo), ancho por defecto 320 px (`DEFAULT_WIDTHS` en `panel.tsx`).

**S11 — La moneda sale de la tienda, no del producto.** El modelo soporta varias monedas: la tienda guarda la suya (`shops.currency`, de una lista cerrada, `COP` por defecto) y el producto la hereda del lado del servidor. El cliente no puede enviarla ni cambiarla desde la columna; el formulario la muestra como dato, no como control. La lista de monedas deja de ser `['COP']`.

**S12 — Cantidad.** Todo producto declara cuántas unidades tiene (entero, cero o más). Se carga en el formulario y se ve en la ficha. Un producto guardado antes de que el campo existiera no inventa stock: vale cero y se corrige editando.

**S13 — El botón del estado vacío no miente.** «Crear el primer producto» aparece sólo cuando el catálogo está vacío y el formulario está cerrado. Con productos pero ninguno ofreciéndose, la ficha explica la consecuencia y no invita a crear: lo que falta es elegir uno de la lista.

## Tasks

| ID | Tarea | Specs | Ruta | Commit |
|----|-------|-------|------|--------|
| T1 | Tabla `products` en el schema con índices y validadores | S6, S7, S9 | writer | `bc0e4c0` |
| T2 | Queries y mutaciones: listar, crear, editar, activar, archivar; ownership y único activo | S1, S6, S7, S8, S9 | writer | `aad2ec0` |
| T3 | Tests del backend: rechazo sin escritura, único activo, aislamiento por tienda | S6, S7, S8, S9 | writer | `aad2ec0` |
| T4 | La columna real en el panel: ficha, radios, lista, alta y estados | S1–S5, S10 | writer | `d2e4190` |
| T5 | Tests de la columna en `panel.test.tsx` | S1–S5 | writer | `fbccfee` |
| T6 | Moneda en la tienda y cantidad en el producto, sin moneda del cliente | S11, S12 | writer | — |
| T7 | El formulario deja de editar la moneda, suma cantidad, y el CTA deja de mentir | S11–S13 | writer | — |
| T8 | Tests de las tres correcciones (backend y columna) | S11–S13 | writer | — |

## Log

- L1 — Humano, textual: «listo, queria comprobar justo lo que me acabas de confirmar. Entonces procedamos con 1». «1» es la opción 1 de la conversación: catálogo propio en Convex, independiente de TikTok Shop y del país.
- L2 — Issue #74 abierto y aprobado antes de tocar código, como exige `AGENTS.md`. Alcance completo en el issue; este documento lo hace ejecutable.
- L3 — Humano eligió la dirección de implementación al lanzar el handoff del artboard `design/productos-columna/02-ficha-del-activo.html` («Implement the design artboard …»).
- L4 — Humano, textual, sobre el artboard 02: «me gusta la opcion de arrastrar el producto  a activo pero cuando haya muchos productos puede ser un poco dificil por eso me gustaria la opcion de un radio button». Aplicado al artboard y convertido en S2: el radio pasa a ser el control principal y el arrastre queda como atajo.
- L5 — Hecho verificado antes de diseñar: TikTok Shop no opera en Colombia (América = US, MX, BR); `GET /webcast/live-shop` es PRO+ en TikTools; ninguna muestra de `shopProduct*` existe en el repo ni en `node_modules`. Por eso el catálogo es nuestro y ninguna parte de este trabajo puede depender de esos eventos.- L6 — El worker del backend encontró un hueco en la especificación, no en su ejecución: ninguna transición llevaba la oferta de «uno activo» a «ninguno», y S3 («Dejar de ofrecer») y S5 (ficha vacía) la exigen. Se agregó como T2b en vez de recortar la pantalla. `deactivate({ productId })` es no-op exitoso si el producto ya no se ofrece, porque el dato de la pantalla puede estar un clic atrasado.
- L7 — Superficies de los dos writers disjuntas y contrato fijado por el padre antes de lanzarlos: `deactivate` recibe `{ productId }` y devuelve `productView`; crear nunca activa; el radio llama `activate`. El cruce no ocurrió.
- L8 — Defecto corregido por el padre tras revisar la entrega: `products.tsx` importaba `Column` desde `panel.tsx` mientras `panel.tsx` importaba `ProductsColumn` desde `products.tsx` — un ciclo entre el shell y su contenido que el worker había declarado «deliberado». `Column` vive ahora en `apps/desktop/src/column.tsx` y los dos la importan de ahí. Sin cambio de comportamiento: los 131 tests de los tres suites que renderizan el panel siguen verdes y el typecheck sigue limpio.
- L9 — Evidencia de cierre de código, observada por el padre y no sólo reportada: `bunx vitest run` completo en `apps/desktop` → 48 archivos, 1072 tests, exit 0; `bun run typecheck` en la raíz → 1 tarea, exit 0. Backend: 45 tests (products 28 + schema 17). Frontend de la columna: 118 (panel 110 + products 8).
- L10 — Cortes de entrega en `feat/productos-columna`, cinco commits: `3153e63` diseño y documento, `bc0e4c0` tabla y validadores, `aad2ec0` transiciones y sus tests, `d2e4190` la columna y la extracción de `Column`, `fbccfee` tests de la columna y matriz de aceptación. 2455 líneas autoradas: por encima del corte de ~400, registrado acá como límite real de la tanda, no como cinco tajadas parejas.
- L11 — Lo que una máquina no prueba y queda como aceptación humana: reflujo a 320 y 240 px, flechas dentro del grupo de radios, anillos de foco, contraste en claro y oscuro. La matriz en `apps/desktop/README.md` tiene sus nueve filas en `pendiente`.
- L12 — Espejo a Windows aplicado (`scripts/sync-windows.local.sh --apply`) después de los checks: `products.ts`, `products.test.ts`, `lib/products.ts` copiados como nuevos, `schema.ts` y `schema.test.ts` actualizados. Sin cambios en `package.json` ni en el lockfile, así que Windows no necesita instalación nueva.
- L13 — Humano, textual, con dos capturas de la app: «[Image#1] el modelo de datos deberia soportar diferentes monedas, esta se deberia cargar dependiendo de la configuracion de la tienda y no deberia ser modificable desde aqui por eso cambia la visualizacion, falta un campo para colocar la cantidad. [Image#2] cuando ya hay creado un producto el mensaje del boton no es coherente». Reabre T1–T5 y agrega S11–S13. Lo que se ve en la captura 1: el formulario muestra «Moneda» como un campo con «COP» y la ayuda «La tienda vende en pesos colombianos; por ahora es la única moneda del catálogo.», y no hay campo de cantidad. En la captura 2: con un producto en «Otros productos», la ficha vacía sigue ofreciendo «Crear el primer producto».
- L14 — Corrección entregada y verificada. Cortes: `82d677c` modelo (moneda de la tienda y cantidad), `87ece61` escritura de la moneda del lado del servidor, `a97eb94` la columna (moneda como dato, campo de cantidad, estado vacío en dos formas), `2f839fa` diseño y este registro. Total de la rama: 11 commits, 3115 líneas autoradas — límite real de la tanda, muy por encima del corte de ~400 por commit; el revisor tiene que saberlo antes de abrirla.
- L15 — Evidencia observada: `bunx vitest run` completo en `apps/desktop` → 48 archivos, **1097 tests**, exit 0; `bun run typecheck` en la raíz → exit 0; backend 120 (products 37 + shops 64 + schema 19). Deploy a `polite-parrot-887` con `bunx convex dev --once`: funciones listas en 1,87 s; `products:list` y `shops:current` responden `Unauthorized` desde `requireUser`, o sea existen y rechazan al anónimo. Espejo a Windows aplicado después del deploy.
- L16 — Decisión del padre sobre el riesgo que reportó el backend: `products:update` **no** reescribe la moneda. La primera versión lo hacía, y con un cambio de moneda de tienda habría re-etiquetado 25.000 COP como 25.000 MXN sin convertir. Regla vigente: cada precio queda en la moneda en que se registró; la tienda sólo decide la de los productos nuevos.
- L17 — Deuda nombrada, no escondida: el argumento `currency` sigue declarado en `create`/`update` y nadie lo lee, porque Convex rechaza campos no declarados y un renderer viejo no puede romperse; se quita cuando ningún cliente lo mande. Y no existe control de moneda en la pantalla de configuración de la tienda: hoy la tienda vale `COP` por defecto, y un selector sería otro alcance.
- L18 — Humano, textual, con captura de la ficha: «[Image#3] podemos agregar la moneda al final del precio». Se agregó `priceText` en `src/lib/product-api.ts` — el símbolo solo no es la moneda (`$` es COP, MXN y USD a la vez) — y lo usan la ficha y las filas de respaldo, así que todo precio en la columna termina con el código del producto, que es el de su creación (L16). El artboard y sus seis precios siguen la misma regla. Commit `8a4a0f5`; 1098 tests verdes, typecheck limpio, espejo a Windows aplicado.
- L19 — Humano, textual, con captura del formulario: «[Image#4] me parece que podemos eliminar de aqui la seccion de Moneda y mejor indicarlo de una forma sutil en la seccion de Precio, el "Guardar producto" solo "Guardar"». La sección «Moneda» desapareció: el código es ahora un sufijo dentro del campo de precio, con el primitivo oficial `input-group` de shadcn (`InputGroup` + `InputGroupAddon` + `InputGroupText`), que es la regla del registro para un texto dentro de un input — no un adorno hecho a mano. El botón dice «Guardar». Se instalaron `input-group.tsx` y su dependencia declarada `textarea.tsx`, sin cambios en `package.json` ni en el lockfile, así que Windows no necesita instalar nada. Commit `feb19a5`; 1098 tests verdes, typecheck limpio, espejo aplicado.
