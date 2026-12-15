# E2 — guía de transmisión con TikTok LIVE Studio y Cast

Feature de #101. El operador cuya cámara es el celular transmite con LIVE Studio, que no expone API pública: lo que falta no es integración sino **que no tenga que adivinar**. Una guía dentro de la app, y el resultado de la incógnita del alfa, que ya está medido (ver L2).

Decisión de arquitectura que implementa: `docs/streaming-encoder-strategy.md` — la cámara decide el camino, y LIVE Studio se resuelve con guía, no con automatización.

## Specs

**S1.** Desde el paso 4 se llega a la guía sin salir de la app, y la guía nombra el camino según la cámara: celular → LIVE Studio con Cast, PC → OBS.

**S2.** La guía permite completar el alta sin adivinar: cada paso dice qué se ve y qué hacer si en su lugar aparece otra cosa.

**S3.** El resultado sobre el fondo alfa de la fuente Link está escrito: qué se probó, en qué versión y qué se vio. Si no se pudo probar, lo dice en vez de suponerlo.

**S4.** La guía no promete overlay a quien transmite sólo desde el celular sin una PC que codifique; lo dice explícitamente.

**No objetivos** (del issue, verbatim): no se automatiza LIVE Studio; no se promete transparencia antes de probarla; no se documenta OBS (eso es E1 y el README); no se toca el overlay ni la configuración de la tienda.

## Tasks

- [x] **T0** (diseño) Tres direcciones de la guía y de su entrada en el paso 4, en `design/guia-transmision/`, abiertas en el canvas. Elegida por el operador: **`02-panel-lateral.html`** — sheet de 400 px sobre el paso 4. Commit: `5ac3436`.
- [x] **T1** (S1, S2, S4) El contenido: los dos caminos según la cámara, LIVE Studio con Link y con Cast (iOS y Android), los límites operativos que hacen fracasar una transmisión y no son del overlay, y la frase que niega el overlay a quien transmite sólo desde el celular.
- [x] **T2** (S1) La guía como pantalla de la app, alcanzable desde el paso 4 y sin salir de ella.
- [x] **T3** (S1) La entrada desde el paso 4, en la sección que corresponda, sin tocar la configuración de la tienda ni el overlay.
- [x] **T4** (S2, S3) Los dos hechos incómodos escritos como pasos con su «si ves otra cosa»: el validador de LIVE Studio rechaza el literal `127.0.0.1`, y la fuente Link nace en ~302 × 342 px.
- [x] **T5** (todas) Tests de la pantalla y de la entrada, y aceptación del operador. Commit de la unidad: `48bda8e` (T1–T4 y sus tests; la aceptación queda abierta).

## Log

**L1.** Issue #101, verbatim en lo que manda: «una guía exacta, dentro de la app, y el resultado de la única incógnita técnica que queda», con criterios S1–S4 y los no objetivos de arriba.

**L2.** Medición que cumple S3 y alimenta T4, hecha en la aceptación de #98 (`odd/tasks/producto-en-el-live.md`, L14 y L18). LIVE Studio **1.41.2**. La fuente **Link respeta el fondo alfa**: la pieza flota sobre el video, sin rectángulo. Dos trampas medidas. Primera: el validador de «Añadir enlace» rechaza el literal `127.0.0.1` con «Introduce una URL válida» **antes** de cargar nada —no es la página: si fuera el token, la página se abriría con su rechazo— y acepta `https://example.com` y `http://neverssl.com`, así que no es el esquema ni el puerto. Un nombre público que resuelve a loopback pasa: `http://127.0.0.1.nip.io:4391/overlay?token=…`, y el tráfico no sale de la máquina porque el servidor está atado a 127.0.0.1. Segunda: la fuente nace en ~302 × 342 px, donde sólo se ve un recorte del canvas de 1080 y parece un overlay roto; hay que llevarla a **1080 × 1920**. Con las dos, funciona y el alfa se respeta.

**L3.** Consecuencia de producto que el issue deja fuera a propósito y que no se resuelve acá: la dirección que copia la app sirve tal cual en OBS pero **no** en LIVE Studio, así que la guía enseña a reemplazar `127.0.0.1` por `127.0.0.1.nip.io` a mano. Ofrecer las dos direcciones en el paso 4 sería más honesto y está prohibido por los no objetivos de #101: si el operador lo pide, es un issue aparte. Dependencia que la guía declara: `nip.io` no es nuestro, y si deja de resolver el overlay no carga en LIVE Studio sin que nada nuestro esté roto.

