import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

// One column of the workspace. Each is a labelled region whose card stretches to the row
// height, so the three columns stay aligned whatever content arrives. The body is a flex
// column that is allowed to shrink (`min-h-0`), which is what lets the live column hand
// its remaining height to the viewer instead of scrolling it.
// A column is a pane, not a card: no surface, no border, no radius, no shadow. The only boundary
// is the rail between columns, plus the hairline under its own label row, which never leaves the
// column. That is what keeps the three sections apart without drawing three boxes.
// It lives in its own module because every column draws itself through this same shell — a copy of
// the label row would be a second contract — and because a column importing the panel that mounts
// it would be a cycle between the shell and its content.
export function Column({ id, title, aside, header, children }: {
  id: string
  title: string
  aside?: ReactNode
  header?: ReactNode
  children: ReactNode
}) {
  return <section aria-labelledby={id} className="flex min-h-0 min-w-0">
    <div className="flex min-h-0 w-full flex-col">
      <div className="flex min-h-10 flex-row flex-wrap items-center gap-2 border-b border-border">
        <h2 id={id} className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">{title}</h2>
        {aside && <div className={cn('flex items-center gap-2', !header && 'ml-auto')}>{aside}</div>}
        {header && <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">{header}</div>}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 pt-2.5">{children}</div>
    </div>
  </section>
}