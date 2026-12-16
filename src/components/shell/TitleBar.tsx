import { Menu, PanelLeft, PanelRight, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useKeybindHint } from '@/lib/keybinds'
import { isMac } from '@/lib/platform'
import { openDrawer, useIsMobile } from '@/lib/mobile'
import { platform } from '@/platform'
import { setApp, useApp } from '@/state/store'

/** Width that the macOS traffic lights occupy, from the left window edge. Browsers have none. */
const TRAFFIC_LIGHT_INSET = isMac && platform.kind === 'desktop' ? 88 : 8

export function TitleBar({ children }: { children?: ReactNode }) {
  return (
    <header
      // `deep`: the whole subtree drags the window, except buttons and other controls.
      data-tauri-drag-region="deep"
      className="flex h-11 shrink-0 items-center gap-1 pr-2"
      style={{ paddingLeft: TRAFFIC_LIGHT_INSET }}
    >
      <SidebarToggle />

      <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
        {children}
      </div>

      <PeopleToggle />
    </header>
  )
}

/** Shows or hides the left sidebar. In the mobile layout, opens it as a drawer. */
export function SidebarToggle() {
  const open = useApp((s) => s.leftSidebarOpen)
  const hint = useKeybindHint('sidebar.left')
  const mobile = useIsMobile()
  if (mobile) {
    return (
      <ChromeButton label="Open sidebar" onClick={() => openDrawer('left')}>
        <Menu />
      </ChromeButton>
    )
  }
  return (
    <ChromeButton
      label="Toggle sidebar"
      shortcut={hint}
      active={open}
      onClick={() => setApp((s) => void (s.leftSidebarOpen = !s.leftSidebarOpen))}
    >
      <PanelLeft />
    </ChromeButton>
  )
}

/** Shows or hides the people list. In the mobile layout, opens it as a drawer. */
export function PeopleToggle() {
  const open = useApp((s) => s.rightSidebarOpen)
  const hint = useKeybindHint('sidebar.right')
  const mobile = useIsMobile()
  if (mobile) {
    return (
      <ChromeButton label="People" onClick={() => openDrawer('right')}>
        <Users />
      </ChromeButton>
    )
  }
  return (
    <ChromeButton
      label="Toggle people"
      shortcut={hint}
      active={open}
      onClick={() => setApp((s) => void (s.rightSidebarOpen = !s.rightSidebarOpen))}
    >
      <PanelRight />
    </ChromeButton>
  )
}

function ChromeButton(props: {
  label: string
  shortcut?: string
  active?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={props.label}
          onClick={props.onClick}
          className={cn('text-muted-foreground', props.active && 'text-foreground')}
        >
          {props.children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {props.label}
        {props.shortcut && <span className="ml-2 text-muted-foreground">{props.shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  )
}
