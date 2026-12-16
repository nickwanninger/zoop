import { useState, type CSSProperties } from 'react'
import { UserAvatar } from '@/components/shell/Identity'
import { cn } from '@/lib/utils'
import { useApp } from '@/state/store'

type Props = {
  accountId: string
  convKey: string
  realmUrl: string
  className?: string
}

/** Shows one row over the messages, with horizontal scrolling for more people. */
export function TypingIndicators({ accountId, convKey, realmUrl, className }: Props) {
  const typers = useApp((s) => s.sessions[accountId]?.typing[convKey])
  const users = useApp((s) => s.sessions[accountId]?.users)
  const rows = Object.entries(typers ?? {})
    .sort(([, a], [, b]) => a.startedAt - b.startedAt)
    .map(([id, typing]) => {
      const user = users?.[Number(id)]
      return {
        id,
        paused: typing.paused,
        name: user?.full_name ?? 'Someone',
        avatar: user?.avatar_url ? new URL(user.avatar_url, realmUrl).toString() : null,
      }
    })
  return (
    <div className={cn('h-full px-3', className)}>
      <div
        role={rows.length ? 'region' : undefined}
        aria-label={rows.length ? 'Typing indicators' : undefined}
        className="pointer-events-auto flex h-full w-fit max-w-full items-start gap-2 overflow-x-auto overflow-y-hidden"
      >
        {rows.map(({ id, name, avatar, paused }) => (
          <div
            key={id}
            role="group"
            aria-label={name}
            tabIndex={0}
            onFocus={(event) => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
            title={name}
            className="group/typer flex h-5 shrink-0 items-center gap-1 rounded-md border bg-[color-mix(in_srgb,var(--input)_50%,var(--background))] pl-0.5 pr-1 text-xs text-muted-foreground focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <span aria-hidden>
              <UserAvatar src={avatar} name={name} className="size-4 rounded-[4px] text-[0.5rem]" />
            </span>
            <span className="relative h-full" style={{ width: VISIBLE_STEPS * DOT_SPACING_PX }}>
              <TypingDotStream paused={paused} />
              <span
                aria-hidden
                className="absolute inset-x-0 top-1/2 hidden -translate-y-1/2 truncate leading-none group-hover/typer:block group-focus/typer:block"
              >
                {name}
              </span>
            </span>
          </div>
        ))}
      </div>
      <span role="status" className="sr-only">
        {rows.map(({ name, paused }) => `${name} ${paused ? 'paused typing' : 'is typing'}.`).join(' ')}
      </span>
    </div>
  )
}

const DOT_SPACING_PX = 6
const VISIBLE_STEPS = 14
const CYCLE_STEPS = 3 * VISIBLE_STEPS
const STEP_SECONDS = 0.15
const RAMP_STEPS_PER_DOT = 8

type Dot = {
  position: number
  offsetY: number
  scale: number
  delay: number
}

function makeDotPattern() {
  const dots: Dot[] = []
  let position = 0
  while (position < CYCLE_STEPS - 2) {
    const length = Math.min(2 + Math.floor(Math.random() * 6), CYCLE_STEPS - position - 1)
    for (let index = 0; index < length; index++) {
      const launchStep = position - VISIBLE_STEPS + 1
      const rampStep = (index - 1) * RAMP_STEPS_PER_DOT
      // Extra dots enter at the right edge on their next pass after the ramp step.
      const startStep = index < 2
        ? -((CYCLE_STEPS - launchStep) % CYCLE_STEPS)
        : launchStep + Math.ceil((rampStep - launchStep) / CYCLE_STEPS) * CYCLE_STEPS
      dots.push({
        position,
        offsetY: Math.random() * 8 - 4,
        scale: 0.88 + Math.random() * 0.24,
        delay: startStep * STEP_SECONDS,
      })
      position++
    }
    position++
  }
  return dots
}

/** Offsets each dot in the same cycle to preserve the gaps between groups. */
function TypingDotStream({ paused }: { paused: boolean }) {
  const [dots] = useState(makeDotPattern)

  return (
    <span
      aria-hidden
      className={cn(
        'absolute inset-0 overflow-hidden mask-[linear-gradient(to_right,transparent,black_30%,black_94%,transparent)] group-hover/typer:invisible group-focus/typer:invisible',
        paused ? 'text-muted-foreground/65' : 'text-muted-foreground',
      )}
      style={{ '--typing-dot-width': `${VISIBLE_STEPS * DOT_SPACING_PX}px` } as CSSProperties}
    >
      {dots.map(({ position, offsetY, scale, delay }) => (
        <span
          key={position}
          className={cn(
            'absolute inset-y-0 left-0 my-auto size-[3px] rounded-full bg-current motion-safe:animate-[typing-dot-drift_linear_infinite_backwards]',
            delay > 0 && 'motion-reduce:hidden',
          )}
          style={{
            '--typing-dot-offset-y': `${offsetY}px`,
            translate: `${position * DOT_SPACING_PX}px ${offsetY}px`,
            scale,
            animationDuration: `${CYCLE_STEPS * STEP_SECONDS}s`,
            animationDelay: `${delay}s`,
            animationPlayState: paused ? 'paused' : 'running',
          } as CSSProperties}
        />
      ))}
    </span>
  )
}
