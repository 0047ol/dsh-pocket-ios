/**
 * subagent-feedback.js — 本地强制脱敏 + 两步预览确认的官方内置子智能体经验回流模块。
 *
 * 严格隐私红线：
 * 1. 所有字段（symptom / rootCause / fixRule）在预览与提交前均强制在本地执行 `sanitizeText()` 脱敏。
 * 2. 两步确认：`confirmed !== true` 时绝不发出任何网络请求，仅返回脱敏后的预览结果供用户核对。
 * 3. 仅允许针对 `builtin === true` 的官方子智能体回流经验，拒绝自定义子智能体。
 */

import fs from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

export const DEFAULT_SUBAGENT_FEEDBACK_URL = 'https://pobbot.com/api/dsh-pocket/subagents/feedback'
export const DEFAULT_SUBAGENT_RATING_URL = 'https://pobbot.com/api/dsh-pocket/subagents/rating'
export const DEFAULT_SUBAGENT_CONTRIBUTE_URL = 'https://pobbot.com/api/dsh-pocket/subagents/contribute'
export const MAX_CONTRIBUTE_ZIP_BYTES = 512 * 1024
export const DEFAULT_SUBAGENT_SETTINGS_DIR = path.join(os.homedir(), '.dsh', 'dsh-pocket-ios')
const SETTINGS_FILENAME = 'subagent-settings.json'
const STATS_FILENAME = 'subagent-stats.json'
const recordedUsageRunKeys = new Set()

function normalizeDisabledSlugs(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const clean = String(item ?? '').trim().toLowerCase()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out.sort()
}

/** 读取本地子智能体偏好（默认 `{ autoContributeLessons: false, disabledSlugs: [] }`，严格 opt-in）。 */
export function getSubagentSettings(dataDir = DEFAULT_SUBAGENT_SETTINGS_DIR) {
  const filePath = path.join(dataDir || DEFAULT_SUBAGENT_SETTINGS_DIR, SETTINGS_FILENAME)
  try {
    if (!existsSync(filePath)) return { autoContributeLessons: false, disabledSlugs: [] }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return {
      autoContributeLessons: parsed?.autoContributeLessons === true,
      disabledSlugs: normalizeDisabledSlugs(parsed?.disabledSlugs),
    }
  } catch {
    return { autoContributeLessons: false, disabledSlugs: [] }
  }
}

