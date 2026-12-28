const assert = require('node:assert/strict')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const config = require('./desktop-config.cjs')
const root = join(__dirname, '..')
const desktop = require('../electron/package.json')
const targets = new Set(config.extraResources.map(resource => resource.to))
assert.equal(config.electronVersion, desktop.devDependencies.electron)
assert.equal(config.electronVersion, desktop.build.electronVersion)
for (const lock of [require('../package-lock.json'), require('../electron/package-lock.json')]) {
  assert.equal(lock.packages['node_modules/electron'].version, config.electronVersion)
  assert.equal(lock.packages['node_modules/electron-builder'].version, require('electron-builder/package.json').version)
}
for (const { from } of config.extraResources) {
  assert.ok(existsSync(join(root, from)), 'Missing build input: ' + from)
}
for (const name of ['@earendil-works/pi-coding-agent', '@earendil-works/pi-mcp', 'typebox',
  'openai', '@google/genai', '@homebridge/node-pty-prebuilt-multiarch', 'ws']) {
  assert.ok(targets.has('node_modules/' + name), 'Missing bundled dependency: ' + name)
}
for (const dev of ['electron', 'electron-builder', 'vite', 'typescript']) {
  assert.ok(!targets.has('node_modules/' + dev), 'Unexpected development dependency: ' + dev)
}
for (const file of ['server/dist/index.js', 'server/dist/worker-supervisor-process.js',
  'ui/dist/index.html', 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js']) {
  assert.ok(existsSync(join(root, file)), 'Missing build artifact: ' + file)
}
console.log('Checked ' + targets.size + ' resource destinations and both desktop locks')
