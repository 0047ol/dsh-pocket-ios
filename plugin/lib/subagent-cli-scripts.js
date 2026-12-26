/**
 * subagent-cli-scripts.js — 内置子智能体配套零依赖 CLI 脚本模板（`ios-preflight-check` 与 `subagent-scaffold`）。
 * 严格保持 100% 通用：不含任何私有产品名、个人姓名、邮箱或私有路径。
 */

export const IOS_PREFLIGHT_CHECK_SCRIPT = `#!/usr/bin/env node
/**
 * ios-preflight-check — 零依赖 iOS / Swift 静态安全与常见坑位预检 CLI。
 * 用法：
 *   node ios-preflight-check.mjs doctor
 *   node ios-preflight-check.mjs <projectDir>
 * 退出码：0 = 无发现项；1 = 存在潜在问题。
 */
import fs from 'node:fs'
import path from 'node:path'

const IGNORE_DIRS = new Set(['.git', '.build', 'DerivedData', 'Pods', 'Carthage', 'node_modules', 'build'])
const MAX_FILE_BYTES = 512 * 1024

function probeCommand(cmd) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const full = path.join(dir, cmd)
    try {
      const st = fs.statSync(full)
      if (!st.isFile()) continue
      fs.accessSync(full, fs.constants.X_OK)
      return full
    } catch { /* next */ }
  }
  return null
}

function isTestFile(relPath) {
  return /(?:^|\\/)[^/]*Tests(?:\\/|$)|Tests\\.swift$/i.test(relPath)
}

function scanSwiftDir(rootDir) {
  const findings = []
  function walk(dir) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (IGNORE_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.swift')) continue
      try {
        const st = fs.statSync(full)
        if (st.size > MAX_FILE_BYTES) continue
        const text = fs.readFileSync(full, 'utf8')
        const rel = path.relative(rootDir, full)
        const testFile = isTestFile(rel)
        const lines = text.split(/\\r?\\n/)
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]
          const trimmed = line.trim()
          if (trimmed.startsWith('//')) continue

          if (/\\/Users\\/[A-Za-z0-9._-]+\\//.test(line)) {
            findings.push({ file: rel, line: i + 1, rule: 'hardcoded-user-path', snippet: trimmed.slice(0, 100) })
          }
          if (/URL\\s*\\(\\s*string\\s*:[^)]+\\)\\s*!/.test(line) && !testFile) {
            findings.push({ file: rel, line: i + 1, rule: 'force-unwrap-url', snippet: trimmed.slice(0, 100) })
          }
          if (/\\bfatalError\\s*\\(/.test(line) && !testFile) {
            findings.push({ file: rel, line: i + 1, rule: 'fatal-error-in-prod', snippet: trimmed.slice(0, 100) })
          }
          if (/\\.webSocketTask\\s*\\(\\s*with\\s*:/.test(line)) {
            const contextWindow = lines.slice(Math.max(0, i - 8), i + 1).join('\\n')
            const hasSchemeGuard = /scheme/.test(contextWindow) && /"ws"|"wss"/.test(contextWindow)
            if (!hasSchemeGuard) {
              findings.push({ file: rel, line: i + 1, rule: 'websocket-missing-scheme-guard', snippet: trimmed.slice(0, 100) })
            }
          }
        }
      } catch { /* skip unreadable */ }
    }
  }
  walk(rootDir)
  return findings
}

const arg = process.argv[2]
if (arg === 'doctor') {
  const tools = {}
  for (const name of ['xcodebuild', 'swift', 'xcrun']) {
    const p = probeCommand(name)
    tools[name] = { available: Boolean(p), path: p }
  }
  console.log(JSON.stringify({ ok: Boolean(tools.swift.available), tools }, null, 2))
  process.exit(0)
}

if (!arg) {
  console.error('Usage: node ios-preflight-check.mjs <projectDir> | doctor')
  process.exit(2)
}

const target = path.resolve(arg)
const findings = scanSwiftDir(target)
const ok = findings.length === 0
console.log(JSON.stringify({ ok, target, count: findings.length, findings: findings.slice(0, 50) }, null, 2))
process.exit(ok ? 0 : 1)
`

