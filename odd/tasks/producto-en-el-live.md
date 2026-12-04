# O1 — el producto ofrecido aparece en el live, compuesto por el encoder

Feature de #98. El operador marca un producto como «a ofrecer» y ese hecho tiene que llegar a los seguidores del live, no quedarse dentro de la app. La app no puede dibujar sobre el visor (el `WebContentsView` es hermano del renderer) ni escribir en la sala de TikTok (no hay API de escritura). Lo que sí puede es **servir una página de overlay** que el encoder del streamer compone sobre el video: fuente Link en TikTok LIVE Studio, Browser source en OBS. Empieza por una dirección de diseño elegida por el operador, como manda la premisa del repo.

## Specs

**S1.** Con la app abierta existe una URL loopback de overlay y el operador puede copiarla. Sin el token correcto la página no muestra ningún producto y responde con un rechazo explícito.

**S2.** Con un live conectado y un producto marcado como ofrecido, la página muestra ese producto y solo ese. Sin producto ofrecido la página **no dibuja nada**: no queda el producto anterior ni un marco vacío ni un placeholder con datos.

**S3.** Marcar otro producto, o dejar de ofrecer, cambia lo que muestra la página abierta **sin recargarla**, en menos de un segundo desde la mutación. La fuente de verdad es la misma que ya usan el panel y la columna.

**S4.** Terminar el live deja la página sin producto, igual que el panel: el overlay no sobrevive al live que lo justificaba.

**S5.** La página se ve correcta a 1080 × 1920 compuesta por el encoder, y la documentación explica cómo agregarla en LIVE Studio y en OBS, y por qué la URL no se comparte.

**S6.** Cargar el overlay no altera el visor, ni el riel, ni la lectura en curso: la pieza vive en su propio origen y su propia CSP.

**S7.** La posición es un ajuste de la tienda, con cuatro anclas aprobadas: al pie, arriba al centro, arriba a la izquierda y arriba a la derecha. El menú ofrece esas cuatro y ninguna otra; las tres de arriba arrancan a 264 px porque 0–210 lo ocupa la interfaz de TikTok.

**S8.** La página es el canvas completo de 1080 × 1920 y el streamer solo ajusta la fuente al canvas: **nunca la arrastra ni la escala**. Las anclas de S7 son un hecho del dibujo, no una libertad de posicionamiento.

**S9.** El estilo es la dirección elegida, `design/producto-en-el-live/03-etiqueta-minima.html`: una fila de 720 × 168 px con el precio en bloque `--primary` lleno, el nombre como contexto y la etiqueta «Ofreciendo ahora».

**S10.** Las dos secciones del live son el **paso 4** de la configuración de la tienda, llamado «Cómo se ve tu live», después de Contacto. El indicador dice «Paso N de 4» con la barra en cuatro tramos; la acción final «Guardar tienda» vive en el paso 4, que ahora es el último; y el paso no tiene campos obligatorios, así que nunca bloquea y sin elección el ancla queda en `footer`. En el alta, cuando la tienda todavía no existe, el bloque de la dirección anuncia que se genera al guardar en vez de mostrar una dirección vacía, pero **la posición se elige igual que al editar y queda guardada con la tienda en la misma alta**: lo único que todavía no existe es la dirección, no la elección. Las secciones se llaman **«Producto en pantalla»** y **«Dirección para conectar tu programa»**: en pantalla no se usa la palabra «overlay», que queda como identificador técnico en el código y el README.

**S11.** La página del overlay es un **escenario con ranuras**, no una pieza en una coordenada. La tarjeta del producto ofrecido ocupa hoy una sola ranura —la que decide el ajuste de la tienda— y la página queda en condiciones de hospedar una segunda familia de widgets sin reestructurarse, porque la próxima iteración trae notificaciones de eventos que duran segundos y llegan en ráfaga. **Sin cambio visible y sin cambio de comportamiento**: la pieza se dibuja exactamente en el mismo lugar, la copia no cambia y los cuatro valores persistidos siguen siendo los mismos. El nombre `overlayAnchor` del dato no se toca; lo que se nombran son las regiones del dibujo.

## Tasks

