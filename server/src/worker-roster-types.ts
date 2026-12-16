export type WorkerRoleId = 'planner' | 'coder' | 'engineer' | 'scout' | 'reviewer' | 'scribe'
export type WorkerProviderId = 'antigravity-cli' | 'codex-cli' | 'claude-cli' | 'sub-pi'
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export interface WorkerRoleConfig {
  roleId: WorkerRoleId
  name: string
  icon: string
  description: string
  mode: 'research' | 'review' | 'implement'
  providerId: WorkerProviderId
  tier: 'standard' | 'advanced'
}

export interface ModelDescriptor {
  id: string
  name: string
  recommended?: boolean
  reasoningSupported?: boolean
  efforts?: string[]
}

export interface ProviderModelCatalog {
  providerId: WorkerProviderId
  providerName: string
  models: ModelDescriptor[]
}

export interface WorkerRosterSnapshot {
  slots: WorkerSlot[]
  roles: WorkerRoleConfig[]
  catalog: ProviderModelCatalog[]
  lastScannedAt: string
}

export interface WorkerSlot {
  providerId: WorkerProviderId
  tier: 'standard' | 'advanced'
  model: string
  thinkingLevel: ReasoningEffort
}
