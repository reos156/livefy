# Recorte del payload al escribir (#103)

Feature: dejar de guardar en `liveEvents` lo que ningún código lee, con tres reglas —N1 para todos
los tipos, proyección mínima para `like`, hecho de negocio para `gift`— sin cambiar nada de lo que el
riel dibuja ni tocar las filas existentes.

## Specs

- **S1 (N1, todos los tipos)** Al persistir un evento, el `payload` guardado no incluye
  `data.extras` (blobs protobuf en hex) ni `data.user` (segunda copia de la columna `user`). Todo otro
  campo con nombre de `payload.data` se conserva exactamente como llegó, y `payload.event` también.
- **S2 (`like`)** El `payload` de un `like` queda con `data.likeCount` y `data.totalLikes` cuando el
  vendor los mandó, sin `data.user`.
- **S3 (`gift`)** El `payload` de un `gift` conserva `data.giftName`, `data.diamondCount`,
  `data.repeatCount`, `data.combo` y `data.createTime` cuando vinieron, sin `data.user`.
- **S4 (proyección)** `projectEvent` recibe el usuario normalizado de la fila (`user`) en lugar de
  leerlo de `payload.data.user`, y devuelve exactamente el mismo `TimelineItem` que antes para `gift`
  y `like`. Sus consumidores pasan ese usuario.
- **S5 (historia intacta)** Las filas ya guardadas (con `payload.data.user` y sin recorte) se siguen
  proyectando igual: el cambio no migra ni reinterpreta datos existentes.
- **S6 (`followStatus` modelado)** El estado de seguimiento del espectador respecto del host llega en
  `payload.data.user.followStatus` y pasa a ser un campo propio de `liveUser`, copiado por
  `normalizeUser` cuando viene. Se modela en la columna, **no** se conserva el `payload.data.user`
  crudo para tenerlo. Ausente en la fila significa "no se registró" (filas viejas incluidas), nunca
  "no sigue".

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | `trimPayload` en `convex/liveIngestWrites.ts` aplicado en el insert de eventos (S1-S3) | worker | sin commit |
| T2 | `projectEvent` toma `user` de la fila; `liveFeed.ts` lo pasa (S4, S5) | worker | sin commit |
| T3 | Tests: recorte por tipo, proyección idéntica, filas viejas siguen funcionando | worker | sin commit |
| T4 | `followStatus` en `lib/liveUser.ts` + `normalizeUser` (`lib/liveIngest.ts`) con sus tests (S6) | worker, unidad aparte | sin commit |
| T5 | Deploy a dev + medición de tamaño por tipo y de la lectura puntual | parent | — |

T4 corre **después** de T1-T3: sus superficies no se solapan, pero dos escritores sobre el mismo
árbol ensucian la verificación del otro.

## Log

- **L1** (humano, 2026-12-04): «N1 para todos los tipos + B para like + semi para gift.»
- **L2** (medición que sostiene las reglas, parent): filas medidas en `m177w61w` — `member` 5.990 B con
  `extras` 4.181 B, `gift` 6.540 B con `extras` 4.279 B, `like` 2.545 B con `extras` 755 B y `user`
  817 B. El usuario aparece dos veces por fila (columna `user` y `payload.data.user`).
- **L3** (alcance, parent): no se migran filas existentes; el recorte aplica sólo a escrituras nuevas.
  La base de fixtures (`m177w61w`, `m172e33h`) queda con filas viejas a propósito, para probar S5.
- **L4** (humano, 2026-12-04): «suma el followStatus».
- **L5** (decidido, parent): `followStatus` se agrega como **campo modelado** de `liveUser` en vez de
  conservar `payload.data.user` para tenerlo: ~4 bytes en la columna contra ~800 B del objeto crudo, y
  queda con nombre y tipo en lugar de escondido en un blob. Evidencia: en 500 filas de `m177w61w`, 341
  traen `user`, de las cuales 317 tienen `followStatus: 0`, 7 tienen `2`, 2 tienen `1`, 1 tiene `3` y
  14 no lo traen. El campo **no está documentado** en la referencia del objeto usuario de
  tik.tools/docs (consulta 2026-12-04), así que se guarda como número opcional, sin semántica
  inventada: los valores que aparezcan se registran tal cual.
- **L6** (cierre de implementación, parent): rama `feat/liveevents-thin-rows` cortada desde
  `https-origin/main`, tres commits y verificación en esa rama — `convex/` 516/516, `tsc -p
  convex/tsconfig.json` limpio, `src/lib/ingest-bridge.test.ts` 17/17, `tsc --noEmit` de la app limpio y la suite completa en verde (50 archivos, 1352 tests):
  - `2cbf850` — T1+T2+T3: recorte N1/B/semi, `projectEvent` con el usuario de la fila, tests (S1-S5)
  - `f7464dc` — T4: `followStatus` en `liveUser` y `normalizeUser`, tests (S6)
  - `634fb12` — T3 docs: este documento

**Slice de entrega:** 575 líneas autoradas en 3 commits, por encima de la guía de ~400. Se entrega
como **un solo PR**: los dos cambios son una sola conducta (el campo `followStatus` existe *porque*
el recorte tira `payload.data.user`) y cada commit es revisable por separado dentro del PR. Si el
revisor prefiere dos PRs, el corte natural es `f7464dc` solo, después del recorte.

**Pendiente antes de cerrar el issue:** el criterio 11 pide la medición con filas **observadas**, y lo
registrado hasta acá es la simulación del recorte sobre frames viejos. Las filas nuevas se miden en el
próximo vivo con el panel abierto.