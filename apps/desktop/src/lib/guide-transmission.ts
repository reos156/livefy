// E2 (issue #101), S1/S2/S4: the streaming guide's content, separated from the panel that paints it.
//
// The operator whose camera is the phone streams with TikTok LIVE Studio, which exposes no API: what is
// missing is not an integration but the ability to stop guessing. Every step therefore says what the
// operator sees and what to do if they see something else, and the two measured traps
// (`odd/tasks/guia-transmision.md`, L2) are steps with their own «si ves otra cosa», never footnotes.
//
// The copy lives here, and not inside the panel, for one reason: the rule the operator paid for —
// «overlay» never reaches the screen — is a property of this content, and a test can read every string
// of both paths from one place, including the steps the panel has not opened.

/** The camera decides the path: the phone arrives through Cast into LIVE Studio, the PC is OBS. */
export type GuidePath = 'phone' | 'pc'

/**
 * A sentence as the guide paints it: plain runs, plus the two kinds of emphasis the directions use —
 * `strong` for what the operator has to read twice, `code` for a value that is copied verbatim.
 */
export type GuideLine = readonly (string | { readonly strong: string } | { readonly code: string })[]

/** A window of somebody else's program that a step quotes, drawn in token greys and never as a screenshot. */
export type GuideQuote = {
  readonly window: string
  readonly field: string
  readonly action: string
  readonly error: string
}

export type GuideStep = {
  readonly id: string
  readonly title: string
  /** The step quotes a measurement, so it carries the «Medido» badge. */
  readonly measured?: boolean
  /** The step the path opens on: the one that explains the snag that brought the operator here. */
  readonly open?: boolean
  /** Qué se ve. */
  readonly see: GuideLine
  /** Si ves otra cosa. */
  readonly otherwise: GuideLine
  /** Lo que el paso declara aparte, cuando tiene una dependencia que no es nuestra. */
  readonly note?: GuideLine
  readonly quote?: GuideQuote
}

export type GuidePathCopy = {
  readonly id: GuidePath
  readonly tab: string
  readonly lead: GuideLine
  readonly steps: readonly GuideStep[]
}

/** The panel's own copy: the frame around the two paths. */
export const GUIDE_KICKER = 'Guía de transmisión'
export const GUIDE_TITLE = 'Cómo conectar el producto en pantalla'
export const GUIDE_SUBTITLE = 'El paso 4 sigue abierto atrás: al cerrar, volvés donde estabas.'
export const GUIDE_CLOSE = 'Cerrar la guía'
export const GUIDE_BACK = 'Volver al paso 4'
/**
 * The foot of the panel: the setting writes itself, and the result was measured in a named version
 * instead of assumed. `~302 × 342 px`, `1080 × 1920`, `TikTok LIVE Studio 1.41.2` are quoted facts and
 * must not drift (`design/guia-transmision/brief.md`).
 */
export const GUIDE_FOOT_LINES: readonly string[] = [
  'El ajuste se guarda solo.',
  'Probado en TikTok LIVE Studio 1.41.2.',
]

/** The address of the shop, at the top of the panel, with the copy that reports itself. */
export const GUIDE_ADDRESS_LABEL = 'Dirección de tu tienda'
export const GUIDE_COPY = 'Copiar'
export const GUIDE_COPIED = 'Copiada'

/**
 * S4, said before the first step: the phone alone does not compose the product onto the live, so an
 * operator without a PC that encodes has no product on screen — and the guide says it instead of
 * promising something the path cannot deliver.
 */
export const GUIDE_ALERT_TITLE = 'Sin una PC que codifique, no hay producto en pantalla.'
export const GUIDE_ALERT_BODY = 'Desde el celular solo, el live sale igual y la oferta de tu tienda no aparece.'

/** The label of the block every step carries, and the badge the measured steps carry. */
export const GUIDE_OTHERWISE = 'Si ves otra cosa'
export const GUIDE_MEASURED = 'Medido'

