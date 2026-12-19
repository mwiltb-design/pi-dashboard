# Foci Dashboard

**A desktop workspace for Pi and your coding projects.** Chat with Pi, browse and edit project files, review sessions, use skills and plugins, and orchestrate autonomous multi-agent workers with interactive plan management—all from one local app.

Pi Dashboard is now **Foci Dashboard**. Pi remains the assistant inside the app. Foci runs on your computer and works with your existing project folders and Pi setup.

<p align="center">
  <img src="docs/assets/preview.png" alt="Foci Dashboard showing a Pi conversation, project controls, and session details" width="100%">
</p>

[Website](https://focidashboard.dev/) · [Changelog](./CHANGELOG.md) · [Worker guide](./docs/worker-supervisor.md) · [License](./LICENSE)

## What is included

- **Chat, continuous session pipeline & copyable prompts:** streaming Pi conversations, model selection, saved history, branching, and compaction through the active Pi runtime. Includes draggable floating chat panels across Files and Workers tabs, dedicated one-click **Copy Prompt** cards (` ```prompt `), per-block copy buttons, and whole-message copy.
- **VS Code–style Files, editor & 960px workspace:** expandable/collapsible folder tree with a resizable and collapsible split divider, 1-line start-truncated breadcrumbs, locked editor tabs with 2-line path wrapping, inline **New Folder**, **Rename**, and **Delete** (via hover actions and right-click context menu), CodeMirror editor with Git badges and diff view, and dedicated 3-tier Memory Bank controls.
- **Built-in Image, Media (MP3/MP4) & PDF Viewers:**
  - **Image Viewer:** zoom (+ / − / 100% / Fit), copy path, download, and "Send to Chat" with fast base64 preview for mobile over Tailscale.
  - **Streaming Audio & Video Player:** lightweight native playback for `.mp3`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.flac`, `.mp4`, `.m4v`, `.webm`, and `.mov` with HTTP Range (`206 Partial Content`) seeking and short-lived per-file signed tokens for desktop and mobile Safari over Tailscale.
  - **Inline PDF Previewer:** read-only embedded PDF viewer integrated directly in the workspace pane.
- **Drag-and-Drop & Mobile Camera File Uploader:** drag and drop files directly onto the Files sidebar or onto any specific folder, or use instant camera capture (`📷 Snap photo`) and file picker (`⇧ Upload files`) into collision-safe storage.
- **Multistep Board** shows each objective, its assigned worker, progress, and Pi’s verification notes.
- **Terminal:** optional local pseudo-terminal powered by `node-pty`.
- **App Previewer:** responsive previews for workspace HTML files and local development servers.
- **Skills and plugins:** bundled skills plus reviewed local plugin tools and UI.
- **Private remote access:** optional Tailscale Serve configuration with auto-detected tailnet hostname and Dashboard session authentication.

## Background workers & Plan Management

The Workers screen provides structured, autonomous multi-step plan execution and bounded task delegation to:

- Sub-PI (with isolated session storage dedicated to the Workers tab)
- Google Antigravity CLI (`agy`)
- OpenAI Codex CLI (`codex`)
- Anthropic Claude CLI (`claude`, optional and disabled by default)

### Key Worker & Plan Capabilities:
- **Multistep Board** tracks Moderate, Complex, and escalated work. Pi verifies results and requires an independent review from a different model family for Complex work.
- **Task Prompt Inspection:** Click into any planned task to inspect the exact prompt planned for the model prior to execution, or review completed output.
- **Global worker models** let you set provider preferences and model tiers once in **System → Global worker models**. Pi chooses an available worker for each task. You can override the provider and tier on pending steps.
- **Adaptive Sub-Pi budgets** start at 15 turns for routine work, 30 for Moderate, 60 for Complex, and 90 for escalated tasks. Pi can adjust the limit on each run. [Worker setup and routing](./docs/global-workers.md) explains the defaults.
- **Isolated Worker Sessions:** SubPi sessions are stored exclusively in worker sessions, keeping your primary Pi chat history uncluttered.
- **Durable Supervisor & Resilient Recovery:** One lightweight supervisor owns each project data directory. It uses O(1) dirty-record persistence, deduplicates submissions by `submissionId`, recovers task IDs safely if a request times out, distinguishes request timeouts from genuine worker runtime limits, and accurately reports cleanup outcomes.
- **Floating Chat Integration:** Talk with Pi directly from the Workers screen to discuss plan steps, request adjustments, or review outputs without leaving the board.

See [Worker supervisor operations](./docs/worker-supervisor.md) for storage, recovery, continuation, change-tracking limits, and troubleshooting.

## Install or run on Windows

The latest prerelease is **1.0.0-alpha.4**. Download the Windows installer from the [GitHub release page](https://github.com/mwiltb-design/pi-dashboard/releases), or build it from source using the steps below:

1. Install [Node.js 20 or newer](https://nodejs.org/) and [Git](https://git-scm.com/).
2. In PowerShell, run:

   ```powershell
   git clone https://github.com/mwiltb-design/pi-dashboard.git
   cd pi-dashboard
   npm install
   npm run dist:windows
   ```

3. When the build finishes, run `dist\Foci-Dashboard-Setup-<version>.exe`.

If you build without a signing certificate, Windows may show a SmartScreen warning. Only run an installer you built yourself or obtained from a trusted project release.

To run from a source checkout instead of installing, use `.\scripts\dev.ps1`. For macOS or Linux development, use `./scripts/dev.sh`; building the Windows installer is Windows-only.

## Upgrades and version history

The current version is **1.0.0-alpha.4**. Recent upgrades:

| Version | Upgrade |
| --- | --- |
| `1.0.0-alpha.4` (Latest) | VS Code–style expandable file tree with resizable/collapsible split pane, New Folder/Rename/Delete actions, and drag-and-drop uploads; lightweight streaming MP3/MP4 media viewer (desktop & mobile Tailscale); copyable `✦ Prompt` cards and code copy buttons in chat; Interactive Plan Graph with prompt inspector and dynamic CLI/model picker; built-in Image Viewer and mobile camera uploader; expanded 960px workspace; floating chat pipeline across Files and Workers; SubPi session isolation; O(1) worker persistence with `submissionId` timeout recovery; Windows ConPTY Manage CLI crash fix. |
| `1.0.0-alpha.3` | First-pass Foci Dashboard rebrand with updated UI branding, docs, launcher copy, and Foci logo/favicon assets. |
| `1.0.0-alpha.2` | Files-tab uploads, collision-safe `uploaded/` storage, and inline PDF viewing. |
| `1.0.0-alpha.1` | Initial desktop alpha and durable multi-provider worker supervision. |

Foci is prerelease software, so setup and features may change. Version 1.0.0-alpha.4 was tested on Windows for installation and launch, existing projects and sessions, Pi chat, worker tasks, switching models/providers, and close/reopen persistence. The detailed history is maintained in [`CHANGELOG.md`](./CHANGELOG.md). For each tested upgrade:

1. Add its user-facing changes under **Unreleased** in the changelog.
2. Assign the next semantic prerelease version and update package versions.
3. Run the production build and server tests.
4. Commit the upgrade, create a matching `v<version>` Git tag, and push the commit and tag together.

## Development checks

Requirements: Node.js 20 or newer. Optional worker-provider CLIs must be installed and authenticated separately.

```powershell
npm install
npm --prefix server test
npm run build
```

Build the Windows installer with `npm run dist:windows`.

## Repository map

```text
pi-dashboard/
|-- electron/       Electron shell and local service launcher
|-- server/         Backend API, Pi RPC bridge, worker supervisor, and bundled docs
|-- ui/             React and Vite interface
|-- packages/       Shared plugin SDK
|-- plugins/        Bundled plugins
|-- docs/           Repository operations and architecture guides
`-- scripts/        Launch and configuration scripts
```

## Local state

- `%USERPROFILE%\.pi-dashboard\` (Windows) or `~/.pi-dashboard/` (macOS/Linux): Dashboard preferences, plugins, and worker task history
- `%USERPROFILE%\.pi\agent\` (Windows) or `~/.pi/agent/` (macOS/Linux): Pi configuration and credentials
- Your selected project folders: existing project files stay where they are; installing Foci does not move them
- Provider-specific user directories: authentication and native CLI session history managed by each provider CLI

Back up important project files and settings before testing prerelease software. Archiving a Dashboard task does not delete project files or provider session history.

## License

Foci Dashboard is licensed under the [GNU General Public License v3.0](./LICENSE).
