import assert from 'node:assert/strict'
import fs, { mkdtemp, readFile, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { FileAccessError, FileService } from '../src/file-service.js'

test('uploads files into uploaded and numbers duplicate names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-upload-'))
  try {
    const service = new FileService(root)
    const first = await service.upload('report.txt', Readable.from(['first']))
    const second = await service.upload('report.txt', Readable.from(['second']))
    assert.equal(first.path, 'uploaded/report.txt')
    assert.equal(second.path, 'uploaded/report (2).txt')
    assert.equal(await readFile(join(root, first.path), 'utf8'), 'first')
    assert.equal(await readFile(join(root, second.path), 'utf8'), 'second')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('rejects unsafe upload names and empty files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-upload-'))
  try {
    const service = new FileService(root)
    await assert.rejects(service.upload('../outside.txt', Readable.from(['no'])), FileAccessError)
    await assert.rejects(service.upload('.env', Readable.from(['secret'])), /Sensitive/)
    await assert.rejects(service.upload('empty.txt', Readable.from([])), /Empty/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('returns validated PDFs for inline viewing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-upload-'))
  try {
    const service = new FileService(root)
    const body = Buffer.from('%PDF-1.7\nexample\n%%EOF')
    const uploaded = await service.upload('sample.pdf', Readable.from([body]))
    assert.deepEqual(await service.pdf(uploaded.path), body)
    const text = await service.upload('fake.pdf', Readable.from(['not a pdf']))
    await assert.rejects(service.pdf(text.path), /not a valid PDF/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('creates folders, uploads to target folder, renames, and deletes safely', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-file-ops-'))
  try {
    const service = new FileService(root)
    const dir = await service.createDirectory('notes')
    assert.equal(dir.path, 'notes')
    await assert.rejects(service.createDirectory('notes'), /already exists/)

    const uploaded = await service.upload('plan.md', Readable.from(['hello']), 'notes')
    assert.equal(uploaded.path, 'notes/plan.md')
    assert.equal(await readFile(join(root, 'notes/plan.md'), 'utf8'), 'hello')

    const renamedFile = await service.renamePath('notes/plan.md', 'notes/roadmap.md')
    assert.equal(renamedFile.to, 'notes/roadmap.md')
    assert.equal(await readFile(join(root, 'notes/roadmap.md'), 'utf8'), 'hello')

    const renamedDir = await service.renamePath('notes', 'docs')
    assert.equal(renamedDir.to, 'docs')
    assert.equal(await readFile(join(root, 'docs/roadmap.md'), 'utf8'), 'hello')

    await assert.rejects(service.deletePath(''), /Cannot delete the workspace root/)
    await service.deletePath('docs/roadmap.md')
    await service.deletePath('docs')
    const rootList = await service.list('')
    assert.equal(rootList.length, 0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('validates mp3 and mp4 media metadata and rejects unsupported formats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-media-meta-'))
  try {
    const service = new FileService(root)
    const mp3 = await service.upload('clip.mp3', Readable.from([Buffer.from('ID3mockaudio')]))
    const mp4 = await service.upload('demo.mp4', Readable.from([Buffer.from('0000ftypmp42')]))
    const txt = await service.upload('readme.txt', Readable.from(['hello']))

    const audioMeta = await service.mediaMeta(mp3.path)
    assert.equal(audioMeta.mimeType, 'audio/mpeg')
    assert.equal(audioMeta.size, 12)

    const videoMeta = await service.mediaMeta(mp4.path)
    assert.equal(videoMeta.mimeType, 'video/mp4')
    assert.equal(videoMeta.size, 12)

    await assert.rejects(service.mediaMeta(txt.path), /Unsupported media format/)
    await assert.rejects(service.mediaMeta('../outside.mp4'), FileAccessError)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('repeated workspace saves preserve Unicode and reject stale editor revisions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-save-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const name = 'test Ω.txt'
  const first = await service.create(name, 'initial')
  let revision = first.file.revision
  for (let i = 1; i <= 10; i++) {
    const result = await service.save(name, 'Ω ' + i, revision)
    revision = result.file.revision
  }
  await assert.rejects(service.save(name, 'stale', first.file.revision),
    (error: unknown) => error instanceof FileAccessError && error.status === 409)
  assert.equal(await readFile(join(root, name), 'utf8'), 'Ω 10')
})

test('save retries locked reads and checks for external edits after a locked rename', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-lock-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const name = 'locked.txt'
  const first = await service.create(name, 'original')
  const originalRead = fs.readFile
  const originalRename = fs.rename
  let reads = 0
  let renames = 0
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof originalRead>) => {
    if (++reads <= 2) throw Object.assign(new Error('locked'), { code: reads === 1 ? 'EBUSY' : 'EACCES' })
    return originalRead(...args)
  })
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof originalRename>) => {
    if (++renames === 1) {
      await fs.writeFile(join(root, name), 'external')
      throw Object.assign(new Error('locked'), { code: 'EPERM' })
    }
    return originalRename(...args)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(service.save(name, 'mine', first.file.revision),
      (error: unknown) => error instanceof FileAccessError && error.status === 409)
    assert.equal(renames, 1)
    assert.equal(await readFile(join(root, name), 'utf8'), 'external')
    assert.deepEqual(await fs.readdir(root), [name])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('simultaneous editor saves with one revision have exactly one winner', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-race-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('race.txt', 'original')
  const values = ['one', 'two']
  const results = await Promise.allSettled(values.map(value => service.save('race.txt', value, first.file.revision)))
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.ok(winner >= 0)
  const conflict = results[1 - winner]
  assert.ok(conflict.status === 'rejected' && conflict.reason instanceof FileAccessError && conflict.reason.status === 409)
  assert.equal(await readFile(join(root, 'race.txt'), 'utf8'), values[winner])
})

test('read-only saves leave the source intact without temporary files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-readonly-'))
  const file = join(root, 'read-only.txt')
  t.after(async () => {
    await fs.chmod(file, 0o600)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const service = new FileService(root)
  const first = await service.create('read-only.txt', 'original')
  await fs.chmod(file, 0o400)
  await assert.rejects(service.save('read-only.txt', 'new', first.file.revision), /read-only/)
  assert.deepEqual(await fs.readdir(root), ['read-only.txt'])
  assert.equal(await readFile(file, 'utf8'), 'original')
})

test('temporary chmod locks recover and persistent permission denial preserves the file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-access-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('edit.txt', 'original')
  const chmod = fs.chmod
  let attempts = 0
  t.mock.method(fs, 'chmod', async (...args: Parameters<typeof chmod>) => {
    if (++attempts === 1) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    return chmod(...args)
  })
  syncBuiltinESMExports()
  try {
    const result = await service.save('edit.txt', 'saved', first.file.revision)
    assert.equal(attempts, 2)
    t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
    syncBuiltinESMExports()
    await assert.rejects(service.save('edit.txt', 'denied', result.file.revision),
      (error: unknown) => error instanceof FileAccessError && error.status === 403)
    assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'saved')
    assert.deepEqual(await fs.readdir(root), ['edit.txt'])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('a save returns its own revision even if another writer replaces the contents immediately', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-preview-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('edit.txt', 'original')
  const rename = fs.rename
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof rename>) => {
    await rename(...args)
    await fs.writeFile(join(root, 'edit.txt'), 'external')
  })
  syncBuiltinESMExports()
  try {
    const result = await service.save('edit.txt', 'committed', first.file.revision)
    assert.equal(result.file.content, 'committed')
    await assert.rejects(service.save('edit.txt', 'late', result.file.revision),
      (error: unknown) => error instanceof FileAccessError && error.status === 409)
    assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'external')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('save returns the committed revision with exactly one rename and no preview reads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-committed-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('edit.txt', 'original')
  const rename = t.mock.method(fs, 'rename')
  const preview = t.mock.method(service, 'preview', async () => {
    throw Object.assign(new Error('locked'), { code: 'EBUSY' })
  })
  syncBuiltinESMExports()
  try {
    const result = await service.save('edit.txt', 'committed Ω', first.file.revision)
    assert.equal(rename.mock.callCount(), 1)
    assert.equal(preview.mock.callCount(), 0)
    preview.mock.restore()
    assert.deepEqual(result.file, await service.preview('edit.txt'))
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('persistent rename locks preserve the original and remove temporary files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-locked-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('edit.txt', 'original')
  for (const code of ['EPERM', 'EBUSY']) {
    t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error('locked'), { code }) })
    syncBuiltinESMExports()
    try {
      const status = code === 'EPERM' && process.platform !== 'win32' ? 403 : 423
      await assert.rejects(service.save('edit.txt', 'new', first.file.revision),
        (error: unknown) => error instanceof FileAccessError && error.status === status)
      assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'original')
      assert.deepEqual(await fs.readdir(root), ['edit.txt'])
    } finally {
      t.mock.restoreAll()
      syncBuiltinESMExports()
    }
  }
})

test('denied write access prevents replacement even in a writable directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'save-denied-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const service = new FileService(root)
  const first = await service.create('edit.txt', 'original')
  const open = fs.open
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    if (args[1] === 'r+') throw Object.assign(new Error('denied'), { code: 'EACCES' })
    return open(...args)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(service.save('edit.txt', 'new', first.file.revision),
      (error: unknown) => error instanceof FileAccessError && error.status === 403)
    assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'original')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})
