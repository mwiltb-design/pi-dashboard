import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from './durable-file.js'
import type { Family, Preferences, TaskType, WorkerSlot, WorkerRosterSnapshot, ModelDescriptor } from './worker-roster-types.js'

const preferences: Preferences = {
  'sub-pi': 'preferred', 'codex-cli': 'neutral', 'antigravity-cli': 'neutral', 'claude-cli': 'neutral',
}

export function familyOf(model?: string): Family | undefined {
  if (!model) return
  if (/gpt|codex|^o[134]-/i.test(model)) return 'GPT'
  if (/gemini/i.test(model)) return 'Gemini'
  if (/claude|^(sonnet|opus|haiku)$/i.test(model)) return 'Claude'
}

export function independent(source: Family, provider: string, model?: string) {
  const family = familyOf(model)
  if (!family || source === family) return false
  if (source === 'GPT') return provider === 'antigravity-cli' && family === 'Gemini'
  if (source === 'Gemini') return ['primary','sub-pi','codex-cli'].includes(provider) && family === 'GPT'
  return true
}

export const claudeModels = ['sonnet','opus','haiku'].map(id => ({
  id, name: 'Claude ' + id[0].toUpperCase() + id.slice(1), reasoningSupported: false,
}))

const providers = [
  ['sub-pi', 'Sub-Pi'], ['codex-cli', 'Codex'], ['antigravity-cli', 'Antigravity'], ['claude-cli', 'Claude CLI'],
] as const
const defaults: WorkerSlot[] = providers.flatMap(([providerId]) => {
  const standard: WorkerSlot = { providerId, tier: 'standard', model: '', thinkingLevel: 'medium' }
  return providerId === 'sub-pi' ? [standard] : [standard, { ...standard, tier: 'advanced', thinkingLevel: 'high' }]
})

export function taskMode(taskType: TaskType) {
  if (!['plan','research','review','implement'].includes(taskType)) throw new Error('Unsupported task type')
  return taskType === 'plan' ? 'research' : taskType
}

function validate(slot: WorkerSlot, models: ModelDescriptor[]) {
  const found = models.find(m => m.id === slot.model)
  if (!found || (slot.providerId === 'sub-pi' && !/^[^/]+\/.+/.test(slot.model)))
    throw new Error(slot.providerId + ' ' + slot.tier + ' unavailable. Refresh and save global worker models in System.')
  if (!['none', 'low', 'medium', 'high'].includes(slot.thinkingLevel) ||
      (slot.thinkingLevel !== 'none' && (found.reasoningSupported === false || (found.efforts && !found.efforts.includes(slot.thinkingLevel)))))
    throw new Error('Unsupported effort for ' + slot.model)
}

