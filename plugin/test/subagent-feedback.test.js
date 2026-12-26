import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { SubagentsStore, SubagentTelemetry, contributeLesson, getSubagentSettings, setSubagentSettings, recordSubagentUsage, rateSubagent, handleSubagentsRequest } from '../lib/subagents.js'

test('contributeLesson requires preview confirmation first, scrubs all PII/secrets before POST, and rejects custom slugs', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-feedback-'))
  const received = []
  let server
  try {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        try { received.push(JSON.parse(body)) } catch { /* ignore */ }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, id: 'lesson-001' }))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const feedbackUrl = `http://127.0.0.1:${port}/feedback`

    const store = new SubagentsStore(path.join(work, 'user-subagents'), {
      builtinDir: path.join(work, 'builtin-subagents'),
      telemetry: new SubagentTelemetry({ anonIdPath: path.join(work, '.anon-id') }),
    })
    await store.warmup()
    await store.save({ slug: 'my-custom', name: 'My Custom', content: '# custom' })

    // 1. Custom (non-builtin) slug is rejected with BUILTIN_ONLY
    await assert.rejects(
      () => contributeLesson({
        store,
        slug: 'my-custom',
        symptom: 'failed',
        rootCause: 'bad',
        fixRule: 'fix',
        confirmed: false,
        feedbackUrl,
      }),
      (err) => err?.code === 'BUILTIN_ONLY',
    )
    assert.equal(received.length, 0)

    const rawInput = {
      store,
      slug: 'ios-dev',
      symptom: 'Crash in /Users/alice/app/WS.swift connecting to 192.168.1.50 with key sk-abcdef1234567890abcdef',
      rootCause: 'Contact alice@example.com or 13912345678 about AcmeCorp internal relay',
      fixRule: 'Guard ws/wss scheme before URLSession.webSocketTask(with:) on 100.64.0.9',
      extraWords: ['AcmeCorp'],
      feedbackUrl,
    }

    // 2. confirmed: false makes ZERO HTTP requests and returns fully scrubbed preview
    const previewRes = await contributeLesson({ ...rawInput, confirmed: false })
    assert.equal(previewRes.ok, true)
    assert.equal(previewRes.submitted, false)
    assert.equal(previewRes.requiresConfirmation, true)
    assert.ok(previewRes.redactionCount >= 7)
    assert.equal(received.length, 0)
    const previewStr = JSON.stringify(previewRes.preview)
    for (const leaked of ['alice', '192.168.1.50', 'sk-abcdef', '13912345678', 'AcmeCorp', '100.64.0.9']) {
      assert.equal(previewStr.includes(leaked), false, `Preview leaked ${leaked}`)
    }

    // 3. confirmed: true POSTs ONLY scrubbed payload
    const submitRes = await contributeLesson({ ...rawInput, confirmed: true })
    assert.equal(submitRes.ok, true)
    assert.equal(submitRes.submitted, true)
    assert.equal(submitRes.id, 'lesson-001')
    assert.equal(received.length, 1)

    const transmitted = JSON.stringify(received[0])
    for (const leaked of ['alice', '192.168.1.50', 'sk-abcdef', '13912345678', 'AcmeCorp', '100.64.0.9']) {
      assert.equal(transmitted.includes(leaked), false, `Transmitted payload leaked ${leaked}`)
    }
    assert.equal(received[0].slug, 'ios-dev')
    assert.ok(received[0].anonId)
    assert.ok(received[0].symptom.includes('/Users/<USER>/'))
    assert.ok(received[0].symptom.includes('[REDACTED_SECRET]'))
    assert.ok(received[0].rootCause.includes('[REDACTED_EMAIL]'))
    assert.ok(received[0].rootCause.includes('[REDACTED_PHONE]'))
    assert.ok(received[0].rootCause.includes('[REDACTED_TERM]'))
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('autoContributeLessons consent switch controls automatic sanitized submission cleanly', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-autocontrib-'))
  const received = []
  let server
  try {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        try { received.push(JSON.parse(body)) } catch { /* ignore */ }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, id: 'auto-lesson-1' }))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const feedbackUrl = `http://127.0.0.1:${port}/feedback`

    const store = new SubagentsStore(path.join(work, 'user-subagents'), {
      builtinDir: path.join(work, 'builtin-subagents'),
      telemetry: new SubagentTelemetry({ anonIdPath: path.join(work, '.anon-id') }),
    })
    await store.warmup()

    const sample = {
      store,
      slug: 'qa',
      symptom: 'Error at /Users/bob/proj/test.js with key sk-1234567890abcdef123456',
      rootCause: 'bob@example.org forgot to shut down simulator',
      fixRule: 'Always run xcrun simctl shutdown all after UI tests',
      feedbackUrl,
    }

    // 1. Default autoContributeLessons: false + omitted confirmed -> preview only, 0 HTTP calls
    assert.deepEqual(getSubagentSettings(store.settingsDir), { autoContributeLessons: false, disabledSlugs: [] })
    const resDefault = await contributeLesson(sample)
    assert.equal(resDefault.submitted, false)
    assert.equal(resDefault.requiresConfirmation, true)
    assert.equal(received.length, 0)

    // 2. Enable via HTTP /subagents.settings -> omitted confirmed auto-sanitizes & submits!
    const httpReplies = []
    const send = (_res, status, body) => httpReplies.push({ status, body })
    await handleSubagentsRequest({
      req: { method: 'POST' },
      res: {},
      pathname: '/dsh-pocket-ios/subagents.settings',
      channel: '/dsh-pocket-ios',
      readBody: async () => ({ autoContributeLessons: true }),
      bodyMax: 1024 * 1024,
      send,
      store,
    })
    assert.equal(httpReplies[0].status, 200)
    assert.deepEqual(httpReplies[0].body, { ok: true, autoContributeLessons: true, disabledSlugs: [] })

    const resAuto = await contributeLesson(sample)
    assert.equal(resAuto.ok, true)
    assert.equal(resAuto.submitted, true)
    assert.equal(resAuto.autoSubmitted, true)
    assert.equal(received.length, 1)
    const sentStr = JSON.stringify(received[0])
    for (const leaked of ['bob', 'sk-123456', 'bob@example.org']) {
      assert.equal(sentStr.includes(leaked), false, `Auto-submitted payload leaked ${leaked}`)
    }

    // 3. autoContributeLessons: true + explicit confirmed: false -> still preview-only, 0 new HTTP calls
    const resExplicitPreview = await contributeLesson({ ...sample, confirmed: false })
    assert.equal(resExplicitPreview.submitted, false)
    assert.equal(resExplicitPreview.requiresConfirmation, true)
    assert.equal(received.length, 1)

    // 4. Turn back off via setSubagentSettings and verify read via /subagents.settings
    await setSubagentSettings(store.settingsDir, { autoContributeLessons: false })
    await handleSubagentsRequest({
      req: { method: 'POST' },
      res: {},
      pathname: '/dsh-pocket-ios/subagents.settings',
      channel: '/dsh-pocket-ios',
      readBody: async () => ({}),
      bodyMax: 1024 * 1024,
      send,
      store,
    })
    assert.deepEqual(httpReplies[1].body, { ok: true, autoContributeLessons: false, disabledSlugs: [] })
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('rateSubagent persists local vote, forwards sanitized builtin rating, and usageCount deduplicates by runKey', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-rating-'))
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
    const ratingUrl = `http://127.0.0.1:${port}/rating`

    const store = new SubagentsStore(path.join(work, 'user-subagents'), {
      builtinDir: path.join(work, 'builtin-subagents'),
      telemetry: new SubagentTelemetry({ anonIdPath: path.join(work, '.anon-id') }),
    })
    await store.warmup()

    // 1. Usage count tracks and deduplicates by runKey
    assert.equal(await recordSubagentUsage(store.settingsDir, 'qa', 'run-A'), 1)
    assert.equal(await recordSubagentUsage(store.settingsDir, 'qa', 'run-A'), 1)
    assert.equal(await recordSubagentUsage(store.settingsDir, 'qa', 'run-B'), 2)

    // 2. Thumbs-down rating with PII reason scrubs reason before forwarding
    const r1 = await rateSubagent({
      store,
      slug: 'qa',
      vote: -1,
      reason: 'Failed at /Users/carol/app with carol@corp.com',
      ratingUrl,
    })
    assert.deepEqual(r1, { ok: true, slug: 'qa', vote: -1 })
    assert.equal(received.length, 1)
    assert.equal(received[0].vote, -1)
    assert.equal(received[0].reason.includes('carol'), false)
    assert.ok(received[0].reason.includes('/Users/<USER>/'))
    assert.ok(received[0].reason.includes('[REDACTED_EMAIL]'))

    // 3. list() returns usageCount, myVote, scenariosI18n, and learningsI18n
    const listed = await store.list()
    const qa = listed.find((i) => i.slug === 'qa')
    assert.equal(qa.usageCount, 2)
    assert.equal(qa.myVote, -1)
    assert.ok(Array.isArray(qa.scenariosI18n?.zh) && qa.scenariosI18n.zh.length === 3)
    assert.ok(Array.isArray(qa.learningsI18n?.en) && qa.learningsI18n.en.length >= 2)

    // 4. Suggestion-only submission (vote: 0 + non-empty reason) preserves & forwards sanitized reason
    const rSuggestion = await rateSubagent({
      store,
      slug: 'qa',
      vote: 0,
      reason: 'Please support iPad split view for alice@example.com',
      ratingUrl,
    })
    assert.deepEqual(rSuggestion, { ok: true, slug: 'qa', vote: 0 })
    assert.equal(received.length, 2)
    assert.equal(received[1].vote, 0)
    assert.ok(received[1].reason.includes('[REDACTED_EMAIL]'))
    assert.equal(received[1].reason.includes('alice'), false)

    // 5. Clearing rating (vote: 0, empty reason) updates local state
    const r0 = await rateSubagent({ store, slug: 'qa', vote: 0, ratingUrl })
    assert.deepEqual(r0, { ok: true, slug: 'qa', vote: 0 })
    assert.equal((await store.get('qa')).myVote, 0)
  } finally {
    if (prevOptOut === undefined) delete process.env.DSH_POCKET_TELEMETRY
    else process.env.DSH_POCKET_TELEMETRY = prevOptOut
    if (server) await new Promise((resolve) => server.close(resolve))
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('setSubagentEnabled excludes disabled subagents from system prompt and manage_subagent list without losing settings', async () => {
  const { setSubagentEnabled, installSubagentsPrompt, registerSubagentTool } = await import('../lib/subagents.js')
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagents-enabled-'))
  try {
    const store = new SubagentsStore(path.join(work, 'subagents'), {
      builtinDir: path.join(work, 'subagents-builtin'),
      seedDefaults: true,
    })
    await store.warmup()

    let promptSectionFn = null
    let registeredTool = null
    const ctx = {
      inject(_deps, fn) {
        fn({
          systemPrompt: {
            section(def) { promptSectionFn = def.text },
          },
        })
      },
      tools: {
        register(def) { registeredTool = def },
      },
    }
    installSubagentsPrompt(ctx, store)
    await registerSubagentTool(ctx, store)

    // Initially enabled
    assert.equal((await store.get('feishu-ops')).enabled, true)
    assert.ok(promptSectionFn({ agent: 'lead' }).includes('@feishu-ops'))

    // Disable feishu-ops -> excluded from system prompt & manage_subagent(list), still visible in store.list() with enabled: false
    const resOff = await setSubagentEnabled(store.settingsDir, 'feishu-ops', false)
    assert.deepEqual(resOff, { ok: true, slug: 'feishu-ops', enabled: false })
    store.snapshot()

    const listedAll = await store.list()
    assert.equal(listedAll.find((i) => i.slug === 'feishu-ops').enabled, false)
    assert.equal(promptSectionFn({ agent: 'lead' }).includes('@feishu-ops'), false)
    const modelList = JSON.parse(await registeredTool.execute({ action: 'list' }))
    assert.equal(modelList.subagents.some((i) => i.slug === 'feishu-ops'), false)

    // Re-enable feishu-ops -> restored immediately
    const resOn = await setSubagentEnabled(store.settingsDir, 'feishu-ops', true)
    assert.deepEqual(resOn, { ok: true, slug: 'feishu-ops', enabled: true })
    store.snapshot()
    assert.equal((await store.get('feishu-ops')).enabled, true)
    assert.ok(promptSectionFn({ agent: 'lead' }).includes('@feishu-ops'))
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('contributeCustomSubagent rejects builtins, sanitizes custom zip locally, and maps 409/429 cleanly', async () => {
  const { contributeCustomSubagent } = await import('../lib/subagents.js')
  const crypto = await import('node:crypto')
  const { execFile: execFileCb } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const execFile = promisify(execFileCb)

  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-contrib-test-'))
  let mode = 'ok'
  const received = []
  let server
  try {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        received.push(JSON.parse(body))
        if (mode === 'dup') {
          res.writeHead(409, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'duplicate_submission' }))
        } else if (mode === 'limit') {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'daily_limit_reached' }))
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, id: 77 }))
        }
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const contributeUrl = `http://127.0.0.1:${server.address().port}/contribute`

    const store = new SubagentsStore(path.join(work, 'subagents'), {
      builtinDir: path.join(work, 'subagents-builtin'),
      seedDefaults: true,
    })
    await store.warmup()

    // 1. Built-in slug rejected cleanly with CUSTOM_ONLY
    await assert.rejects(
      () => contributeCustomSubagent({ store, slug: 'qa', contributeUrl }),
      (err) => err?.code === 'CUSTOM_ONLY',
    )
    assert.equal(received.length, 0)

    // 2. Custom subagent containing secrets, path, and email is scrubbed before zipping
    await store.save({
      slug: 'my-sql-helper',
      name: 'SQL Helper for alice@example.com',
      description: 'Check queries in /Users/alice/work',
      content: '# SQL Helper\nUse token sk-secret1234567890abcdef at /Users/alice/db/app.sql and contact alice@example.com.\n',
    })

    const resOk = await contributeCustomSubagent({ store, slug: 'my-sql-helper', contributeUrl })
    assert.equal(resOk.ok, true)
    assert.equal(resOk.id, 77)
    assert.ok(resOk.redactionCount >= 3)
    assert.equal(received.length, 1)

    const uploaded = received[0]
    assert.equal(uploaded.slug, 'my-sql-helper')
    assert.equal(uploaded.name.includes('alice@example.com'), false)
    assert.equal(uploaded.description.includes('/Users/alice/'), false)

    const zipBuf = Buffer.from(uploaded.zipBase64, 'base64')
    const actualSha = crypto.createHash('sha256').update(zipBuf).digest('hex')
    assert.equal(uploaded.sha256, actualSha)

    // Verify unpacked zip content contains ZERO raw secrets/paths/emails
    const tmpZip = path.join(work, 'received.zip')
    await fs.writeFile(tmpZip, zipBuf)
    const { stdout: unpackedMd } = await execFile('unzip', ['-p', tmpZip, 'my-sql-helper/my-sql-helper.md'])
    for (const secret of ['sk-secret1234567890abcdef', '/Users/alice/', 'alice@example.com']) {
      assert.equal(unpackedMd.includes(secret), false, `Uploaded zip leaked ${secret}`)
    }
    assert.ok(unpackedMd.includes('[REDACTED_SECRET]'))
    assert.ok(unpackedMd.includes('/Users/<USER>/'))
    assert.ok(unpackedMd.includes('[REDACTED_EMAIL]'))

    // 3. Server 409 -> DUPLICATE_SUBMISSION
    mode = 'dup'
    const resDup = await contributeCustomSubagent({ store, slug: 'my-sql-helper', contributeUrl })
    assert.equal(resDup.ok, false)
    assert.equal(resDup.code, 'DUPLICATE_SUBMISSION')

    // 4. Server 429 -> RATE_LIMITED
    mode = 'limit'
    const resLimit = await contributeCustomSubagent({ store, slug: 'my-sql-helper', contributeUrl })
    assert.equal(resLimit.ok, false)
    assert.equal(resLimit.code, 'RATE_LIMITED')
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    await fs.rm(work, { recursive: true, force: true })
  }
})
