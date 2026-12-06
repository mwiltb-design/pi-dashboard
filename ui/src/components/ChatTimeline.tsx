import { isValidElement, useEffect, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ChatItem } from '../hooks/usePiChat'
import { FociLogo } from './FociLogo'

function formatArgs(args: unknown): string {
  if (args === undefined || args === null) return ''
  try {
    return JSON.stringify(args, null, 2)
  } catch {
    return String(args)
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractNodeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children)
  }
  return ''
}

function CopyButton({ text, label = 'Copy', copiedLabel = '✓ Copied', className = '' }: {
  text: string
  label?: string
  copiedLabel?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  async function handleCopy() {
    const ok = await copyText(text)
    if (!ok) return
    setCopied(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 2_000)
  }

  return (
    <button
      type="button"
      className={`chat-copy-btn ${copied ? 'is-copied' : ''} ${className}`.trim()}
      onClick={() => void handleCopy()}
      title={copied ? 'Copied to clipboard' : `Copy ${label.toLowerCase()} to clipboard`}
    >
      {copied ? copiedLabel : label}
    </button>
  )
}

function MarkdownPreBlock({ children }: { children?: ReactNode }) {
  const child = Array.isArray(children) ? children[0] : children
  let language = ''
  let rawText = ''

  if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    const match = typeof child.props.className === 'string' ? child.props.className.match(/language-([\w-]+)/i) : null
    language = (match?.[1] ?? '').toLowerCase()
    rawText = extractNodeText(child.props.children).replace(/\n$/, '')
  } else {
    rawText = extractNodeText(children).replace(/\n$/, '')
  }

  const isPrompt = language === 'prompt'

  return (
    <div className={`chat-block ${isPrompt ? 'chat-block--prompt' : ''}`}>
      <div className="chat-block__header">
        <span className="chat-block__label">
          {isPrompt ? '✦ Prompt' : language || 'text'}
        </span>
        <CopyButton
          text={rawText}
          label={isPrompt ? '📋 Copy Prompt' : 'Copy'}
          copiedLabel="✓ Copied!"
          className={isPrompt ? 'chat-copy-btn--primary' : ''}
        />
      </div>
      <pre className={isPrompt ? 'chat-block__pre chat-block__pre--prompt' : 'chat-block__pre'}>
        {children}
      </pre>
    </div>
  )
}

const markdownComponents = {
  pre: MarkdownPreBlock,
}

export function ChatTimeline({ items, running }: { items: ChatItem[]; running: boolean }) {
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: running ? 'smooth' : 'auto', block: 'end' })
  }, [items, running])

  if (items.length === 0) {
    return (
      <div className="chat-empty">
        <FociLogo size={44} className="brand-mark" />
        <h2>Start a Pi conversation</h2>
        <p>This session runs locally in the dashboard backend. Pi can read and modify files in the dashboard project.</p>
      </div>
    )
  }

  return (
    <div className="chat-feed" aria-live="polite">
      {items.map((item) => {
        if (item.type === 'message') {
          return (
            <article className={`message message--${item.role}`} key={item.id}>
              <div className="message__header">
                <small>{item.role === 'assistant' ? 'Pi' : 'You'}</small>
                {item.role === 'assistant' && item.text && (
                  <CopyButton text={item.text} label="Copy message" copiedLabel="✓ Copied" className="chat-copy-btn--quiet" />
                )}
              </div>
              {item.thinking && <details className="thinking"><summary>Thinking</summary><p>{item.thinking}</p></details>}
              <div className="markdown">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                  {item.text || (item.role === 'assistant' && running ? '…' : '')}
                </ReactMarkdown>
              </div>
              {item.error && <span className="message__error">{item.error}</span>}
            </article>
          )
        }
        if (item.type === 'tool') {
          return (
            <details className={`tool-card tool-card--${item.status}`} key={item.id} open={item.status === 'running'}>
              <summary>
                <span className="tool-card__status">{item.status === 'running' ? '◌' : item.status === 'error' ? '×' : '✓'}</span>
                <span><small>Tool</small><strong>{item.name}</strong></span>
                <em>{item.status}</em>
              </summary>
              {item.args != null && <div><span className="eyebrow">Input</span><pre>{formatArgs(item.args)}</pre></div>}
              {item.output && <div><span className="eyebrow">Result</span><pre>{item.output}</pre></div>}
            </details>
          )
        }
        return <div className={`chat-notice chat-notice--${item.tone}`} key={item.id}>{item.text}</div>
      })}
      <div ref={endRef} />
    </div>
  )
}
