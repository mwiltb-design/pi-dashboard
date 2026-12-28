import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile, open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileService, FileAccessError } from '../src/file-service.js'

const windows = { skip: process.platform !== 'win32' }
const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const shell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')

async function fixture(t: TestContext, deny: 'WD' | 'X') {
  const root = await mkdtemp(join(tmpdir(), 'foci-ntfs-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const name = "sample Ω & ' [file].txt"
  const path = join(root, name)
  const service = new FileService(root)
  const first = await service.create(name, 'original')
  const ps = (script: string) => execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, encoding: 'utf8', env: { ...process.env, FOCI_FIXTURE: path },
  }).trim()
  assert.equal(ps('[IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:FOCI_FIXTURE)).DriveFormat'), 'NTFS')
  const sid = ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value')
  assert.match(sid, /^S-[0-9-]+$/)
  const dacl = () => ps('[IO.File]::GetAccessControl($env:FOCI_FIXTURE).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)')
  const inherited = dacl()
  // Only this disposable file gets an explicit deny. Never change parent or user ACLs.
  execFileSync(join(system, 'icacls.exe'), [path, '/deny', '*' + sid + ':(' + deny + ')'], { windowsHide: true })
  const original = dacl()
  assert.notEqual(original, inherited)
  return { root, path, name, service, revision: first.file.revision, original, dacl }
}

test('NTFS denies write data even when the directory allows replacement', windows, async (t) => {
  const f = await fixture(t, 'WD')
  await writeFile(join(f.root, 'sibling.txt'), 'writable')
  await assert.rejects(async () => (await open(f.path, 'r+')).close(), (error: NodeJS.ErrnoException) => error.code === 'EPERM' || error.code === 'EACCES')
  await assert.rejects(f.service.save(f.name, 'denied', f.revision),
    (error: unknown) => error instanceof FileAccessError && error.status === 403)
  assert.equal(await readFile(f.path, 'utf8'), 'original')
  assert.equal(f.dacl(), f.original)
  assert.equal((await readdir(f.root)).length, 2)
})

test('NTFS replacement keeps an explicit deny-execute rule across saves', windows, async (t) => {
  const f = await fixture(t, 'X')
  let revision = f.revision
  for (const content of ['saved Ω', 'saved again']) {
    const result = await f.service.save(f.name, content, revision)
    assert.equal(await readFile(f.path, 'utf8'), content)
    assert.equal(f.dacl(), f.original)
    revision = result.file.revision
  }
  assert.deepEqual(await readdir(f.root), [f.name])
})

test('a temporary Windows deny-delete sharing lock clears within the save retry budget', windows, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'foci-share-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('locked.txt', 'original')
  const path = join(root, 'locked.txt')
  const holder = spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$handle = [IO.File]::Open($env:FOCI_FIXTURE, "Open", "Read", "ReadWrite")',
    'try { [Console]::WriteLine("ready"); [Threading.Thread]::Sleep(1350) } finally { $handle.Dispose() }',
  ].join('; ')], { windowsHide: true, env: { ...process.env, FOCI_FIXTURE: path } })
  const ready = once(holder.stdout, 'data')
  const closed = once(holder, 'close')
  const signal = await Promise.race([ready, closed])
  assert.equal(String(signal[0]).trim(), 'ready')
  const result = await service.save('locked.txt', 'updated', first.file.revision)
  assert.equal((await closed)[0], 0)
  assert.equal(result.file.content, 'updated')
  assert.equal(await readFile(path, 'utf8'), 'updated')
  assert.deepEqual(await readdir(root), ['locked.txt'])
})