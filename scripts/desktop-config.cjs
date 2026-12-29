// Derive the external server runtime from npm's installed production graph.
// Keep nested packages in their original resolution locations, outside app.asar.
const { execFileSync } = require('node:child_process')
const { relative, resolve, sep } = require('node:path')
const config = require('../electron-builder.json')
const lock = require('../package-lock.json')
const root = resolve(__dirname, '..')
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run the desktop build through npm run dist:windows')

const paths = execFileSync(process.execPath, [
  npm, 'ls', '--workspace=server', '--omit=dev', '--all', '--parseable', '--ignore-scripts',
], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/)

const runtime = []
for (const path of paths) {
  const from = relative(root, path).split(sep).join('/')
  if (!from || lock.packages[from]?.link) continue
  const entry = lock.packages[from]
  if (!entry || entry.dev || !/^(server\/)?node_modules\//.test(from)) {
    throw new Error('Unexpected server package location: ' + from)
  }
  runtime.push({ from, to: from, filter: ['**/*', '!node_modules/**/*'] })
}
module.exports = { ...config, extraResources: [...config.extraResources, ...runtime] }
