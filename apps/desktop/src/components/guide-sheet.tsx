import { useState } from 'react'
import { BookOpenIcon, CheckIcon, CopyIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { OVERLAY_LINK_COPY_ERROR, copyOverlayLink } from '@/lib/overlay-url'
import {
  DEFAULT_GUIDE_PATH,
  GUIDE_ADDRESS_LABEL,
  GUIDE_ALERT_BODY,
  GUIDE_ALERT_TITLE,
  GUIDE_BACK,
  GUIDE_CLOSE,
  GUIDE_COPIED,
  GUIDE_COPY,
  GUIDE_ENTRY_ACTION,
  GUIDE_ENTRY_BODY,
  GUIDE_ENTRY_TITLE,
  GUIDE_FOOT_LINES,
  GUIDE_KICKER,
  GUIDE_MEASURED,
  GUIDE_OPERATIONAL_LIMITS,
  GUIDE_OTHERWISE,
  GUIDE_SUBTITLE,
  GUIDE_TABS_LABEL,
  GUIDE_TITLE,
  guidePaths,
  type GuideLine,
  type GuidePathCopy,
  type GuideStep,
} from '@/lib/guide-transmission'

/**
 * The id the entry row names in `aria-controls`. The panel lives in a portal, so the two ends of that
 * relationship cannot find each other by tree position and need a stable id.
 */
export const GUIDE_SHEET_ID = 'guide-transmission-sheet'
const GUIDE_ADDRESS_FIELD_ID = 'guide-transmission-address'

/**
 * The address as the panel paints it. The shop's own read (`OverlayLink`) covers the first two states;
 * the other two belong to this screen: a shop that does not exist yet has no address to copy, and a
 * read that has not answered yet is a sentence instead of an empty field.
 */
export type GuideAddress =
  | { readonly state: 'ready'; readonly url: string }
  | { readonly state: 'reading'; readonly message: string }
  | { readonly state: 'absent'; readonly message: string }
  | { readonly state: 'failed'; readonly message: string }

/** One sentence of the guide: plain runs with the two emphases the direction uses. */
function GuideLineText({ parts }: { parts: GuideLine }) {
  return <>{parts.map((part, index) => typeof part === 'string'
    ? part
    : 'strong' in part
      ? <strong key={index} className="font-semibold text-foreground">{part.strong}</strong>
      : <code key={index} className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.7rem] text-foreground">{part.code}</code>)}</>
}

/**
 * The window of another program a step quotes. Drawn in token greys, never as a screenshot of somebody
 * else's brand: the operator has to recognise the box, not mistake it for a control of this app.
 */
function GuideQuoteFigure({ step }: { step: GuideStep }) {
  if (!step.quote) return null
  const { window, field, action, error } = step.quote
  return <figure data-slot="guide-quote" className="overflow-hidden rounded-md border bg-card">
    <figcaption className="border-b bg-muted px-2 py-1 text-xs text-muted-foreground">{`${window} · ${action}`}</figcaption>
    <div className="flex flex-col gap-1 p-2">
      <code className="truncate rounded-sm border bg-muted px-1.5 py-1 font-mono text-xs text-muted-foreground">{field}</code>
      <p className="text-xs text-destructive">{error}</p>
    </div>
  </figure>
}

/** One step of one path: what you see, and what to do if you see something else. */
function GuideStepEntry({ step, index }: { step: GuideStep; index: number }) {
  return <AccordionItem value={step.id}>
    <AccordionTrigger>
      <span className="flex min-w-0 flex-1 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-4.5 flex-none place-items-center rounded-full border bg-muted text-xs font-semibold tabular-nums text-muted-foreground"
        >{index + 1}</span>
        <span className="min-w-0 flex-1 text-left text-sm leading-snug font-medium text-foreground">
          {step.title}
          {step.measured && <Badge variant="outline" className="ml-1.5 align-[1px]">{GUIDE_MEASURED}</Badge>}
        </span>
      </span>
    </AccordionTrigger>
    <AccordionContent>
      <div className="flex flex-col gap-2 pl-6.5">
        <p data-slot="guide-step-see" className="text-xs leading-relaxed text-foreground">
          <GuideLineText parts={step.see} />
        </p>
        {/* A «si ves otra cosa» is information, not a hint: it is a visible block with its own label,
            not a tooltip and not a footnote. */}
        <div data-slot="guide-step-otherwise" className="flex flex-col gap-1 border-l pl-2">
          <p className="text-xs font-semibold tracking-wide text-foreground uppercase">{GUIDE_OTHERWISE}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            <GuideLineText parts={step.otherwise} />
          </p>
          <GuideQuoteFigure step={step} />
        </div>
        {step.note && <p data-slot="guide-step-note" className="text-xs leading-relaxed text-muted-foreground">
          <GuideLineText parts={step.note} />
        </p>}
      </div>
    </AccordionContent>
  </AccordionItem>
}

/** One path: its lead, its steps in an accordion, and the limits that are nobody's product. */
function GuidePathPanel({ path }: { path: GuidePathCopy }) {
  const openStep = path.steps.find(step => step.open)?.id
  return <div className="flex flex-col gap-2">
    <p className="text-xs leading-relaxed text-muted-foreground"><GuideLineText parts={path.lead} /></p>
    <Accordion defaultValue={openStep === undefined ? [] : [openStep]} className="border-t">
      {path.steps.map((step, index) => <GuideStepEntry key={step.id} step={step} index={index} />)}
    </Accordion>
    <p data-slot="guide-limits" className="border-t pt-2 text-xs leading-relaxed text-muted-foreground">
      <GuideLineText parts={GUIDE_OPERATIONAL_LIMITS} />
    </p>
  </div>
}

/**
 * The entry of step 4 (S1/T3): the row that opens the guide next to the setting it explains. It is a
 * plain action inside the form, so it never submits and never touches the shop's data.
 */
export function GuideEntry({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  return <div data-slot="guide-entry" className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted p-3">
    <span aria-hidden="true" className="grid size-7 flex-none place-items-center rounded-full border bg-card">
      <BookOpenIcon className="size-3.5 text-foreground" />
    </span>
    <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
      <p className="text-sm font-medium text-foreground">{GUIDE_ENTRY_TITLE}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{GUIDE_ENTRY_BODY}</p>
    </div>
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-expanded={open}
      aria-controls={GUIDE_SHEET_ID}
      onClick={onOpen}
    >{GUIDE_ENTRY_ACTION}</Button>
  </div>
}

/**
 * The guide itself (S1/S2/S4), as the direction the operator chose draws it: a panel over step 4, one
 * path at a time, with the shop's address and its copy inside the panel because the panel covers the
 * half of the card where the address sits.
 *
 * Nothing here leaves the step: closing returns to the form with the position that was already chosen,
 * because the panel was never a screen of its own.
 */
export function GuideSheet({ open, onOpenChange, address }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  address: GuideAddress
}) {
  // The copy reports where the operator looked, exactly as the row in step 4 does; a copy that
  // silently failed leaves an old clipboard pasted into the encoder.
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')

  async function copyAddress(url: string) {
    try {
      await copyOverlayLink(url)
      setCopyState('done')
    } catch {
      setCopyState('failed')
    }
  }

  // A reopened panel starts from the report it can prove: the previous «Copiada» belonged to an
  // address the operator may no longer be looking at.
  function handleOpenChange(next: boolean) {
    if (!next) setCopyState('idle')
    onOpenChange(next)
  }

  return <Sheet open={open} onOpenChange={handleOpenChange}>
    {open && <SheetContent
      id={GUIDE_SHEET_ID}
      side="right"
      showCloseButton={false}
      // 400 px, the width the chosen direction fixes: the panel covers the right half of the card and
      // keeps everything it needs — the address, the copy, the way back — inside itself.
      className="gap-0 p-0 data-[side=right]:w-[25rem] data-[side=right]:sm:max-w-[25rem]"
    >
      <SheetHeader className="relative gap-1 border-b p-4">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{GUIDE_KICKER}</p>
        <SheetTitle>{GUIDE_TITLE}</SheetTitle>
        <SheetDescription>{GUIDE_SUBTITLE}</SheetDescription>
        <SheetClose render={<Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute top-3 right-3"
        />}>
          <XIcon />
          <span className="sr-only">{GUIDE_CLOSE}</span>
        </SheetClose>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {address.state === 'ready'
          ? <Field data-slot="guide-address">
            <FieldLabel
              htmlFor={GUIDE_ADDRESS_FIELD_ID}
              className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
            >{GUIDE_ADDRESS_LABEL}</FieldLabel>
            <div className="flex flex-wrap items-start gap-1.5">
              <Input
                id={GUIDE_ADDRESS_FIELD_ID}
                readOnly
                value={address.url}
                // A read-only field is a value to carry away, not a form entry: focusing it selects the
                // whole address, which is the manual path when the clipboard refuses the copy.
                onFocus={event => { event.currentTarget.select() }}
                className="min-w-40 flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-icon="inline-start"
                onClick={() => { void copyAddress(address.url) }}
              >
                <CopyIcon data-icon="inline-start" />
                {GUIDE_COPY}
              </Button>
            </div>
            {copyState === 'done' && <p
              role="status"
              data-slot="guide-address-copied"
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <CheckIcon aria-hidden="true" className="size-3.5" />
              {GUIDE_COPIED}
            </p>}
            {copyState === 'failed' && <Alert role="alert" data-slot="guide-address-copy-failed">
              <AlertDescription>{OVERLAY_LINK_COPY_ERROR}</AlertDescription>
            </Alert>}
          </Field>
          : address.state === 'reading'
            ? <p role="status" data-slot="guide-address-reading" className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {/* The sentence announces the wait; the spinner is the drawing of it. */}
              <Spinner aria-hidden="true" />
              {address.message}
            </p>
            : address.state === 'failed'
              // A read that failed is announced as a status and not as an alert: it is the state of the
              // panel from the first paint, not the answer of an action the operator just took.
              ? <Alert role="status" data-slot="guide-address-failed"><AlertDescription>{address.message}</AlertDescription></Alert>
              : <p role="status" data-slot="guide-address-absent" className="text-xs leading-relaxed text-muted-foreground">{address.message}</p>}

        {/* S4: before the first step, and only once, the guide denies what a phone-only stream cannot
            have. Only the icon, the border and the tint carry the warning — the two sentences stay in
            `--foreground` and `--muted-foreground`, which is what keeps them readable (4.37:1 and
            3.58:1 is what the recorded pattern measured on this tint). */}
        <Alert data-slot="guide-alert" role="note" className="border-warning/40 bg-warning/10">
          <TriangleAlertIcon aria-hidden="true" className="text-warning" />
          <AlertTitle>{GUIDE_ALERT_TITLE}</AlertTitle>
          <AlertDescription>{GUIDE_ALERT_BODY}</AlertDescription>
        </Alert>

        {/* One path at a time: the operator brought the question of their own camera, and two columns of
            similar numbered steps invite reading the wrong one. */}
        <Tabs defaultValue={DEFAULT_GUIDE_PATH}>
          <TabsList aria-label={GUIDE_TABS_LABEL} className="grid w-full grid-cols-2">
            {guidePaths.map(path => <TabsTrigger key={path.id} value={path.id}>{path.tab}</TabsTrigger>)}
          </TabsList>
          {guidePaths.map(path => <TabsContent key={path.id} value={path.id} className="pt-2">
            <GuidePathPanel path={path} />
          </TabsContent>)}
        </Tabs>
      </div>

      <SheetFooter className="flex-row items-center gap-2 border-t p-3">
        {/* The way back lives inside the panel, where the operator was told the form still is. */}
        <SheetClose render={<Button type="button" variant="ghost" size="sm" />}>{GUIDE_BACK}</SheetClose>
        <p className="ml-auto text-right text-xs leading-snug text-muted-foreground">
          {GUIDE_FOOT_LINES.map(line => <span key={line} className="block">{line}</span>)}
        </p>
      </SheetFooter>
    </SheetContent>}
  </Sheet>
}
