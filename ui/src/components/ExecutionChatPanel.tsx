import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { PiChatController } from '../hooks/usePiChat'
import type { FilesChatPosition } from './FilesChatPanel'
import { ChatComposer } from './ChatComposer'
import { ChatTimeline } from './ChatTimeline'

export interface ExecutionChatContext {
  goalTitle?: string
  taskSeq?: number
  taskTitle?: string
  providerId?: string
}

function contextualPrompt(message: string, context?: ExecutionChatContext): string {
  if (!context || !context.goalTitle) return message
  const details = [`Active Goal: ${context.goalTitle}`]
  if (context.taskTitle) details.push(`Task 0${context.taskSeq ?? 1}: ${context.taskTitle} (${context.providerId ?? 'worker'})`)
  return `[Project Execution Context]\n${details.join('\n')}\n[/Project Execution Context]\n\n${message}`
}

export function ExecutionChatPanel({
  chat,
  context,
  open,
  onOpenChange,
  position,
  onPositionChange,
  scopeRef,
}: {
  chat: PiChatController
  context?: ExecutionChatContext
  open: boolean
  onOpenChange: (open: boolean) => void
  position: FilesChatPosition | null
  onPositionChange: (position: FilesChatPosition | null) => void
  scopeRef: RefObject<HTMLDivElement>
}) {
  const [draft, setDraft] = useState('')
  const [includeContext, setIncludeContext] = useState(true)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const dragRef = useRef<{ offsetX: number; offsetY: number } | null>(null)
  const previousTask = useRef<string | undefined>(context?.taskTitle)
  const previousSession = useRef<string | undefined>(chat.state.sessionId)
  const busy = chat.running || chat.pendingCommand

  function clampPosition(x: number, y: number): FilesChatPosition {
    const scope = scopeRef.current?.getBoundingClientRect()
    const panel = panelRef.current?.getBoundingClientRect()
    const width = panel?.width ?? Math.min(380, window.innerWidth - 16)
    const height = panel?.height ?? Math.min(520, window.innerHeight - 16)
    const left = Math.max(8, scope?.left ?? 8)
    const right = Math.min(window.innerWidth - 8, scope?.right ?? window.innerWidth - 8)
    const preferredTop = Math.max(8, scope?.top ?? 8)
    const bottomInset = window.innerWidth <= 720 ? 82 : 8
    const maxY = Math.max(8, window.innerHeight - bottomInset - height)
    const top = Math.min(preferredTop, maxY)
    return {
      x: Math.max(left, Math.min(x, Math.max(left, right - width))),
      y: Math.max(top, Math.min(y, maxY)),
    }
  }

  useEffect(() => {
    if (previousTask.current !== context?.taskTitle) {
      previousTask.current = context?.taskTitle
      setIncludeContext(true)
    }
  }, [context?.taskTitle])

  useEffect(() => {
    const sessionId = chat.state.sessionId
    if (previousSession.current !== undefined && previousSession.current !== sessionId) {
      setDraft('')
      setIncludeContext(true)
    }
    previousSession.current = sessionId
  }, [chat.state.sessionId])

  useEffect(() => {
    if (!open) return
    const handleResize = () => {
      if (position) onPositionChange(clampPosition(position.x, position.y))
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') minimize()
    }
    window.addEventListener('resize', handleResize)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('resize', handleResize)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, position, onPositionChange])

  function minimize() {
    onOpenChange(false)
    window.requestAnimationFrame(() => launcherRef.current?.focus())
  }

  function send(message: string): boolean {
    const snapshot = includeContext ? context : undefined
    const sent = chat.prompt(contextualPrompt(message, snapshot))
    if (sent) {
      setDraft('')
      setIncludeContext(true)
    }
    return sent
  }

  function startDrag(event: ReactPointerEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('button')) return
    const panel = panelRef.current?.getBoundingClientRect()
    if (!panel) return
    dragRef.current = { offsetX: event.clientX - panel.left, offsetY: event.clientY - panel.top }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    if (!dragRef.current) return
    onPositionChange(clampPosition(event.clientX - dragRef.current.offsetX, event.clientY - dragRef.current.offsetY))
  }

  function endDrag(event: ReactPointerEvent<HTMLElement>) {
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  if (!open) {
    return (
      <button
        ref={launcherRef}
        className="files-chat-launcher button button--primary"
        type="button"
        aria-label="Open Pi chat"
        onClick={() => onOpenChange(true)}
      >
        💬 Chat
      </button>
    )
  }

  const panelStyle = position ? { left: position.x, top: position.y } : undefined
  return (
    <section
      ref={panelRef}
      className={`files-chat-panel${position ? ' files-chat-panel--positioned' : ''}`}
      style={panelStyle}
      role="dialog"
      aria-label="Pi chat for Execution"
      aria-modal="false"
    >
      <header
        className="files-chat-panel__header"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div>
          <span className="eyebrow">Project Execution</span>
          <strong>Pi chat</strong>
        </div>
        <div>
          <button type="button" aria-label="Reset chat panel position" title="Reset position" onClick={() => onPositionChange(null)}>
            ↺
          </button>
          <button type="button" aria-label="Minimize chat panel" title="Minimize" onClick={minimize}>
            −
          </button>
        </div>
      </header>
      {chat.connectionError && <div className="connection-banner">{chat.connectionError}</div>}
      <ChatTimeline items={chat.items} running={chat.running} />
      <div className="files-chat-context" aria-label="Execution context">
        {context?.goalTitle && includeContext ? (
          <div className="files-chat-context__chip">
            <span title={context.goalTitle}>
              <b>Goal:</b> {context.goalTitle}
            </span>
            <button type="button" aria-label="Remove execution context" onClick={() => setIncludeContext(false)}>
              ×
            </button>
            {context.taskTitle && (
              <small>
                Task 0{context.taskSeq ?? 1}: {context.taskTitle} ({context.providerId ?? 'worker'})
              </small>
            )}
          </div>
        ) : (
          <span>{context?.goalTitle ? 'Execution context omitted for this draft' : 'General workspace chat'}</span>
        )}
      </div>
      <ChatComposer
        id="execution-chat-message"
        draft={draft}
        onDraftChange={setDraft}
        onSend={send}
        onStop={chat.abort}
        connection={chat.connection}
        busy={busy}
        running={chat.running}
        compact
      />
    </section>
  )
}