export const SUBAGENT_SCAFFOLD_SCRIPT = `#!/usr/bin/env node
/**
 * subagent-scaffold — 零依赖子智能体标准能力包脚手架与合规校验 CLI。
 * 用法：
 *   node subagent-scaffold.mjs init <slug> --name "<EN>" --zh "<ZH>" --desc "<desc>" [--out <dir>]
 *   node subagent-scaffold.mjs validate <bundleDir>
 */
import fs from 'node:fs/promises'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const SLUG_RE = /^[a-z][a-z0-9-]{0,31}$/
const SECRET_PATTERNS = [
  { label: 'hardcoded-user-path', re: /\\/Users\\/[A-Za-z0-9._-]+\\// },
  { label: 'github-pat', re: /\\bgh[pousr]_[A-Za-z0-9_]{20,}\\b/ },
  { label: 'api-secret-key', re: /\\bsk-[A-Za-z0-9_-]{20,}\\b/ },
  { label: 'aws-access-key', re: /\\bAKIA[0-9A-Z]{16}\\b/ },
  { label: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
]

function parseArgs(argv) {
  const cmd = argv[0] || ''
  const target = argv[1] || ''
  const flags = {}
  for (let i = 2; i < argv.length; i++) {
    if (argv[i].startsWith('--') && argv[i + 1] !== undefined) {
      flags[argv[i].slice(2)] = argv[++i]
    }
  }
  return { cmd, target, flags }
}

async function runInit(slug, flags) {
  const cleanSlug = String(slug || '').trim().toLowerCase()
  if (!SLUG_RE.test(cleanSlug) || cleanSlug === 'lead') {
    console.log(JSON.stringify({ ok: false, error: 'invalid-slug' }, null, 2))
    process.exit(1)
  }
  const enName = String(flags.name || cleanSlug).trim()
  const zhName = String(flags.zh || enName).trim()
  const desc = String(flags.desc || \`Custom subagent for \${enName}\`).trim()
  const baseOut = path.resolve(flags.out || '.')
  const rootDir = path.join(baseOut, cleanSlug)
  const pluginDir = path.join(rootDir, 'plugin', cleanSlug)
  const skillName = \`\${cleanSlug}-sop\`

  await fs.mkdir(path.join(pluginDir, 'agents'), { recursive: true })
  await fs.mkdir(path.join(pluginDir, 'skills', skillName), { recursive: true })

  const pluginJson = {
    name: cleanSlug,
    builtin: false,
    displayName: { zh: zhName, en: enName },
    version: '1.0.0',
    description: desc,
    descriptionI18n: { zh: desc, en: desc },
    suggestedPrompts: [\`Use @\${cleanSlug} to handle this task\`],
  }
  await fs.writeFile(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2) + '\\n', 'utf8')

  const agentMd = [
    '---',
    \`name: \${JSON.stringify(enName)}\`,
    \`slug: \${cleanSlug}\`,
    \`description: \${JSON.stringify(desc)}\`,
    'readonly: false',
    '---',
    '',
    \`# \${enName}\`,
    '',
    '## Role & Boundaries',
    \`- Core scope: \${desc}\`,
    '- Keep changes minimal, verifiable, and strictly within scope.',
    '',
  ].join('\\n')
  await fs.writeFile(path.join(pluginDir, 'agents', \`\${cleanSlug}.md\`), agentMd, 'utf8')

  const skillMd = [
    '---',
    \`name: \${skillName}\`,
    \`description: Standard operating procedure for \${enName}\`,
    '---',
    '',
    \`# \${enName} SOP\`,
    '',
    '## Checklist',
    '1. Clarify inputs, constraints, and expected deliverable.',
    '2. Execute using minimal, deterministic steps.',
    '3. Verify outputs before returning.',
    '',
  ].join('\\n')
  await fs.writeFile(path.join(pluginDir, 'skills', skillName, 'SKILL.md'), skillMd, 'utf8')

  const installMd = [
    \`# \${enName} (@\${cleanSlug})\`,
    '',
    '## Usage',
    '- Invoke with @' + cleanSlug + ' in any conversation.',
    '',
  ].join('\\n')
  await fs.writeFile(path.join(rootDir, 'INSTALL.md'), installMd, 'utf8')

  console.log(JSON.stringify({ ok: true, slug: cleanSlug, dir: rootDir }, null, 2))
  process.exit(0)
}

async function runValidate(bundleDir) {
  const target = path.resolve(bundleDir || '')
  const issues = []
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    console.log(JSON.stringify({ ok: false, target, issues: ['bundle-dir-not-found'] }, null, 2))
    process.exit(1)
  }

  const pluginRoot = path.join(target, 'plugin')
  let pluginSubdir = null
  if (existsSync(pluginRoot)) {
    const subs = readdirSync(pluginRoot, { withFileTypes: true }).filter((e) => e.isDirectory())
    if (subs.length > 0) pluginSubdir = path.join(pluginRoot, subs[0].name)
  }
  if (!pluginSubdir) {
    issues.push('missing-plugin-subdir')
  } else {
    const pluginJsonPath = path.join(pluginSubdir, 'plugin.json')
    if (!existsSync(pluginJsonPath)) {
      issues.push('missing-plugin-json')
    } else {
      try {
        const meta = JSON.parse(await fs.readFile(pluginJsonPath, 'utf8'))
        if (!meta.name || !SLUG_RE.test(meta.name)) issues.push('invalid-plugin-json-name')
        if (!meta.version) issues.push('missing-plugin-json-version')
        if (!meta.displayName) issues.push('missing-plugin-json-displayName')
      } catch {
        issues.push('invalid-plugin-json-syntax')
      }
    }

    const agentsDir = path.join(pluginSubdir, 'agents')
    const agentFiles = existsSync(agentsDir)
      ? readdirSync(agentsDir).filter((f) => f.endsWith('.md'))
      : []
    if (agentFiles.length === 0) {
      issues.push('missing-agent-md')
    } else {
      const raw = await fs.readFile(path.join(agentsDir, agentFiles[0]), 'utf8')
      if (!/^---\\n[\\s\\S]*?\\n---/.test(raw)) issues.push('agent-md-missing-frontmatter')
    }

    const skillsDir = path.join(pluginSubdir, 'skills')
    const skillDirs = existsSync(skillsDir)
      ? readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory())
      : []
    const hasSkill = skillDirs.some((d) => existsSync(path.join(skillsDir, d.name, 'SKILL.md')))
    if (!hasSkill) issues.push('missing-skill-md')
  }

  // Check executable bit on cli/*/bin/*
  const cliRoot = path.join(target, 'cli')
  if (existsSync(cliRoot)) {
    for (const pkg of readdirSync(cliRoot, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue
      const binDir = path.join(cliRoot, pkg.name, 'bin')
      if (!existsSync(binDir)) continue
      for (const f of readdirSync(binDir, { withFileTypes: true })) {
        if (!f.isFile()) continue
        const full = path.join(binDir, f.name)
        const mode = statSync(full).mode
        if ((mode & 0o111) === 0) issues.push(\`cli-not-executable:\${f.name}\`)
      }
    }
  }

  // Secret / personal path leak scan
  async function scanLeaks(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await scanLeaks(full)
      } else if (entry.isFile()) {
        const text = await fs.readFile(full, 'utf8').catch(() => '')
        for (const { label, re } of SECRET_PATTERNS) {
          if (re.test(text)) issues.push(\`leak:\${label}:\${path.relative(target, full)}\`)
        }
      }
    }
  }
  await scanLeaks(target)

  const ok = issues.length === 0
  console.log(JSON.stringify({ ok, target, issues }, null, 2))
  process.exit(ok ? 0 : 1)
}

const { cmd, target, flags } = parseArgs(process.argv.slice(2))
if (cmd === 'init') {
  runInit(target, flags)
} else if (cmd === 'validate') {
  runValidate(target)
} else {
  console.error('Usage: node subagent-scaffold.mjs init <slug> --name "<EN>" --zh "<ZH>" --desc "<desc>" [--out <dir>] | validate <bundleDir>')
  process.exit(2)
}
`

