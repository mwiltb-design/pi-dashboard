# Workers reference

Use this page for the Workers screen, delegated CLI tasks, recovery, continuation, and change previews.

## Providers and modes

The Dashboard uses Sub-Pi, Codex, Antigravity and optional Claude CLI workers. A provider must be installed, authenticated, and enabled. Research and Review are read-only policy modes; Implement permits project edits.

Workers inherit the local user's process permissions. The Dashboard scopes the process working directory and prompt to the selected project, and Codex receives its supported workspace sandbox setting. Always review external CLI changes.

Use System → Global worker models to refresh, validate and save one Sub-Pi workhorse and Standard and Advanced slots for each CLI. Use Research, Plan, Implement or Review objectives. Prefer Antigravity for web searches. Omit providerId to apply global preferences. Never pass model names or effort. For Moderate or higher complexity publish a Multistep Board, delegate each step by planId and stepIndex, evaluate results, and amend only unfinished work. Pi verifies ordinary work. Only complex boards require independent cross-family verification. GPT work requires Gemini via Antigravity. Gemini work can be checked by GPT via Pi, Sub-Pi or Codex.

## Queue and supervisor

One lightweight supervisor owns each project data directory through an authenticated local named pipe. One task executes at a time and additional tasks show a queue position. The UI or backend may reconnect without cancelling supervisor-owned work.

The supervisor exits after 15 idle minutes. A later request automatically reconnects or starts it again. If the supervisor stops during a run, the next supervisor checks the recorded PID and creation time, cleans up the owned process tree when it can, and marks the run `interrupted`. It never silently reruns interrupted implementation work. A queued task remains eligible to run after recovery.

Task states are `queued`, `starting`, `running`, `cancelling`, `completed`, `failed`, `cancelled`, `timed-out`, and `interrupted`.

## Limits

- One executing task per project data directory
- 1-30 minute hard Dashboard deadline
- 4-64 KB displayed result cap
- Sub-Pi turn budgets are 15 routine, 30 moderate, 60 complex and 90 escalated. Override from 1 to 90 with bounds.turnLimit on delegation or turnLimit on continuation. After a turn-limit failure inspect partial work before continuing. The next run gets a larger allowance up to 90 unless explicitly overridden.
- Coalesced progress updates and bounded provider output

External CLI activity events are not model-turn limits.

## Continue and saved handoff

Continue creates another run under the same logical task and keeps the original provider, workspace, and permission mode.

- **Codex CLI & Antigravity CLI**: Reuse their recorded thread or conversation ID when native continuation is available (`codex exec resume <thread_id>`, `agy --conversation <conversation_id>`).
- **Other Providers (Sub-PI, Claude CLI)**: Start a new session with a structured saved handoff summarizing prior objectives, findings, and dirty-file diffs.
- **Pi Chat Integration**: The primary Pi assistant can continue tasks programmatically via `dashboard_continue_worker_task` or query task status via `dashboard_get_worker_task`.

Start a new task if the provider, project, or permission mode must change.

## View changes

For Git workspaces, the supervisor captures dirty-file contents before each run and compares them with post-run Git changes. This can distinguish worker edits made after a file was already dirty. Likely secrets, binaries, dependencies, build output, and caches are excluded.

Text diffs are capped at 256 KB per file and 2 MB total. Truncation is labeled. Non-Git workspaces currently show an incomplete-tracking warning and must be inspected directly.

## Storage

Project-specific task records are stored below `~/.pi-dashboard/projects/<project-key>/worker-task-records/`. Worker configuration and global models.json are stored under `~/.pi-dashboard/workers/`. Legacy combined task files remain untouched after migration. Archiving a task does not delete project files or provider session history.