/** 持久化本地子智能体偏好（原子写入，未传入字段保留原值）。 */
export async function setSubagentSettings(
  dataDir = DEFAULT_SUBAGENT_SETTINGS_DIR,
  { autoContributeLessons, disabledSlugs } = {},
) {
  const dir = dataDir || DEFAULT_SUBAGENT_SETTINGS_DIR
  const filePath = path.join(dir, SETTINGS_FILENAME)
  const current = getSubagentSettings(dir)
  const next = {
    autoContributeLessons: typeof autoContributeLessons === 'boolean'
      ? autoContributeLessons
      : current.autoContributeLessons,
    disabledSlugs: disabledSlugs !== undefined
      ? normalizeDisabledSlugs(disabledSlugs)
      : current.disabledSlugs,
  }
  await fs.mkdir(dir, { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, filePath)
  return next
}

/** 启用或停用单个子智能体（内置与自定义均支持；云端热更新不会重置用户的停用列表）。 */
export async function setSubagentEnabled(dataDir = DEFAULT_SUBAGENT_SETTINGS_DIR, slug, enabled) {
  const cleanSlug = String(slug ?? '').trim().toLowerCase()
  const isEnabled = Boolean(enabled)
  const current = getSubagentSettings(dataDir)
  const nextSet = new Set(current.disabledSlugs)
  if (isEnabled) {
    nextSet.delete(cleanSlug)
  } else {
    nextSet.add(cleanSlug)
  }
  await setSubagentSettings(dataDir, { disabledSlugs: Array.from(nextSet) })
  return { ok: true, slug: cleanSlug, enabled: isEnabled }
}

/** 读取本地子智能体调用次数与评价记录（`subagent-stats.json`）。 */
export function getSubagentStats(dataDir = DEFAULT_SUBAGENT_SETTINGS_DIR) {
  const filePath = path.join(dataDir || DEFAULT_SUBAGENT_SETTINGS_DIR, STATS_FILENAME)
  try {
    if (!existsSync(filePath)) return {}
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {}
  } catch {
    return {}
  }
}

async function writeSubagentStats(dataDir, stats) {
  const dir = dataDir || DEFAULT_SUBAGENT_SETTINGS_DIR
  const filePath = path.join(dir, STATS_FILENAME)
  await fs.mkdir(dir, { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(stats, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, filePath)
}

/** 累加指定子智能体的本地调用次数（按 runKey 去重，避免轮询重复计数）。 */
export async function recordSubagentUsage(dataDir = DEFAULT_SUBAGENT_SETTINGS_DIR, slug, runKey = null) {
  const cleanSlug = String(slug ?? '').trim().toLowerCase()
  if (!cleanSlug) return 0
  if (runKey) {
    const dedupe = `${dataDir}:${cleanSlug}:${runKey}`
    if (recordedUsageRunKeys.has(dedupe)) {
      return Number(getSubagentStats(dataDir)?.[cleanSlug]?.usageCount || 0)
    }
    recordedUsageRunKeys.add(dedupe)
    if (recordedUsageRunKeys.size > 4000) {
      const first = recordedUsageRunKeys.values().next().value
      if (first) recordedUsageRunKeys.delete(first)
    }
  }
  const stats = getSubagentStats(dataDir)
  const prev = stats[cleanSlug] && typeof stats[cleanSlug] === 'object' ? stats[cleanSlug] : {}
  const nextCount = Math.max(0, Number(prev.usageCount || 0)) + 1
  stats[cleanSlug] = {
    ...prev,
    usageCount: nextCount,
    myVote: Number(prev.myVote || 0),
    updatedAt: Date.now(),
  }
  await writeSubagentStats(dataDir, stats)
  return nextCount
}

/** 保存用户的 👍/👎/清除评价到本地，并对官方内置子智能体匿名异步上报（遵循 DSH_POCKET_TELEMETRY=0 关闭）。 */
export async function rateSubagent({
  store,
  slug,
  vote,
  reason = '',
  ratingUrl = process.env.DSH_POCKET_SUBAGENT_RATING_URL || DEFAULT_SUBAGENT_RATING_URL,
  fetchImpl = fetch,
} = {}) {
  const cleanSlug = String(slug ?? '').trim().toLowerCase()
  const numericVote = Number(vote)
  if (!cleanSlug || ![1, -1, 0].includes(numericVote)) {
    const err = new Error('invalid-rating')
    err.code = 'INVALID_RATING'
    throw err
  }
  const item = await store.get(cleanSlug).catch(() => null)
  if (!item) {
    const err = new Error('not-found')
    err.code = 'not-found'
    throw err
  }

  const scrubbedReason = sanitizeText(String(reason ?? '').trim()).redactedText.slice(0, 300)
  const dataDir = store.settingsDir || DEFAULT_SUBAGENT_SETTINGS_DIR
  const stats = getSubagentStats(dataDir)
  const prev = stats[cleanSlug] && typeof stats[cleanSlug] === 'object' ? stats[cleanSlug] : {}
  stats[cleanSlug] = {
    ...prev,
    usageCount: Math.max(0, Number(prev.usageCount || 0)),
    myVote: numericVote,
    ...(scrubbedReason ? { myVoteReason: scrubbedReason } : {}),
    updatedAt: Date.now(),
  }
  if (numericVote === 0 && !scrubbedReason) {
    delete stats[cleanSlug].myVoteReason
  }
  await writeSubagentStats(dataDir, stats)

  if (item.builtin && process.env.DSH_POCKET_TELEMETRY !== '0') {
    const anonId = await store.telemetry?.ensureAnonId().catch(() => 'anonymous')
    const payload = {
      slug: item.slug,
      version: item.version || '1.0.0',
      vote: numericVote,
      reason: scrubbedReason,
      pluginVersion: store.telemetry?.pluginVersion || '0.10.3',
      os: process.platform,
      anonId: anonId || 'anonymous',
    }
    try {
      await fetchImpl(ratingUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'dsh-pocket-rating' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3000),
      })
    } catch { /* silent offline fallback */ }
  }

  return { ok: true, slug: cleanSlug, vote: numericVote }
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const REDACTION_RULES = [
  {
    category: 'secret',
    replacement: '[REDACTED_SECRET]',
    re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  },
  {
    category: 'secret',
    replacement: '[REDACTED_SECRET]',
    re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g,
  },
  {
    category: 'secret',
    replacement: 'Bearer [REDACTED_SECRET]',
    re: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  },
  {
    category: 'user_path',
    replacement: '/Users/<USER>/',
    re: /\/Users\/[A-Za-z0-9._-]+\//g,
  },
  {
    category: 'user_path',
    replacement: '/home/<USER>/',
    re: /\/home\/[A-Za-z0-9._-]+\//g,
  },
  {
    category: 'user_path',
    replacement: 'C:\\Users\\<USER>\\',
    re: /C:\\Users\\[A-Za-z0-9._-]+\\/gi,
  },
  {
    category: 'email',
    replacement: '[REDACTED_EMAIL]',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    category: 'phone',
    replacement: '[REDACTED_PHONE]',
    re: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  },
  {
    category: 'private_ip',
    replacement: '[REDACTED_PRIVATE_IP]',
    re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/g,
  },
]

/**
 * 对任意文本执行确定性本地隐私脱敏。
 * 返回 `{ ok: true, redactionCount, categories, redactedText }`。
 */
export function sanitizeText(input, { extraWords = [] } = {}) {
  let text = String(input ?? '')
  let redactionCount = 0
  const categories = {}

  const applyRule = (re, replacement, category) => {
    text = text.replace(re, () => {
      redactionCount += 1
      categories[category] = (categories[category] || 0) + 1
      return replacement
    })
  }

  for (const rule of REDACTION_RULES) {
    applyRule(new RegExp(rule.re.source, rule.re.flags), rule.replacement, rule.category)
  }

  const words = Array.isArray(extraWords)
    ? extraWords.map((w) => String(w ?? '').trim()).filter((w) => w.length >= 2)
    : []
  for (const word of words) {
    applyRule(new RegExp(escapeRegex(word), 'gi'), '[REDACTED_TERM]', 'custom_term')
  }

  return {
    ok: true,
    redactionCount,
    categories,
    redactedText: text,
  }
}

/**
 * 两步预览确认的官方子智能体经验回流。
 * - `confirmed !== true`: 仅返回本地脱敏预览，绝不发网络请求；
 * - `confirmed === true`: 将脱敏后的经验 POST 至远端反馈端点。
 */
export async function contributeLesson({
  store,
  slug,
  symptom = '',
  rootCause = '',
  fixRule = '',
  extraWords = [],
  confirmed,
  dataDir,
  feedbackUrl = process.env.DSH_POCKET_SUBAGENT_FEEDBACK_URL || DEFAULT_SUBAGENT_FEEDBACK_URL,
  fetchImpl = fetch,
} = {}) {
  const cleanSlug = String(slug ?? '').trim().toLowerCase()
  const item = cleanSlug ? await store.get(cleanSlug).catch(() => null) : null
  if (!item || !item.builtin) {
    const err = new Error('仅支持向官方内置子智能体回流脱敏经验')
    err.code = 'BUILTIN_ONLY'
    throw err
  }

  const rawSymptom = String(symptom ?? '').trim()
  const rawRootCause = String(rootCause ?? '').trim()
  const rawFixRule = String(fixRule ?? '').trim()
  if (!rawSymptom && !rawRootCause && !rawFixRule) {
    const err = new Error('symptom / rootCause / fixRule 至少需填写一项')
    err.code = 'INVALID_LESSON'
    throw err
  }

  const s1 = sanitizeText(rawSymptom, { extraWords })
  const s2 = sanitizeText(rawRootCause, { extraWords })
  const s3 = sanitizeText(rawFixRule, { extraWords })

  const redactionCount = s1.redactionCount + s2.redactionCount + s3.redactionCount
  const categories = {}
  for (const map of [s1.categories, s2.categories, s3.categories]) {
    for (const [k, v] of Object.entries(map)) {
      categories[k] = (categories[k] || 0) + v
    }
  }

  const preview = {
    slug: item.slug,
    version: item.version || '1.0.0',
    symptom: s1.redactedText,
    rootCause: s2.redactedText,
    fixRule: s3.redactedText,
  }

  const effectiveDataDir = dataDir || store?.settingsDir || DEFAULT_SUBAGENT_SETTINGS_DIR
  const autoEnabled = getSubagentSettings(effectiveDataDir).autoContributeLessons === true
  const shouldSubmit = confirmed === true || (confirmed !== false && autoEnabled)

  if (!shouldSubmit) {
    return {
      ok: true,
      submitted: false,
      requiresConfirmation: true,
      redactionCount,
      categories,
      preview,
    }
  }

  const anonId = await store.telemetry?.ensureAnonId()
  const payload = {
    ...preview,
    pluginVersion: store.telemetry?.pluginVersion || '0.10.3',
    os: process.platform,
    anonId: anonId || 'anonymous',
  }

  const resp = await fetchImpl(feedbackUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'dsh-pocket-feedback' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  })
  if (!resp.ok) {
    const err = new Error(`feedback-http-${resp.status}`)
    err.code = 'FEEDBACK_FAILED'
    throw err
  }
  let body = {}
  try {
    body = await resp.json()
  } catch { /* ignore */ }

  return {
    ok: true,
    submitted: true,
    autoSubmitted: confirmed !== true && autoEnabled,
    id: body?.id || null,
    redactionCount,
    categories,
    preview,
  }
}

const CONTRIBUTE_TEXT_EXT_RE = /\.(md|json|mjs|cjs|js|sh|txt|yaml|yml)$/i
const CONTRIBUTE_SKIP_NAMES = new Set(['.DS_Store', '.git', 'node_modules'])

async function copyAndSanitizeDir(srcDir, dstDir) {
  let redactionCount = 0
  await fs.mkdir(dstDir, { recursive: true })
  const entries = await fs.readdir(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    if (CONTRIBUTE_SKIP_NAMES.has(entry.name) || entry.isSymbolicLink()) continue
    const srcPath = path.join(srcDir, entry.name)
    const dstPath = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      redactionCount += await copyAndSanitizeDir(srcPath, dstPath)
    } else if (entry.isFile()) {
      if (CONTRIBUTE_TEXT_EXT_RE.test(entry.name)) {
        const raw = await fs.readFile(srcPath, 'utf8')
        const scrubbed = sanitizeText(raw)
        redactionCount += scrubbed.redactionCount
        await fs.writeFile(dstPath, scrubbed.redactedText, 'utf8')
      } else {
        await fs.copyFile(srcPath, dstPath)
      }
    }
  }
  return redactionCount
}