/** The row in step 4 that opens the panel, next to the setting it explains. */
export const GUIDE_ENTRY_TITLE = '¿Cómo se ve esto en el programa con el que transmitís?'
export const GUIDE_ENTRY_BODY = 'La guía de transmisión lo explica paso a paso, sin salir de acá.'
export const GUIDE_ENTRY_ACTION = 'Abrir la guía'

/** One tab per camera, named the way the operator answers the question. */
export const GUIDE_TABS_LABEL = 'Camino según la cámara'

/**
 * What fails a transmission and is not the shop's: the same four limits in both paths, said once
 * (`odd/tasks/guia-transmision.md`, T1). They are not steps because they are not a procedure — no
 * window answers them — and they are not a footnote because they cost the operator the whole live.
 */
export const GUIDE_OPERATIONAL_LIMITS: GuideLine = [
  'Cuatro cosas hacen fracasar una transmisión y no son de la tienda: el modo No molestar, la orientación bloqueada, la batería y la red que comparten la PC y el celular.',
]

/**
 * The two paths, in the order the panel offers them. The phone path is first because that is the
 * operator this guide exists for; the PC path is the one that already works in OBS.
 */
export const guidePaths: readonly GuidePathCopy[] = [
  {
    id: 'phone',
    tab: 'Desde el celular',
    lead: [
      'La cámara es el celular y la PC arma la transmisión: ',
      { strong: 'TikTok LIVE Studio' },
      ', con el celular por Cast.',
    ],
    steps: [
      {
        id: 'account',
        title: 'Transmití con la cuenta de la tienda',
        see: ['El acceso LIVE aparece en el perfil cuando la cuenta lo tiene habilitado.'],
        otherwise: ['Sin acceso LIVE, la cuenta no puede transmitir, y TikTok lo habilita por su cuenta.'],
      },
      {
        id: 'studio',
        title: 'Instalá TikTok LIVE Studio en la PC',
        see: ['Es el programa que arma la transmisión. Entrá con la misma cuenta que va a transmitir.'],
        otherwise: ['Si el instalador pide otra cuenta, salí y volvé a entrar con la de la tienda.'],
      },
      {
        id: 'cast',
        title: 'Traé la cámara del celular por Cast',
        see: ['Con iPhone es duplicación de pantalla; con Android se conecta desde la app de TikTok.'],
        otherwise: ['Si el celular no aparece en Cast, la PC y el celular no están en la misma red.'],
      },
      {
        // L2: the validator refuses the loopback literal before loading anything. It is not the
        // scheme, not the port and not the token — a public name that resolves to loopback passes.
        id: 'source',
        title: 'Agregá una fuente Link con la dirección',
        measured: true,
        open: true,
        see: [
          'Copiá la dirección de arriba y en LIVE Studio agregá una fuente ',
          { strong: 'Link' },
          ' con ',
          { strong: 'Añadir enlace' },
          '.',
        ],
        otherwise: [
          'Si dice «Introduce una URL válida», el programa rechaza el ',
          { code: '127.0.0.1' },
          ' del principio. Cambialo por ',
          { code: '127.0.0.1.nip.io' },
          ' y volvé a pegar.',
        ],
        // L3: the name is not ours, and saying so is what keeps a change in a third party from
        // reading as a defect of the shop.
        note: [
          'El nombre ',
          { code: 'nip.io' },
          ' no es nuestro: si algún día deja de resolver, el producto no carga en LIVE Studio y nada de tu tienda está roto.',
        ],
        quote: {
          window: 'LIVE Studio',
          field: 'http://127.0.0.1:4391/overlay?token=…',
          action: 'Añadir enlace',
          error: 'Introduce una URL válida',
        },
      },
      {
        id: 'size',
        title: 'Llevá la fuente a 1080 × 1920',
        measured: true,
        see: [
          'Nace en ',
          { strong: '~302 × 342 px' },
          ': escribí ',
          { strong: '1080 × 1920' },
          ' o usá «Ajustar al tamaño del video».',
        ],
        otherwise: ['Si el live muestra un pedazo del producto, la fuente sigue en el tamaño con el que nace.'],
      },
      {
        // S3: the alpha result is a step of its own, attributed to the version it was measured in.
        id: 'result',
        title: 'Mirá el resultado',
        measured: true,
        see: [
          'En TikTok LIVE Studio 1.41.2 la fuente Link respeta el fondo transparente: la pieza flota sobre el video.',
        ],
        otherwise: ['Un rectángulo detrás del producto es una fuente que no quedó como Link.'],
      },
    ],
  },
  {
    id: 'pc',
    tab: 'Desde la PC',
    lead: [
      'La cámara es la de la PC: no hay Cast, y el programa es ',
      { strong: 'OBS' },
      ' con una fuente Navegador.',
    ],
    steps: [
      {
        id: 'account',
        title: 'Transmití con la cuenta de la tienda',
        see: ['La cuenta que transmite necesita el acceso LIVE, igual que en el otro camino.'],
        otherwise: ['Sin acceso LIVE, este camino tampoco arranca.'],
      },
      {
        id: 'obs',
        title: 'Poné en marcha OBS',
        see: ['Acá no está el paso a paso de OBS: sólo lo que hace falta para que el producto se vea.'],
        otherwise: ['Si el live todavía no arranca en OBS, ese es el problema, no la tienda.'],
      },
      {
        id: 'browser',
        title: 'Agregá la dirección como fuente Navegador',
        open: true,
        see: [
          'En OBS la dirección sirve tal cual, con ',
          { code: '127.0.0.1' },
          ': no tiene el validador de LIVE Studio.',
        ],
        otherwise: ['Si la fuente queda en negro, Livefy tiene que estar abierta: la dirección la sirve la app.'],
      },
      {
        id: 'size',
        title: 'El tamaño también es 1080 × 1920',
        see: ['Se ajusta en las propiedades de la fuente, igual que en LIVE Studio.'],
        otherwise: ['Una fuente chica recorta el producto y parece roto.'],
      },
      {
        id: 'order',
        title: 'Dejá el producto arriba de la cámara',
        see: ['En la lista de fuentes, el producto va por encima de la cámara.'],
        otherwise: ['Si la pieza queda debajo de la cámara, subila en la lista.'],
      },
    ],
  },
]

