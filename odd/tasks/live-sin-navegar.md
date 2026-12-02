# Live sin navegar — riel bloqueado y edición en la fila

Feature de #82. Con una lectura en curso el operador no navega: el panel izquierdo se retrae, sus opciones quedan deshabilitadas y editar un producto despliega los campos dentro de su fila. Implementación con workers sobre la dirección aprobada `design/riel-bloqueado-dialogo/` (estado `02-campos-en-la-fila.html`).

Branch: no creada todavía. Commits: pendientes, por unidad de trabajo de ODD.

## Specs

**S1.** Con una lectura en curso, el panel izquierdo se retrae y los ítems de navegación (Panel, Tienda, Productos) quedan deshabilitados. Requisito del operador, verbatim: «Durante un live mejor retraemos el panel izquierdo y deshabilitamos las opciones de ese panel porque no le veo mucho sentido a mientras se este en el live navegar por ahi y perder el foco, y para lo mas importante que seria un nuevo producto ya lo tenemos cubierto durante el live». Qué cuenta como lectura en curso: todo ingest que no sea `idle | ended | failed | unsupported`. El control de contraer/expandir, el tema y el menú de cuenta siguen operativos. El live, su visor y «Detener lectura» quedan intactos: son la salida de escape.

**S2.** Editar durante el live sólo se permite a productos que **no** se están ofreciendo, y no es un diálogo: los campos se despliegan abajo del producto y guardar los retrae. Verbatim: «la puerta que dijiste de Productos la de "Editar en el catálogo" solamente se deben permitir editar a los productos que no se esten ofreciendose y debe ser mediante un dialog que no cierre el live», corregido a «Quiero que se despliegue hacia abajo del producto los campos a editar y cuando le de guardar se retraiga y listo sin perder foco sin tapar nada». La tarjeta del producto en oferta no ofrece editar; su salida es «Dejar de ofrecer» y después editar. Al cerrar el editor (guardar o cancelar) el foco vuelve al disparador de esa fila.

**S3.** Ninguna de esas interacciones puede cerrar el live. Ni la ruta cambia ni se emite `lives:stopReading` con una lectura en curso. Verbatim del defecto original: «cuando estoy en un live y me muevo a cualquier opcion del panel izquierdo, tienda o productos al volver al panel ya no aparece el live, sino aparece desconectado».

**S4.** Copia visible, tomada del artboard aprobado: «No disponible durante el live» (motivo del ítem bloqueado, en `title` y `aria-label`), «Editar <producto>», «Contraer», «Guardar cambios», «Cancelar». Campos y ayudas: «Nombre», «Descripción», «Precio» con sufijo «COP» y ayuda «En pesos, sin decimales. La moneda la define tu tienda.», «Cantidad» y ayuda «Unidades en mano: un número entero, cero o más.». El ítem bloqueado dice el motivo y ese motivo es alcanzable por teclado; los ítems que hoy usan `soon` (Leads, Ventas) no cambian de comportamiento ni de copia.

**S5.** La regla de S2 se hace cumplir también en Convex: `products:update` rechaza editar el producto que está en la oferta del live en curso, con un error legible. Decisión del operador: «En la interfaz y en Convex». Como la mutación es compartida con el catálogo, se cubre con prueba diferencial. El cambio es inerte hasta desplegar en desarrollo; sin deploy la regla no existe aunque la interfaz la insinúe.

**S6.** El formulario de la fila reusa el del catálogo (`catalogue.tsx`, `ProductForm`) y su mapeo de errores: una sola validación de precio, unidades y moneda. Prohibido duplicar reglas.

**S7.** El heal de lectura vieja (`live.tsx`) no puede inferir «nadie está leyendo» de que el hook acaba de montar: su señal es la ausencia de una sesión de lectura viva en el proceso principal. Es lo único que protege el live del remontaje de `private-access.tsx:11` (`isLoading || isRefreshing`), que no lo provoca ningún click.

## Tasks

