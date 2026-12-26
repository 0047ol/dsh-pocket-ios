import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

import {
  SubagentsStore,
  BUILT_IN_SUBAGENTS,
  isValidSlug,
  slugifyName,
  parseSubagentMarkdown,
  serializeSubagentMarkdown,
  handleSubagentsRequest,
  installSubagentsPrompt,
  registerSubagentTool,
} from '../lib/subagents.js'
import { isAnonymousChannelPath } from '../lib/dsh-auth.js'

test('isAnonymousChannelPath allows subagents endpoints and no longer allows swarm endpoints', () => {
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.list'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.save'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.delete'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.appendRule'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.importZip'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.sync'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/subagents.feedback'), true)
  assert.equal(isAnonymousChannelPath('/dsh-pocket-ios/swarm.list'), false)
})

test('isValidSlug enforces lowercase [a-z][a-z0-9-]*, <=32 chars, never lead', () => {
  assert.equal(isValidSlug('qa'), true)
  assert.equal(isValidSlug('research-for-github'), true)
  assert.equal(isValidSlug('a'.repeat(32)), true)
  assert.equal(isValidSlug('a'.repeat(33)), false)
  assert.equal(isValidSlug('lead'), false)
  assert.equal(isValidSlug('Lead'), false)
  assert.equal(isValidSlug('123-agent'), false)
  assert.equal(isValidSlug('-bad'), false)
  assert.equal(isValidSlug('../etc'), false)
  assert.equal(isValidSlug('has space'), false)
  assert.equal(isValidSlug(''), false)
})

test('slugifyName generates valid slugs for ASCII, Chinese, long names, and lead', () => {
  assert.equal(slugifyName('QA Reviewer'), 'qa-reviewer')
  assert.equal(slugifyName('lead'), 'agent-lead')
  const zh = slugifyName('代码审查专家')
  assert.equal(isValidSlug(zh), true)
  const longName = slugifyName('very-long-subagent-name-that-exceeds-thirty-two-characters-easily')
  assert.equal(isValidSlug(longName), true)
  assert.ok(longName.length <= 32)
})

test('parseSubagentMarkdown handles frontmatter (including optional model/readonly) and plain markdown gracefully', () => {
  const withFm = [
    '---',
    'name: "代码审查官"',
    'slug: code-reviewer',
    'description: "只读审查 PR 变更与边界漏洞"',
    'model: deepseek-reasoner',
    'readonly: true',
    '---',
    '',
    '# 审查原则',
    '只看真实改动。',
  ].join('\n')
  const parsed = parseSubagentMarkdown(withFm, 'code-reviewer')
  assert.equal(parsed.slug, 'code-reviewer')
  assert.equal(parsed.name, '代码审查官')
  assert.equal(parsed.description, '只读审查 PR 变更与边界漏洞')
  assert.equal(parsed.model, 'deepseek-reasoner')
  assert.equal(parsed.readonly, true)
  assert.equal(parsed.content, '# 审查原则\n只看真实改动。')

  const plain = '# 架构调研员\n\n负责深入分析源码与架构方案。\n'
  const parsedPlain = parseSubagentMarkdown(plain, 'arch-researcher')
  assert.equal(parsedPlain.slug, 'arch-researcher')
  assert.equal(parsedPlain.name, '架构调研员')
  assert.equal(parsedPlain.description, '负责深入分析源码与架构方案。')
  assert.equal(parsedPlain.model, null)
  assert.equal(parsedPlain.readonly, false)
  assert.equal(parsedPlain.content, '# 架构调研员\n\n负责深入分析源码与架构方案。')
})

test('serializeSubagentMarkdown strips duplicate frontmatter and round-trips model & readonly cleanly', () => {
  const md = serializeSubagentMarkdown({
    slug: 'qa-bot',
    name: 'QA: 回归助手',
    description: '端到端验收: 严格复现',
    model: 'deepseek-chat',
    readonly: true,
    content: '---\nname: old\n---\n\n# 真实正文\n测试步骤 1',
  })
  assert.match(md, /^model: "?deepseek-chat"?$/m)
  assert.ok(md.includes('readonly: true'))
  const parsed = parseSubagentMarkdown(md, 'qa-bot')
  assert.equal(parsed.name, 'QA: 回归助手')
  assert.equal(parsed.description, '端到端验收: 严格复现')
  assert.equal(parsed.model, 'deepseek-chat')
  assert.equal(parsed.readonly, true)
  assert.equal(parsed.content, '# 真实正文\n测试步骤 1')

  // Omitting model & readonly keeps frontmatter minimal
  const minimal = serializeSubagentMarkdown({
    slug: 'dev-bot',
    name: 'Dev',
    description: '实现',
    content: '# Body',
  })
  assert.equal(minimal.includes('model:'), false)
  assert.equal(minimal.includes('readonly:'), false)
  const parsedMinimal = parseSubagentMarkdown(minimal, 'dev-bot')
  assert.equal(parsedMinimal.model, null)
  assert.equal(parsedMinimal.readonly, false)
})

