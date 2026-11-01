import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { atomicWriteFile } from './durable-file.js'
import type {
  ModelDescriptor,
  ProviderModelCatalog,
  WorkerProviderId,
  WorkerRoleConfig,
  WorkerRoleId,
  WorkerRosterSnapshot,
} from './worker-roster-types.js'

export const DEFAULT_CATALOG: ProviderModelCatalog[] = [
  {
    providerId: 'antigravity-cli',
    providerName: 'Antigravity CLI (agy)',
    models: [
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', recommended: true, reasoningSupported: true },
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', reasoningSupported: true },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', reasoningSupported: true },
      { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' },
    ],
  },
  {
    providerId: 'codex-cli',
    providerName: 'Codex CLI (codex)',
    models: [
      { id: 'gpt-4o', name: 'GPT-4o (Frontier)', recommended: true },
      { id: 'o3-mini', name: 'o3-mini (High Reasoning)', reasoningSupported: true },
      { id: 'o1', name: 'o1 (Deep Reasoning)', reasoningSupported: true },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini (Fast)' },
      { id: 'o1-mini', name: 'o1-mini' },
    ],
  },
  {
    providerId: 'claude-cli',
    providerName: 'Claude CLI (claude)',
    models: [
      { id: 'claude-3-7-sonnet', name: 'Claude 3.7 Sonnet (Hybrid Reasoning)', recommended: true, reasoningSupported: true },
      { id: 'claude-3-5-sonnet', name: 'Claude 3.5 Sonnet' },
      { id: 'claude-3-5-haiku', name: 'Claude 3.5 Haiku (Speed)' },
      { id: 'claude-3-opus', name: 'Claude 3 Opus' },
    ],
  },
  {
    providerId: 'sub-pi',
    providerName: 'Sub-PI (Native Pi)',
    models: [
      { id: '(inherit)', name: '(Inherit Primary Pi Model)', recommended: true },
      { id: 'openrouter/typesafe/jev-1.13', name: 'Jev 1.13 (TypeSafe Decision Engine)' },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'gpt-4o', name: 'GPT-4o' },
      { id: 'claude-3-7-sonnet', name: 'Claude 3.7 Sonnet' },
    ],
  },
]

export const DEFAULT_ROLES: WorkerRoleConfig[] = [
  {
    roleId: 'planner',
    name: 'Planner',
    icon: '📐',
    description: 'High-level task decomposition, architecture, and dependency mapping.',
    mode: 'review',
    providerId: 'antigravity-cli',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'high',
  },
  {
    roleId: 'coder',
    name: 'Coder',
    icon: '⚡',
    description: 'Implementation, function editing, refactoring, and atomic diffs.',
    mode: 'implement',
    providerId: 'codex-cli',
    model: 'gpt-4o',
    thinkingLevel: 'medium',
  },
  {
    roleId: 'engineer',
    name: 'Engineer',
    icon: '🛠',
    description: 'Test execution, lint validation, build verification, and error remediation.',
    mode: 'implement',
    providerId: 'sub-pi',
    model: '(inherit)',
    thinkingLevel: 'none',
  },
  {
    roleId: 'scout',
    name: 'Scout',
    icon: '🧭',
    description: 'Fast codebase reconnaissance, symbol search, and documentation research.',
    mode: 'research',
    providerId: 'antigravity-cli',
    model: 'gemini-2.5-flash',
    thinkingLevel: 'low',
  },
  {
    roleId: 'reviewer',
    name: 'Reviewer',
    icon: '🔍',
    description: 'Adversarial diff review, bug hunting, and deliverable verification evidence.',
    mode: 'review',
    providerId: 'claude-cli',
    model: 'claude-3-7-sonnet',
    thinkingLevel: 'high',
  },
  {
    roleId: 'scribe',
    name: 'Scribe',
    icon: '📝',
    description: 'Documentation updates, README/MEMORY maintenance, and user summaries.',
    mode: 'implement',
    providerId: 'claude-cli',
    model: 'claude-3-5-haiku',
    thinkingLevel: 'none',
  },
  {
    roleId: 'jev',
    name: 'Jev',
    icon: '🎯',
    description: 'High-speed structured triage and decision engine (Choice, Yes/No Noul, Rubric Scoring) for routing and verification.',
    mode: 'review',
    providerId: 'sub-pi',
    model: 'openrouter/typesafe/jev-1.13',
    thinkingLevel: 'none',
  },
]

export class WorkerRosterService extends EventEmitter {
  private roles: WorkerRoleConfig[] = []
  private catalog: ProviderModelCatalog[] = []
  private lastScannedAt: string = new Date().toISOString()
  private readonly rosterFilePath: string
  private readonly catalogFilePath: string

  constructor(rosterFilePath: string, catalogFilePath: string) {
    super()
    this.rosterFilePath = rosterFilePath
    this.catalogFilePath = catalogFilePath
  }

