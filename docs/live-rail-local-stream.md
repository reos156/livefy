# El riel del live: cómo se pinta hoy y qué propone #104

**Estado:** propuesta, sin código escrito.
**Issues relacionados:** #104 (este alcance), #103 (recorte del payload), #102 (retención y purga).
**Última actualización:** 2026-12-04.
**Medición de referencia:** deployment de desarrollo `polite-parrot-887`, período Dec 01 – Dec 31, 2026.

Convención: los números marcados con *(medido)* salen de una consulta al deployment o del dashboard del
equipo; los marcados con *(estimado)* son aritmética sobre lo medido.

---

## 1. Cómo se pinta el riel hoy

El riel es el panel del operador: comentarios, gifts y likes del vivo, ordenados por su reloj y
cortados a las últimas 40 filas. Hoy **todo lo que se dibuja viene de Convex**, incluso lo que se
acaba de leer en la misma máquina.

```mermaid
flowchart LR
  subgraph electron["Electron (la máquina del operador)"]
    WS["WS de tik.tools<br/>frames crudos"]
    READER["ingest-reader.cjs<br/>arma lote: 100 frames o 3 s"]
    OUTBOX["outbox en disco<br/>WAL, durable"]
    IPC["IPC main → renderer<br/>livefy:ingest-batch<br/>frames SIN normalizar"]
    BRIDGE["ingest-bridge.ts<br/>normaliza y escribe"]
    RAIL["Riel — live.tsx:550<br/>useQuery(liveFeed:feed)"]
  end

  subgraph convex["Convex"]
    MUT["liveIngest.append<br/>liveIngestWrites.ingestBatch"]
    DB[("liveEvents<br/>liveComments<br/>lives")]
    Q["liveFeed:feed<br/>lee 41 eventos por tipo<br/>+ 39 comentarios"]
  end

  WS --> READER --> OUTBOX --> IPC --> BRIDGE
  BRIDGE -- "mutation (1 por lote)" --> MUT --> DB
  BRIDGE -- "ack" --> READER
  DB -- "cada escritura invalida la suscripción" --> Q
  Q -- "≈ 130 KB por corrida (medido)" --> RAIL
```

### Paso por paso

1. **Main lee el socket.** `electron/ingest-reader.cjs` acumula frames y cierra un lote cuando junta
   100 frames **o** pasan 3 segundos, lo que ocurra primero (`main.cjs:312` fija `flushMs: 3_000`).
2. **El lote se escribe en disco antes de salir** (outbox, WAL con `synchronous=FULL`). Eso es lo que
   hace que un cierre de la app no pierda frames.
3. **Main manda los frames crudos al renderer** por IPC. No los normaliza: son strings.
4. **El bridge normaliza** (`ingest-bridge.ts`) y manda una mutation a Convex. Recién cuando Convex
   confirma, el bridge manda el `ack` y el outbox borra las filas cubiertas.
5. **El riel está suscrito** a `liveFeed:feed`. Cada escritura que cae en lo que esa query leyó la
   invalida, Convex la vuelve a ejecutar entera, y el resultado viaja al panel.
6. **El panel no guarda nada.** Lo que se dibuja es la última respuesta de Convex.

### Lo que el riel muestra hoy (y por qué no alcanza)

La columna dibuja **sólo las últimas 40 filas** del timeline mezclado (`LIMIT = 40`,
`convex/liveFeed.ts:19`; corte con `slice(-LIMIT)`). Cuando hay más, la pantalla dice
*«Se muestran los últimos N de {total}»* (`src/live.tsx:720-722`) y **no hay ningún control para ver
las anteriores**. El total sí se conoce, porque se cuenta al escribir: en el estado de vivo terminado
la pantalla llega a decir *«Se guardaron los {total} comentarios»*.

O sea: el dato está guardado y contado, pero el operador no puede leer el live completo. Para un panel
de gestión de venta a partir de los comentarios, eso es una carencia funcional, no un detalle de
rendimiento. **#104 la incluye.**