- [x] **T1** (S1, S4) Riel bloqueado: colapso derivado del estado de lectura, ítems deshabilitados y enfocables con su motivo, copia y accesibilidad. Ruta: worker (`panel.tsx`, `panel.test.tsx`). Commit: `6e37a05`. Verificado por el parent: `bun run typecheck` exit 0 y 210 tests pasados (panel 140, catalogue 53, products 17).
- [x] **T2** (S2, S4, S6) Edición en la fila: disparador por fila en «Otros productos», campos desplegados reusando el formulario del catálogo, guardar/cancelar retrae y devuelve el foco. Ruta: worker (`products.tsx`, form compartido en `catalogue.tsx`, tests). Commit: `6e37a05`. RED observado por el worker con la implementación estacionada: 11 fallos; GREEN 210. El suite propio del catálogo (53) quedó verde sin cambios.
- [ ] **T3** (S5) Guarda en `products:update` para el producto en la oferta, con error legible y prueba diferencial sobre el catálogo. Ruta: worker (`convex/products.ts`, tests). Commit: pendiente. Requiere deploy a desarrollo para verificarse.
- [ ] **T4** (S3, S7) Señal del heal por sesión de lectura viva en vez de por montaje del hook. Ruta: pendiente de decidir. Commit: pendiente.
- [ ] **T5** (todas) Verificación integrada, deploy a desarrollo anunciado, espejo a Windows y aceptación humana. Ruta: parent. Commit: pendiente.

## Log

**L1.** «continuando con el mvp, necesito que me ayudes a revisar porque cuando estoy en un live y me muevo a cualquier opcion del panel izquierdo, tienda o productos al volver al panel ya no aparece el live, sino aparece desconectado»

**L2.** «no se si se desmonta porque cuando vuelvo al panel se me hace verlo por un segundo y de ahi como que se reemplaza con la vista de desconectado, no se si eso te sirve para el diagnostico pero es lo que veo». Diagnóstico: el panel remontado cierra la transmisión con `lives:stopReading` desde el heal de lectura vieja; el segundo es el round trip.

**L3.** «para que tengas en cuenta en el diseño me gustaria que cuando haya un live y se quiera acceder a las opciones del panel izquierdo en este caso Productos y Tienda, se haga con este efecto de opacar el fondo y sacar un lateral, te paso el ejemplo ocurre cuando se crea un producto». Tres direcciones escritas en `design/lateral-productos-tienda/`.

**L4.** «Los laterales deben salir del lado izquierdo que es donde estan las opciones del panel izquierdo». Las tres direcciones se espejan.

**L5.** «Creo que esto nos va a traer mas dolores de cabeza y no aporta mucho a la funcionalidad, te voy a contar mi nuevo enfoque para que me ayudes a analizarlo. Durante un live mejor retraemos el panel izquierdo y deshabilitamos las opciones de ese panel porque no le veo mucho sentido a mientras se este en el live navegar por ahi y perder el foco, y para lo mas importante que seria un nuevo producto ya lo tenemos cubierto durante el live, la otra informacion relevante que vayamos capturando la vamos a ir mostrando en el dashboard pero eso va para otro alcance.» El lateral queda descartado y `design/lateral-productos-tienda/` se borra, junto con los estados modales, por L7.

**L6.** «la puerta que dijiste de Productos la de "Editar en el catálogo" solamente se deben permitir editar a los productos que no se esten ofreciendose y debe ser mediante un dialog que no cierre el live». Decisión: la regla se aplica en la interfaz y en Convex.

**L7.** «Quiero que se despliegue hacia abajo del producto los campos a editar y cuando le de guardar se retraiga y listo sin perder foco sin tapar nada». El modal se descarta: `02-dialogo-edicion.html` se borra y nace `02-campos-en-la-fila.html`.

**L8.** «dame los diseños de ese estilo y elimina los otros». Se borran los tres artboards del lateral; en `design/` sólo quedan los paquetes de alcances ya entregados y este.

**L9.** El canvas elige `design/riel-bloqueado-dialogo/02-campos-en-la-fila.html` para implementar. Dirección aprobada; el diseño es la especificación visual, no se copia su HTML.

**L10.** Corte de entrega. T1 y T2 viven en dos commits: `6deb958` (registro de la feature y los dos artboards aprobados) y `6e37a05` (riel bloqueado, edición en la fila, form compartido y sus tests). El conteo automático da 1848 líneas authored, muy por encima de las ~400 de una unidad revisable, por dos razones medidas: los artboards son HTML autocontenido de ~500 líneas cada uno, y la extracción del `ProductForm` compartido arrastra `catalogue.tsx` y `products.tsx` en el mismo commit porque el commit intermedio no compilaría (products.tsx borra su formulario local y lo consume del compartido). El diseño y el comportamiento quedaron separados por commit; separar T1 de T2 a nivel de hunk no es posible sin dejar `panel.test.tsx` afirmando código que todavía no existe. Forma de publicación a decidir por el operador: dos commits en una rama, o dividir el PR cuando se abra.