- [x] **T0** (S9, y el diseño de S7) Seis direcciones en `design/producto-en-el-live/`, abiertas en el canvas. Elegida por el operador: **`03-etiqueta-minima.html`**, con las cuatro anclas de S7. Commit: pendiente.
- [x] **T1** (S1, S2, S3, S4, S7) Servidor: `shops.overlayAnchor` persistido con sus cuatro valores, token de overlay por tienda, y la consulta pública que responde el producto ofrecido a quien presenta el token. Ruta: parent. Commit: `463e9a9`.
- [x] **T2** (S7, S9) Configuración: el selector de ancla en la configuración de la tienda, según la dirección elegida **`design/overlay-posicion-selector/03-vista-grande-y-lista.html`**: vista grande de 200 × 356 con la pieza dibujada y cuatro filas con micro-miniatura, sobre `radio-group` del registry oficial (no instalado; instalarlo es parte de esta tarea) y con la mutación que persiste el ancla. Ruta: worker. Commit: `c8edb0c`.
- [x] **T3** (S1, S6) Electron: servidor loopback con la ruta de overlay, su token, su CSP y su origen separado del panel. Ruta: parent. Commit: `4f7d6b2`.
- [x] **T4** (S2, S3, S5, S7, S8, S9) La página de overlay: la pieza en las cuatro anclas, suscribiéndose a la misma fuente de verdad que el panel. Ruta: parent. Commit: `ad1c8fc`.
- [x] **T5** (S5) Documentación: cómo agregar la fuente en LIVE Studio y en OBS, por qué la URL es la llave, y que si el live sale directo desde el celular el overlay no llega. Ruta: parent. Commit: el de este documento.
- [x] **T6** (todas) Verificación independiente de la superficie de seguridad: dos pases sobre el servidor loopback y la contención de assets —7/7 y 6/6, con 23 intentos de escape— y el pase de la consulta pública. Deploy a desarrollo hecho: `Convex functions ready!` contra `polite-parrot-887`, con el índice `shops.by_overlay_token` aplicado. Espejo a Windows aplicado sin cambios en `package.json` ni `bun.lock`, así que no requiere install. **Pendiente: la aceptación del operador frente a un encoder real**, que es lo único que los tests no pueden dar.

- [x] **T8** (S1) El hueco que sobrevivió a tres tareas: la dirección del overlay no tenía quién la copiara. Fila «Dirección del overlay» en la configuración de la tienda, copia por el clipboard de Electron en main detrás de la regla de remitente confiable —la app deniega los permisos del renderer por diseño— y regeneración con confirmación. Commit: `c8edb0c`.

- [x] **T9** (S10) El paso 4 «Cómo se ve tu live», con «Producto en pantalla» y «Dirección para conectar tu programa», el indicador en cuatro tramos, la acción final al pie del paso 4 y el estado de alta sin dirección. Dirección aprobada: `design/overlay-paso-4/01-paso-4.html`. Ruta: worker. Commit: `8c143d7`.

- [x] **T10** (S11) La página como escenario con ranuras: el mapa de regiones nombradas y la pieza como widget de una ranura, sin cambio visible ni de comportamiento. Ningún ajuste nuevo de posición: el ancla elegida determina la ranura libre. Ruta: worker. Commit: `80d6b41`.

## Slice

Diez commits sobre `feat/producto-en-el-live` desde `main`, 7765 líneas autoradas hasta el commit anterior a este documento contando los tableros de diseño (≈105 KB de HTML). Se pasa del slice de ~400 líneas y queda registrado acá, como pide la disciplina: el volumen lo explican los artefactos de diseño y los tests de seguridad, pero la forma de entrega se decide al publicar, y publicar no es mío.

## Log

**L1.** Pedido del operador, verbatim: «hasta ahora tenemos un visor de tiktok y una configuracion de productos a ofrecer en el live, entonces lo que yo quisiera es que el producto que se marca como a "ofrecer" pudiera aparecer en el live».

**L2.** Alcance corregido por el operador, verbatim: «no quiero que aparezca en la app del operador ni en el visor del live, quiero que aparesca en el live para que lo vean todos los seguidores del live». Esto descarta las tres rutas que dibujaban la pieza dentro del panel y obliga a que la composición ocurra fuera de la app.

**L3.** «aceptado» — el operador aprueba el issue #98 con el alcance de overlay servido por la app y compuesto por el encoder.

**L4.** Pedido de más direcciones y de la posición como ajuste, verbatim: «puede haber otras opciones: 4. arriba en el centro 5. Arriba esquina izquierda 6. Arriba esquina derecha, y de estilo particularmente me gusta "Etiqueta minima de precio". Estas configuraciones las podriamos colocar como pasos en la configuracion de la tienda.»

**L5.** Decisiones del operador sobre el posicionamiento: cuadro completo con ancla fija (el streamer solo ajusta al canvas), las cuatro anclas disponibles en el menú —al pie, arriba al centro, arriba a la izquierda, arriba a la derecha— y la posición como ajuste de la tienda. Eso convierte a S7 en un campo persistido y suma un control de configuración al alcance aprobado del issue.

**L6.** Verificación de plataforma hecha antes de elegir el mecanismo (2026-12-03). TikTools `openapi.json`: `POST /chat-send` existe y publica un mensaje de chat; **no** hay endpoint para fijar un comentario ni para agregar o destacar un producto en un live, y `GET /webcast/live-shop` es solo de lectura. Por eso la ruta elegida no escribe en TikTok: compone la imagen. Las fuentes **Link** y **Cast** de TikTok LIVE Studio están documentadas en el centro de ayuda oficial; que Link respete fondo alfa **no** está documentado y queda como incógnita a probar con el usuario.
**L7.** El operador pidió que la selección de posición en la configuración de la tienda use una ayuda visual —una miniatura del live con la pieza dibujada en su lugar— y que el diseño se le presente para autorizar antes de implementar. Tres direcciones en `design/overlay-posicion-selector/`: `01-grilla-miniaturas.html`, `02-fila-de-cuatro.html` y `03-vista-grande-y-lista.html`. Las miniaturas dibujan la misma escena escalada (0,156 / 0,141 / 0,185 y 0,041 para la micro-miniatura) para que la ayuda no se separe nunca de la pieza real. Las tres requieren `radio-group` del registry oficial, que no está instalado: instalarlo es parte de T2. Elegida: pendiente.

