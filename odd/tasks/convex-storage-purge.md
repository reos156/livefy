# Purga de eventos viejos en desarrollo (unidad 0 de #102)

Feature: bajar el storage del deployment de desarrollo (468,45 MB / 512 MB) borrando los
`liveEvents` de los vivos viejos, con una mutation por lotes que después sirve de base al cron de
#102. Sin entregable: es una operación de administración sobre dev, no una feature de producto.

## Specs

- **S1** Debe existir una **lectura de plan** (dry run) que informe, por vivo, cuántos `liveEvents`
  tiene y cuántos se borrarían con el criterio vigente, sin borrar nada.
- **S2** Debe existir una **mutation interna** que borre hasta N filas (N ≤ 200) de **un** vivo por
  invocación y devuelva cuántas borró, para encadenar sin transacciones gigantes.
- **S3** La mutation **se niega** a tocar un vivo cuyo `status` no sea terminal (`connected` o
  cualquier estado de lectura en curso): un vivo activo nunca se purga.
- **S4** Ninguna de las dos es pública: ambas son `internal*`, no invocables desde un cliente.
- **S5** Correr la mutation dos veces sobre el mismo vivo no rompe nada (idempotente por
  construcción: la segunda corrida encuentra 0 filas).

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | `convex/liveEventsPurge.ts`: `purgePlan` (internalQuery) + `purgeLiveBatch` (internalMutation) con S1-S5 | writer | sin commit (operación dev, archivo descartable) |
| T2 | `convex/liveEventsPurge.test.ts`: plan cuenta sin borrar, lote borra ≤N, rechaza vivo activo, segunda corrida borra 0 | writer | sin commit |
| T3 | Deploy a dev (`bunx convex dev --once`), correr `purgePlan`, ejecutar la purga sobre los vivos elegidos, verificar conteos | parent | — |

## Log

- **L1** (humano, 2026-12-04, respuestas a las decisiones de #102 y de arranque): «Purgar por vivo
  cerrado» · «Primero la purga manual».
- **L2** (decisión derivada, parent): en `dev` los 13 vivos son de prueba y el storage está en 91 %,
  así que se purgan todos **menos los dos más grandes** (`m177w61w` con 13.423 eventos y `m172e33h`
  con 8.922), que quedan como fixtures para probar el scroll del historial de #104.
- **L3** (hallazgo, parent): el branch actual `feat/producto-en-el-live` está 12 commits adelante de
  `https-origin/main` y **cambia `convex/`** (`overlay.ts`, `schema.ts`, `shops.ts`). Desplegar desde
  un branch cortado de `main` borraría esas funciones del backend de dev, así que la purga se corre
  como cambio local no commiteado sobre el árbol actual, y se despliega lo que ya está desplegado más
  la purga.
- **L4** (ejecución, parent): deploy `bunx convex dev --once` → exit 0. `purgePlan` clasificó las 13
  transmisiones: 12 `ended`/`disconnected` elegibles, `m175qyhw` en `connected` **rechazada** por el
  guard (S3, correcto). Purga: **13.584 eventos borrados** de 10 vivos (2.004 en un primer run cuyo
  parser de shell estaba roto — incidente del parent, no del código — y 11.580 en el run corregido con
  `jq`). Verificación con `purgePlan`: los 10 vivos quedaron en **0 eventos, `eventsExact: true`**;
  los fixtures `m177w61w` y `m172e33h` conservan sus eventos (`eventsExact: false`, cota inferior de
  512 cada uno); `m175qyhw` sigue no elegible. `liveComments` y `lives.stats` intactos por diseño.
  Estimación de storage liberado: 13.584 filas × ~4,6 KB ≈ **62 MB** de contenido; el número real lo
  informa el dashboard, que el parent no puede leer.
- **L5** (pendiente): `convex/liveEventsPurge.ts` y su test quedan **sin commitear** en el árbol de
  `feat/producto-en-el-live`; no pertenecen a ese alcance. Decidir si se mueven a su propio branch
  cuando #102 se implemente de verdad (con cron y política por vivo cerrado).