# Estrategia de transmisión y encoder

**Estado:** aceptada por el operador el 2026-12-04.
**Alcance:** decide quién transporta el video de un live de TikTok y qué hace Livefy en esa cadena.
**Referencias:** issue #98 (O1, el overlay), `apps/desktop/README.md` § Overlay del producto en el live.

## Decisión

**Livefy no transporta el video.** Sirve la página del overlay y actúa como sala de control del encoder que el operador ya usa. La frontera es explícita y no se cruza sin datos que la justifiquen.

Tres capas, en orden de dependencia:

1. **El overlay funciona con el encoder que el operador tenga.** Fuente *Link* en TikTok LIVE Studio, fuente *Browser* en OBS. Sin instalaciones, sin automatización. Implementado en #98.
2. **Automatización de OBS por `obs-websocket`.** Livefy descubre OBS local, crea la fuente con la dirección de la tienda, fija el lienzo en 1080 × 1920 y muestra un semáforo de estado. Issue E1.
3. **LIVE Studio: guía, no automatización.** No tiene API pública; lo que hay que construir es la guía y el camino *Cast* para la cámara del celular. Issue E2.

## Contexto que sostiene la decisión

**Livefy ya exige una PC.** Es una app de escritorio y se opera durante el live. Sumar un encoder no agrega un dispositivo: agrega una app y una configuración sobre una máquina que ya está encendida.

**El permiso no es uniforme.** La habilitación de TikTok no es una escalera de calidad sino de permisos, y el criterio no está publicado:

| Cuenta | Celular | LIVE Studio | Clave RTMP | Overlay posible por |
| --- | --- | --- | --- | --- |
| Sólo app móvil | sí | no | no | ninguna vía |
| LIVE Studio sin clave | sí | sí | no | LIVE Studio (Link o Cast), manual |
| Con clave | sí | sí | sí | OBS (automatizable) o LIVE Studio |

**Sólo un encoder es automatizable.** `obs-websocket` viene incluido desde OBS 28, escucha en el puerto 4455 con contraseña y expone por JSON escenas, fuentes y salidas (https://github.com/obsproject/obs-websocket, https://obsproject.com/kb/remote-control-guide). LIVE Studio no tiene API pública, así que su automatización no está disponible y no se va a intentar por vías no oficiales.

**La cámara decide el camino, no el gusto.** LIVE Studio tiene *Cast* oficial para la pantalla del celular (iOS por duplicación del sistema, Android por la app de TikTok). En OBS la cámara del celular depende de webcams de terceros (DroidCam, Camo), con más fricción y más soporte. Por eso la recomendación se elige por caso:

| ¿Con qué cámara transmitís? | Camino recomendado | Motivo |
| --- | --- | --- |
| Cámara de la PC | OBS, automatizado | Automatizable y sin terceros para la cámara |
| Cámara del celular | LIVE Studio con Cast | El Cast es oficial; en OBS haría falta una webcam de terceros |
| Ninguno de los dos | Celular solo, sin overlay | Se dice claro: sin una PC codificando, la capa no llega |

## Consecuencias

- La **clave de stream no entra a Livefy**. Se queda en OBS, que es donde vive. No se guarda en Convex, no se lee, no se registra.
- Si OBS falla, el reclamo es de OBS. Si Livefy codificara, cada frame caído y cada desincronización de audio serían nuestros, y en LIVE commerce un stream congelado no pierde una función: pierde la venta.
- Un usuario sin clave RTMP **no queda afuera**: puede transmitir con LIVE Studio y recibir el overlay igual.
- Un usuario que sólo transmite desde el celular **no queda afuera de Livefy**: la app le sirve como panel, catálogo y comentarios, sin overlay. Se le dice, no se le promete lo que no hay.

## Cuándo se revisa

Se revisa si los datos muestran que el paso del encoder es el cuello de botella real: cuántos vendedores tienen clave RTMP, cuántos aceptan instalar OBS, y cuántos tickets de soporte son de transmisión y no de Livefy. Que el tercero crezca con OBS instalado es la señal de que conviene codificar. Antes de eso, no.

## Lo que esta decisión no alcanza

- No decide sobre las notificaciones de eventos (#99): se cuelgan de la misma página del overlay y son independientes del encoder.
- No decide la política de transparencia de la fuente *Link* de LIVE Studio, que sigue sin documentarse y se valida en la aceptación.