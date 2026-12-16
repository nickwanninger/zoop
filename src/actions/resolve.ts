import { parseNarrowKey } from '@/state/narrow'
import { viewEntries } from '@/state/strip'
import { useApp } from '@/state/store'
import type { Target } from './types'

// Elements mark what they represent with `data-ctx` and its id attributes:
//   data-ctx="message" data-message-id data-narrow-key
//   data-ctx="user"    data-user-id
//   data-ctx="column"  data-column-key
//   data-ctx="channel" data-stream-id

/** Builds the target that one `data-ctx` element represents. */
export function targetOf(el: HTMLElement): Target | null {
  const state = useApp.getState()
  const accountId = state.activeAccountId
  if (!accountId) return null
  const session = state.sessions[accountId]
  const d = el.dataset

  switch (d.ctx) {
    case 'message': {
      const message = session?.messages[Number(d.messageId)]
      if (!message || !d.narrowKey) return null
      return { kind: 'message', accountId, message, spec: parseNarrowKey(d.narrowKey) }
    }
    case 'user':
      return { kind: 'user', accountId, userId: Number(d.userId) }
    case 'channel':
      return { kind: 'channel', accountId, streamId: Number(d.streamId) }
    case 'column': {
      const view = state.activeView[accountId]
      if (!view) return null
      const prefs = state.columnPrefs[accountId]
      const entry = viewEntries(session, view, prefs).find((e) => e.key === d.columnKey)
      return entry ? { kind: 'column', accountId, entry } : null
    }
  }
  return null
}

/**
 * The targets of a right-click, most specific first: selected text, the link
 * under the pointer, then the nearest marked element.
 */
export function targetsAt(start: HTMLElement): Target[] {
  const targets: Target[] = []
  const selection = window.getSelection()?.toString().trim()
  if (selection) targets.push({ kind: 'selection', text: selection })

  const link = start.closest<HTMLAnchorElement>('a[data-external]')
  const href = link?.getAttribute('href')
  if (href && /^(https?|mailto):/.test(href)) targets.push({ kind: 'link', href })

  const nearest = start.closest<HTMLElement>('[data-ctx]')
  const t = nearest && targetOf(nearest)
  if (t) {
    targets.push(t)
    // A person inside a message also offers the message's actions.
    const outer = t.kind === 'user' ? nearest.parentElement?.closest<HTMLElement>('[data-ctx="message"]') : null
    const outerTarget = outer && targetOf(outer)
    if (outerTarget) targets.push(outerTarget)
  }
  return targets
}
