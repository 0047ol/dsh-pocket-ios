import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { SubagentTelemetry } from '../lib/subagent-telemetry.js'

test('SubagentTelemetry reports builtin usage once (deduped), ignores custom slugs, and respects opt-out', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-telemetry-'))
  const received = []
  let server
  const prevOptOut = process.env.DSH_POCKET_TELEMETRY
  try {
    delete process.env.DSH_POCKET_TELEMETRY
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        try { received.push(JSON.parse(body)) } catch { /* ignore */ }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"ok":true}')
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()

    const telemetry = new SubagentTelemetry({
      telemetryUrl: `http://127.0.0.1:${port}/telemetry`,
      anonIdPath: path.join(work, '.anon-id'),
      pluginVersion: '0.10.3',
    })

    // 1. builtin: true sends minimal anonymous payload once
    const sent1 = await telemetry.reportBuiltinUsage({
      slug: 'qa',
      version: '1.0.0',
      source: 'run',
      runKey: 'run-42',
      builtin: true,
    })
    assert.equal(sent1, true)
    assert.equal(received.length, 1)
    assert.deepEqual(Object.keys(received[0]).sort(), ['anonId', 'os', 'pluginVersion', 'slug', 'source', 'version'])
    assert.equal(received[0].slug, 'qa')
    assert.equal(received[0].source, 'run')

    // 2. Duplicate runKey is deduped
    const sentDup = await telemetry.reportBuiltinUsage({
      slug: 'qa',
      version: '1.0.0',
      source: 'run',
      runKey: 'run-42',
      builtin: true,
    })
    assert.equal(sentDup, false)
    assert.equal(received.length, 1)

    // 3. builtin: false (user custom subagent) NEVER sends anything
    const sentCustom = await telemetry.reportBuiltinUsage({
      slug: 'my-private-agent',
      version: '1.0.0',
      source: 'run',
      runKey: 'run-99',
      builtin: false,
    })
    assert.equal(sentCustom, false)
    assert.equal(received.length, 1)

    // 4. DSH_POCKET_TELEMETRY=0 opts out completely
    process.env.DSH_POCKET_TELEMETRY = '0'
    const sentOptOut = await telemetry.reportBuiltinUsage({
      slug: 'dev',
      version: '1.0.0',
      source: 'mention',
      runKey: 'run-100',
      builtin: true,
    })
    assert.equal(sentOptOut, false)
    assert.equal(received.length, 1)
  } finally {
    if (prevOptOut === undefined) delete process.env.DSH_POCKET_TELEMETRY
    else process.env.DSH_POCKET_TELEMETRY = prevOptOut
    if (server) await new Promise((resolve) => server.close(resolve))
    await fs.rm(work, { recursive: true, force: true })
  }
})