  async initialize(): Promise<void> {
    await mkdir(dirname(this.rosterFilePath), { recursive: true })
    await mkdir(dirname(this.catalogFilePath), { recursive: true })

    // Load catalog
    if (existsSync(this.catalogFilePath)) {
      try {
        const raw = readFileSync(this.catalogFilePath, 'utf8')
        const parsed = JSON.parse(raw) as { catalog: ProviderModelCatalog[]; lastScannedAt: string }
        if (Array.isArray(parsed.catalog) && parsed.catalog.length > 0) {
          this.catalog = parsed.catalog
          if (parsed.lastScannedAt) this.lastScannedAt = parsed.lastScannedAt
          // Ensure newly added default models appear under each provider
          for (const defaultCat of DEFAULT_CATALOG) {
            const existingCat = this.catalog.find((c) => c.providerId === defaultCat.providerId)
            if (existingCat) {
              for (const defaultModel of defaultCat.models) {
                if (!existingCat.models.some((m) => m.id === defaultModel.id)) {
                  existingCat.models.push(defaultModel)
                }
              }
            } else {
              this.catalog.push(defaultCat)
            }
          }
        } else {
          this.catalog = DEFAULT_CATALOG
        }
      } catch {
        this.catalog = DEFAULT_CATALOG
      }
    } else {
      this.catalog = DEFAULT_CATALOG
      await this.persistCatalog()
    }

    // Load roles
    if (existsSync(this.rosterFilePath)) {
      try {
        const raw = readFileSync(this.rosterFilePath, 'utf8')
        const parsed = JSON.parse(raw) as { roles: WorkerRoleConfig[] }
        if (Array.isArray(parsed.roles) && parsed.roles.length > 0) {
          // Merge with defaults in case new roles were added
          const existingMap = new Map(parsed.roles.map((r) => [r.roleId, r]))
          this.roles = DEFAULT_ROLES.map((def) => existingMap.get(def.roleId) ?? def)
        } else {
          this.roles = DEFAULT_ROLES
        }
      } catch {
        this.roles = DEFAULT_ROLES
      }
    } else {
      this.roles = DEFAULT_ROLES
      await this.persistRoles()
    }
  }

  snapshot(): WorkerRosterSnapshot {
    return {
      roles: this.roles.map((r) => ({ ...r })),
      catalog: this.catalog.map((c) => ({
        ...c,
        models: c.models.map((m) => ({ ...m })),
      })),
      lastScannedAt: this.lastScannedAt,
    }
  }

  async saveRoles(newRoles: WorkerRoleConfig[]): Promise<WorkerRoleConfig[]> {
    if (!Array.isArray(newRoles)) throw new Error('Invalid roles payload')
    this.roles = newRoles.map((r) => ({
      ...r,
      roleId: r.roleId,
      name: r.name || r.roleId,
      icon: r.icon || '🛠',
      description: r.description || '',
      mode: r.mode || 'implement',
      providerId: r.providerId,
      model: r.model || '(inherit)',
      thinkingLevel: r.thinkingLevel || 'none',
    }))
    await this.persistRoles()
    this.emit('changed', this.snapshot())
    return this.roles
  }

  async addCustomModel(providerId: WorkerProviderId, modelId: string, modelName?: string): Promise<ProviderModelCatalog[]> {
    const cleanId = modelId.trim()
    if (!cleanId) throw new Error('Model ID is required')
    const cat = this.catalog.find((c) => c.providerId === providerId)
    if (!cat) throw new Error(`Provider ${providerId} not found`)

    if (!cat.models.some((m) => m.id === cleanId)) {
      cat.models.push({
        id: cleanId,
        name: modelName?.trim() || cleanId,
      })
      await this.persistCatalog()
      this.emit('changed', this.snapshot())
    }
    return this.catalog
  }

  async scanAndUpdateModels(discoveredModels?: Partial<Record<WorkerProviderId, ModelDescriptor[]>>): Promise<WorkerRosterSnapshot> {
    this.lastScannedAt = new Date().toISOString()

    if (discoveredModels) {
      for (const [pId, models] of Object.entries(discoveredModels)) {
        const cat = this.catalog.find((c) => c.providerId === pId)
        if (cat && Array.isArray(models)) {
          for (const newM of models) {
            const existing = cat.models.find((m) => m.id === newM.id)
            if (existing) {
              Object.assign(existing, newM)
            } else {
              cat.models.push(newM)
            }
          }
        }
      }
    }

    await this.persistCatalog()
    this.emit('changed', this.snapshot())
    return this.snapshot()
  }

  getRole(roleId: WorkerRoleId): WorkerRoleConfig | undefined {
    return this.roles.find((r) => r.roleId === roleId)
  }

  getExecutionSettingsForRole(roleOrProvider: string): {
    providerId: WorkerProviderId
    model?: string
    thinkingLevel?: string
    mode: 'research' | 'review' | 'implement'
  } {
    const matchedRole = this.roles.find(
      (r) => r.roleId.toLowerCase() === roleOrProvider.toLowerCase() || r.name.toLowerCase() === roleOrProvider.toLowerCase()
    )

    if (matchedRole) {
      return {
        providerId: matchedRole.providerId,
        model: matchedRole.model === '(inherit)' ? undefined : matchedRole.model,
        thinkingLevel: matchedRole.thinkingLevel === 'none' ? undefined : matchedRole.thinkingLevel,
        mode: matchedRole.mode,
      }
    }

    // Fallback if raw providerId was passed
    const providerIds: WorkerProviderId[] = ['antigravity-cli', 'codex-cli', 'claude-cli', 'sub-pi']
    const isProvider = providerIds.includes(roleOrProvider as WorkerProviderId)
    if (isProvider) {
      return {
        providerId: roleOrProvider as WorkerProviderId,
        mode: 'implement',
      }
    }

    return {
      providerId: 'sub-pi',
      mode: 'implement',
    }
  }

  private async persistRoles(): Promise<void> {
    await atomicWriteFile(this.rosterFilePath, JSON.stringify({ roles: this.roles }, null, 2))
  }

  private async persistCatalog(): Promise<void> {
    await atomicWriteFile(this.catalogFilePath, JSON.stringify({ catalog: this.catalog, lastScannedAt: this.lastScannedAt }, null, 2))
  }
}
