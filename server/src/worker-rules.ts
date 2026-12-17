import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { WorkerBounds, WorkerConfiguration, WorkerRuleFile } from './worker-types.js'

const DEFAULT_BOUNDS: WorkerBounds = {
  turnLimit: 15,
  timeoutMs: 10 * 60_000,
  resultLimitBytes: 12 * 1024,
}

const DEFAULT_CONFIG: WorkerConfiguration = {
  schemaVersion: 1,
  stackPreset: 'developer',
  showRulesEditor: true,
  providersEnabled: {
    'sub-pi': true,
    'antigravity-cli': true,
    'codex-cli': true,
    'claude-cli': false,
  },
  defaultBounds: DEFAULT_BOUNDS,
}

const DEFAULT_ROUTER_MD = `# Global worker routing

System → Global worker models controls all projects. Never specify model IDs or effort.
Pi chooses enabled providers using global preferences. Favor Sub-Pi for routine work and Antigravity for web searches.
Use the Multistep Board for Moderate, Complex and escalated tasks. Only Complex work requires cross-family review.
`

const DEFAULT_ANTIGRAVITY_MD = `# Antigravity CLI Guidelines (Level 2)

You are operating as a dedicated Antigravity worker delegated a focused task by Foci Dashboard.

## Working Principles:
1. **Strict Workspace Confinement**: All created files, edits, and artifact generation MUST occur strictly within the active project workspace root. Do NOT write to ~/.gemini, scratch directories, or temporary paths.
2. **Be Rigorous & Precise**: Analyze the codebase thoroughly before making changes.
3. **Type Safety & Validation**: In \`implement\` mode, ensure TypeScript compiles cleanly (\`npx tsc --noEmit\` or relevant project build command).
4. **Structured Summary**: Conclude your work with a concise breakdown of:
   - Summary of findings or changes made.
   - List of modified/created files inside the project.
   - Any remaining risks, warnings, or next steps.
`

const DEFAULT_CODEX_MD = `# Codex CLI Guidelines (Level 2)

You are operating as a dedicated Codex worker delegated a focused task by Foci Dashboard.

## Working Principles:
1. **Strict Workspace Confinement**: All created files, edits, and tests MUST occur strictly within the active project workspace root. Do NOT write to ~/.codex or external paths.
2. **Idiomatic & Clean Code**: Write concise, modern TypeScript/JavaScript adhering to project conventions.
3. **Minimal Dependencies**: Do not add external npm packages unless strictly requested.
4. **Structured Summary**: Return a concise summary of all changes made, validation steps run, and touched files.
`

const DEFAULT_CLAUDE_MD = `# Claude CLI Guidelines (Level 2)

You are operating as a dedicated Claude worker delegated a focused task by Foci Dashboard.

## Working Principles:
1. **Strict Workspace Confinement**: All created files, edits, documentation, and reviews MUST occur strictly within the active project workspace root. Do NOT write to ~/.claude, temporary paths, or directories outside the workspace.
2. **Clear Explanations & Architecture**: Provide thorough explanations, clean documentation, and well-structured code.
3. **Review & Critique**: In \`review\` mode, highlight actionable suggestions and potential security or performance pitfalls.
4. **Structured Summary**: Summarize your actions, changes, and key takeaways clearly.
`

const DEFAULT_SUB_PI_MD = `# Sub PI Guidelines (Level 2)

You are operating as a focused Sub PI worker executing a delegated task in a separate Pi session.

## Working Principles:
1. **Task Focus**: Stick strictly to the delegated task. Do not wander outside the scope of the prompt.
2. **Keep Result Concise**: Primary Pi will receive your text output to incorporate into the main conversation. Keep your final summary direct and informative.
`

export class WorkerRulesService {
  readonly rootDir: string
  readonly rulesDir: string
  readonly configFile: string
  readonly routerFile: string