test('ensureBuiltInDefaults seeds all 16 built-ins once and enforces strict read-only isolation', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagents-seed-'))
  try {
    const store = new SubagentsStore(dir)
    assert.equal(BUILT_IN_SUBAGENTS.length, 16)
    const privacyRe = /\/Users\/[a-zA-Z0-9._-]+\/|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}/i
    for (const preset of BUILT_IN_SUBAGENTS) {
      assert.equal(privacyRe.test(`${preset.slug}\n${preset.name}\n${preset.description}\n${preset.content}`), false)
    }

    // First list triggers seeding of all 16 built-in standard Capability Bundles
    const initial = await store.list()
    assert.equal(initial.length, 16)
    const slugs = new Set(initial.map((i) => i.slug))
    assert.deepEqual(
      slugs,
      new Set([
        'github-researcher', 'qa', 'dev', 'ui-reviewer', 'ui-designer',
        'arch', 'growth', 'deai', 'link-parser', 'ios-dev', 'subagent-creator',
        'sanitizer', 'prd-reviewer', 'security-auditor', 'feishu-ops', 'cloudflare-ops',
      ]),
    )
    assert.equal(slugs.has('ui'), false)
    assert.equal(slugs.has('research-for-github'), false)
    assert.equal(slugs.has('feishu'), false)
    assert.equal(slugs.has('cloudflare'), false)

    for (const item of initial) {
      assert.equal(item.kind, 'bundle')
      assert.equal(item.builtin, true)
      assert.match(item.version, /^\d+\.\d+\.\d+$/)
      assert.ok(item.displayName?.zh && item.displayName?.en)
      assert.ok(item.descriptionI18n?.zh && item.descriptionI18n?.en)
      assert.ok(item.installGuidePath && existsSync(item.installGuidePath))
      assert.ok(item.skills.length >= 1)
      assert.ok(existsSync(item.skills[0].path))
      assert.ok(item.path.endsWith(path.join('plugin', item.slug, 'agents', `${item.slug}.md`)))
    }

    const gh = initial.find((i) => i.slug === 'github-researcher')
    assert.equal(gh.name, 'GitHub Researcher')
    assert.equal(gh.readonly, true)
    assert.ok(gh.description.includes('GitHub'))
    assert.ok(gh.content.includes('1+1>3'))
    assert.equal(gh.skills[0].name, 'github-product-teardown')

    const qa = initial.find((i) => i.slug === 'qa')
    assert.equal(qa.name, 'QA Engineer')
    assert.equal(qa.readonly, true)
    assert.ok(qa.description.includes('严禁偷懒'))
    assert.ok(qa.content.includes('xcrun simctl shutdown all'))
    const leakScanTool = qa.tools.find((t) => t.name === 'qa-leak-scan')
    assert.ok(leakScanTool)
    assert.equal(leakScanTool.kind, 'bundled')
    assert.equal(leakScanTool.available, true)
    assert.ok(existsSync(leakScanTool.path))

    const deai = initial.find((i) => i.slug === 'deai')
    assert.equal(deai.name, 'De-AI Editor')
    assert.equal(deai.readonly, false)
    assert.equal(deai.skills[0].name, 'human-voice-deai')
    const deaiAuditTool = deai.tools.find((t) => t.name === 'deai-audit')
    assert.ok(deaiAuditTool)
    assert.equal(deaiAuditTool.kind, 'bundled')
    assert.equal(deaiAuditTool.available, true)
    assert.ok(existsSync(deaiAuditTool.path))

    // Smoke-test bundled deai-audit CLI: clean text exits 0; cliche + dropped token exits 1
    const cleanFile = path.join(dir, '_clean.txt')
    const dirtyFile = path.join(dir, '_dirty.txt')
    await fs.writeFile(cleanFile, '检查任务 TASK-1042 的进度。\n响应时间压到 15 分钟以内，成功率 99.5%。\n', 'utf8')
    await fs.writeFile(dirtyFile, '值得一提的是，我们要全面升级并赋能全链路。成功率提升。\n', 'utf8')
    const cleanRun = await execFile('node', [deaiAuditTool.path, cleanFile])
    const cleanJson = JSON.parse(cleanRun.stdout)
    assert.equal(cleanJson.ok, true)
    assert.equal(cleanJson.clicheCount, 0)
    assert.ok(cleanJson.sentenceStats.count >= 2)
    await assert.rejects(
      () => execFile('node', [deaiAuditTool.path, '--before', cleanFile, '--after', dirtyFile]),
      (err) => {
        const out = JSON.parse(err.stdout)
        return out.ok === false && out.clicheCount >= 3 && out.droppedTokens.includes('TASK-1042') && out.droppedTokens.includes('99.5%')
      },
    )
    await fs.rm(cleanFile, { force: true })
    await fs.rm(dirtyFile, { force: true })

    const linkParser = initial.find((i) => i.slug === 'link-parser')
    assert.equal(linkParser.name, 'Link Parser')
    assert.equal(linkParser.readonly, false)
    assert.equal(linkParser.skills[0].name, 'universal-link-parse')
    const linkParseTool = linkParser.tools.find((t) => t.name === 'link-parse')
    assert.ok(linkParseTool)
    assert.equal(linkParseTool.kind, 'bundled')
    assert.equal(linkParseTool.available, true)
    assert.ok(existsSync(linkParseTool.path))

    // Built-ins are strictly read-only: save, appendRule, and delete must reject with BUILTIN_READONLY
    await assert.rejects(
      () => store.save({ slug: 'github-researcher', name: '篡改', content: '# x' }),
      (err) => err?.code === 'BUILTIN_READONLY',
    )
    await assert.rejects(
      () => store.appendRule('qa', '新规则'),
      (err) => err?.code === 'BUILTIN_READONLY',
    )
    await assert.rejects(
      () => store.delete('dev'),
      (err) => err?.code === 'BUILTIN_READONLY',
    )

    // HTTP handler returns 403 BUILTIN_READONLY on built-in mutation
    const responses = []
    await handleSubagentsRequest({
      req: { method: 'POST' },
      res: {},
      pathname: '/dsh-pocket-ios/subagents.delete',
      channel: '/dsh-pocket-ios',
      readBody: async () => ({ slug: 'qa' }),
      bodyMax: 1024 * 1024,
      send: (_res, status, body) => responses.push({ status, body }),
      store,
    })
    assert.equal(responses[0].status, 403)
    assert.equal(responses[0].body.code, 'BUILTIN_READONLY')

    // User custom subagents (different slug) retain full create/update/appendRule/delete!
    const custom = await store.save({
      slug: 'my-custom-gh',
      name: '我的 GitHub 调研员',
      description: '自定义简介',
      content: '# 自定义指令',
    })
    assert.equal(custom.builtin, false)
    assert.equal((await store.list()).length, 17)
    assert.equal(await store.delete('my-custom-gh'), true)
    assert.equal((await store.list()).length, 16)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('ensureBuiltInDefaults migrates legacy customized built-in to <slug>-custom and deduplicates unmodified copies', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagents-legacy-seed-'))
  try {
    // 1. Customized legacy github-researcher.md -> preserved as github-researcher-custom (builtin: false)
    await fs.writeFile(
      path.join(dir, 'github-researcher.md'),
      '---\nname: 用户自定义版本\nslug: github-researcher\ndescription: 不要覆盖我\n---\n\n# 保留内容\n',
      'utf8',
    )
    // 2. Unmodified stock qa.md -> deduplicated cleanly so qa appears ONCE with builtin: true
    const stockQa = BUILT_IN_SUBAGENTS.find((b) => b.slug === 'qa')
    await fs.writeFile(path.join(dir, 'qa.md'), serializeSubagentMarkdown(stockQa), 'utf8')

    const store = new SubagentsStore(dir)
    const listed = await store.warmup()
    // 16 built-ins + 1 preserved custom copy = 17
    assert.equal(listed.length, 17)

    const builtinGh = listed.find((i) => i.slug === 'github-researcher')
    assert.equal(builtinGh.builtin, true)
    assert.equal(builtinGh.name, 'GitHub Researcher')

    const customGh = listed.find((i) => i.slug === 'github-researcher-custom')
    assert.ok(customGh)
    assert.equal(customGh.builtin, false)
    assert.equal(customGh.name, '用户自定义版本')
    assert.equal(customGh.content, '# 保留内容')

    // Unmodified qa.md was cleaned from user dir; only builtin qa remains
    assert.equal(existsSync(path.join(dir, 'qa.md')), false)
    assert.equal(listed.filter((i) => i.slug === 'qa').length, 1)
    assert.equal(listed.find((i) => i.slug === 'qa')?.builtin, true)
    assert.equal(listed.find((i) => i.slug === 'qa-custom'), undefined)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('SubagentsStore dynamically lists .md files written externally, saves, deletes, and feeds system prompt', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagents-test-'))
  try {
    const store = new SubagentsStore(dir, { seedDefaults: false })
    assert.deepEqual(await store.list(), [])

    // External write (simulating DSH writing a .md file during a normal chat)
    await fs.writeFile(
      path.join(dir, 'ui-auditor.md'),
      '---\nname: UI 审校员\nslug: ui-auditor\ndescription: 审校页面排版与留白\nmodel: deepseek-reasoner\nreadonly: true\n---\n\n检查对比度与对齐。\n',
      'utf8',
    )
    // Invalid filenames like lead.md or README.md must be ignored
    await fs.writeFile(path.join(dir, 'lead.md'), '# ignored', 'utf8')
    await fs.writeFile(path.join(dir, 'README.md'), '# ignored', 'utf8')

    const listed = await store.list()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].slug, 'ui-auditor')
    assert.equal(listed[0].name, 'UI 审校员')
    assert.equal(listed[0].description, '审校页面排版与留白')
    assert.equal(listed[0].model, 'deepseek-reasoner')
    assert.equal(listed[0].readonly, true)
    assert.equal(listed[0].content, '检查对比度与对齐。')

    // System prompt section lists registered subagents and instructions
    let registeredSection = null
    const fakeCtx = {
      inject(_deps, fn) {
        fn({
          systemPrompt: {
            section(cfg) { registeredSection = cfg },
          },
        })
      },
    }
    installSubagentsPrompt(fakeCtx, store)
    assert.equal(registeredSection.name, 'pocket-subagents')
    assert.equal(registeredSection.order, 105)
    assert.equal(registeredSection.text({}), '')
    const promptText = registeredSection.text({ agent: {} })
    assert.ok(promptText.includes('manage_subagent'))
    assert.ok(promptText.includes('我要创建一个子智能体'))
    assert.ok(promptText.includes('显式 `@<slug>`（必须委派）'))
    assert.ok(promptText.includes('隐式语义命中（主动委派）'))
    assert.ok(promptText.includes('进化闭环：规则沉淀回 `.md`'))
    assert.ok(promptText.includes('已将新规则沉淀至 <slug>.md'))
    assert.ok(promptText.includes('@ui-auditor — UI 审校员 [只读] [模型: deepseek-reasoner]: 审校页面排版与留白'))
    assert.ok(promptText.includes('subagent'))

    // HTTP handler round-trip: save -> appendRule -> list -> delete -> invalid slug 400
    const responses = []
    const send = (_res, status, body) => responses.push({ status, body })
    const makeCall = (op, payload, method = 'POST') => handleSubagentsRequest({
      req: { method },
      res: {},
      pathname: `/dsh-pocket-ios/subagents.${op}`,
      channel: '/dsh-pocket-ios',
      readBody: async () => payload,
      bodyMax: 1024 * 1024,
      send,
      store,
    })

    await makeCall('save', { slug: 'qa-helper', name: 'QA 助手', description: '跑回归', model: 'deepseek-chat', readonly: true, content: '执行测试' })
    assert.equal(responses.at(-1).status, 200)
    assert.equal(responses.at(-1).body.subagent.slug, 'qa-helper')
    assert.equal(responses.at(-1).body.subagent.model, 'deepseek-chat')
    assert.equal(responses.at(-1).body.subagent.readonly, true)

    // appendRule preserves frontmatter, appends under ## 规则沉淀, and deduplicates
    await makeCall('appendRule', { slug: 'qa-helper', rule: '测完必须清理所有模拟器' })
    assert.equal(responses.at(-1).status, 200)
    const afterRule1 = responses.at(-1).body.subagent
    assert.equal(afterRule1.model, 'deepseek-chat')
    assert.equal(afterRule1.readonly, true)
    assert.ok(afterRule1.content.includes('## 规则沉淀\n- 测完必须清理所有模拟器'))

    await makeCall('appendRule', { slug: 'qa-helper', rule: '测完必须清理所有模拟器' })
    assert.equal(responses.at(-1).status, 200)
    assert.equal(responses.at(-1).body.subagent.content, afterRule1.content)

    await makeCall('appendRule', { slug: 'qa-helper', rule: '所有截图需核查深浅双态' })
    assert.equal(responses.at(-1).status, 200)
    assert.ok(responses.at(-1).body.subagent.content.includes('- 测完必须清理所有模拟器\n- 所有截图需核查深浅双态'))

    await makeCall('appendRule', { slug: 'qa-helper', rule: '   ' })
    assert.equal(responses.at(-1).status, 400)
    assert.equal(responses.at(-1).body.error, 'invalid-rule')

    await makeCall('appendRule', { slug: 'nonexistent', rule: '规则' })
    assert.equal(responses.at(-1).status, 404)
    assert.equal(responses.at(-1).body.error, 'not-found')

    await makeCall('save', { slug: 'lead', name: 'Bad' })
    assert.equal(responses.at(-1).status, 400)
    assert.equal(responses.at(-1).body.error, 'invalid-slug')

    await makeCall('list', {})
    assert.equal(responses.at(-1).status, 200)
    assert.equal(responses.at(-1).body.subagents.length, 2)

    await makeCall('delete', { slug: 'qa-helper' })
    assert.equal(responses.at(-1).status, 200)
    assert.equal((await store.list()).length, 1)

    await makeCall('list', {}, 'GET')
    assert.equal(responses.at(-1).status, 405)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('registerSubagentTool supports list, create, get, partial update, append_rule, delete, and refreshes snapshot', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagents-tool-'))
  try {
    const store = new SubagentsStore(dir, { seedDefaults: false })

    // Gracefully skips when host does not expose ctx.tools.register
    assert.equal(await registerSubagentTool({}, store), false)

    let registered = null
    const mockCtx = {
      tools: {
        register(def) { registered = def },
      },
    }
    assert.equal(await registerSubagentTool(mockCtx, store), true)
    assert.equal(registered.name, 'manage_subagent')
    assert.deepEqual(
      registered.parameters.action.enum,
      ['list', 'get', 'create', 'update', 'append_rule', 'import_zip', 'contribute_lesson', 'delete'],
    )

    // 1. list (empty)
    const emptyList = JSON.parse(await registered.execute({ action: 'list' }))
    assert.equal(emptyList.ok, true)
    assert.deepEqual(emptyList.subagents, [])

    // 2. create (explicit slug + model + readonly)
    const created = JSON.parse(await registered.execute({
      action: 'create',
      slug: 'code-auditor',
      name: '代码审校官',
      description: '只读审校改动与安全边界',
      model: 'deepseek-reasoner',
      readonly: true,
      content: '# 审校规范\n1. 先看 diff。',
    }))
    assert.equal(created.ok, true)
    assert.equal(created.subagent.slug, 'code-auditor')
    assert.equal(created.subagent.model, 'deepseek-reasoner')
    assert.equal(created.subagent.readonly, true)
    // Snapshot immediately reflects new subagent
    assert.deepEqual(store.snapshot().map((s) => s.slug), ['code-auditor'])

    // 3. create with auto-slugify (no slug passed)
    const autoCreated = JSON.parse(await registered.execute({
      action: 'create',
      name: 'Release Helper',
      description: '协助整理变更说明',
      content: '# 发布助手',
    }))
    assert.equal(autoCreated.ok, true)
    assert.equal(autoCreated.subagent.slug, 'release-helper')
    assert.equal(store.snapshot().length, 2)

    // 4. get
    const fetched = JSON.parse(await registered.execute({ action: 'get', slug: 'code-auditor' }))
    assert.equal(fetched.ok, true)
    assert.equal(fetched.subagent.content, '# 审校规范\n1. 先看 diff。')
    assert.equal(fetched.subagent.readonly, true)

    // 5. partial update preserves unspecified fields (name, model, readonly, content)
    const updated = JSON.parse(await registered.execute({
      action: 'update',
      slug: 'code-auditor',
      description: '更新后的简介：聚焦安全与架构边界',
    }))
    assert.equal(updated.ok, true)
    assert.equal(updated.subagent.name, '代码审校官')
    assert.equal(updated.subagent.description, '更新后的简介：聚焦安全与架构边界')
    assert.equal(updated.subagent.model, 'deepseek-reasoner')
    assert.equal(updated.subagent.readonly, true)
    assert.equal(updated.subagent.content, '# 审校规范\n1. 先看 diff。')

    // 6. append_rule preserves frontmatter & existing body and deduplicates
    const ruled = JSON.parse(await registered.execute({
      action: 'append_rule',
      slug: 'code-auditor',
      rule: '禁止遗漏边界错误处理',
    }))
    assert.equal(ruled.ok, true)
    assert.equal(ruled.subagent.model, 'deepseek-reasoner')
    assert.equal(ruled.subagent.readonly, true)
    assert.ok(ruled.subagent.content.includes('# 审校规范\n1. 先看 diff。'))
    assert.ok(ruled.subagent.content.includes('## 规则沉淀\n- 禁止遗漏边界错误处理'))

    // 7. list returns summary fields
    const listed = JSON.parse(await registered.execute({ action: 'list' }))
    assert.equal(listed.ok, true)
    assert.equal(listed.subagents.length, 2)
    const auditorSummary = listed.subagents.find((s) => s.slug === 'code-auditor')
    assert.equal(auditorSummary.readonly, true)
    assert.equal(auditorSummary.model, 'deepseek-reasoner')
    assert.equal(auditorSummary.content, undefined)

    // 8. invalid slug rejections
    await assert.rejects(() => registered.execute({ action: 'create', slug: 'lead', name: 'Bad' }), /invalid slug/)
    await assert.rejects(() => registered.execute({ action: 'delete', slug: '../etc' }), /invalid slug/)
    await assert.rejects(() => registered.execute({ action: 'get', slug: 'missing-one' }), /not found/)
    await assert.rejects(() => registered.execute({ action: 'update', slug: 'missing-one', name: 'X' }), /not found/)
    await assert.rejects(() => registered.execute({ action: 'bogus' }), /needs an action/)

    // 9. delete removes file and refreshes snapshot immediately
    const deleted = JSON.parse(await registered.execute({ action: 'delete', slug: 'release-helper' }))
    assert.deepEqual(deleted, { ok: true, deleted: 'release-helper', existed: true })
    assert.deepEqual(store.snapshot().map((s) => s.slug), ['code-auditor'])

    const deletedAgain = JSON.parse(await registered.execute({ action: 'delete', slug: 'release-helper' }))
    assert.deepEqual(deletedAgain, { ok: true, deleted: 'release-helper', existed: false })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('SubagentsStore.importZip installs standard bundle safely and rejects zip-slip', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagents-zip-'))
  const storeDir = path.join(work, 'store')
  const bundleSrc = path.join(work, 'bundle-src', 'ops-helper-agent')
  const goodZip = path.join(work, 'ops-helper-agent.zip')
  const evilZip = path.join(work, 'evil.zip')
  try {
    // Build a standard bundle zip
    await fs.mkdir(path.join(bundleSrc, 'plugin', 'ops-helper', 'agents'), { recursive: true })
    await fs.mkdir(path.join(bundleSrc, 'plugin', 'ops-helper', 'skills', 'log-triage'), { recursive: true })
    await fs.mkdir(path.join(bundleSrc, 'cli', 'ops-cli', 'bin'), { recursive: true })
    await fs.writeFile(
      path.join(bundleSrc, 'plugin', 'ops-helper', 'plugin.json'),
      JSON.stringify({ name: 'ops-helper', displayName: 'Ops Helper', version: '2.1.0' }),
      'utf8',
    )
    await fs.writeFile(
      path.join(bundleSrc, 'plugin', 'ops-helper', 'agents', 'ops-helper.md'),
      '---\nname: Ops Helper\nslug: ops-helper\ndescription: 诊断服务日志\nreadonly: true\ntools: [git, nonexistent-cli-xyz-999]\n---\n\n# Ops Helper\n检查日志。\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(bundleSrc, 'plugin', 'ops-helper', 'skills', 'log-triage', 'SKILL.md'),
      '# Log Triage\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(bundleSrc, 'cli', 'ops-cli', 'bin', 'ops-check.mjs'),
      '#!/usr/bin/env node\nconsole.log("ok")\n',
      'utf8',
    )
    await fs.writeFile(path.join(bundleSrc, 'INSTALL.md'), '# Install\n', 'utf8')

    await execFile('zip', ['-qr', goodZip, 'ops-helper-agent'], { cwd: path.join(work, 'bundle-src') })

    const store = new SubagentsStore(storeDir, { seedDefaults: false })
    const imported = await store.importZip({ zipPath: goodZip })
    assert.equal(imported.slug, 'ops-helper')
    assert.equal(imported.kind, 'bundle')
    assert.equal(imported.version, '2.1.0')
    assert.equal(imported.readonly, true)
    assert.equal(imported.skills.length, 1)
    assert.equal(imported.skills[0].name, 'log-triage')
    assert.ok(imported.installGuidePath)
    assert.equal(imported.tools.find((t) => t.name === 'ops-check')?.kind, 'bundled')
    assert.equal(imported.tools.find((t) => t.name === 'ops-check')?.available, true)
    assert.equal(imported.tools.find((t) => t.name === 'nonexistent-cli-xyz-999')?.available, false)

    // System prompt surfaces bundle summary
    let section = null
    installSubagentsPrompt({ inject: (_d, fn) => fn({ systemPrompt: { section: (cfg) => { section = cfg } } }) }, store)
    const promptText = section.text({ agent: {} })
    assert.ok(promptText.includes('能力包'))
    assert.ok(promptText.includes('log-triage'))

    // Zip-slip rejection (via python3 zipfile to create ../escape.txt cleanly)
    await execFile('python3', [
      '-c',
      `import zipfile; z = zipfile.ZipFile(${JSON.stringify(evilZip)}, 'w'); z.writestr('../escape.txt', 'bad'); z.close()`,
    ])
    await assert.rejects(() => store.importZip({ zipPath: evilZip }), (err) => err?.code === 'unsafe-zip')
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('bundled link-parse CLI passes doctor and parses xiaohongshu, wechat, douyin, webpage fixtures offline', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-link-parse-'))
  try {
    const store = new SubagentsStore(path.join(work, 'store'))
    const items = await store.list()
    const cliPath = items.find((i) => i.slug === 'link-parser')?.tools.find((t) => t.name === 'link-parse')?.path
    assert.ok(cliPath && existsSync(cliPath))

    // 1. doctor
    const docRun = await execFile('node', [cliPath, 'doctor'])
    const doc = JSON.parse(docRun.stdout)
    assert.equal(doc.ok, true)
    assert.equal(doc.tools.node.available, true)

    // 2. xiaohongshu (normal + video stream + risk_control)
    const xhsHtml = path.join(work, 'xhs.html')
    await fs.writeFile(
      xhsHtml,
      `<script>window.__INITIAL_STATE__=${JSON.stringify({
        noteData: {
          data: {
            noteData: {
              title: '开源效率神器拆解',
              desc: '推荐仓库 https://github.com/octocat/hello-world 很好用',
              type: 'video',
              user: { nickname: '测试作者' },
              tagList: [{ name: '开源' }],
              imageList: [{ urlDefault: 'http://sns-img.example.com/1.jpg' }],
              video: { media: { stream: { h264: [{ masterUrl: 'https://video.example.com/hd.mp4', width: 1080 }] } } },
            },
          },
        },
      })}</script>`,
      'utf8',
    )
    const xhsOut = JSON.parse((await execFile('node', [cliPath, '--fixture', 'xiaohongshu', xhsHtml])).stdout)
    assert.equal(xhsOut.ok, true)
    assert.equal(xhsOut.title, '开源效率神器拆解')
    assert.equal(xhsOut.author, '测试作者')
    assert.deepEqual(xhsOut.tags, ['开源'])
    assert.deepEqual(xhsOut.images, ['https://sns-img.example.com/1.jpg'])
    assert.deepEqual(xhsOut.videoUrls, ['https://video.example.com/hd.mp4'])
    assert.deepEqual(xhsOut.githubLinks, ['https://github.com/octocat/hello-world'])

    const xhsRisk = path.join(work, 'xhs-risk.html')
    await fs.writeFile(xhsRisk, '<html><body>安全限制 300012</body></html>', 'utf8')
    await assert.rejects(
      () => execFile('node', [cliPath, '--fixture', 'xiaohongshu', xhsRisk]),
      (err) => JSON.parse(err.stdout).blocked === 'risk_control',
    )

    // 3. wechat (normal + captcha)
    const wxHtml = path.join(work, 'wx.html')
    await fs.writeFile(
      wxHtml,
      `<html><script>var msg_title = '公众号架构深度解析'; var ct = '1700000000';</script>
      <a id="js_name">技术观察</a>
      <div id="js_content"><p>核心机制说明，详见 https://github.com/acme/demo-repo</p><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/abc/0" /></div></div></html>`,
      'utf8',
    )
    const wxOut = JSON.parse((await execFile('node', [cliPath, '--fixture', 'wechat', wxHtml])).stdout)
    assert.equal(wxOut.ok, true)
    assert.equal(wxOut.title, '公众号架构深度解析')
    assert.equal(wxOut.author, '技术观察')
    assert.equal(wxOut.images.length, 1)
    assert.deepEqual(wxOut.githubLinks, ['https://github.com/acme/demo-repo'])

    const wxCap = path.join(work, 'wx-cap.html')
    await fs.writeFile(wxCap, '<html><body>环境异常，完成验证后即可继续访问 tcaptcha</body></html>', 'utf8')
    await assert.rejects(
      () => execFile('node', [cliPath, '--fixture', 'wechat', wxCap]),
      (err) => JSON.parse(err.stdout).blocked === 'captcha',
    )

    // 4. douyin (video + skeleton)
    const dyHtml = path.join(work, 'dy.html')
    await fs.writeFile(
      dyHtml,
      `<script>window._ROUTER_DATA = ${JSON.stringify({
        loaderData: {
          'video_(id)/page': {
            videoInfoRes: {
              item_list: [{
                desc: '三分钟看懂本地工作流',
                author: { nickname: '效率博主' },
                video: { play_addr: { uri: 'v0200fg10000abc', url_list: ['https://v.example.com/playwm/1.mp4'] } },
              }],
            },
          },
        },
      })};</script>`,
      'utf8',
    )
    const dyOut = JSON.parse((await execFile('node', [cliPath, '--fixture', 'douyin', dyHtml])).stdout)
    assert.equal(dyOut.ok, true)
    assert.equal(dyOut.title, '三分钟看懂本地工作流')
    assert.equal(dyOut.author, '效率博主')
    assert.ok(dyOut.videoUrls.some((u) => u.includes('video_id=v0200fg10000abc')))

    const dySkel = path.join(work, 'dy-skel.html')
    await fs.writeFile(dySkel, `<script>window._ROUTER_DATA = {"loaderData":{"video_(id)/page":{}}};</script>`, 'utf8')
    await assert.rejects(
      () => execFile('node', [cliPath, '--fixture', 'douyin', dySkel]),
      (err) => JSON.parse(err.stdout).blocked === 'rate_limited',
    )

    // 5. webpage + --out writes note.md & metadata.json
    const webHtml = path.join(work, 'web.html')
    const outDir = path.join(work, 'archive')
    await fs.writeFile(
      webHtml,
      `<html><head><title>开源工具评测</title></head><body><article><p>项目地址：<a href="https://github.com/example/toolkit">toolkit</a></p></article></body></html>`,
      'utf8',
    )
    const webOut = JSON.parse((await execFile('node', [cliPath, '--fixture', 'webpage', webHtml, '--out', outDir])).stdout)
    assert.equal(webOut.ok, true)
    assert.equal(webOut.title, '开源工具评测')
    assert.deepEqual(webOut.githubLinks, ['https://github.com/example/toolkit'])
    assert.ok(existsSync(path.join(outDir, 'note.md')))
    assert.ok(existsSync(path.join(outDir, 'metadata.json')))
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('bundled ios-preflight-check and subagent-scaffold CLIs work end-to-end', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-clis-'))
  try {
    const store = new SubagentsStore(path.join(work, 'store'))
    const items = await store.list()

    // 1. ios-preflight-check doctor + Swift footgun scan
    const iosCli = items.find((i) => i.slug === 'ios-dev')?.tools.find((t) => t.name === 'ios-preflight-check')?.path
    assert.ok(iosCli && existsSync(iosCli))
    const doctorOut = JSON.parse((await execFile('node', [iosCli, 'doctor'])).stdout)
    assert.equal(typeof doctorOut.tools.swift.available, 'boolean')

    const cleanSwiftDir = path.join(work, 'clean-ios')
    await fs.mkdir(cleanSwiftDir, { recursive: true })
    await fs.writeFile(
      path.join(cleanSwiftDir, 'Safe.swift'),
      'func connect(url: URL) {\n  guard let scheme = url.scheme, scheme == "ws" || scheme == "wss" else { return }\n  _ = URLSession.shared.webSocketTask(with: url)\n}\n',
      'utf8',
    )
    const cleanScan = JSON.parse((await execFile('node', [iosCli, cleanSwiftDir])).stdout)
    assert.equal(cleanScan.ok, true)
    assert.equal(cleanScan.count, 0)

    const riskySwiftDir = path.join(work, 'risky-ios')
    await fs.mkdir(riskySwiftDir, { recursive: true })
    await fs.writeFile(
      path.join(riskySwiftDir, 'Risky.swift'),
      'let u = URL(string: "https://example.com")!\nlet p = "/Users/demo/secret"\n_ = URLSession.shared.webSocketTask(with: u)\nfatalError("boom")\n',
      'utf8',
    )
    await assert.rejects(
      () => execFile('node', [iosCli, riskySwiftDir]),
      (err) => {
        const out = JSON.parse(err.stdout)
        const rules = new Set(out.findings.map((f) => f.rule))
        return out.ok === false
          && rules.has('force-unwrap-url')
          && rules.has('hardcoded-user-path')
          && rules.has('websocket-missing-scheme-guard')
          && rules.has('fatal-error-in-prod')
      },
    )

    // 2. subagent-scaffold init + validate
    const scaffoldCli = items.find((i) => i.slug === 'subagent-creator')?.tools.find((t) => t.name === 'subagent-scaffold')?.path
    assert.ok(scaffoldCli && existsSync(scaffoldCli))
    const outRoot = path.join(work, 'scaffolded')
    const initOut = JSON.parse((await execFile('node', [
      scaffoldCli, 'init', 'sql-reviewer',
      '--name', 'SQL Reviewer',
      '--zh', 'SQL 审查员',
      '--desc', '审查慢查询与索引设计',
      '--out', outRoot,
    ])).stdout)
    assert.equal(initOut.ok, true)
    assert.equal(initOut.slug, 'sql-reviewer')

    const validOut = JSON.parse((await execFile('node', [scaffoldCli, 'validate', initOut.dir])).stdout)
    assert.equal(validOut.ok, true)
    assert.deepEqual(validOut.issues, [])

    // Injecting a hardcoded personal path fails validation
    await fs.writeFile(path.join(initOut.dir, 'leak.txt'), '/Users/demo/private.key', 'utf8')
    await assert.rejects(
      () => execFile('node', [scaffoldCli, 'validate', initOut.dir]),
      (err) => JSON.parse(err.stdout).issues.some((i) => i.startsWith('leak:hardcoded-user-path')),
    )
    // 3. sanitize-text CLI redacts secrets, paths, emails, phones, private IPs, and custom words
    const sanitizeCli = items.find((i) => i.slug === 'sanitizer')?.tools.find((t) => t.name === 'sanitize-text')?.path
    assert.ok(sanitizeCli && existsSync(sanitizeCli))
    const sample = 'Error at /Users/alice/work/app.ts key=sk-1234567890abcdef123456 email=alice@corp.com phone=13800138000 ip=100.64.12.34 project=SecretProj'
    const sanOut = JSON.parse((await execFile('node', [
      sanitizeCli, '--text', sample, '--redact-words', 'SecretProj', '--json',
    ])).stdout)
    assert.equal(sanOut.ok, true)
    assert.ok(sanOut.redactionCount >= 6)
    assert.equal(sanOut.redactedText.includes('alice'), false)
    assert.equal(sanOut.redactedText.includes('sk-123456'), false)
    assert.equal(sanOut.redactedText.includes('13800138000'), false)
    assert.equal(sanOut.redactedText.includes('100.64.12.34'), false)
    assert.equal(sanOut.redactedText.includes('SecretProj'), false)
    assert.ok(sanOut.redactedText.includes('/Users/<USER>/'))
    assert.ok(sanOut.redactedText.includes('[REDACTED_SECRET]'))
    assert.ok(sanOut.redactedText.includes('[REDACTED_EMAIL]'))
    assert.ok(sanOut.redactedText.includes('[REDACTED_PHONE]'))
    assert.ok(sanOut.redactedText.includes('[REDACTED_PRIVATE_IP]'))
    assert.ok(sanOut.redactedText.includes('[REDACTED_TERM]'))
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('plugin/lib/subagents*.js, link-parse-script.js, subagent-cli-scripts.js, and subagent-feedback.js contain zero personal paths or hardcoded secrets', async () => {
  const forbidden = /\/Users\/[a-zA-Z0-9._-]+\/|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}/i
  for (const rel of ['../lib/subagents.js', '../lib/subagent-builtins.js', '../lib/link-parse-script.js', '../lib/subagent-cli-scripts.js', '../lib/subagent-feedback.js']) {
    const fileUrl = new URL(rel, import.meta.url)
    const content = await fs.readFile(fileUrl, 'utf8')
    assert.equal(forbidden.test(content), false, `Forbidden token found in ${rel}`)
  }
})