**L4.** Tres direcciones dibujadas en `design/guia-transmision/`, con `brief.md` (para quien implemente) y `design.json`. **01 · pasos en paralelo**: pantalla completa, los dos caminos abiertos y numerados, 6 pasos celular y 5 PC, cada uno con su «si ves otra cosa»; se compara todo en un scroll, al precio de dos procedimientos y dos series de números iguales. **02 · panel lateral**: un sheet de 400 px sobre el paso 4 con la dirección y su Copiar adentro, un camino por vez en acordeón; no se pierde el formulario, pero tapa media tarjeta y aprieta capturas ajenas en 400 px. **03 · asistente por cámara**: pregunta primero qué cámara tenés y muestra un paso por pantalla, con «sólo el celular, sin PC» como pantalla propia que dice que no hay producto en pantalla; es el camino más corto por operador, al precio de una pregunta previa y de esconder el otro camino. La decisión es **dónde vive la guía y cuánto se le pregunta al operador**, no decoración; la elige el operador y queda pendiente al cierre de este registro. Dos notas de la verificación de los tableros: los tres se renderizaron a 1080 px con la altura medida declarada en `design.json`, y las alertas usan `--foreground` sobre el tinte en vez del patrón registrado en `design/system.md`, que mide 4.37:1 y no alcanza AA — si la implementación conserva el patrón registrado, ese es el motivo para cambiarlo.

**L5.** Handoff de implementación sobre la dirección elegida, **`02-panel-lateral.html`**. Lo que la dirección exige y no es negociable al implementar: el panel mide 400 px y se abre **sobre** el paso 4 sin abandonar la configuración; la dirección de la tienda y su **Copiar** viven arriba, dentro del panel; los pasos van en acordeón con **pestañas** por camino (celular / PC), un camino por vez; y copiar, cerrar y volver están **dentro** del panel. Su costo aceptado: tapa la mitad derecha de la tarjeta del paso 4, así que la fila de entrada queda detrás del scrim, y un procedimiento con capturas de otro programa se lee apretado en 400 px. Los primitivos `tabs` y `accordion` no están instalados: agregarlos del registry oficial es parte de esta tarea, no una emulación con CSS propio.

**L6.** Implementación de la dirección elegida. El panel vive en `components/guide-sheet.tsx` y su contenido en `lib/guide-transmission.ts`, con el texto separado del dibujo para que una regla sobre la copia se pueda leer de **todo** el texto, incluidos los pasos que el panel no abrió. `tabs` y `accordion` entraron del registry oficial y no arrastraron dependencia nueva: `package.json` y el lockfile no cambian y el espejo a Windows no necesita install. Unidad commiteada en `48bda8e`; 66 archivos y 1677 tests en verde, typecheck y build en cero, de los cuales 8 tests son el bloque nuevo, uno por regla pedida. Dos desvíos del artboard, declarados y no silenciosos: el velo es el del primitivo `Sheet` —`sheet.tsx` estaba fuera de las superficies de la edición— en vez del tinte del tablero, y la tipografía del panel usa la escala de las primitivas (12 px) en vez de los 11–11,5 px dibujados, porque a 400 px la diferencia no se puede medir sin mirar la pantalla real. Eso último queda para la aceptación: **si en Windows el texto se ve apretado o el velo tapa de más, es un defecto de este handoff y se corrige**, no una preferencia.

**L7.** Aceptación del operador, en Windows y sobre el espejo, con la app corriendo: **aceptada** la dirección implementada tal como quedó, incluidos los dos desvíos declarados en L6 —el velo del primitivo y la escala tipográfica de 12 px—, que por lo tanto dejan de ser defectos pendientes y pasan a ser el comportamiento aceptado. La matriz de aceptación de `apps/desktop/README.md` deja de decir «pendiente» y dice «aceptado por el operador (issue #101)». Lo que la aceptación **no** cubre y sigue abierto es lo de siempre en este scope: el margen de las tres anclas de arriba contra la franja de TikTok (L17 de `producto-en-el-live.md`), que es otro issue.

## Slice

Cinco commits sobre `feat/guia-transmision` desde `main`, ~2600 líneas autoradas, y el volumen no lo pone el código: la guía son unas 300 líneas de componente más 290 de contenido, y el resto son los tres tableros de diseño (≈94 KB de HTML) que son la especificación de la dirección elegida. Se pasa del slice de ~400 líneas y queda registrado acá como pide la disciplina; la forma de entrega se decide al publicar, y publicar no es mío.