export class WorkerRosterService extends EventEmitter {
  private data: WorkerRosterSnapshot = {
    preferences, slots: defaults, lastScannedAt: '',
    catalog: providers.map(([providerId, providerName]) => ({ providerId, providerName, models: providerId === 'claude-cli' ? claudeModels : [] })),
  }
  private path: string
  constructor(root: string) {
    super()
    this.path = join(root, 'models.json')
  }
  async initialize() {
    try {
      const saved = JSON.parse(await readFile(this.path, 'utf8'))
      this.data = {
        slots: defaults.map(base => saved.slots.find((s: WorkerSlot) => s.providerId === base.providerId && s.tier === base.tier) ?? base),
        catalog: this.data.catalog.map(c => saved.catalog.find((p: WorkerRosterSnapshot['catalog'][number]) => p.providerId === c.providerId) ?? c),
        preferences: { ...preferences, ...saved.preferences }, lastScannedAt: saved.lastScannedAt,
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  snapshot() { return structuredClone(this.data) }
  private async commit(next: WorkerRosterSnapshot) {
    await atomicWriteFile(this.path, JSON.stringify(next, null, 2))
    this.data = next
    this.emit('changed', this.snapshot())
  }
  async scanAndUpdateModels(found: Partial<Record<string, ModelDescriptor[]>>) {
    const catalog = this.data.catalog.map(c => ({ ...c, models: c.providerId === 'claude-cli' ? claudeModels : found[c.providerId] ?? [] }))
    await this.commit({ ...this.data, catalog, lastScannedAt: new Date().toISOString() })
    return this.snapshot()
  }
  async saveSlots(input: WorkerSlot[], requested: unknown = this.data.preferences) {
    const preferences = { ...this.data.preferences }
    for (const [id] of providers) {
      const value = (requested as Preferences)?.[id]
      if (!['preferred','neutral','reserve'].includes(value)) throw new Error('Invalid worker preference')
      preferences[id] = value
    }
    if (!Array.isArray(input) || input.length !== defaults.length) throw new Error('Invalid global model slots')
    const slots = defaults.map(base => {
      const s = input.find(i => i.providerId === base.providerId && i.tier === base.tier)
      if (!s || typeof s.model !== 'string') throw new Error('Missing global worker slot')
      if (!s.model) return base
      const previous = this.data.slots.find(item => item.providerId === s.providerId && item.tier === s.tier)
      if (previous?.model === s.model && previous.thinkingLevel === s.thinkingLevel) return previous
      validate(s, this.data.catalog.find(c => c.providerId === s.providerId)!.models)
      return { ...base, model: s.model, thinkingLevel: s.thinkingLevel }
    })
    await this.commit({ ...this.data, slots, preferences })
  }
  choose(input: { taskType: TaskType; providerId?: string; tier?: string; web?: boolean; reviewOf?: Family }, available: string[]) {
    const { providerId, tier, taskType, web, reviewOf } = input
    const mode = taskMode(taskType)
    const preferred = web ? 'antigravity-cli' : taskType === 'plan' ? 'codex-cli' : 'sub-pi'
    const score = (s: WorkerSlot) => {
      const bias = this.data.preferences[s.providerId]
      return (bias === 'reserve' ? -100 : bias === 'preferred' ? 3 : 0)
        + (s.providerId === preferred ? (web || taskType === 'plan' ? 5 : 2) : 0)
        + (s.tier === (taskType === 'plan' ? 'advanced' : 'standard') ? 10 : 0)
    }
    const slot = this.data.slots.filter(s => {
      if (!available.includes(s.providerId) || (providerId && providerId !== s.providerId) || (tier && tier !== s.tier)) return false
      if (reviewOf && !independent(reviewOf, s.providerId, s.providerId === 'sub-pi' ? s.model.slice(s.model.indexOf('/') + 1) : s.model)) return false
      try { this.resolve(s.providerId, s.tier); return true } catch { return false }
    }).sort((a,b) => score(b) - score(a))[0]
    if (!slot) throw new Error(reviewOf ? 'Independent review pending. No eligible reviewer for ' + reviewOf : 'No ready worker for this selection. Check enabled providers and global models.')
    return { providerId: slot.providerId, tier: slot.tier, mode }
  }

  resolve(provider: string, tier = 'standard') {
    if (!defaults.some(s => s.providerId === provider && s.tier === tier)) throw new Error('Unsupported worker tier')
    const slot = this.data.slots.find(s => s.providerId === provider && s.tier === tier)
    if (!slot || !slot.model) throw new Error('Choose a global model for ' + provider + ' ' + tier + ' in System.')
    validate(slot, this.data.catalog.find(c => c.providerId === provider)!.models)
    const separator = slot.model.indexOf('/')
    const model = provider === 'sub-pi'
      ? { provider: slot.model.slice(0, separator), id: slot.model.slice(separator + 1) }
      : { provider: provider === 'codex-cli' ? 'openai' : provider === 'claude-cli' ? 'anthropic' : 'antigravity', id: slot.model }
    return { model, thinkingLevel: slot.thinkingLevel === 'none' ? undefined : slot.thinkingLevel }
  }
}
