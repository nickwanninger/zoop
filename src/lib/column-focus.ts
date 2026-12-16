import { isMobileNow } from './mobile'

// Columns register their DOM nodes here, so that keyboard commands can move
// focus without a React re-render round trip. The strip also publishes the
// order it displays, which can lag behind the computed order while the
// user works in the strip.

type ColumnNodes = { root: HTMLElement; composer: HTMLTextAreaElement | null }

const nodes = new Map<string, ColumnNodes>()
let displayedOrder: string[] = []

/** A column to scroll to when it registers. */
let pendingReveal: string | null = null

export function registerColumn(key: string, n: ColumnNodes): () => void {
  nodes.set(key, n)
  if (key === pendingReveal) {
    pendingReveal = null
    requestAnimationFrame(() => focusColumnComposer(key))
  }
  return () => {
    if (nodes.get(key) === n) nodes.delete(key)
  }
}

export function setDisplayedOrder(keys: string[]): void {
  displayedOrder = keys
}

export function getDisplayedOrder(): string[] {
  return displayedOrder
}

/**
 * Scrolls the column into view and puts the caret in its composer. In the
 * mobile layout the caret stays out: it would open the on-screen keyboard
 * over the messages the user came to read.
 */
export function focusColumnComposer(key: string): void {
  const n = nodes.get(key)
  if (!n) return
  scrollColumnIntoView(key)
  if (!isMobileNow()) n.composer?.focus({ preventScroll: true })
}

/** Scrolls the column into view, leaving focus where it is. */
export function scrollColumnIntoView(key: string): void {
  nodes.get(key)?.root.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
}

/**
 * Scrolls to the column and focuses its composer, now if it shows, else when
 * it first registers. A reload uses this: the columns load after the route.
 */
export function revealWhenShown(key: string): void {
  if (nodes.has(key)) {
    pendingReveal = null
    requestAnimationFrame(() => focusColumnComposer(key))
  } else {
    pendingReveal = key
  }
}

/**
 * The composer that typing outside a text field goes to: the focused
 * column's, or else the leftmost composer that shows in `area`. Returns
 * the column key, or null when no composer qualifies.
 */
export function typingTarget(focused: string | null, area: DOMRect): string | null {
  if (focused && nodes.get(focused)?.composer) return focused
  for (const key of displayedOrder) {
    const n = nodes.get(key)
    if (!n?.composer) continue
    const r = n.root.getBoundingClientRect()
    if (r.width > 0 && r.right > area.left && r.left < area.right) return key
  }
  return null
}