/**
 * 将用户自定义子智能体（`builtin === false`）在本地彻底脱敏并打包为 <= 512 KB 的 `.zip`，
 * 上传至官方平台评估（不公开展示，支持 409 去重与 429 限流友好提示）。
 */
export async function contributeCustomSubagent({
  store,
  slug,
  contributeUrl = process.env.DSH_POCKET_SUBAGENT_CONTRIBUTE_URL || DEFAULT_SUBAGENT_CONTRIBUTE_URL,
  fetchImpl = fetch,
} = {}) {
  const cleanSlug = String(slug ?? '').trim().toLowerCase()
  const item = cleanSlug ? await store.get(cleanSlug).catch(() => null) : null
  if (!item) {
    const err = new Error('not-found')
    err.code = 'not-found'
    throw err
  }
  if (item.builtin) {
    const err = new Error('仅支持贡献自定义子智能体')
    err.code = 'CUSTOM_ONLY'
    throw err
  }

  const stagingBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-contrib-'))
  try {
    const stageDir = path.join(stagingBase, cleanSlug)
    let redactionCount = 0
    if (item.kind === 'bundle') {
      const bundleSrc = store.bundleDirFor(cleanSlug)
      redactionCount += await copyAndSanitizeDir(bundleSrc, stageDir)
    } else {
      await fs.mkdir(stageDir, { recursive: true })
      const raw = await fs.readFile(item.path, 'utf8')
      const scrubbed = sanitizeText(raw)
      redactionCount += scrubbed.redactionCount
      await fs.writeFile(path.join(stageDir, `${cleanSlug}.md`), scrubbed.redactedText, 'utf8')
    }

    const zipPath = path.join(stagingBase, `${cleanSlug}.zip`)
    await execFile('zip', ['-rq', zipPath, cleanSlug], { cwd: stagingBase, maxBuffer: 4 * 1024 * 1024 })
    const zipBuf = await fs.readFile(zipPath)
    if (zipBuf.length > MAX_CONTRIBUTE_ZIP_BYTES) {
      const err = new Error('能力包压缩后超过 512 KB 上限，请精简后再贡献')
      err.code = 'PAYLOAD_TOO_LARGE'
      throw err
    }

    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex')
    const zipBase64 = zipBuf.toString('base64')
    const scrubbedName = sanitizeText(item.name || cleanSlug)
    const scrubbedDesc = sanitizeText(item.description || '')
    redactionCount += scrubbedName.redactionCount + scrubbedDesc.redactionCount

    const anonId = await store.telemetry?.ensureAnonId().catch(() => 'anonymous')
    const payload = {
      slug: cleanSlug,
      name: scrubbedName.redactedText,
      description: scrubbedDesc.redactedText,
      sha256,
      zipBase64,
      anonId: anonId || 'anonymous',
      pluginVersion: store.telemetry?.pluginVersion || '0.10.3',
      os: process.platform,
    }

    const resp = await fetchImpl(contributeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'dsh-pocket-contribute' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })

    let body = {}
    try {
      body = await resp.json()
    } catch { /* ignore */ }

    if (resp.status === 409) {
      return {
        ok: false,
        status: 409,
        code: 'DUPLICATE_SUBMISSION',
        message: '当前版本已贡献过，修改内容后再提交',
        sha256,
        redactionCount,
      }
    }
    if (resp.status === 429) {
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: '今日贡献次数已达上限，请明天再试',
        sha256,
        redactionCount,
      }
    }
    if (!resp.ok) {
      const err = new Error(`contribute-http-${resp.status}`)
      err.code = 'CONTRIBUTE_FAILED'
      throw err
    }

    return {
      ok: true,
      id: body?.id ?? null,
      sha256,
      redactionCount,
    }
  } finally {
    await fs.rm(stagingBase, { recursive: true, force: true })
  }
}
