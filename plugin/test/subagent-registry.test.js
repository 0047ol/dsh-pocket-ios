import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

import { SubagentsStore } from '../lib/subagents.js'
import { syncBuiltinSubagentsFromRegistry } from '../lib/subagent-registry.js'

const execFile = promisify(execFileCb)

test('syncBuiltinSubagentsFromRegistry hot-updates valid SHA-256 bundle and rejects tampered SHA-256', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-reg-test-'))
  const bundleSrc = path.join(work, 'src', 'cloud-nine')
  const zipPath = path.join(work, 'cloud-nine.zip')
  let server
  try {
    await fs.mkdir(path.join(bundleSrc, 'plugin', 'cloud-nine', 'agents'), { recursive: true })
    await fs.mkdir(path.join(bundleSrc, 'plugin', 'cloud-nine', 'skills', 'cloud-ops'), { recursive: true })
    await fs.writeFile(
      path.join(bundleSrc, 'plugin', 'cloud-nine', 'plugin.json'),
      JSON.stringify({
        name: 'cloud-nine',
        builtin: true,
        version: '1.2.0',
        displayName: { zh: '云端九号', en: 'Cloud Nine' },
        description: '云端热更新测试能力包',
        descriptionI18n: { zh: '云端热更新测试能力包', en: 'Cloud hot-update test bundle' },
      }),
      'utf8',
    )
    await fs.writeFile(
      path.join(bundleSrc, 'plugin', 'cloud-nine', 'agents', 'cloud-nine.md'),
      '---\nname: Cloud Nine\nslug: cloud-nine\ndescription: 云端热更新测试能力包\nreadonly: true\n---\n\n# Cloud Nine\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(bundleSrc, 'plugin', 'cloud-nine', 'skills', 'cloud-ops', 'SKILL.md'),
      '# Cloud Ops\n',
      'utf8',
    )
    await execFile('zip', ['-qr', zipPath, 'cloud-nine'], { cwd: path.join(work, 'src') })
    const zipBuf = await fs.readFile(zipPath)
    const validSha = crypto.createHash('sha256').update(zipBuf).digest('hex')
    const badSha = '0'.repeat(64)

    let catalogPayload = null
    server = http.createServer((req, res) => {
      if (req.url === '/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(catalogPayload))
        return
      }
      if (req.url === '/bundles/cloud-nine.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip' })
        res.end(zipBuf)
        return
      }
      res.writeHead(404)
      res.end('not found')
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const base = `http://127.0.0.1:${port}`

    const store = new SubagentsStore(path.join(work, 'user-subagents'), {
      builtinDir: path.join(work, 'builtin-subagents'),
      registryUrl: `${base}/catalog.json`,
    })
    await store.warmup()

    // 1. Tampered SHA-256 must be strictly rejected
    catalogPayload = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      bundles: [{
        slug: 'cloud-nine',
        version: '1.2.0',
        sha256: badSha,
        size: zipBuf.length,
        bundleUrl: `${base}/bundles/cloud-nine.zip`,
      }],
    }
    const badRes = await store.syncFromRegistry({ force: true })
    assert.equal(badRes.ok, false)
    assert.deepEqual(badRes.updated, [])
    assert.ok(badRes.error.includes('sha256-mismatch'))
    assert.equal(await store.get('cloud-nine'), null)

    // 2. Valid SHA-256 installs #9 cloud built-in cleanly with builtin: true & read-only enforcement
    catalogPayload.bundles[0].sha256 = validSha
    const goodRes = await store.syncFromRegistry({ force: true })
    assert.equal(goodRes.ok, true)
    assert.deepEqual(goodRes.updated, ['cloud-nine'])

    const nine = await store.get('cloud-nine')
    assert.ok(nine)
    assert.equal(nine.builtin, true)
    assert.equal(nine.version, '1.2.0')
    assert.deepEqual(nine.displayName, { zh: '云端九号', en: 'Cloud Nine' })
    await assert.rejects(() => store.delete('cloud-nine'), (err) => err?.code === 'BUILTIN_READONLY')

    // 3. Second sync skips unchanged version+sha256
    const secondRes = await store.syncFromRegistry({ force: true })
    assert.equal(secondRes.ok, true)
    assert.deepEqual(secondRes.updated, [])
    assert.deepEqual(secondRes.skipped, ['cloud-nine'])

    // 4. Offline / unreachable URL falls back gracefully without throwing
    const offlineRes = await syncBuiltinSubagentsFromRegistry({
      builtinDir: path.join(work, 'builtin-subagents'),
      registryUrl: 'http://127.0.0.1:1/catalog.json',
      force: true,
      timeoutMs: 1000,
    })
    assert.equal(offlineRes.ok, false)
    assert.equal(offlineRes.offline, true)
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    await fs.rm(work, { recursive: true, force: true })
  }
})
