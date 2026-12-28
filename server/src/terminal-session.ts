import { join } from 'node:path'
import { execFile } from 'node:child_process'
import pty from '@homebridge/node-pty-prebuilt-multiarch'
import type { WebSocket } from 'ws'

function safeTerminatePty(proc: any): void {
  if (!proc) return
  if (process.platform === 'win32') {
    const pid = typeof proc.pid === 'number' ? proc.pid : 0
    if (pid > 0) {
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
      return
    }
  }
  try {
    proc.kill()
  } catch {}
}

export class NativeTerminalSession {
  private ptyProcess: any = null

  constructor(private readonly workspace: string) {}

  get active(): boolean {
    return this.ptyProcess !== null
  }

  attach(browser: WebSocket, requestedShell?: string): void {
    const isWindows = process.platform === 'win32'
    let shell = isWindows ? 'powershell.exe' : (process.env.SHELL || 'bash')
    
    if (requestedShell) {
      const normalized = requestedShell.toLowerCase().trim()
      if (isWindows) {
        if (normalized === 'cmd') shell = 'cmd.exe'
        else if (normalized === 'wsl' || normalized === 'linux') shell = 'wsl.exe'
        else if (normalized === 'gitbash' || normalized === 'bash') shell = 'bash.exe'
        else if (normalized === 'pwsh' || normalized === 'powershell') shell = 'powershell.exe'
      } else {
        if (normalized === 'zsh') shell = '/bin/zsh'
        else if (normalized === 'bash') shell = '/bin/bash'
        else if (normalized === 'sh') shell = '/bin/sh'
      }
    }

    // ConPTY needs absolute paths when a packaged app starts with a minimal PATH.
    if (isWindows) {
      const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
      if (shell === 'powershell.exe') shell = join(system, 'WindowsPowerShell', 'v1.0', shell)
      else if (shell === 'cmd.exe' || shell === 'wsl.exe') shell = join(system, shell)
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: 'xterm-256color',
      COLUMNS: '100',
      LINES: '28',
    }
    delete env.PI_DASHBOARD_AUTH_TOKEN
    delete env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN
    delete env.ELECTRON_RUN_AS_NODE

    try {
      const ptyModule = (pty as any).default || pty
      const proc = ptyModule.spawn(shell, [], {
        name: 'xterm-256color',
        cols: 100,
        rows: 28,
        cwd: this.workspace,
        env,
      })

      this.ptyProcess = proc

      proc.onData((data: string) => {
        if (browser.readyState === 1 /* WebSocket.OPEN */) {
          browser.send(JSON.stringify({ type: 'output', data }))
        }
      })

      proc.onExit(({ exitCode }: { exitCode: number }) => {
        if (browser.readyState === 1) {
          browser.send(JSON.stringify({ type: 'exit', exitCode }))
        }
        this.ptyProcess = null
      })

      browser.on('message', (raw: string | Buffer) => {
        try {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8')
          const message = JSON.parse(text) as { type?: string; data?: string; cols?: number; rows?: number }
          if (message.type === 'input' && typeof message.data === 'string') {
            proc.write(message.data)
          } else if (message.type === 'resize' && typeof message.cols === 'number' && typeof message.rows === 'number') {
            try {
              proc.resize(Math.max(10, Math.min(300, message.cols)), Math.max(5, Math.min(100, message.rows)))
            } catch {}
          } else if (message.type === 'close') {
            this.stop()
          }
        } catch {}
      })

      browser.on('close', () => {
        this.stop()
      })

      // Send initial ready signal
      if (browser.readyState === 1) {
        browser.send(JSON.stringify({ type: 'ready' }))
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to spawn terminal process'
      if (browser.readyState === 1) {
        browser.send(JSON.stringify({ type: 'error', message }))
      }
    }
  }

  stop(): void {
    const proc = this.ptyProcess
    if (!proc) return
    this.ptyProcess = null
    safeTerminatePty(proc)
  }
}
