import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SkillService } from '../src/skill-service.js'

test('skill glob exclusions cover hidden directories and respect exact overrides', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'skill filter '))
  const original = process.env
  process.env = { ...original, HOME: home, USERPROFILE: home }
  t.after(async () => {
    process.env = original
    await rm(home, { recursive: true, force: true })
  })
  const agent = join(home, 'agent')
  const skills = new SkillService(home, agent)
  for (const name of ['alpha', 'beta', 'gamma', 'other']) {
    const dir = join(agent, 'skills', '.group', name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Test fixture\n---\nBody')
  }
  const patterns = ['!skills/**/{alpha,beta,gamma}', '+skills/.group/beta',
    '+skills/.group/gamma', '-skills/.group/gamma']
  await writeFile(join(agent, 'settings.json'), JSON.stringify({ skills: patterns }))
  const result = await skills.list()
  assert.deepEqual(result.map(({ name, enabled }) => [name, enabled]), [
    ['alpha', false], ['beta', true], ['gamma', false], ['other', true],
  ])
})