export const SANITIZE_TEXT_SCRIPT = `#!/usr/bin/env node
/**
 * sanitize-text — 零依赖确定性隐私脱敏 CLI。
 * 用法：
 *   node sanitize-text.mjs <file> [--out <file>] [--redact-words w1,w2] [--json]
 *   node sanitize-text.mjs --text "..." [--redact-words w1,w2]
 *   echo "..." | node sanitize-text.mjs --stdin
 */
import fs from 'node:fs/promises'
import path from 'node:path'

function escapeRegex(str) {
  return String(str).replace(/[.*+?^$()|[\\]\\\\{}]/g, '\\\\$&')
}

const RULES = [
  {
    category: 'secret',
    replacement: '[REDACTED_SECRET]',
    re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\\s\\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  },
  {
    category: 'secret',
    replacement: '[REDACTED_SECRET]',
    re: /\\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\\b/g,
  },
  {
    category: 'secret',
    replacement: 'Bearer [REDACTED_SECRET]',
    re: /\\bBearer\\s+[A-Za-z0-9._-]{16,}\\b/gi,
  },
  {
    category: 'user_path',
    replacement: '/Users/<USER>/',
    re: /\\/Users\\/[A-Za-z0-9._-]+\\//g,
  },
  {
    category: 'user_path',
    replacement: '/home/<USER>/',
    re: /\\/home\\/[A-Za-z0-9._-]+\\//g,
  },
  {
    category: 'user_path',
    replacement: 'C:\\\\Users\\\\<USER>\\\\',
    re: /C:\\\\Users\\\\[A-Za-z0-9._-]+\\\\/gi,
  },
  {
    category: 'email',
    replacement: '[REDACTED_EMAIL]',
    re: /\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b/g,
  },
  {
    category: 'phone',
    replacement: '[REDACTED_PHONE]',
    re: /(?<!\\d)1[3-9]\\d{9}(?!\\d)/g,
  },
  {
    category: 'private_ip',
    replacement: '[REDACTED_PRIVATE_IP]',
    re: /\\b(?:10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3})\\b/g,
  },
]

function sanitizeText(input, extraWords = []) {
  let text = String(input ?? '')
  let redactionCount = 0
  const categories = {}
  const apply = (re, rep, cat) => {
    text = text.replace(re, () => {
      redactionCount += 1
      categories[cat] = (categories[cat] || 0) + 1
      return rep
    })
  }
  for (const r of RULES) apply(new RegExp(r.re.source, r.re.flags), r.replacement, r.category)
  for (const w of extraWords) {
    const clean = String(w ?? '').trim()
    if (clean.length < 2) continue
    apply(new RegExp(escapeRegex(clean), 'gi'), '[REDACTED_TERM]', 'custom_term')
  }
  return { ok: true, redactionCount, categories, redactedText: text }
}

function parseArgs(argv) {
  const opts = { file: null, out: null, text: null, stdin: false, words: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out' && argv[i + 1]) opts.out = argv[++i]
    else if (a === '--text' && argv[i + 1] !== undefined) opts.text = argv[++i]
    else if (a === '--redact-words' && argv[i + 1]) opts.words = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--stdin') opts.stdin = true
    else if (a === '--json') { /* default JSON */ }
    else if (!a.startsWith('-') && !opts.file) opts.file = a
  }
  return opts
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  let raw = ''
  if (opts.text !== null) raw = opts.text
  else if (opts.stdin) raw = await readStdin()
  else if (opts.file) raw = await fs.readFile(path.resolve(opts.file), 'utf8')
  else {
    console.error('Usage: node sanitize-text.mjs <file> [--out <file>] [--redact-words w1,w2] [--json] | --text "..." | --stdin')
    process.exit(2)
  }

  const res = sanitizeText(raw, opts.words)
  if (opts.out) {
    await fs.writeFile(path.resolve(opts.out), res.redactedText, 'utf8')
  }
  console.log(JSON.stringify(res, null, 2))
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: String(err?.message ?? err) }, null, 2))
  process.exit(1)
})
`

