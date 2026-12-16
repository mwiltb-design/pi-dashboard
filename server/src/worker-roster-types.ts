export type WorkerProviderId = 'antigravity-cli' | 'codex-cli' | 'claude-cli' | 'sub-pi'
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export type TaskType = 'research' | 'plan' | 'implement' | 'review'
export type Preference = 'preferred' | 'neutral' | 'reserve'
export type Preferences = Record<WorkerProviderId, Preference>
export type Family = 'GPT' | 'Gemini' | 'Claude'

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
  preferences: Preferences
  enabled?: Record<string, boolean>
  catalog: ProviderModelCatalog[]
  lastScannedAt: string
}

export interface WorkerSlot {
  providerId: WorkerProviderId
  tier: 'standard' | 'advanced'
  model: string
  thinkingLevel: ReasoningEffort
}