  constructor(customRootDir?: string) {
    this.rootDir = customRootDir ? resolve(customRootDir) : resolve(homedir(), '.pi-dashboard/workers')
    this.rulesDir = join(this.rootDir, 'rules')
    this.configFile = join(this.rootDir, 'config.json')
    this.routerFile = join(this.rootDir, 'ROUTING.md')
  }

  async initialize(): Promise<void> {
    try {
      await mkdir(this.rulesDir, { recursive: true })

      // Seed config.json
      try {
        await stat(this.configFile)
      } catch {
        await writeFile(this.configFile, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, 'utf8')
      }

      // Seed ROUTING.md (Level 1)
      try {
        const existing = await readFile(this.routerFile, 'utf8')
        const previous = `# Global worker routing

System → Global worker models controls all projects. Never specify model IDs or effort.
Sub-Pi handles routine implementation and tests. Codex handles review and complex planning.
Use Antigravity for research and broad analysis. Reserve advanced tiers for hard work.
Use the Multistep Board for Moderate, Complex and escalated work. Record criteria and evidence.
`
        if (existing === previous) await writeFile(this.routerFile, DEFAULT_ROUTER_MD, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') await writeFile(this.routerFile, DEFAULT_ROUTER_MD, 'utf8')
      }

      // Seed Level 2 rule files
      const defaultRules: Record<string, string> = {
        'antigravity.md': DEFAULT_ANTIGRAVITY_MD,
        'codex.md': DEFAULT_CODEX_MD,
        'claude.md': DEFAULT_CLAUDE_MD,
        'sub-pi.md': DEFAULT_SUB_PI_MD,
      }

      for (const [filename, content] of Object.entries(defaultRules)) {
        const filePath = join(this.rulesDir, filename)
        try {
          await stat(filePath)
        } catch {
          await writeFile(filePath, content, 'utf8')
        }
      }
    } catch {
      // Non-fatal
    }
  }

  async loadConfig(): Promise<WorkerConfiguration> {
    try {
      const content = await readFile(this.configFile, 'utf8')
      const parsed = JSON.parse(content) as WorkerConfiguration
      if (parsed?.schemaVersion === 1) {
        return {
          schemaVersion: 1,
          stackPreset: parsed.stackPreset ?? DEFAULT_CONFIG.stackPreset,
          enabledFeatures: parsed.enabledFeatures,
          showRulesEditor: parsed.showRulesEditor ?? DEFAULT_CONFIG.showRulesEditor,
          providersEnabled: { ...DEFAULT_CONFIG.providersEnabled, ...(parsed.providersEnabled ?? {}) },
          defaultBounds: { ...DEFAULT_BOUNDS, ...(parsed.defaultBounds ?? {}) },
          ...(parsed.subPi ? { subPi: parsed.subPi } : {}),
        }
      }
    } catch {
      // Fallback
    }
    return { ...DEFAULT_CONFIG }
  }

  async updateConfig(updates: Partial<WorkerConfiguration>): Promise<WorkerConfiguration> {
    const current = await this.loadConfig()
    const merged: WorkerConfiguration = {
      schemaVersion: 1,
      stackPreset: updates.stackPreset ?? current.stackPreset,
      enabledFeatures: updates.enabledFeatures ?? current.enabledFeatures,
      showRulesEditor: updates.showRulesEditor !== undefined ? updates.showRulesEditor : current.showRulesEditor,
      providersEnabled: { ...current.providersEnabled, ...(updates.providersEnabled ?? {}) },
      defaultBounds: { ...current.defaultBounds, ...(updates.defaultBounds ?? {}) },
      ...(updates.subPi ? { subPi: updates.subPi } : current.subPi ? { subPi: current.subPi } : {}),
    }
    await writeFile(this.configFile, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
    return merged
  }

  async listRules(): Promise<WorkerRuleFile[]> {
    const rules: WorkerRuleFile[] = []

    // 1. Level 1 Router
    try {
      const routerStat = await stat(this.routerFile)
      const content = await readFile(this.routerFile, 'utf8')
      rules.push({
        id: 'workers-router',
        title: 'Router & Dispatcher Rules (Level 1)',
        fileName: 'ROUTING.md',
        level: 1,
        content,
        updatedAt: routerStat.mtime.toISOString(),
      })
    } catch {
      rules.push({
        id: 'workers-router',
        title: 'Router & Dispatcher Rules (Level 1)',
        fileName: 'ROUTING.md',
        level: 1,
        content: DEFAULT_ROUTER_MD,
        updatedAt: new Date().toISOString(),
      })
    }

    // 2. Level 2 Worker Rules
    const providerMapping: Record<string, { id: string; title: string; providerId: string }> = {
      'antigravity.md': { id: 'rule-antigravity', title: 'Antigravity CLI Guidelines', providerId: 'antigravity-cli' },
      'codex.md': { id: 'rule-codex', title: 'Codex CLI Guidelines', providerId: 'codex-cli' },
      'claude.md': { id: 'rule-claude', title: 'Claude CLI Guidelines', providerId: 'claude-cli' },
      'sub-pi.md': { id: 'rule-sub-pi', title: 'Sub PI Guidelines', providerId: 'sub-pi' },
    }

    try {
      const files = await readdir(this.rulesDir)
      for (const file of files) {
        if (!file.endsWith('.md')) continue
        const filePath = join(this.rulesDir, file)
        try {
          const fileStat = await stat(filePath)
          const content = await readFile(filePath, 'utf8')
          const meta = providerMapping[file] ?? {
            id: `rule-${file.replace('.md', '')}`,
            title: `${file.replace('.md', '').toUpperCase()} Guidelines`,
            providerId: file.replace('.md', ''),
          }
          rules.push({
            id: meta.id,
            title: meta.title,
            fileName: file,
            level: 2,
            providerId: meta.providerId,
            content,
            updatedAt: fileStat.mtime.toISOString(),
          })
        } catch {}
      }
    } catch {}

    return rules
  }

  async getRule(id: string): Promise<WorkerRuleFile | null> {
    const list = await this.listRules()
    return list.find((candidate) => candidate.id === id || candidate.fileName === id) ?? null
  }

  async saveRule(id: string, content: string): Promise<WorkerRuleFile> {
    let targetPath: string
    let level: 1 | 2 = 2
    let title = ''
    let fileName = ''
    let providerId: string | undefined

    if (id === 'workers-router' || id === 'ROUTING.md') {
      targetPath = this.routerFile
      level = 1
      title = 'Router & Dispatcher Rules (Level 1)'
      fileName = 'ROUTING.md'
    } else {
      const cleanId = id.replace(/^rule-/, '').replace(/\.md$/, '')
      fileName = `${cleanId}.md`
      targetPath = join(this.rulesDir, fileName)
      title = `${cleanId.toUpperCase()} Guidelines`
      providerId = cleanId.endsWith('-cli') ? cleanId : `${cleanId}-cli`
    }

    await writeFile(targetPath, content, 'utf8')
    const updatedStat = await stat(targetPath)

    return {
      id,
      title,
      fileName,
      level,
      ...(providerId ? { providerId } : {}),
      content,
      updatedAt: updatedStat.mtime.toISOString(),
    }
  }

  async getInjectedRulesForWorker(providerId: string): Promise<string> {
    const cleanId = providerId.replace(/-cli$/, '')
    const targetFile = join(this.rulesDir, `${cleanId}.md`)
    try {
      const text = (await readFile(targetFile, 'utf8')).trim()
      return text.startsWith('# Sub PI Guidelines') ? text.replace(/3\. \*\*Using Jev[\s\S]*?(?=\n#|$)/, '').trim() : text
    } catch {
      return ''
    }
  }

  async getRouterRulesForPrimaryPi(): Promise<string> {
    try {
      return (await readFile(this.routerFile, 'utf8')).trim()
    } catch {
      return DEFAULT_ROUTER_MD.trim()
    }
  }
}
