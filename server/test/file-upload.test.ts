import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