/** The path the panel opens on, and the one every screen of this guide names first. */
export const DEFAULT_GUIDE_PATH: GuidePath = 'phone'

/**
 * Every sentence of the guide as flat text, so a rule about the copy — the word «overlay» never
 * reaching the screen — is read from the whole content and not only from the step that is open.
 *
 * The quoted technical address is left out on purpose: `overlay` survives inside it and only there
 * (`design/guia-transmision/brief.md`, "Copy rules"), so it is a value, not copy.
 */
export function guideCopyLines(): string[] {
  const lines: string[] = []
  const flatten = (parts: GuideLine) => {
    for (const part of parts) lines.push(typeof part === 'string' ? part : 'strong' in part ? part.strong : part.code)
  }
  lines.push(
    GUIDE_KICKER,
    GUIDE_TITLE,
    GUIDE_SUBTITLE,
    GUIDE_CLOSE,
    GUIDE_BACK,
    ...GUIDE_FOOT_LINES,
    GUIDE_ADDRESS_LABEL,
    GUIDE_COPY,
    GUIDE_COPIED,
    GUIDE_ALERT_TITLE,
    GUIDE_ALERT_BODY,
    GUIDE_OTHERWISE,
    GUIDE_MEASURED,
    GUIDE_ENTRY_TITLE,
    GUIDE_ENTRY_BODY,
    GUIDE_ENTRY_ACTION,
    GUIDE_TABS_LABEL,
  )
  flatten(GUIDE_OPERATIONAL_LIMITS)
  for (const path of guidePaths) {
    lines.push(path.tab)
    flatten(path.lead)
    for (const step of path.steps) {
      lines.push(step.title)
      flatten(step.see)
      flatten(step.otherwise)
      if (step.note) flatten(step.note)
      if (step.quote) lines.push(step.quote.window, step.quote.action, step.quote.error)
    }
  }
  return lines
}
