import { useMemo, useState } from 'react'
import { filterTerminalCommands, getTerminalCommands, type ReferenceOS, type WindowsShell } from '../data/terminalCommands'
import { Panel } from './Panel'

function preference<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try { const value = window.localStorage.getItem(key) as T | null; return value && allowed.includes(value) ? value : fallback } catch { return fallback }
}
function savePreference(key: string, value: string) { try { window.localStorage.setItem(key, value) } catch { /* storage may be unavailable */ } }

export function TerminalCommandGuide() {
  const [os, setOS] = useState<ReferenceOS>(() => preference('terminal-guide-os', 'windows', ['windows','linux','macos']))
  const [shell, setShell] = useState<WindowsShell>(() => preference('terminal-guide-windows-shell', 'powershell', ['powershell','cmd']))
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [expanded, setExpanded] = useState(true)
  const commands = useMemo(() => getTerminalCommands(os, shell), [os, shell])
  const results = filterTerminalCommands(commands, query, category)
  const categories = [...new Set(commands.map(command => command.category))]
  const chooseOS = (value: ReferenceOS) => { setOS(value); savePreference('terminal-guide-os', value); setCategory('all') }
  const chooseShell = (value: WindowsShell) => { setShell(value); savePreference('terminal-guide-windows-shell', value) }
  const groups = [...new Set(results.map(item => item.category))].map(name => ({ name, items: results.filter(item => item.category === name) }))
  return <Panel eyebrow="Terminal companion" title="Command reference" fullWidth className="command-guide">
    <details className="terminal-reference" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Command reference <span>{expanded ? 'Hide' : 'Show'}</span></summary>
      <div className="command-guide__controls">
        <label>Reference operating system <select value={os} onChange={event => chooseOS(event.target.value as ReferenceOS)}><option value="windows">Windows</option><option value="linux">Linux</option><option value="macos">macOS</option></select></label>
        {os === 'windows' && <label>Windows command reference <select value={shell} onChange={event => chooseShell(event.target.value as WindowsShell)}><option value="powershell">PowerShell (reference only)</option><option value="cmd">Command Prompt / CMD (reference only)</option></select></label>}
        <label>Search commands <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search command or description" /></label>
        <label>Category <select value={category} onChange={event => setCategory(event.target.value)}><option value="all">All categories</option>{categories.map(value => <option key={value}>{value}</option>)}</select></label>
      </div>
      {os === 'windows' && shell === 'powershell' && <p className="terminal-reference__notice">PowerShell short forms use PowerShell parameters, not Linux equivalents.</p>}
      <p className="terminal-reference__notice">Examples are reference text only: selecting, searching, or copying text does not insert or run commands. This choice does not switch the actual terminal shell or indicate host availability. External tools are noted; review destructive actions before use.</p>
      <div className="terminal-command-list" aria-live="polite">{groups.map(group => <section className="terminal-command-group" key={group.name}><h3>{group.name}</h3>{group.items.map(item => <div className="terminal-command-row" key={item.id}><code>{item.command}</code><span>{item.description}{item.shortCommand && <small className="terminal-command-short-form"><strong>Short form:</strong> <code>{item.shortCommand}</code></small>}{item.tool && <small> Tool requirement: {item.tool}.</small>}{item.caution && <strong className="terminal-command-caution"> Caution: {item.caution}.</strong>}</span></div>)}</section>)}{!results.length && <p>No matching commands.</p>}</div>
    </details>
  </Panel>
}
