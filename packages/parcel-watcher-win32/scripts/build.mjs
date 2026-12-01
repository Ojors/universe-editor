import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'

const root = join(import.meta.dirname, '..')
const version = '2.6.0'
const require = createRequire(import.meta.url)
const buildRoot = join(root, 'build')
const output = join(buildRoot, 'Release', 'watcher.node')
const stamp = join(dirname(output), 'watcher.build.json')
const patch = join(root, 'patches', `watcher-${version}.patch`)
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

function fingerprint(upstream, nodeGyp, addonApi) {
  const hash = createHash('sha256')
  for (const file of [import.meta.filename, patch, join(upstream, 'binding.gyp')]) {
    hash.update(readFileSync(file))
  }
  const sourceRoot = join(upstream, 'src')
  for (const name of readdirSync(sourceRoot, { recursive: true }).sort()) {
    if (!/\.(cc|hh|h)$/.test(name)) continue
    hash.update(name).update(readFileSync(join(sourceRoot, name)))
  }
  hash.update(readFileSync(nodeGyp)).update(readFileSync(addonApi))
  hash.update(JSON.stringify([process.platform, process.arch, process.versions.node]))
  return hash.digest('hex')
}

function run(file, args, cwd) {
  const result = spawnSync(file, args, { cwd, stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`${file} failed: ${result.error?.message ?? result.status ?? result.signal}`)
  }
}

function build() {
  const manifest = require.resolve('@parcel/watcher/package.json')
  if (JSON.parse(readFileSync(manifest, 'utf8')).version !== version) {
    throw new Error(`Windows 补丁要求 @parcel/watcher@${version}；升级时请先复核上游修复`)
  }
  const upstream = dirname(manifest)
  const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js')
  const addonApi = require.resolve('node-addon-api/package.json')
  const inputSha256 = fingerprint(upstream, nodeGyp, addonApi)
  try {
    const previous = JSON.parse(readFileSync(stamp, 'utf8'))
    if (
      previous.version === version &&
      previous.inputSha256 === inputSha256 &&
      previous.binarySha256 === sha256(output) &&
      sha256(join(dirname(output), 'LICENSE')) === sha256(join(upstream, 'LICENSE'))
    )
      return
  } catch {
    // A missing or incomplete build is rebuilt below.
  }

  mkdirSync(buildRoot, { recursive: true })
  const source = mkdtempSync(join(buildRoot, 'src-'))
  try {
    cpSync(join(upstream, 'src'), join(source, 'src'), { recursive: true })
    for (const name of ['binding.gyp', 'package.json', 'LICENSE']) {
      cpSync(join(upstream, name), join(source, name))
    }
    const repoRoot = join(root, '../..')
    const destination = relative(repoRoot, source).replaceAll('\\', '/')
    run('git', ['apply', `--directory=${destination}`, patch], repoRoot)
    run(process.execPath, [nodeGyp, 'rebuild', '--release', '--arch=x64'], source)
    const built = join(source, 'build', 'Release', 'watcher.node')
    // Test the binding in another process so Windows does not lock the file being staged.
    run(
      process.execPath,
      [
        '-e',
        'const binding = require(process.argv[1]); if (binding.universeWindowsWatcher !== 1) process.exitCode = 1',
        built,
      ],
      source,
    )
    mkdirSync(dirname(output), { recursive: true })
    cpSync(built, output)
    cpSync(join(source, 'LICENSE'), join(dirname(output), 'LICENSE'))
    writeFileSync(
      stamp,
      JSON.stringify({ version, inputSha256, binarySha256: sha256(output) }, null, 2) + '\n',
    )
    console.log(`[parcel-watcher-win32] 已构建 ${relative(root, output)}`)
  } finally {
    rmSync(source, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.platform === 'win32' && process.arch === 'x64') build()