**L8.** Dirección elegida por el operador: **`design/overlay-posicion-selector/03-vista-grande-y-lista.html`** — vista grande de 200 × 356 más cuatro filas con micro-miniatura. La implementación arranca sobre ella (T2). Dos consecuencias anotadas antes de escribir código. Primera: T1 dejó el ancla persistida pero **ninguna mutación la escribe** y `shops:current` no la publica —a propósito, para no tocar esa superficie—, así que T2 agrega la escritura y la lectura del dueño. Segunda: la miniatura y la página real tienen que salir del **mismo componente** de la pieza; si se dibujan dos veces, la ayuda visual empieza a mentir en cuanto una de las dos cambie. La pantalla es `apps/desktop/src/shop-wizard.tsx` y el ítem del registry que falta es `radio-group`.

**L9.** Tres verificaciones independientes, sin blockers. **T3 (servidor loopback) dos veces**: 7/7 con 23 intentos de escape —traversal, codificaciones simple/doble/sobrelarga, separadores codificados, forma absoluta por socket, symlink plantado dentro de `dist/assets`— y 6/6 en la re-verificación de la contención, donde además se probó el orden instrumentando `fs`: el nombre se rechaza **antes** de tocar el disco y el symlink que escapa se rechaza **después** de `realpath`, con `readFile` nunca alcanzado. Esa primera pasada encontró el bloqueante real de la feature: en build empaquetado la página daba 404 a su propio bundle, y el camino de desarrollo lo ocultaba, así que el espejo de Windows se habría visto perfecto mientras el overlay quedaba en blanco. **T1 (consulta pública)**: 6/6, `21 files / 537 tests`, y la afirmación explícita de que no se alcanza descripción, id, stock, otro producto, otra tienda, el token ni un camino por argumentos extra; los ocho casi-aciertos del token (vacío, espacios, mayúsculas, truncado, prefijo, desconocido) devuelven el mismo código estable y no escriben una fila.

**L10.** Advertencias aceptadas y no arregladas, con el motivo. (a) En un estado que el dominio prohíbe —fila `active` sin live, con ítem en la lista preparada— el overlay contesta `null` y la ficha del panel sigue mostrando el producto, porque `overlay.ts:76` compuerta por `currentLive` y `products.tsx:253` confía en que `clearOffer` ya corrió. (b) `overlayToken` no tiene restricción de unicidad: dos tiendas con el mismo token harían que `.first()` sirviera la oferta de una sola en silencio; es inalcanzable por comandos, porque sólo `token` y `rotateToken` lo escriben con 256 bits nuevos. Un `.take(2)` que rechace la ambigüedad lo cerraría en cinco líneas. (c) `token: null` da error de validador en vez del código estable. (d) El `trim` acepta variantes con espacios: misma capacidad, ningún cambio de borde.

**L11.** El hueco que sobrevivió a tres tareas y por qué: S1 mezcla dos mitades —«existe una URL» y «el operador puede copiarla»— y cada tarea se acotó a la suya. Se detectó grepeando `src/` por el consumidor del puente en vez de confiar en que existía, y se cerró en T8. La lección queda escrita porque va a repetirse: una spec con dos sujetos produce dos entregas que nadie une.

**L12.** Ajuste de estructura pedido por el operador, verbatim: «En la configuracion de la tienda la seccion "Posición del overlay" y "Dirección del overlay" deberian ser el paso 4». Abre **S10**: las dos secciones dejan el paso 1 y pasan a un paso propio, el cuarto, después de Contacto. Tres consecuencias que el ajuste arrastra y que no son cosméticas: el indicador pasa de «Paso N de 3» a «de 4» con la barra en cuatro tramos; **la acción final «Guardar tienda» se mueve de Contacto al paso 4**, porque ahora es el último; y en la primera vez la tienda todavía no existe, así que el paso no puede ofrecer una dirección para copiar y dice que se genera al guardar. El paso no tiene campos obligatorios: nunca bloquea y el ancla queda en `footer` por defecto. Dirección dibujada en `design/overlay-paso-4/01-paso-4.html`, pendiente de autorización.

**L13.** Vocabulario fijado por el operador tras una objeción mía: el paso se llama **«Cómo se ve tu live»**, la primera sección **«Producto en pantalla»** y la segunda **«Dirección para conectar tu programa»**. El operador propuso «notificaciones» y se rechazó con motivo, no por gusto: una notificación aparece y se va, y esta pieza **permanece** mientras dura la oferta, así que el nombre haría que el operador reportara como defecto su comportamiento correcto; además la app ya llama «aviso» a los `Alert` de error, y dos cosas distintas con el mismo nombre en la misma pantalla es peor que un tecnicismo. `overlay` queda como identificador técnico en el código y el README, nunca como copia de pantalla.
