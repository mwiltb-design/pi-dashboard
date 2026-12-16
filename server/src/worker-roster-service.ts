import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from './durable-file.js'
import type { WorkerRoleConfig, WorkerSlot, WorkerRosterSnapshot, ModelDescriptor } from './worker-roster-types.js'

const roles: WorkerRoleConfig[] = [
  { roleId: 'coder', name: 'Coder', icon: '⚡', description: 'Implementation', mode: 'implement', providerId: 'sub-pi', tier: 'standard' },
  { roleId: 'engineer', name: 'Engineer', icon: '🛠', description: 'Tests and fixes', mode: 'implement', providerId: 'sub-pi', tier: 'standard' },
  { roleId: 'scribe', name: 'Scribe', icon: '📝', description: 'Documentation', mode: 'implement', providerId: 'sub-pi', tier: 'standard' },
  { roleId: 'scout', name: 'Scout', icon: '🧭', description: 'Research', mode: 'research', providerId: 'antigravity-cli', tier: 'standard' },
  { roleId: 'planner', name: 'Planner', icon: '📐', description: 'Complex planning', mode: 'research', providerId: 'codex-cli', tier: 'advanced' },
  { roleId: 'reviewer', name: 'Reviewer', icon: '🔍', description: 'Independent review', mode: 'review', providerId: 'codex-cli', tier: 'standard' },
]
const providers = [
  ['sub-pi', 'Sub-Pi'], ['codex-cli', 'Codex'], ['antigravity-cli', 'Antigravity'],
] as const
const defaults: WorkerSlot[] = providers.flatMap(([providerId]) => {
  const standard: WorkerSlot = { providerId, tier: 'standard', model: '', thinkingLevel: 'medium' }
  return providerId === 'sub-pi' ? [standard] : [standard, { ...standard, tier: 'advanced', thinkingLevel: 'high' }]
})

export function route(roleId = 'coder', provider?: string, tier?: string) {
  const role = roles.find(r => r.roleId === roleId)
  if (!role) throw new Error('Unknown worker role: ' + roleId)
  const slot = defaults.find(s => s.providerId === (provider || role.providerId) && s.tier === (tier || role.tier))
  if (!slot) throw new Error('Unsupported worker provider or tier. Sub-Pi has only the standard workhorse.')
  return { roleId: role.roleId, providerId: slot.providerId, tier: slot.tier, mode: role.mode }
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
    roles, slots: defaults, lastScannedAt: '',
    catalog: providers.map(([providerId, providerName]) => ({ providerId, providerName, models: [] })),
  }
  private path: string
  constructor(root: string) {
    super()
    this.path = join(root, 'models.json')
  }
  async initialize() {
    try {
      const saved = JSON.parse(await readFile(this.path, 'utf8'))
      this.data = { ...saved, roles }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  snapshot() { return structuredClone(this.data) }
  private async commit(next: WorkerRosterSnapshot) {
    const { roles: _, ...settings } = next
    await atomicWriteFile(this.path, JSON.stringify(settings, null, 2))
    this.data = next
    this.emit('changed', this.snapshot())
  }
  async scanAndUpdateModels(found: Partial<Record<string, ModelDescriptor[]>>) {
    const catalog = this.data.catalog.map(c => ({ ...c, models: found[c.providerId] ?? [] }))
    await this.commit({ ...this.data, catalog, lastScannedAt: new Date().toISOString() })
    return this.snapshot()
  }
  async saveSlots(input: WorkerSlot[]) {
    if (!Array.isArray(input) || input.length !== defaults.length) throw new Error('Expected five global model slots')
    const slots = defaults.map(base => {
      const s = input.find(i => i.providerId === base.providerId && i.tier === base.tier)
      if (!s || typeof s.model !== 'string') throw new Error('Missing global worker slot')
      if (!s.model) return base
      validate(s, this.data.catalog.find(c => c.providerId === s.providerId)!.models)
      return { ...base, model: s.model, thinkingLevel: s.thinkingLevel }
    })
    await this.commit({ ...this.data, slots })
  }
  resolve(provider: string, tier = 'standard') {
    route('coder', provider, tier)
    const slot = this.data.slots.find(s => s.providerId === provider && s.tier === tier)
    if (!slot || !slot.model) throw new Error('Choose a global model for ' + provider + ' ' + tier + ' in System.')
    validate(slot, this.data.catalog.find(c => c.providerId === provider)!.models)
    const separator = slot.model.indexOf('/')
    const model = provider === 'sub-pi'
      ? { provider: slot.model.slice(0, separator), id: slot.model.slice(separator + 1) }
      : { provider: provider === 'codex-cli' ? 'openai' : 'antigravity', id: slot.model }
    return { model, thinkingLevel: slot.thinkingLevel === 'none' ? undefined : slot.thinkingLevel }
  }
}
