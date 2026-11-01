import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { resolveExecutable } from './process-control.js'
import type { ModelDescriptor } from './worker-roster-types.js'

const execFileAsync = promisify(execFile)

/**
 * Discovers live models from Antigravity CLI (`agy models`).
 */
export async function discoverAgyModels(): Promise<ModelDescriptor[]> {
  try {
    const agyBin = resolveExecutable('agy')
    if (!agyBin || !existsSync(agyBin)) return []

    const { stdout } = await execFileAsync(agyBin, ['models'], {
      encoding: 'utf8',
      timeout: 8_000,
      maxBuffer: 1024 * 1024,
    })

    const lines = stdout.split(/\r?\n/)
    const discovered: ModelDescriptor[] = []

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.toLowerCase().startsWith('fetching')) continue
      const parts = trimmed.split('\t')
      if (parts.length >= 2) {
        const id = parts[0].trim()
        const name = parts[1].trim()
        if (id) {
          discovered.push({
            id,
            name,
            reasoningSupported: id.includes('high') || id.includes('medium') || id.includes('argon'),
            recommended: id === 'gemini-3.8-flash-high' || id === 'gemini-4-argon-high',
          })
        }
      }
    }

    return discovered
  } catch (err) {
    return []
  }
}

/**
 * Discovers live models for Codex from `~/.codex/models_cache.json` and local installation.
 */
export async function discoverCodexModels(): Promise<ModelDescriptor[]> {
  try {
    const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
    const cachePath = join(codexHome, 'models_cache.json')
    if (!existsSync(cachePath)) return []

    const raw = readFileSync(cachePath, 'utf8')
    const data = JSON.parse(raw) as { models?: Array<Record<string, unknown>> }
    if (!Array.isArray(data.models)) return []

    const discovered: ModelDescriptor[] = []
    for (const m of data.models) {
      const id = typeof m.slug === 'string' ? m.slug : (typeof m.id === 'string' ? m.id : '')
      if (!id) continue
      const name = typeof m.display_name === 'string' ? m.display_name : (typeof m.name === 'string' ? m.name : id)
      const reasoningLevels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []

      discovered.push({
        id,
        name,
        reasoningSupported: reasoningLevels.length > 0,
        recommended: id === 'gpt-6.1-sol' || id === 'gpt-6-astra',
      })
    }

    return discovered
  } catch (err) {
    return []
  }
}
