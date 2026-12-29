# Windows desktop regression checks

Use a clean worktree and disposable profile. Keep production accounts, tokens and project data out of fixtures. Record the commit, architecture, Windows build, Node, npm and Electron versions with the results.

## Source checks

1. Run `npm.cmd ci --ignore-scripts --engine-strict` in a **fresh** checkout. Check `npm.cmd ls --all`, `npm.cmd audit signatures`, `npm.cmd audit` and `npm.cmd audit --omit=dev`. Audit the standalone Electron lock separately from the electron directory with `npm.cmd audit --workspaces=false --ignore-scripts`.
2. Set HOME, USERPROFILE, APPDATA, LOCALAPPDATA, TMP, TEMP and PI_CODING_AGENT_DIR to a fresh fixture directory in the test process. Remove provider credentials from its environment. Run `node --import tsx --test test/*.test.ts` from server. Record failures on the first attempt and on retries. Run worker-supervisor.test.ts separately several times for concurrent startup and reconnection.
3. From the repository root, run `node node_modules/typescript/bin/tsc -p server --noEmit`, `npm.cmd run build` and `npm.cmd run test:resources`. The last check validates packaging inputs, not installed files. Review generated changes before committing.
4. Review native and download steps independently. Electron may download a runtime on first use. Validate the version and archive checksum. Confirm the Windows x64 terminal prebuild loads in Electron before packaging. Do not enable installation hooks globally.

## Packaged acceptance

Build with `npm.cmd run dist:windows -- --publish never` on an isolated Windows builder. Keep Git and Windows system utilities available, remove external Node and Pi from the test PATH, and run the packaged executable from a temporary working directory. Pass a unique Chromium user-data directory. Use Playwright's Electron driver with Chromium sandboxing enabled and a fresh project containing spaces and Unicode.

- Confirm a packaged main window, sandboxing, context isolation and disabled renderer Node integration. Check onboarding, login rejection and session invalidation. Reject unexpected hosts, origins and unauthorized WebSocket upgrades.
- Create a project, switch to it and back, save a Unicode file, check its Git diff and reject stale saves. Confirm settings, project content and history after restart.
- Verify bundled Pi starts with the dashboard extensions, then test model discovery, RPC, cancellation, worker recovery and independent review using mocks. Run live subscription tests separately with explicit authorization.
- Exercise terminal input, output, resize and shutdown. Check preview discovery, rendering, plugin permissions and MCP tools independently.
- Check local-only defaults first. Test HTTPS remote access only through a specifically authorized Tailscale Serve configuration. Configure the exact tailnet hostname. A proxy simulation does not verify a live tailnet. Keep development servers private.
- In a disposable Windows VM, test clean installation, restart, upgrade from a previous build with seeded projects and settings, and uninstallation. Verify the uninstall policy against a known inventory. Do not test upgrades on the only copy of a profile.

## Compatibility and rollback

Use a local JavaScript entry point or executable for custom Pi runtimes on Windows. For a Windows npm installation, selecting pi.cmd resolves the adjacent node_modules/@earendil-works/pi-coding-agent/dist/cli.js entry. Foci never runs the batch file. Other batch wrappers remain unsupported. Use a loopback HOST and configure remote authentication explicitly. Dashboard links opened externally must use HTTPS. For a custom local frontend port set PI_DASHBOARD_ALLOWED_ORIGINS to the exact origin. Vite development host allowlists use DASHBOARD_ALLOWED_HOSTS.

Before testing an upgrade, preserve an access-controlled backup of the profile. Startup migrates legacy dashboard passwords to salted verifiers. Older builds cannot read this representation. Before rollback, disable any persistent Tailscale Serve mapping for the dashboard and verify the mapping is gone. An older build may ignore migrated authentication settings. Keep remote access off during rollback and restore the matching profile backup before running the older version. An unreadable credential file stops startup so authentication cannot silently disappear.

## Windows editor permissions and repeated saves

Run `node --import tsx --test test/windows-file-access.test.ts test/file-upload.test.ts` from server with TEMP and TMP on a disposable NTFS volume. The Windows cases use icacls to deny write data or execution on newly created files only. They also hold a temporary sharing lock that prevents replacement. Do not use a real project for these checks.

Windows editor saves require a write-capable open of the original file. A fixed, non-interactive Windows PowerShell command copies and verifies discretionary access rules on the empty replacement before content is written. The file paths are passed through the environment. If that check fails, the original must remain unchanged. This adds a process launch per save. Test on the intended Windows policy configuration without relaxing execution restrictions. The DACL comparison does not verify ownership or auditing rules.

After packaging finishes, use three fresh profiles. In each, create ten small Unicode text fixtures, perform five save cycles per file through the packaged editor API and compare the returned revision and content with an independent read after each save. Confirm restart and record first-attempt failures and latency. For a separate ACL check, expect HTTP 403 and unchanged bytes on write denial, and HTTP 200 with updated bytes on an otherwise writable file with an explicit deny-execute rule. Compare the original and final DACL in both cases.

## Editing while a save is pending

In a disposable project, open a text file containing "one". Append " two" and click Save. Before the PUT response arrives, append " three". For a deterministic browser test, hold the PUT response after the server has written the file and release it after typing. Confirm that the file on disk contains "one two", the editor still contains "one two three", and Save remains enabled. Save again and verify "one two three" on disk.