### Lo que cuesta hoy

| dato | valor |
|---|---|
| costo de una corrida de `liveFeed:feed` | **129.531 B** *(medido)*: 95.877 B de 41 filas `like` + 33.654 B de 39 comentarios |
| corridas en el período | **8.100** *(dashboard)* |
| I/O atribuible al riel | 8.100 × 129.531 B ≈ **1,05 GB** *(estimado)* sobre **1,07 GB** consumidos |
| frecuencia de corridas | ~1 cada 3 s mientras el panel está abierto con el vivo activo, porque es una por lote *(estimado sobre 8.100 corridas y ~34 h de vivo registradas)* |
| almacenamiento | 468,45 MB / 512 MB *(dashboard)* |

La consecuencia es la que motiva #104: **el riel es prácticamente todo el Database I/O del equipo**, y
esa cifra crece con cada vivo que se mira. Bajar los bytes por corrida (recorte del payload, ÷2,7) o
achicar lo que se lee (cola con cursor, ÷40) estira el techo, pero no lo desacopla de la cantidad de
vivos. Sólo dejar de leer en el camino de dibujo lo lleva a cero.

---

## 2. Qué propone #104

La misma lectura del WS, el mismo guardado en Convex, **otro camino para pintar**: las filas que el
riel dibuja salen del stream local que ya está en la máquina, y Convex queda como registro.

```mermaid
flowchart LR
  subgraph electron["Electron (la máquina del operador)"]
    WS2["WS de tik.tools<br/>frames crudos"]
    READER2["ingest-reader.cjs<br/>arma lote: 100 frames o 3 s"]
    BRIDGE2["ingest-bridge.ts<br/>U1: normaliza y PROYECTA<br/>projectEvent + normalizeUser"]
    ROWS["Filas del riel<br/>en memoria del renderer"]
    WITHDRAWN["Set de retraídos<br/>desde deletedIds"]
    RAIL2["Riel<br/>page + tail + merge"]
  end

  subgraph convex["Convex — solo registro"]
    MUT2["mismas mutations<br/>sin cambios de contrato"]
    DB2[("liveEvents<br/>liveComments<br/>lives")]
    PAGE["liveFeed:feed<br/>LECTURA PUNTUAL<br/>1 por montaje del panel"]
  end

  WS2 --> READER2 --> BRIDGE2
  BRIDGE2 --> ROWS --> RAIL2
  BRIDGE2 --> WITHDRAWN --> RAIL2
  BRIDGE2 -- "mutation (igual que hoy)" --> MUT2 --> DB2
  PAGE -- "página inicial, ≈130 KB, sin suscripción" --> RAIL2
  DB2 -. "ya no invalida el riel" .-> RAIL2
```

### Qué cambia exactamente

| | hoy | con #104 |
|---|---|---|
| quién dibuja el riel | Convex, por suscripción | el stream local |
| `liveFeed:feed` | suscrita: una corrida por lote | lectura puntual: una por montaje |
| lo que ve el operador | la última respuesta de la base, 40 filas | los frames que acaban de llegar, y todo el live hacia atrás |
| historial del live | inaccesible más allá de 40 filas | scroll infinito hacia atrás |
| fila recién llegada | aparece cuando Convex confirma | aparece al instante, sin esperar el `ack` |
| Convex | registro **y** canal de dibujo | sólo registro |
| I/O del riel | ≈ 1,05 GB por 8.100 corridas | ≈ 130 KB por montaje |

### Qué NO cambia

- El ingestor: mismo WS, mismo lote de 100 frames / 3 s, mismo outbox en disco.
- El camino de escritura: mismas mutations, mismo contrato, misma durabilidad y mismo `ack`.
- El schema.
- La cara del riel: misma apariencia, mismo orden por reloj, mismas 40 filas.
- El overlay de OBS: lee `overlay.current` (tienda y producto ofrecido), no el riel.

---

## 3. El estado del riel y el merge (unidad U2)

