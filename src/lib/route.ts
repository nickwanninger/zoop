import { setApp, streamView, useApp, viewStreamId, type AppState, type ViewKey } from '@/state/store'
import { revealWhenShown } from './column-focus'

/**
 * The place in the app, kept in the URL hash, so that a reload opens the same
 * view and column: `#/<realm host>/<view>[/<column key>]`. The view is
 * `channel/<id>`, `search/<query>`, or a name in NAMED_VIEWS.
 * Each part is percent-encoded.
 */
export type Route = { host: string; view: ViewKey; column: string | null }

const NAMED_VIEWS = new Set(['dm', 'inbox', 'pinned-topics', 'recent', 'mentions', 'starred'])

export function formatRoute(route: Route): string {
  const streamId = viewStreamId(route.view)
  const view =
    streamId !== null
      ? ['channel', String(streamId)]
      : route.view.startsWith('search:')
        ? ['search', route.view.slice('search:'.length)]
        : [route.view]
  const parts = [route.host, ...view, ...(route.column ? [route.column] : [])]
  return '#/' + parts.map(encodePart).join('/')
}

/** Percent-encodes a part. `:`, `,` and `@` are valid in a hash and stay readable. */
const encodePart = (part: string) => encodeURIComponent(part).replace(/%(3A|2C|40)/g, (m) => decodeURIComponent(m))

export function parseRoute(hash: string): Route | null {
  if (!hash.startsWith('#/')) return null
  let parts: string[]
  try {
    parts = hash.slice(2).split('/').map(decodeURIComponent)
  } catch {
    return null
  }
  const [host, kind, ...rest] = parts
  if (!host || !kind) return null

  let view: ViewKey
  if (kind === 'channel') {
    const id = rest.shift() ?? ''
    if (!/^\d+$/.test(id)) return null
    view = streamView(Number(id))
  } else if (kind === 'search') {
    const query = rest.shift()
    if (!query) return null
    view = `search:${query}`
  } else if (NAMED_VIEWS.has(kind)) {
    view = kind as ViewKey
  } else {
    return null
  }
  if (rest.length > 1) return null
  return { host, view, column: rest[0] || null }
}

function hostOf(realmUrl: string): string {
  try {
    return new URL(realmUrl).host
  } catch {
    return realmUrl
  }
}

/** The route of the active account. Null when no account is active or it has no view. */
function routeOf(state: AppState): Route | null {
  const account = state.accounts.find((a) => a.id === state.activeAccountId)
  const view = account && state.activeView[account.id]
  if (!account || !view) return null
  const column = state.focusedColumn[account.id] ?? null
  // Keys that start with NUL, such as the draft column, are local to this window.
  return { host: hostOf(account.realmUrl), view, column: column?.startsWith('\u0000') ? null : column }
}

/**
 * Selects the account, view and column of `route` in `s`. Two accounts on one
 * realm share a host; the active account wins, else the first. Returns false
 * when no account matches.
 */
export function applyRoute(s: AppState, route: Route): boolean {
  const matches = s.accounts.filter((a) => hostOf(a.realmUrl) === route.host)
  const account = matches.find((a) => a.id === s.activeAccountId) ?? matches[0]
  if (!account) return false
  s.activeAccountId = account.id
  s.activeView[account.id] = route.view
  s.focusedColumn[account.id] = route.column
  s.draftOpen[account.id] = false
  return true
}

/** Applies the route in the current URL. Call it once, inside the state hydration at startup. */
export function applyStartRoute(s: AppState): void {
  const route = parseRoute(window.location.hash)
  if (route && applyRoute(s, route) && route.column) revealWhenShown(route.column)
}

/** Writes the route to the URL each time it changes, and follows hash edits. */
export function startRouteSync(): () => void {
  const write = (state: AppState) => {
    const route = routeOf(state)
    const hash = route ? formatRoute(route) : ''
    if (hash === window.location.hash) return
    // Replace, not push: each column focus would otherwise add a history entry.
    const url = window.location.pathname + window.location.search + hash
    window.history.replaceState(window.history.state, '', url)
  }
  write(useApp.getState())
  const unsubscribe = useApp.subscribe(write)

  const onHashChange = () => {
    const route = parseRoute(window.location.hash)
    if (!route) return
    setApp((s) => void applyRoute(s, route))
    if (route.column) revealWhenShown(route.column)
  }
  window.addEventListener('hashchange', onHashChange)
  return () => {
    unsubscribe()
    window.removeEventListener('hashchange', onHashChange)
  }
}
