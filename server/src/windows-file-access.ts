import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

// Node's rename installs the temporary file's DACL. Copy and verify the
// original DACL while the replacement is still empty. Paths are data only.
const copyAccess = `
$ErrorActionPreference = 'Stop'
$section = [Security.AccessControl.AccessControlSections]::Access
$source = [IO.File]::GetAccessControl($env:FOCI_SOURCE, $section)
$target = [IO.File]::GetAccessControl($env:FOCI_TEMP, $section)
$expected = $source.GetSecurityDescriptorSddlForm($section)
if ($target.GetSecurityDescriptorSddlForm($section) -ne $expected) {
  $target.SetSecurityDescriptorBinaryForm($source.GetSecurityDescriptorBinaryForm(), $section)
  [IO.File]::SetAccessControl($env:FOCI_TEMP, $target)
  $actual = [IO.File]::GetAccessControl($env:FOCI_TEMP, $section)
  if ($actual.GetSecurityDescriptorSddlForm($section) -ne $expected) { exit 1 }
}
`

export async function preserveWindowsAccess(source: string, temporary: string): Promise<void> {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const shell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  await run(shell, ['-NoProfile', '-NonInteractive', '-Command', copyAccess], {
    windowsHide: true, timeout: 10000, cwd: root,
    env: { SystemRoot: root, windir: root, FOCI_SOURCE: source, FOCI_TEMP: temporary },
  })
}