El riel deja de ser "lo que contestó Convex" y pasa a ser un estado propio con **tres** fuentes y
una regla de unión: el historial paginado que se pide hacia atrás, la cola local que llega sola, y el
conjunto de retraídos.

```mermaid
flowchart TD
  MOUNT["El panel monta"] --> ANCHOR["anchorAt = ahora"]
  MOUNT --> HEAD["Historial: primera página de 50<br/>desde Convex, LECTURA PUNTUAL"]
  ANCHOR --> TAILQ["Cola local: frames con at >= anchorAt<br/>se dibujan al instante, sin esperar ack"]
  HEAD --> MERGE["merge por key"]
  TAILQ --> MERGE
  MERGE --> SORT["ordenar por at"]
  SCROLL["El operador sube hasta el borde superior"] --> OLDER["Página anterior de 50<br/>eventos por sequence, comentarios por sentAt"]
  OLDER --> MERGE
  SORT --> HIDE["ocultar las filas cuyo key está en withdrawn"]
  HIDE --> DRAW["dibujar: ventana de 40 pegada al borde del vivo"]
```

**Dos cursores, uno por fuente.** El timeline mezcla dos tablas con relojes distintos, así que el
historial pagina cada una por separado y el cliente re-mergea después de cada página:

- eventos: `by_live_sequence`, `sequence < últimoSequenceCargado`
- comentarios: `by_live_time`, `sentAt < últimoSentAtCargado`

Caveat honesto: un comentario que llega tarde puede tener `sentAt` más viejo que la página ya
cargada y aparecer en una página posterior; el orden final lo fija el merge por `at`, no la página.
Si eso molesta, la alternativa es agregar un índice de llegada para comentarios.

**Ventana visible:** 40 filas pegadas al borde del vivo (auto-scroll mientras el operador no haya
subido). El scroll hacia atrás **no** mueve esa ventana: agrega historia arriba.

**Clave de fila** — sin `sequence` local (lo asigna Convex), la identidad se arma así:

```
key = tiktokMsgId ?? messageUuid ?? `${type}:${eventAt}:${user?.userId ?? '-'}`
```

Los comentarios siempre tienen `messageUuid` o `tiktokMsgId`. Los gifts casi siempre tienen
`tiktokMsgId`. **Los likes son el caso débil**: sólo `user` + `eventAt` (milisegundos), así que dos
likes distintos del mismo usuario en el mismo milisegundo colapsan en una fila.

**Empalme:** las filas locales anteriores a `anchorAt` no se descartan: la primera página del
historial ya las cubre, y si el operador sube se piden las anteriores. Riesgo residual: un evento que
llegó antes del montaje y todavía no se persistió no está en ninguna de las dos fuentes. Se mitiga
pidiendo la primera página con margen (50 en vez de 40).

**Retracción (R3.7):** el bridge ya extrae `deletedIds` y las manda a `withdraw`, pero no las
recuerda. Sin un `Set` local que sobreviva al `ack`, un comentario retraído seguiría visible en un
riel que ya no pregunta a la base. **No es opcional.**

**Reconexión y remontaje:** el outbox reenvía lo no ackeado, así que la reconexión del socket no
congela el riel. Un remontaje del panel o un reinicio de la app pierden la cola local (vive en el
renderer) y se reconstruyen con **una** lectura puntual.

---

## 4. Unidades de entrega

| unidad | qué entrega | qué cambia para el operador | tamaño |
|---|---|---|---|
| **U1 — tubería local** | el bridge publica filas ya proyectadas (`projectEvent` + `normalizeUser`), el `Set` de retraídos, y pasa `state()`/`stats()` | nada: es plomería interna, verificable con tests | ~250-350 líneas |
| **U2 — el riel local** | el panel deja de suscribirse, arma `historial + tail + merge`, agrega el **scroll infinito del live** y `liveFeed:feed` queda como lectura puntual paginada | puede ver **todo** el live, no sólo las últimas 40 | ~350-450 líneas |

