import { useSyncExternalStore } from 'react'
import { create } from 'zustand'

/** The maximum viewport width for the mobile layout. */
const MOBILE_QUERY = '(max-width: 480px)'
const media = window.matchMedia(MOBILE_QUERY)

/** True in the mobile layout: one conversation at a time, sidebars as drawers. */
export function useIsMobile(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      media.addEventListener('change', onChange)
      return () => media.removeEventListener('change', onChange)
    },
    () => media.matches,
  )
}

export const isMobileNow = (): boolean => media.matches

type DrawerSide = 'left' | 'right'

/** The open drawer of the mobile layout, or null. */
export const useDrawer = create<{ open: DrawerSide | null }>(() => ({ open: null }))

export function openDrawer(side: DrawerSide): void {
  useDrawer.setState({ open: side })
}

/** Closes the open drawer. Navigation in a drawer calls it; elsewhere it does nothing. */
export function closeDrawer(): void {
  if (useDrawer.getState().open) useDrawer.setState({ open: null })
}
