# Changelog

This file records user-facing Foci Dashboard upgrades. Versions follow [Semantic Versioning](https://semver.org/); the project remains in alpha, so behavior may change between prereleases.

## [Unreleased]

### Added
- **Global worker settings** apply model tiers and provider preferences across projects. Pi favors Antigravity for web searches. Claude CLI remains available as an opt-in provider.
- **Adaptive Sub-Pi budgets** let Pi assign 1–90 turns per run, including continuations. Failed runs now appear on the board with their errors, and successful runs await Pi’s approval.
- **Streaming Audio & Video Player (MP3/MP4)**: Lightweight built-in media viewer for `.mp3`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.flac`, `.mp4`, `.m4v`, `.webm`, and `.mov` using HTTP Range (`206 Partial Content`) streaming and short-lived per-file HMAC tokens for reliable playback on desktop and mobile Safari over Tailscale.
- **VS Code–Style File Tree & Resizable Split Pane**: In-place expandable/collapsible folder tree, draggable vertical splitter with `localStorage` persistence and collapse toggle, 1-line start-truncated breadcrumbs, and locked editor tabs with 2-line path wrapping.
- **File Tree Management & Drag-and-Drop Uploads**: Added **New Folder**, inline **Rename**, **Delete** with confirmation (hover actions + right-click context menu), and drag-and-drop file uploads onto the Files sidebar or directly onto specific folders.
- **Copyable Prompt Cards & Chat Copy Buttons**: Dedicated `✦ Prompt` cards for ```` ```prompt ```` blocks with one-click **Copy Prompt**, per-block copy buttons on all code blocks, and whole-message copy on Pi responses.
- **Built-in Image Viewer**: Rich image viewing with zoom (+ / − / 100% / Fit), copy path, download, and "Send to Chat". Fully supported on mobile devices over Tailscale with fast base64 preview data and authenticated session fallback.
- **Mobile Camera & File Uploader**: Instant camera capture (`📷 Snap photo`) and device file picker (`⇧ Upload files`) in the Files toolbar.
- **Multistep Board** tracks objectives, acceptance criteria, and worker assignments. Complex work requires independent review across model families.
- **Continuous Floating Chat Pipeline**: Draggable floating chat panel added to both the Files and Workers tabs to maintain a continuous, unified conversation with Pi without switching back and forth.
- **960px Workspace Expansion**: Expanded file tree and preview pane to 960px minimum height for larger file lists, code editing, diffing, and Markdown reading.
- **SubPi Session Isolation**: Dedicated worker session recording for SubPi to keep the primary Pi chat session history uncluttered.
- **Tailscale Host Auto-Detection**: Auto-detects local machine tailnet hostname and displays the ready-to-copy `tailscale serve` command.

### Fixed
- **Worker Timeout & Lost Task ID Recovery**: Replaced full-directory task rewrites with O(1) dirty-record persistence, added `GET /internal/workers/tasks/by-submission/:submissionId` lookup with retry recovery, raised extension response cap to 512 KB, surfaced structured `submission_uncertain` / `worker_runtime_timeout` / `caller_cancelled` diagnostics, and fixed false `"cleanup reported an error"` on clean worker runtime timeouts.
- **Manage CLI & Terminal Windows Freeze**: Fixed a Windows ConPTY double-kill crash in `WorkerConsoleSession`, `NativeTerminalSession`, and `ProviderLoginSession` by using idempotent teardown with `taskkill.exe /T /F` on Windows.

## [1.0.0-alpha.4] - 2026-09-19

### Added

- Added a movable chat panel to the Files tab that mirrors and submits to the active main Pi session through the existing shared chat connection.
- Added visible, removable current-file context with workspace-relative path, cursor position, and selected text capped at 12,000 characters.
- Added responsive panel positioning, viewport clamping, Escape-to-minimize, focus restoration, and a reset-position control.

### Changed

- Extracted a reusable chat composer so the main Chat view and compact Files panel share send, stop, connection, and keyboard behavior.
- Preserved panel state across navigation and reset draft-only context when the active chat session changes.

### Fixed

- Fixed the packaged desktop app so its interface and login screen load before authentication while protected API routes remain behind authentication.

## [1.0.0-alpha.3] - 2026-09-17

### Changed

- Completed the first pass of the Foci Dashboard user-facing rebrand:
  - Updated window titles, browser document title, sidebar branding, sign-in eyebrow, and conversation header.
  - Updated remote access description, desktop shortcut metadata, launcher banners, onboarding defaults, `.env.example`, and GPL notice text.
  - Updated user-facing documentation, skills definitions, and worker prompt headers to Foci Dashboard while retaining Pi as the AI persona.
  - Preserved existing data paths (`~/.pi-dashboard`, `~/Pi-Dashboards`, `~/.pi/agent`), `PI_DASHBOARD_*` environment variables, API schemas, and plugin IDs.
- Added reusable Foci logo and favicon assets to replace the temporary Vite favicon and `π` product marks while preserving `π` for Sub-Pi worker/persona badges.

## [1.0.0-alpha.2] - 2026-09-16

### Added

- Added an **Upload files** action beside **New file** in the Files tab.
- Added multi-file uploads to each active workspace's `uploaded/` folder.
- Added collision-safe filenames such as `report (2).pdf` instead of overwriting existing files.
- Added read-only PDF previews in the Files viewer.
- Added upload and PDF validation tests.

### Security and reliability

- Streams uploads with a 25 MiB per-file limit and removes partial temporary files after failures.
- Rejects unsafe paths, Windows reserved names, and sensitive credential filenames.
- Verifies that the upload destination remains inside the active workspace.
- Preserves unsaved editor changes when an upload finishes.

## [1.0.0-alpha.1] - 2026-09-15

### Added

- Initial desktop alpha with Pi chat, project files, sessions, skills, plugins, optional terminal and previewer, remote access, and bounded multi-provider workers.
- Durable worker supervision, serialized task execution, cancellation, recovery, continuation, and bounded change previews.

[Unreleased]: https://github.com/mwiltb-design/pi-dashboard/compare/v1.0.0-alpha.4...HEAD
[1.0.0-alpha.4]: https://github.com/mwiltb-design/pi-dashboard/compare/v1.0.0-alpha.3...v1.0.0-alpha.4
[1.0.0-alpha.3]: https://github.com/mwiltb-design/pi-dashboard/compare/v1.0.0-alpha.2...v1.0.0-alpha.3
[1.0.0-alpha.2]: https://github.com/mwiltb-design/pi-dashboard/compare/1f10fd6...v1.0.0-alpha.2
[1.0.0-alpha.1]: https://github.com/mwiltb-design/pi-dashboard/tree/1f10fd6