U1 se revisa sola y no toca la pantalla. U2 es el interruptor. Si U1 no cierra, U2 no se empieza.

---

## 5. Decisiones tomadas (2026-12-04)

1. **Fila sin persistir: se muestra al instante.** El operador ve el comentario en cuanto llega por el
   socket, sin esperar el `ack` de Convex. Aceptado: si una escritura falla, la fila se ve y no está
   en la base. Para un panel de venta en vivo, la lectura manda sobre la durabilidad aparente.
2. **Multi-máquina: no es requisito.** El vivo lo mira la máquina que lo está leyendo; #104 mantiene
   la limitación actual en lugar de crear una nueva.
3. **Historial: scroll infinito hacia atrás**, páginas de 50 desde Convex, no reactivas.
4. **El live completo se conserva.** El operador puede leer todo el timeline del live, no sólo los
   comentarios: gifts y likes también. **Esto deja a #102 en tensión** — ver §8.

Riesgos que el diseño asume y no requieren decisión de producto:

- **Panel no reactivo a escrituras externas:** no existe hoy ningún proceso que escriba mientras se
  mira. Si apareciera, el riel no se enteraría; se acepta.
- **Clave débil de los likes:** dos likes del mismo usuario en el mismo milisegundo colapsan en una
  fila. Se acepta; el merge usa `type:eventAt:userId` sólo cuando no hay `tiktokMsgId`.

---

## 6. Cómo se verifica

- **Tests deterministas** de la tubería (U1) y del merge (U2), sin red ni reloj real.
- **El panel ya tiene tests** del riel en `src/panel.test.tsx` (estados, fila de gift, colapso de 40
  likes, nota de estado) y el bridge en `src/lib/ingest-bridge.test.ts` (lote→ack, escritura fallida,
  fin, adopt/replay, withdraw).
- **La prueba que vale es el dashboard:** después de un vivo de prueba con el panel abierto, el
  contador de `liveFeed:feed` deja de crecer. Un riel que se ve bien no prueba que dejó de leer.
- **La aceptación es del humano:** la pantalla la ejercita el operador.

---

## 7. Preguntas abiertas

Ninguna pendiente de producto: §5 registra las decisiones.

Queda una decisión técnica, del implementador: si el orden de las páginas hacia atrás resulta
incómodo por comentarios que llegan tarde con `sentAt` viejo, se agrega un índice de llegada para
comentarios en vez de paginar por `sentAt`.

---

## 8. La tensión que abrió el requisito nuevo

Decidir que **todo el timeline se conserva** choca de frente con el motivo por el que existe #102:

- El storage está en **468,45 MB / 512 MB (91 %)** *(dashboard)*, con 13 vivos y ~3,7 días de pruebas.
- #102 se escribió para purgar los eventos de un vivo a las 24 h de terminado.
- Si el historial completo debe incluir gifts y likes, **esos eventos no se pueden purgar por
  antigüedad**: se conservan mientras el vivo exista. Y hoy ningún vivo se borra.

Consecuencia aritmética: la pared de 512 MB vuelve a aparecer con el doble de vivos, y cuando se
cruza, las inserciones fallan y un vivo deja de grabar.

Salidas posibles, en orden de preferencia:

1. **Adelgazar la fila (#103)** — de 4,6-5,8 KB a ~1 KB: el mismo timeline ocupa 3-6 veces menos.
   Es el camino barato y no pierde nada visible.
2. **Agregar los likes** — un like es un contador, no un hecho auditable: una fila por ventana en vez
   de una por frame. Es la palanca que más storage libera, y el riel ya colapsa likes en pantalla.
3. **Purgar sólo cuando el vivo se borre** — mantener la purga por vivo cerrado y no por antigüedad,
   con un tope de vivos conservados si algún día hace falta.

Lo que **no** conviene: dejar #102 como está (24 h) y al mismo tiempo prometer historial completo. Las
dos cosas no pueden ser verdad al mismo tiempo.