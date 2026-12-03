# G1 — el live no abre con la lista del live vacía

Feature de #84. Una salvaguarda de apertura: con la lista del live vacía, el control de encendido se puede tocar, no abre, y dice por qué. Se hace cumplir en la interfaz y en el servidor. Empieza por una dirección de diseño elegida por el operador, como manda la premisa del repo, porque el aviso aparece al intentar abrir y su lugar y su forma son parte de lo que hay que dibujar.

## Specs

**S1.** Con la lista del live vacía, tocar el control de encendido **no abre el live** y aparece el aviso con el motivo. El control se puede tocar: no es un control deshabilitado en silencio ni una confirmación que deje seguir.

**S2.** «Hay productos» significa al menos un producto cargado en la **lista del live**, se esté ofreciendo o no. Es la lista que administra la columna Productos, no el catálogo de la tienda: veinte productos en el catálogo con la lista vacía no habilitan la apertura.

**S3.** La regla se hace cumplir también del lado del servidor: el arranque de la lectura se rechaza cuando el live no tiene ítems en su lista, con un **código estable** y una frase legible que el renderer mapea como los demás errores de producto. Un intento rechazado no deja la fila del live como si estuviera leyendo.

**S4.** No aplica a un live ya en curso: si la lista se vacía con el live abierto, el live **no se corta**. La salvaguarda es de apertura, no de permanencia.

**S5.** La copia del aviso sale de la dirección de diseño aprobada y nombra el paso: sumar al menos un producto a la lista.

**S6.** Una dirección de diseño elegida por el operador **antes** de implementar. El aviso aparece al intentar abrir, así que su lugar y su forma son parte del diseño.

**S7.** El aviso sigue la dirección aprobada, sin restyling fuera de ella, y usa los primitivos instalados (`Alert`, `Button`, etc.). `bun run typecheck` y `bun run test` en verde en la raíz y bajo `apps/desktop/convex`.

## Tasks

- [x] **T0** (S6) Tres direcciones de diseño en `design/live-sin-productos/`, abiertas en el canvas, y la elección del operador: **02-aviso-en-el-visor.html**. Commit: pendiente.
- [x] **T1** (S1, S2, S5) La interfaz: el control se toca, no abre, y el aviso aparece con la copia de la dirección elegida, dentro del marco punteado del visor, con el control describiéndolo. Ruta: worker. Commit: `36abf57`.
- [x] **T2** (S3) El servidor: rechazo del arranque sin ítems en la lista, con código estable y frase legible, sin dejar la fila como leyendo. Ruta: worker. Commit: `7ac15ad`.
- [x] **T3** (S4, S1, S2) Diferencial del arranque: el live con lista cargada sigue abriendo igual, y vaciar la lista con el live abierto no lo corta. Ruta: worker. Commit: `7ac15ad` y `36abf57` — los tests «opens exactly as before once the list has a product», «reopens a live already in progress with an empty prepared list» y «does not refuse while the live list has not answered».
- [x] **T4** (S7, todas) Verificación, **deploy a desarrollo**, espejo a Windows y aceptación humana. Ruta: parent. Commit: el commit del documento. Verificación y espejo hechos; **deploy hecho** el 2026-12-03 contra `polite-parrot-887` con `bunx convex dev --once` (exit 0, «Convex functions ready!»). La aceptación humana en la app queda del operador: es lo único abierto.

## Log

**L1.** Pedido del operador, verbatim: «Cuando se va a iniciar un live deberia salir un aviso/advertencia y no deje abrir el live cuando no hayan productos en la lista del live».

**L2.** «continuemos con el issue #84» — el operador retoma el alcance. Antes de escribir código se elige la dirección de diseño, según S6 y la premisa del repo.

**L3.** Alcance fijado en el issue con tres definiciones que se toman de las alternativas: el control se puede tocar y el aviso aparece al intentar (no un control apagado, no una confirmación); «hay productos» es al menos un ítem en la lista del live, ofreciéndose o no; y la regla se hace cumplir en interfaz y servidor. Esto último obliga a desplegar `convex/` a desarrollo antes de dar la salvaguarda por real: sin deploy, la interfaz avisaría y el servidor aceptaría, que es peor que no tener la regla.

**L4.** Direcciones de diseño escritas y abiertas en el canvas: `design/live-sin-productos/` con `01-aviso-junto-al-control.html`, `02-aviso-en-el-visor.html` y `03-aviso-en-la-lista.html`. Difieren en dónde vive el motivo —la fila que el control ya describe, el visor, la columna Productos—, no en color. La copia común nombra el paso y dice que el catálogo no cuenta: «El live no abrió: la lista del live está vacía» + «Sumá al menos un producto a la lista del live para poder abrirlo. Los productos del catálogo no cuentan hasta que estén en esa lista.» En 01 la fila quedó en la franja de la columna del live, que es el destino real de `aria-describedby` en `live.tsx:310` (`live-channel-reason`) y no una fila dentro de la barra superior: manda el código, porque el diseño tiene que ser implementable tal cual. Elegida: pendiente.

**L5.** Dirección elegida por el operador: **`02-aviso-en-el-visor.html`**, y la implementación arranca sobre ella. Lo que manda el artboard: el aviso vive dentro del marco punteado del visor —el mismo que hoy tapa el invitado—, con un `Alert` de advertencia que tiene `role="alert"`, título «El live no abrió: la lista del live está vacía», la frase que nombra el paso y el catálogo, y una acción «Ir al catálogo» al pie; el control de encendido describe ese elemento con `aria-describedby`. Costo aceptado por escrito en su tradeoff: mientras el live está retraído el aviso no queda en pantalla, así que la copia del riel y la columna Productos siguen diciendo lo suyo.

**L6.** El mapa del código cambió dos decisiones antes de escribir una línea. Primero: la fila del live **nace sin ítems** — `adoptPreparedLineup` corre recién en `writeBatch`, cuando llega el primer lote (`liveIngestWrites.ts:260-262`) — así que lo que hay que mirar es la **lista preparada** de la tienda, que es justo lo que `lineup:current` contesta cuando `liveId` es `null`. Segundo: `open` es idempotente por room y **reabre** un live existente, así que el rechazo va sólo en la rama que **crea** la fila; si no, vaciar la lista con el live en curso rompería la reconexión y la segunda ventana, que es exactamente lo que S4 prohíbe. No hay función de conteo y no hace falta: la columna Productos ya está suscrita a `lineup:current` y `items.length` es la respuesta. De paso queda anotado un riesgo preexistente que el aviso nuevo no debe repetir: `notice` se escribe pero nunca se limpia (`live.tsx:113`, `:132`), así que el rechazo necesita su propio ciclo de vida —se apaga cuando la lista vuelve a tener ítems— y no puede colgarse de ese estado.

**L7.** Implementación cerrada en dos unidades, con un hueco propio cerrado en el camino: mientras `lineup:current` no contesta, la compuerta leía «vacía» y negaba por un motivo que la consulta todavía no había dado. Ahora `undefined` no es vacío —el intento sigue y el servidor, que lee la lista preparada por su cuenta, es el respaldo—, con su test en rojo observado. Frontera del slice: 1682 líneas autoradas, de las cuales unas 560 son código y documento y el resto son las tres láminas del diseño, que son artefactos de ~20 KB cada una. La forma de entrega es **un** PR: la interfaz importa la frase y el código del commit del servidor, así que partirlos obligaría a apilar una rama dependiente, que la premisa prohíbe; el revisor puede saltear el commit del diseño para leer sólo el código. Límite aceptado y no arreglado acá: el marco del visor se oculta con `hidden` al retraer (`live.tsx:342`), así que mientras está retraído el `aria-describedby` del control apunta a contenido oculto y un lector de pantalla no recibe la descripción. Es coherente con el tradeoff de la dirección elegida —retraído no queda motivo en pantalla— y se registra para el próximo alcance que toque el estado de retraer.

**L8.** El ajuste que el operador pidió al ver el aviso —el botón «Ir al catálogo» centrado— se hizo en el componente y **también en el artboard** (`09a2ba7`), para que el canvas y la app no se separen. Del lado del servidor no había nada que agregar: el rechazo ya estaba en el código desde `7ac15ad`, con sus dos tests, y lo que faltaba era el deploy. Desplegado a desarrollo (`polite-parrot-887`) con `bunx convex dev --once`. Límite de esa evidencia, dicho sin adorno: el push lo confirma el CLI con exit 0 y no puedo inspeccionar la rama desplegada desde acá, y como la interfaz rechaza antes de dialar, la negativa del servidor **no se puede provocar desde la app**; queda probada por los tests de `convex-test` y su presencia en el entorno por el push. Una verificación de punta a punta pediría saltar la compuerta de la interfaz a mano, y eso no se inventa para una aceptación.
