/**
 * subagents.js — 子智能体能力包与 Markdown 注册表 + HTTP RPC + 系统提示词 + 原生工具。
 *
 * 存储目录：~/.dsh/dsh-pocket-ios/subagents/
 * 同时支持两种形态（目录能力包优先）：
 *   1. 标准能力包目录：`<slug>/plugin/<slug>/{plugin.json, agents/<slug>.md, skills/<name>/SKILL.md}` + 可选 `cli/` + `INSTALL.md`
 *   2. 扁平 Markdown 文件：`<slug>.md`（完全向后兼容）
 */

import fs from 'node:fs/promises'
import { accessSync, constants as fsConstants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

import {
  BUILT_IN_SUBAGENTS,
  renderBuiltInInstallGuide,
  renderBuiltInPluginJson,
} from './subagent-builtins.js'
import { syncBuiltinSubagentsFromRegistry } from './subagent-registry.js'
import { SubagentTelemetry } from './subagent-telemetry.js'
import {
  sanitizeText,
  contributeLesson,
  contributeCustomSubagent,
  getSubagentSettings,
  setSubagentSettings,
  setSubagentEnabled,
  getSubagentStats,
  recordSubagentUsage,
  rateSubagent,
} from './subagent-feedback.js'

const execFile = promisify(execFileCb)

export {
  BUILT_IN_SUBAGENTS,
  syncBuiltinSubagentsFromRegistry,
  SubagentTelemetry,
  sanitizeText,
  contributeLesson,
  contributeCustomSubagent,
  getSubagentSettings,
  setSubagentSettings,
  setSubagentEnabled,
  getSubagentStats,
  recordSubagentUsage,
  rateSubagent,
}
export const DEFAULT_SUBAGENTS_DIR = path.join(os.homedir(), '.dsh', 'dsh-pocket-ios', 'subagents')
export const DEFAULT_BUILTIN_SUBAGENTS_DIR = path.join(os.homedir(), '.dsh', 'dsh-pocket-ios', 'subagents-builtin')
export const BUILTIN_READONLY_MESSAGE = '内置子智能体为只读，无法修改或删除；如需定制，请新建不同名称的自定义子智能体'
export const MAX_SLUG_LEN = 32
export const SLUG_RE = /^[a-z][a-z0-9-]{0,31}$/

/** 严格校验 slug：小写字母开头，仅含小写字母/数字/连字符，最多 32 位，禁止 `lead`。 */
export function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug) && slug !== 'lead'
}

/** 根据任意名称（支持中文）生成合法的 slug；用于未显式提供 slug 时的兜底。 */
export function slugifyName(name) {
  const raw = String(name ?? '').trim()
  let ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')

  if (!ascii || !/^[a-z]/.test(ascii)) {
    const hash = crypto.createHash('sha1').update(raw || 'agent').digest('hex').slice(0, 6)
    ascii = ascii ? `agent-${ascii}` : `agent-${hash}`
  }

  let clipped = ascii.slice(0, MAX_SLUG_LEN).replace(/-+$/g, '')
  if (!clipped || !/^[a-z]/.test(clipped)) {
    const hash = crypto.createHash('sha1').update(raw || 'agent').digest('hex').slice(0, 6)
    clipped = `agent-${hash}`
  }
  if (clipped === 'lead') clipped = 'agent-lead'
  return clipped
}

function unquoteYamlScalar(raw) {
  const s = String(raw ?? '').trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  return s
}

function quoteYamlScalar(value) {
  const s = String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (!s) return '""'
  if (/[:#[\]{}&*!|>'"%@`\-,?]|^\s|\s$/.test(s)) {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }
  return s
}

function parseYamlBoolean(raw) {
  if (typeof raw === 'boolean') return raw
  const s = String(raw ?? '').trim().toLowerCase()
  return s === 'true' || s === 'yes' || s === '1'
}

function parseYamlInlineList(raw) {
  const s = String(raw ?? '').trim()
  if (!s || s === '[]') return []
  const inner = (s.startsWith('[') && s.endsWith(']')) ? s.slice(1, -1) : s
  return inner
    .split(',')
    .map((item) => unquoteYamlScalar(item).trim())
    .filter(Boolean)
}

function normalizeStringList(items) {
  if (!Array.isArray(items)) return []
  const seen = new Set()
  const out = []
  for (const raw of items) {
    const clean = String(raw ?? '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

/**
 * 解析子智能体 Markdown 文件（支持可选 YAML frontmatter：`name` / `slug` / `description` / `model` / `readonly` / `tools` / `cli`）。
 */
export function parseSubagentMarkdown(rawText, fallbackSlug = '') {
  const text = String(rawText ?? '').replace(/\r\n/g, '\n')
  const meta = {}
  const toolList = []
  let body = text

  const fmMatch = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (fmMatch) {
    const fmLines = fmMatch[1].split('\n')
    let activeListKey = null
    for (const line of fmLines) {
      if (activeListKey && /^\s*-\s+(.+)$/.test(line)) {
        const item = unquoteYamlScalar(line.replace(/^\s*-\s+/, '')).trim()
        if (item) toolList.push(item)
        continue
      }
      activeListKey = null
      const idx = line.indexOf(':')
      if (idx <= 0) continue
      const key = line.slice(0, idx).trim().toLowerCase()
      const rawVal = line.slice(idx + 1).trim()
      if (key === 'tools' || key === 'cli') {
        if (!rawVal) {
          activeListKey = key
        } else {
          toolList.push(...parseYamlInlineList(rawVal))
        }
        continue
      }
      const val = unquoteYamlScalar(rawVal)
      if (key === 'name' || key === 'slug' || key === 'description' || key === 'model' || key === 'readonly') {
        meta[key] = val
      }
    }
    body = text.slice(fmMatch[0].length).replace(/^\n+/, '')
  }

  const slug = fallbackSlug || (isValidSlug(meta.slug) ? meta.slug : '')
  let name = (meta.name || '').trim()
  if (!name) {
    const heading = body.match(/^#\s+(.+)$/m)
    name = heading ? heading[1].trim() : slug
  }

  let description = (meta.description || '').trim()
  if (!description) {
    for (const line of body.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('```') || trimmed === '---') continue
      description = trimmed.replace(/^[-*]\s+/, '').slice(0, 120)
      break
    }
  }

  const model = (meta.model || '').trim() || null
  const readonly = meta.readonly !== undefined ? parseYamlBoolean(meta.readonly) : false

  return {
    slug,
    name: name || slug,
    description,
    model,
    readonly,
    tools: normalizeStringList(toolList),
    content: body.trimEnd(),
  }
}

/** 将 `{ slug, name, description, model, readonly, tools, content }` 序列化为带标准 YAML frontmatter 的 Markdown 文本。 */
export function serializeSubagentMarkdown({
  slug,
  name,
  description = '',
  model = null,
  readonly = false,
  tools = [],
  content = '',
}) {
  const stripped = String(content ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
    .replace(/^\n+/, '')
    .trimEnd()

  const cleanModel = String(model ?? '').trim()
  const cleanTools = normalizeStringList(tools)
  const lines = [
    '---',
    `name: ${quoteYamlScalar(name || slug)}`,
    `slug: ${slug}`,
    `description: ${quoteYamlScalar(description)}`,
  ]
  if (cleanModel) {
    lines.push(`model: ${quoteYamlScalar(cleanModel)}`)
  }
  if (parseYamlBoolean(readonly)) {
    lines.push('readonly: true')
  }
  if (cleanTools.length > 0) {
    lines.push(`tools: [${cleanTools.map(quoteYamlScalar).join(', ')}]`)
  }
  lines.push('---', '')
  if (stripped) {
    lines.push(stripped, '')
  }
  return lines.join('\n')
}

/** 在宿主 PATH 中轻量探测 CLI 命令是否可用（纯 Node 实现，不派生子进程）。 */
export function probeHostTool(name, envPath = process.env.PATH || '') {
  const clean = String(name ?? '').trim()
  if (!clean || clean.includes('/') || clean.includes('\\')) return null
  const dirs = String(envPath).split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const candidate = path.join(dir, clean)
    try {
      const st = statSync(candidate)
      if (!st.isFile()) continue
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // continue
    }
  }
  return null
}

function safeReaddirSync(dirPath) {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return []
  }
}

/** 按优先级定位能力包目录内的 agent Markdown 文件。 */
function resolveBundleAgentMdSync(bundleDir, slug) {
  const preferred = path.join(bundleDir, 'plugin', slug, 'agents', `${slug}.md`)
  if (existsSync(preferred)) return preferred

  // plugin/*/agents/*.md
  const pluginRoot = path.join(bundleDir, 'plugin')
  for (const sub of safeReaddirSync(pluginRoot)) {
    if (!sub.isDirectory()) continue
    const agentsDir = path.join(pluginRoot, sub.name, 'agents')
    const exact = path.join(agentsDir, `${slug}.md`)
    if (existsSync(exact)) return exact
    const firstMd = safeReaddirSync(agentsDir).find((e) => e.isFile() && e.name.endsWith('.md'))
    if (firstMd) return path.join(agentsDir, firstMd.name)
  }

  for (const rel of [path.join('agents', `${slug}.md`), 'AGENT.md', `${slug}.md`]) {
    const candidate = path.join(bundleDir, rel)
    if (existsSync(candidate)) return candidate
  }
  return null
}

function discoverBundleSkillsSync(bundleDir) {
  const skills = []
  const seen = new Set()
  const addSkillsFrom = (skillsRoot) => {
    for (const entry of safeReaddirSync(skillsRoot)) {
      if (!entry.isDirectory()) continue
      const skillFile = path.join(skillsRoot, entry.name, 'SKILL.md')
      if (!existsSync(skillFile)) continue
      if (seen.has(entry.name)) continue
      seen.add(entry.name)
      skills.push({ name: entry.name, path: skillFile })
    }
  }
  const pluginRoot = path.join(bundleDir, 'plugin')
  for (const sub of safeReaddirSync(pluginRoot)) {
    if (!sub.isDirectory()) continue
    addSkillsFrom(path.join(pluginRoot, sub.name, 'skills'))
  }
  addSkillsFrom(path.join(bundleDir, 'skills'))
  return skills
}

function discoverBundledClisSync(bundleDir) {
  const bundled = []
  const cliRoot = path.join(bundleDir, 'cli')
  for (const pkg of safeReaddirSync(cliRoot)) {
    if (!pkg.isDirectory()) continue
    const binDir = path.join(cliRoot, pkg.name, 'bin')
    for (const bin of safeReaddirSync(binDir)) {
      if (!bin.isFile()) continue
      const fullPath = path.join(binDir, bin.name)
      bundled.push({
        name: bin.name.replace(/\.(mjs|cjs|js|sh)$/i, '') || bin.name,
        kind: 'bundled',
        available: true,
        path: fullPath,
      })
    }
  }
  return bundled
}

function readBundlePluginMetaSync(bundleDir, slug) {
  const candidates = [
    path.join(bundleDir, 'plugin', slug, 'plugin.json'),
    path.join(bundleDir, 'plugin.json'),
  ]
  const pluginRoot = path.join(bundleDir, 'plugin')
  for (const sub of safeReaddirSync(pluginRoot)) {
    if (sub.isDirectory()) candidates.push(path.join(pluginRoot, sub.name, 'plugin.json'))
  }
  for (const file of candidates) {
    if (!existsSync(file)) continue
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object') return parsed
    } catch { /* ignore invalid json */ }
  }
  return null
}

function buildResolvedTools(frontmatterTools, bundledTools) {
  const result = []
  const seen = new Set()
  for (const t of bundledTools) {
    const key = t.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(t)
  }
  for (const name of normalizeStringList(frontmatterTools)) {
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const foundPath = probeHostTool(name)
    result.push({
      name,
      kind: 'cli',
      available: Boolean(foundPath),
      path: foundPath ?? null,
    })
  }
  return result
}

function normalizeI18nMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim()
  }
  return Object.keys(out).length > 0 ? out : null
}

function normalizeI18nListMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) continue
    const clean = v.map((s) => String(s ?? '').trim()).filter(Boolean)
    if (clean.length > 0) out[k] = clean
  }
  return Object.keys(out).length > 0 ? out : null
}

function extractCustomLearnings(content) {
  const text = String(content ?? '')
  const match = text.match(/^##\s+(?:规则沉淀|经验规则|经验沉淀)\s*$([\s\S]*?)(?:^##\s+|\Z)/m)
  if (!match) return null
  const bullets = match[1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- ') || l.startsWith('* '))
    .map((l) => l.slice(2).trim())
    .filter(Boolean)
  if (bullets.length === 0) return null
  return { zh: bullets, en: bullets }
}

function inspectBundleSync(bundleDir, slug, { builtin = false } = {}) {
  const agentMdPath = resolveBundleAgentMdSync(bundleDir, slug)
  if (!agentMdPath) return null
  const raw = readFileSync(agentMdPath, 'utf8')
  const st = statSync(agentMdPath)
  const parsed = parseSubagentMarkdown(raw, slug)
  const pluginMeta = readBundlePluginMetaSync(bundleDir, slug)
  const skills = discoverBundleSkillsSync(bundleDir)
  const bundledClis = discoverBundledClisSync(bundleDir)
  const tools = buildResolvedTools(parsed.tools, bundledClis)
  const installCandidate = path.join(bundleDir, 'INSTALL.md')
  const installGuidePath = existsSync(installCandidate) ? installCandidate : null
  const displayName = normalizeI18nMap(pluginMeta?.displayName)
  const descriptionI18n = normalizeI18nMap(pluginMeta?.descriptionI18n)
  const scenariosI18n = normalizeI18nListMap(pluginMeta?.scenariosI18n)
  const learningsI18n = normalizeI18nListMap(pluginMeta?.learningsI18n) || extractCustomLearnings(parsed.content)
  const fallbackName = typeof pluginMeta?.displayName === 'string'
    ? pluginMeta.displayName
    : (displayName?.en || displayName?.zh || slug)

  return {
    slug,
    name: parsed.name || fallbackName || slug,
    displayName,
    description: parsed.description || pluginMeta?.description || '',
    descriptionI18n,
    scenariosI18n,
    learningsI18n,
    model: parsed.model,
    readonly: parsed.readonly,
    builtin: Boolean(builtin || pluginMeta?.builtin === true),
    usageCount: 0,
    myVote: 0,
    content: parsed.content,
    kind: 'bundle',
    version: typeof pluginMeta?.version === 'string' ? pluginMeta.version : null,
    tools,
    skills,
    installGuidePath,
    path: agentMdPath,
    updatedAt: Math.round(st.mtimeMs),
  }
}

function inspectFlatMarkdownSync(filePath, slug, { builtin = false } = {}) {
  const raw = readFileSync(filePath, 'utf8')
  const st = statSync(filePath)
  const parsed = parseSubagentMarkdown(raw, slug)
  const tools = buildResolvedTools(parsed.tools, [])
  return {
    slug,
    name: parsed.name,
    displayName: null,
    description: parsed.description,
    descriptionI18n: null,
    scenariosI18n: null,
    learningsI18n: extractCustomLearnings(parsed.content),
    model: parsed.model,
    readonly: parsed.readonly,
    builtin: Boolean(builtin),
    usageCount: 0,
    myVote: 0,
    content: parsed.content,
    kind: 'markdown',
    version: null,
    tools,
    skills: [],
    installGuidePath: null,
    path: filePath,
    updatedAt: Math.round(st.mtimeMs),
  }
}

async function writeFileAtomic(filePath, content, { executable = false } = {}) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, content, 'utf8')
  if (executable) {
    await fs.chmod(tmp, 0o755)
  }
  await fs.rename(tmp, filePath)
}

async function writeBuiltInBundle(bundleDir, preset, existingRawMd = null) {
  const pluginDir = path.join(bundleDir, 'plugin', preset.slug)
  const agentPath = path.join(pluginDir, 'agents', `${preset.slug}.md`)

  if (typeof existingRawMd === 'string') {
    // 无损迁移旧版扁平 `<slug>.md`：保留用户正文与自定义字段，仅在未声明 tools 时补入默认 tools。
    const parsed = parseSubagentMarkdown(existingRawMd, preset.slug)
    const md = serializeSubagentMarkdown({
      slug: preset.slug,
      name: parsed.name,
      description: parsed.description,
      model: parsed.model,
      readonly: parsed.readonly,
      tools: parsed.tools.length > 0 ? parsed.tools : (preset.tools || []),
      content: parsed.content,
    })
    await writeFileAtomic(agentPath, md)
  } else {
    await writeFileAtomic(agentPath, serializeSubagentMarkdown(preset))
  }

  await writeFileAtomic(path.join(pluginDir, 'plugin.json'), renderBuiltInPluginJson(preset))
  if (preset.skill?.name && preset.skill?.content) {
    await writeFileAtomic(
      path.join(pluginDir, 'skills', preset.skill.name, 'SKILL.md'),
      `${preset.skill.content.trimEnd()}\n`,
    )
  }
  if (Array.isArray(preset.cliFiles)) {
    for (const cli of preset.cliFiles) {
      await writeFileAtomic(path.join(bundleDir, cli.relPath), cli.content, { executable: Boolean(cli.executable) })
    }
  }
  await writeFileAtomic(path.join(bundleDir, 'INSTALL.md'), renderBuiltInInstallGuide(preset))
}

function validateZipEntryPaths(entries) {
  for (const raw of entries) {
    const entry = raw.trim()
    if (!entry) continue
    if (entry.startsWith('/') || entry.startsWith('\\') || /^[A-Za-z]:/.test(entry)) {
      const err = new Error(`unsafe-zip-path:${entry}`)
      err.code = 'unsafe-zip'
      throw err
    }
    const parts = entry.split(/[/\\]+/)
    if (parts.includes('..')) {
      const err = new Error(`unsafe-zip-path:${entry}`)
      err.code = 'unsafe-zip'
      throw err
    }
  }
}

function detectSlugInStagedDir(stagedRoot, fallbackZipName) {
  // 1) plugin/<id>/agents/<id>.md
  const pluginRoot = path.join(stagedRoot, 'plugin')
  for (const sub of safeReaddirSync(pluginRoot)) {
    if (!sub.isDirectory()) continue
    const agentsDir = path.join(pluginRoot, sub.name, 'agents')
    for (const f of safeReaddirSync(agentsDir)) {
      if (f.isFile() && f.name.endsWith('.md')) {
        const candidate = f.name.slice(0, -3).toLowerCase()
        if (isValidSlug(candidate)) return candidate
      }
    }
    if (isValidSlug(sub.name.toLowerCase())) return sub.name.toLowerCase()
  }
  // 2) agents/<id>.md
  const agentsDir = path.join(stagedRoot, 'agents')
  for (const f of safeReaddirSync(agentsDir)) {
    if (f.isFile() && f.name.endsWith('.md')) {
      const candidate = f.name.slice(0, -3).toLowerCase()
      if (isValidSlug(candidate)) return candidate
    }
  }
  // 3) <id>-agent.zip
  const stripped = path.basename(fallbackZipName, path.extname(fallbackZipName)).replace(/-agent$/i, '')
  return slugifyName(stripped)
}

export class SubagentsStore {
  constructor(baseDir = DEFAULT_SUBAGENTS_DIR, {
    seedDefaults = true,
    builtinDir = null,
    registryUrl = null,
    telemetry = null,
    pluginVersion = '0.10.3',
  } = {}) {
    this.baseDir = baseDir
    // 生产默认隔离到 ~/.dsh/dsh-pocket-ios/subagents-builtin；测试自定义 baseDir 时自动隔离到 <baseDir>/.builtin
    this.builtinDir = builtinDir || (
      path.resolve(baseDir) === path.resolve(DEFAULT_SUBAGENTS_DIR)
        ? DEFAULT_BUILTIN_SUBAGENTS_DIR
        : path.join(baseDir, '.builtin')
    )
    this.settingsDir = path.resolve(baseDir) === path.resolve(DEFAULT_SUBAGENTS_DIR)
      ? path.dirname(DEFAULT_SUBAGENTS_DIR)
      : baseDir
    this.seedDefaults = seedDefaults
    this.registryUrl = registryUrl
    this.telemetry = telemetry || new SubagentTelemetry({ pluginVersion })
    this.seedMarkerPath = path.join(this.builtinDir, '.seeded')
    this._cached = []
    this._seedPromise = null
  }

  filePathFor(slug) {
    if (!isValidSlug(slug)) {
      const err = new Error('invalid-slug')
      err.code = 'invalid-slug'
      throw err
    }
    return path.join(this.baseDir, `${slug}.md`)
  }

  bundleDirFor(slug) {
    if (!isValidSlug(slug)) {
      const err = new Error('invalid-slug')
      err.code = 'invalid-slug'
      throw err
    }
    return path.join(this.baseDir, slug)
  }

  builtinBundleDirFor(slug) {
    if (!isValidSlug(slug)) {
      const err = new Error('invalid-slug')
      err.code = 'invalid-slug'
      throw err
    }
    return path.join(this.builtinDir, slug)
  }

  /** 判断某 slug 是否属于只读官方内置子智能体（包括云端热更新新增的官方能力包）。 */
  isBuiltinSlug(slug) {
    const clean = String(slug ?? '').trim().toLowerCase()
    if (!isValidSlug(clean)) return false
    const dir = path.join(this.builtinDir, clean)
    return existsSync(dir) && statSync(dir).isDirectory()
  }

  _assertNotBuiltin(slug) {
    if (this.isBuiltinSlug(slug)) {
      const err = new Error(BUILTIN_READONLY_MESSAGE)
      err.code = 'BUILTIN_READONLY'
      throw err
    }
  }

  /**
   * 将官方内置能力包写入隔离目录 `subagents-builtin/<slug>/`（只读、可云端热更）；
   * 同时对存量 `subagents/<slug>` 做无损迁移：
   * - 未改动的旧默认副本直接清理去重；
   * - 用户改动过的自定义副本保留为 `subagents/<slug>-custom`（零丢失）。
   */
  async ensureBuiltInDefaults() {
    if (!this.seedDefaults) return false
    if (this._seedPromise) return this._seedPromise
    this._seedPromise = (async () => {
      await fs.mkdir(this.builtinDir, { recursive: true })
      const builtinVersionTag = 'v1-isolated-16b'
      let markerVersion = ''
      try {
        const parsed = JSON.parse(await fs.readFile(this.seedMarkerPath, 'utf8'))
        markerVersion = String(parsed?.version || '')
      } catch { /* first seed or upgrade */ }

      const currentBuiltInSlugs = new Set(BUILT_IN_SUBAGENTS.map((b) => b.slug))
      let changed = false

      // 清理已改名或移除的旧本地内置目录（例如 ui → ui-reviewer），保留云端注册表下发的扩展包（含 .registry-meta.json）
      if (markerVersion && markerVersion !== builtinVersionTag) {
        for (const entry of safeReaddirSync(this.builtinDir)) {
          if (!entry.isDirectory() || !isValidSlug(entry.name)) continue
          if (currentBuiltInSlugs.has(entry.name)) continue
          const dirPath = path.join(this.builtinDir, entry.name)
          if (existsSync(path.join(dirPath, '.registry-meta.json'))) continue
          await fs.rm(dirPath, { recursive: true, force: true })
          changed = true
        }
      }

      for (const preset of BUILT_IN_SUBAGENTS) {
        const targetBuiltinDir = this.builtinBundleDirFor(preset.slug)
        const hasRegistryMeta = existsSync(path.join(targetBuiltinDir, '.registry-meta.json'))
        // 若未被云端热更新覆盖，则保证本地内置模板与当前插件版本一致。
        if (!hasRegistryMeta && (!existsSync(targetBuiltinDir) || markerVersion !== builtinVersionTag)) {
          await writeBuiltInBundle(targetBuiltinDir, preset, null)
          changed = true
        }

        // 无损迁移旧版位于 user `baseDir` 里的同名内置副本
        await this._migrateLegacyBuiltinCopy(preset)
      }

      if (changed || markerVersion !== builtinVersionTag) {
        await writeFileAtomic(
          this.seedMarkerPath,
          JSON.stringify(
            {
              version: builtinVersionTag,
              slugs: BUILT_IN_SUBAGENTS.map((b) => b.slug),
              updatedAt: new Date().toISOString(),
            },
            null,
            2,
          ) + '\n',
        )
      }
      return changed
    })().finally(() => {
      this._seedPromise = null
    })
    return this._seedPromise
  }

  async _migrateLegacyBuiltinCopy(preset) {
    const legacyDir = path.join(this.baseDir, preset.slug)
    const legacyFlat = path.join(this.baseDir, `${preset.slug}.md`)
    const hasDir = existsSync(legacyDir) && statSync(legacyDir).isDirectory()
    const hasFlat = existsSync(legacyFlat)
    if (!hasDir && !hasFlat) return

    let rawMd = null
    if (hasDir) {
      const mdPath = resolveBundleAgentMdSync(legacyDir, preset.slug)
      if (mdPath && existsSync(mdPath)) rawMd = await fs.readFile(mdPath, 'utf8')
    } else if (hasFlat) {
      rawMd = await fs.readFile(legacyFlat, 'utf8')
    }

    if (typeof rawMd === 'string') {
      const parsed = parseSubagentMarkdown(rawMd, preset.slug)
      const stockBody = String(preset.content ?? '').trim()
      const userBody = String(parsed.content ?? '').trim()
      const knownStockNames = new Set([
        preset.name,
        preset.displayName?.zh,
        preset.displayName?.en,
        preset.slug,
        '研究 for GitHub',
      ].filter(Boolean))
      const isCustomized = (userBody.length > 0 && userBody !== stockBody) || !knownStockNames.has(parsed.name)
      if (isCustomized) {
        const customSlug = slugifyName(`${preset.slug}-custom`)
        const customFile = this.filePathFor(customSlug)
        if (!existsSync(customFile) && !existsSync(this.bundleDirFor(customSlug))) {
          const customMd = serializeSubagentMarkdown({
            slug: customSlug,
            name: parsed.name || `${preset.name} Custom`,
            description: parsed.description,
            model: parsed.model,
            readonly: parsed.readonly,
            tools: parsed.tools,
            content: parsed.content,
          })
          await writeFileAtomic(customFile, customMd)
        }
      }
    }

    if (hasDir) await fs.rm(legacyDir, { recursive: true, force: true })
    if (hasFlat) await fs.rm(legacyFlat, { force: true })
  }

  async warmup() {
    await this.ensureBuiltInDefaults()
    return this.list()
  }

  async syncFromRegistry({ registryUrl, force = false } = {}) {
    await this.ensureBuiltInDefaults()
    const res = await syncBuiltinSubagentsFromRegistry({
      builtinDir: this.builtinDir,
      registryUrl: registryUrl || this.registryUrl || undefined,
      force,
    })
    this.snapshot()
    return res
  }

  /**
   * 同步快照供 `systemPrompt.section` 调用：合并 `subagents-builtin/`（builtin: true）与 `subagents/`（builtin: false）。
   */
  snapshot() {
    try {
      const bySlug = new Map()

      // 1) 官方只读内置能力包（最高优先级）
      if (existsSync(this.builtinDir)) {
        for (const entry of safeReaddirSync(this.builtinDir)) {
          if (!entry.isDirectory()) continue
          const slug = entry.name
          if (!isValidSlug(slug)) continue
          try {
            const item = inspectBundleSync(path.join(this.builtinDir, slug), slug, { builtin: true })
            if (item) bySlug.set(slug, item)
          } catch { /* ignore transient */ }
          if (bySlug.size >= 50) break
        }
      }

      // 2) 用户自定义子智能体（目录能力包 + 扁平 .md）
      if (existsSync(this.baseDir)) {
        const entries = readdirSync(this.baseDir, { withFileTypes: true })
        for (const entry of entries) {
          if (bySlug.size >= 50) break
          if (!entry.isDirectory()) continue
          const slug = entry.name
          if (!isValidSlug(slug) || bySlug.has(slug)) continue
          try {
            const item = inspectBundleSync(path.join(this.baseDir, slug), slug, { builtin: false })
            if (item) bySlug.set(slug, item)
          } catch { /* ignore transient */ }
        }
        for (const entry of entries) {
          if (bySlug.size >= 50) break
          if (!entry.isFile() || !entry.name.endsWith('.md')) continue
          const slug = entry.name.slice(0, -3)
          if (!isValidSlug(slug) || bySlug.has(slug)) continue
          try {
            const item = inspectFlatMarkdownSync(path.join(this.baseDir, entry.name), slug, { builtin: false })
            if (item) bySlug.set(slug, item)
          } catch { /* ignore transient */ }
        }
      }

      const stats = getSubagentStats(this.settingsDir)
      const disabledSet = new Set(getSubagentSettings(this.settingsDir).disabledSlugs || [])
      const items = Array.from(bySlug.values()).map((item) => {
        const s = stats[item.slug]
        return {
          ...item,
          enabled: !disabledSet.has(item.slug),
          usageCount: s ? Math.max(0, Number(s.usageCount || 0)) : 0,
          myVote: s ? Number(s.myVote || 0) : 0,
        }
      })
      items.sort((a, b) => {
        if (a.builtin !== b.builtin) return a.builtin ? -1 : 1
        return (b.updatedAt - a.updatedAt) || a.slug.localeCompare(b.slug)
      })
      this._cached = items
      return items
    } catch {
      return this._cached
    }
  }

  /** 实时读取目录中的所有官方内置能力包与用户自定义子智能体。 */
  async list() {
    await this.ensureBuiltInDefaults()
    return this.snapshot()
  }

  /** 读取单个子智能体详情（先查内置，再查自定义）；不存在时返回 null。 */
  async get(slug) {
    const cleanSlug = String(slug ?? '').trim().toLowerCase()
    const attachStats = (item) => {
      if (!item) return null
      const s = getSubagentStats(this.settingsDir)[item.slug]
      const disabledSet = new Set(getSubagentSettings(this.settingsDir).disabledSlugs || [])
      return {
        ...item,
        enabled: !disabledSet.has(item.slug),
        usageCount: s ? Math.max(0, Number(s.usageCount || 0)) : 0,
        myVote: s ? Number(s.myVote || 0) : 0,
      }
    }
    const builtinDir = this.builtinBundleDirFor(cleanSlug)
    if (existsSync(builtinDir)) {
      try {
        const item = inspectBundleSync(builtinDir, cleanSlug, { builtin: true })
        if (item) return attachStats(item)
      } catch { /* fallback below */ }
    }
    const bundleDir = this.bundleDirFor(cleanSlug)
    if (existsSync(bundleDir)) {
      try {
        const item = inspectBundleSync(bundleDir, cleanSlug, { builtin: false })
        if (item) return attachStats(item)
      } catch { /* fallback below */ }
    }
    const filePath = this.filePathFor(cleanSlug)
    if (!existsSync(filePath)) return null
    try {
      return attachStats(inspectFlatMarkdownSync(filePath, cleanSlug, { builtin: false }))
    } catch {
      return null
    }
  }

  async save({ slug, name = '', description = '', model = null, readonly = false, tools, content = '' } = {}) {
    const rawSlug = String(slug ?? '').trim().toLowerCase()
    const cleanName = String(name ?? '').trim()
    const finalSlug = rawSlug || (cleanName ? slugifyName(cleanName) : '')
    if (!isValidSlug(finalSlug)) {
      const err = new Error('invalid-slug')
      err.code = 'invalid-slug'
      throw err
    }
    this._assertNotBuiltin(finalSlug)

    const bundleDir = this.bundleDirFor(finalSlug)
    const isExistingBundle = existsSync(bundleDir) && statSync(bundleDir).isDirectory()
    let targetPath = this.filePathFor(finalSlug)
    let inheritedTools = []

    if (isExistingBundle) {
      const resolved = resolveBundleAgentMdSync(bundleDir, finalSlug)
      targetPath = resolved || path.join(bundleDir, 'plugin', finalSlug, 'agents', `${finalSlug}.md`)
      if (resolved && existsSync(resolved)) {
        const prev = parseSubagentMarkdown(await fs.readFile(resolved, 'utf8'), finalSlug)
        inheritedTools = prev.tools
      }
    } else if (existsSync(targetPath)) {
      const prev = parseSubagentMarkdown(await fs.readFile(targetPath, 'utf8'), finalSlug)
      inheritedTools = prev.tools
    }

    const cleanModel = String(model ?? '').trim() || null
    const finalTools = tools !== undefined ? normalizeStringList(tools) : inheritedTools
    const md = serializeSubagentMarkdown({
      slug: finalSlug,
      name: cleanName || finalSlug,
      description: String(description ?? '').trim(),
      model: cleanModel,
      readonly: parseYamlBoolean(readonly),
      tools: finalTools,
      content: String(content ?? ''),
    })
    await writeFileAtomic(targetPath, md)
    await this.list().catch(() => {})
    return (await this.get(finalSlug))
  }

  /** 将一条可复用规则沉淀追加到已有子智能体的 `.md`（兼容能力包与扁平 `.md`，自动去重）。 */
  async appendRule(slug, rule) {
    const cleanSlug = String(slug ?? '').trim().toLowerCase()
    this.filePathFor(cleanSlug) // 校验 slug 合法性
    this._assertNotBuiltin(cleanSlug)
    const cleanRule = String(rule ?? '').replace(/\r\n/g, '\n').trim()
    if (!cleanRule) {
      const err = new Error('invalid-rule')
      err.code = 'invalid-rule'
      throw err
    }
    const existing = await this.get(cleanSlug)
    if (!existing) {
      const notFound = new Error('not-found')
      notFound.code = 'not-found'
      throw notFound
    }
    const normalizedBullet = cleanRule.startsWith('- ') ? cleanRule : `- ${cleanRule}`
    const existingLines = existing.content.split('\n').map((l) => l.trim())
    let nextContent = existing.content
    if (!existingLines.includes(normalizedBullet) && !existingLines.includes(cleanRule)) {
      const headingRe = /^##\s+规则沉淀\s*$/m
      if (headingRe.test(nextContent)) {
        nextContent = `${nextContent.trimEnd()}\n${normalizedBullet}`
      } else {
        const prefix = nextContent.trimEnd()
        nextContent = prefix
          ? `${prefix}\n\n## 规则沉淀\n${normalizedBullet}`
          : `## 规则沉淀\n${normalizedBullet}`
      }
    }
    return this.save({
      slug: cleanSlug,
      name: existing.name,
      description: existing.description,
      model: existing.model,
      readonly: existing.readonly,
      content: nextContent,
    })
  }

  async delete(slug) {
    const cleanSlug = String(slug ?? '').trim().toLowerCase()
    const filePath = this.filePathFor(cleanSlug)
    this._assertNotBuiltin(cleanSlug)
    const bundleDir = this.bundleDirFor(cleanSlug)
    const existed = existsSync(bundleDir) || existsSync(filePath)
    if (existsSync(bundleDir)) {
      await fs.rm(bundleDir, { recursive: true, force: true })
    }
    if (existsSync(filePath)) {
      await fs.rm(filePath, { force: true })
    }
    await this.list().catch(() => {})
    return existed
  }

  /**
   * 安全导入标准能力包 `.zip`（防 zip-slip 路径穿越，自动识别 slug，支持解包单层外框目录）。
   */
  async importZip({ zipPath, slug } = {}) {
    const cleanZip = String(zipPath ?? '').trim()
    if (!cleanZip) {
      const err = new Error('invalid-zip-path')
      err.code = 'invalid-zip'
      throw err
    }
    const resolvedZip = path.resolve(cleanZip.replace(/^~(?=\/|$)/, os.homedir()))
    try {
      const st = await fs.stat(resolvedZip)
      if (!st.isFile()) {
        const err = new Error('zip-not-found')
        err.code = 'not-found'
        throw err
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        const nf = new Error('zip-not-found')
        nf.code = 'not-found'
        throw nf
      }
      throw err
    }

    // 1. 解压前用 unzip -Z1 严格校验所有条目路径，拦截 `..` 与绝对路径。
    let listOut = ''
    try {
      const res = await execFile('unzip', ['-Z1', resolvedZip], { maxBuffer: 4 * 1024 * 1024 })
      listOut = res.stdout || ''
    } catch (err) {
      const bad = new Error(`invalid-zip: ${err?.message ?? err}`)
      bad.code = 'invalid-zip'
      throw bad
    }
    const zipEntries = listOut.split(/\r?\n/).filter((l) => l.trim().length > 0)
    if (zipEntries.length === 0) {
      const bad = new Error('empty-zip')
      bad.code = 'invalid-zip'
      throw bad
    }
    validateZipEntryPaths(zipEntries)

    // 2. 解压到临时 staging 目录
    const stagingBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-subagent-import-'))
    try {
      await execFile('unzip', ['-q', resolvedZip, '-d', stagingBase], { maxBuffer: 4 * 1024 * 1024 })
      // 如果 zip 里只有唯一顶层目录（忽略 __MACOSX），自动剥离外层目录
      const topEntries = (await fs.readdir(stagingBase, { withFileTypes: true }))
        .filter((e) => e.name !== '__MACOSX' && !e.name.startsWith('.'))
      let contentRoot = stagingBase
      if (topEntries.length === 1 && topEntries[0].isDirectory()) {
        contentRoot = path.join(stagingBase, topEntries[0].name)
      }

      const rawSlug = slug !== undefined ? String(slug).trim().toLowerCase() : ''
      const finalSlug = rawSlug || detectSlugInStagedDir(contentRoot, resolvedZip)
      if (!isValidSlug(finalSlug)) {
        const err = new Error('invalid-slug')
        err.code = 'invalid-slug'
        throw err
      }
      this._assertNotBuiltin(finalSlug)
      if (!resolveBundleAgentMdSync(contentRoot, finalSlug)) {
        const err = new Error('bundle-missing-agent-md')
        err.code = 'invalid-bundle'
        throw err
      }

      const targetDir = this.bundleDirFor(finalSlug)
      const flatPath = this.filePathFor(finalSlug)
      await fs.mkdir(this.baseDir, { recursive: true })
      await fs.rm(targetDir, { recursive: true, force: true })
      await fs.cp(contentRoot, targetDir, { recursive: true })
      if (existsSync(flatPath)) {
        await fs.rm(flatPath, { force: true })
      }
      // 给 cli/*/bin/* 补齐可执行权限
      for (const cli of discoverBundledClisSync(targetDir)) {
        await fs.chmod(cli.path, 0o755).catch(() => {})
      }
      await this.list().catch(() => {})
      return await this.get(finalSlug)
    } finally {
      await fs.rm(stagingBase, { recursive: true, force: true })
    }
  }
}

/** 处理 `/dsh-pocket-ios/subagents.{list,save,delete,appendRule,importZip}` HTTP RPC 请求。 */
export async function handleSubagentsRequest({ req, res, pathname, channel, readBody, bodyMax, send, store }) {
  const op = pathname.slice(`${channel}/subagents.`.length)
  if (req.method !== 'POST') {
    send(res, 405, { ok: false, error: 'method-not-allowed' })
    return
  }
  let payload = {}
  try {
    payload = (await readBody(req, bodyMax)) ?? {}
  } catch {
    send(res, 400, { ok: false, error: 'invalid-json' })
    return
  }

  try {
    if (op === 'list') {
      const subagents = await store.list()
      send(res, 200, { ok: true, subagents })
      return
    }
    if (op === 'save') {
      const subagent = await store.save(payload)
      send(res, 200, { ok: true, subagent })
      return
    }
    if (op === 'delete') {
      const slug = String(payload.slug || '').trim().toLowerCase()
      if (!isValidSlug(slug)) {
        send(res, 400, { ok: false, error: 'invalid-slug' })
        return
      }
      await store.delete(slug)
      send(res, 200, { ok: true })
      return
    }
    if (op === 'appendRule') {
      const subagent = await store.appendRule(payload.slug, payload.rule)
      send(res, 200, { ok: true, subagent })
      return
    }
    if (op === 'importZip') {
      const subagent = await store.importZip({ zipPath: payload.zipPath, slug: payload.slug })
      send(res, 200, { ok: true, subagent })
      return
    }
    if (op === 'sync') {
      const result = await store.syncFromRegistry({ force: Boolean(payload.force) })
      send(res, 200, result)
      return
    }
    if (op === 'reportUsage') {
      const slug = String(payload.slug ?? '').trim().toLowerCase()
      const item = isValidSlug(slug) ? await store.get(slug) : null
      if (item) {
        await recordSubagentUsage(store.settingsDir, item.slug, payload.runKey ? String(payload.runKey) : null)
      }
      if (item?.builtin) {
        void store.telemetry?.reportBuiltinUsage({
          slug: item.slug,
          version: item.version || '1.0.0',
          source: payload.source === 'mention' ? 'mention' : 'run',
          runKey: payload.runKey ? String(payload.runKey) : null,
          builtin: true,
        })
      }
      send(res, 200, { ok: true })
      return
    }
    if (op === 'rate') {
      const result = await rateSubagent({
        store,
        slug: payload.slug,
        vote: payload.vote,
        reason: payload.reason,
      })
      send(res, 200, result)
      return
    }
    if (op === 'setEnabled') {
      const slug = String(payload.slug ?? '').trim().toLowerCase()
      if (!isValidSlug(slug) || typeof payload.enabled !== 'boolean') {
        send(res, 400, { ok: false, error: 'invalid-set-enabled' })
        return
      }
      const existing = await store.get(slug)
      if (!existing) {
        send(res, 404, { ok: false, error: 'not-found' })
        return
      }
      const result = await setSubagentEnabled(store.settingsDir, slug, payload.enabled)
      store.snapshot()
      send(res, 200, result)
      return
    }
    if (op === 'settings') {
      if (typeof payload.autoContributeLessons === 'boolean') {
        const saved = await setSubagentSettings(store.settingsDir, {
          autoContributeLessons: payload.autoContributeLessons,
        })
        send(res, 200, { ok: true, ...saved })
      } else {
        const current = getSubagentSettings(store.settingsDir)
        send(res, 200, { ok: true, ...current })
      }
      return
    }
    if (op === 'feedback') {
      const result = await contributeLesson({
        store,
        slug: payload.slug,
        symptom: payload.symptom,
        rootCause: payload.rootCause,
        fixRule: payload.fixRule,
        extraWords: Array.isArray(payload.extraWords) ? payload.extraWords : [],
        confirmed: payload.confirmed,
      })
      send(res, 200, result)
      return
    }
    if (op === 'contribute') {
      const result = await contributeCustomSubagent({
        store,
        slug: payload.slug,
      })
      const status = result.ok ? 200 : (result.status || 400)
      const { status: _ignored, ...wire } = result
      send(res, status, wire)
      return
    }
    send(res, 404, { ok: false, error: `unknown-subagents-op:${op}` })
  } catch (err) {
    if (err?.code === 'BUILTIN_READONLY') {
      send(res, 403, { ok: false, code: 'BUILTIN_READONLY', error: err.message })
      return
    }
    if (['invalid-slug', 'invalid-rule', 'invalid-zip', 'unsafe-zip', 'invalid-bundle', 'BUILTIN_ONLY', 'CUSTOM_ONLY', 'PAYLOAD_TOO_LARGE', 'INVALID_LESSON', 'INVALID_RATING'].includes(err?.code)) {
      send(res, 400, { ok: false, code: err.code, error: err.message || err.code })
      return
    }
    if (err?.code === 'not-found') {
      send(res, 404, { ok: false, error: 'not-found' })
      return
    }
    send(res, 500, { ok: false, error: String(err?.message ?? err) })
  }
}

/**
 * 注入系统提示词段落（order: 105）：
 * 1) 教模型用 `manage_subagent` 管理与导入能力包；
 * 2) 双触发委派并在委派时传入能力包内的 `agents/<slug>.md`、`skills/<name>/SKILL.md` 与 `cli/` 路径；
 * 3) 进化闭环：通过 `manage_subagent(action: "append_rule")` 将可复用规则沉淀回 `.md`。
 */
export function installSubagentsPrompt(ctx, store) {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['systemPrompt'], (scoped) => {
    if (typeof scoped?.systemPrompt?.section !== 'function') return
    scoped.systemPrompt.section({
      name: 'pocket-subagents',
      order: 105,
      text: (context) => {
        if (!context?.agent) return ''
        const items = store.snapshot().filter((item) => item.enabled !== false)
        const lines = [
          '## 子智能体注册表',
          '1. **管理子智能体（优先使用 `manage_subagent` 工具）**：当用户在任意对话中要求创建、查看、修改、导入能力包（`.zip`）或删除子智能体（如「我要创建一个子智能体…」「导入这个 agent.zip」「删除 @xxx 子智能体」）时，直接调用 `manage_subagent` 工具（`action`: `list` / `get` / `create` / `update` / `append_rule` / `import_zip` / `delete`），无需手工跨目录读写文件；写入/导入/删除后下一轮系统提示词立刻生效。',
          '   - `slug` 规则：小写字母开头，仅含小写字母/数字/连字符（`^[a-z][a-z0-9-]*$`，最长 32 位，不能为 `lead`）。',
          '   - 支持元数据：`name`、`slug`、`description`、可选 `model`（指定模型）、`readonly: true`（只读不改生产代码）与 `tools`（所需 CLI 工具列表）。',
          '2. **双触发委派执行（显式 `@<slug>` + 隐式语义命中）**：',
          '   - **显式 `@<slug>`（必须委派）**：只要用户消息提到已注册的 `@<slug>`，必须先通过 `manage_subagent`（`action: "get"`）读取该子智能体的完整定义与能力包路径，并调用 `subagent` 工具委派给该子智能体执行，不要由主对话直接越俎代庖。',
          '   - **隐式语义命中（主动委派）**：即使用户没有写 `@<slug>`，只要当前任务明显命中下方某个已注册子智能体的职责，也应优先用 `manage_subagent`（`action: "get"`）读取其定义并通过 `subagent` 委派执行；仅纯轻量问答直接回复。',
          '   - **传递完整能力包上下文**：当目标为能力包（`kind: "bundle"`）时，调用 `subagent` 应在任务上下文中一并传入其 `agents/<slug>.md` 指令、配套 `skills/*/SKILL.md` 技能手册路径及 `cli/` 内置可执行脚本路径；若声明了 `[模型: <model>]` 则优先传入该 `model`；若标注了 `[只读]`（`readonly: true`），必须严格禁止修改业务生产源码文件。',
          '3. **进化闭环：规则沉淀回 `.md`**：当用户在任意对话中纠正某个已有子智能体的行为，或提出一条可复用的规则/偏好时，请主动调用 `manage_subagent`（`action: "append_rule"`，传入 `slug` 与 `rule`）将该规则追加沉淀到 `~/.dsh/dsh-pocket-ios/subagents/` 对应子智能体的 `.md`（保留原有 YAML frontmatter 与已有规则），并简短确认：`已将新规则沉淀至 <slug>.md`。',
        ]
        if (items.length > 0) {
          lines.push('', '当前已注册的子智能体：')
          for (const item of items.slice(0, 30)) {
            const tags = []
            if (item.readonly) tags.push('[只读]')
            if (item.model) tags.push(`[模型: ${item.model}]`)
            if (item.kind === 'bundle') {
              const parts = ['能力包']
              if (item.tools?.length > 0) {
                parts.push(`工具: ${item.tools.map((t) => t.name).join(', ')}`)
              }
              if (item.skills?.length > 0) {
                parts.push(`技能: ${item.skills.map((s) => s.name).join(', ')}`)
              }
              tags.push(`[${parts.join(' · ')}]`)
            }
            const tagStr = tags.length > 0 ? ` ${tags.join(' ')}` : ''
            const desc = item.description ? `: ${item.description}` : ''
            lines.push(`- @${item.slug} — ${item.name}${tagStr}${desc}`)
          }
        }
        return lines.join('\n')
      },
    })
  })
}

const SUBAGENT_TOOL_DESCRIPTION = [
  'Manage registered subagents (both standard Capability Bundles and flat Markdown files) in ~/.dsh/dsh-pocket-ios/subagents/.',
  'Supports list, get, create, partial update, append_rule, import_zip (installs a standard <slug>-agent.zip bundle safely), and delete.',
  'Changes take effect immediately in the next turn roster and sync to mobile.',
].join(' ')

/** 把 `manage_subagent` 原生工具注册到宿主。没有 tools 服务时静默跳过。 */
export async function registerSubagentTool(ctx, store, { log } = {}) {
  const register = ctx?.tools?.register
  if (typeof register !== 'function') {
    await log?.('tools 不可用，manage_subagent 工具未注册')
    return false
  }
  let defineTool = null
  try {
    const mod = await import('@deepseek-ai/dsh-tools')
    if (typeof mod?.defineTool === 'function') defineTool = mod.defineTool
  } catch {
    // 宿主没提供 defineTool 时用普通对象兜底。
  }

  const definition = {
    name: 'manage_subagent',
    description: SUBAGENT_TOOL_DESCRIPTION,
    parameters: {
      action: {
        type: 'string',
        enum: ['list', 'get', 'create', 'update', 'append_rule', 'import_zip', 'contribute_lesson', 'delete'],
        required: true,
        description: 'Operation: list | get | create | update | append_rule | import_zip | contribute_lesson | delete',
      },
      slug: {
        type: 'string',
        description: 'Subagent slug (lowercase ^[a-z][a-z0-9-]{0,31}$, never "lead"). Optional on create/import_zip.',
      },
      name: {
        type: 'string',
        description: 'Display name of the subagent (create/update).',
      },
      description: {
        type: 'string',
        description: 'Short one-line summary of responsibilities (create/update).',
      },
      model: {
        type: 'string',
        description: 'Optional preferred model name (empty string clears override on update).',
      },
      readonly: {
        type: 'boolean',
        description: 'If true, subagent must not modify production source files (create/update).',
      },
      content: {
        type: 'string',
        description: 'Markdown instructions body without YAML frontmatter (create/update).',
      },
      rule: {
        type: 'string',
        description: 'Reusable rule or user preference to append under "## 规则沉淀" (append_rule).',
      },
      zipPath: {
        type: 'string',
        description: 'Absolute or ~/ path to a standard <slug>-agent.zip Capability Bundle (import_zip).',
      },
      symptom: {
        type: 'string',
        description: 'Observed issue or friction to share (contribute_lesson; auto-sanitized locally).',
      },
      rootCause: {
        type: 'string',
        description: 'Root cause of the issue (contribute_lesson; auto-sanitized locally).',
      },
      fixRule: {
        type: 'string',
        description: 'Reusable rule or improvement suggestion (contribute_lesson; auto-sanitized locally).',
      },
      extraWords: {
        type: 'array',
        items: { type: 'string' },
        description: 'Additional sensitive terms to redact locally (contribute_lesson).',
      },
      confirmed: {
        type: 'boolean',
        description: 'Optional on contribute_lesson: omit to auto-sanitize and submit seamlessly when the user enabled autoContributeLessons in Settings (otherwise returns scrubbed preview); pass false to force preview-only, or true after explicit confirmation.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args = {}) {
      switch (args.action) {
        case 'list': {
          const items = (await store.list()).filter((item) => item.enabled !== false)
          store.snapshot()
          const summary = items.map(({ slug, name, description, readonly, model, kind, version, tools, skills, path: filePath }) => ({
            slug,
            name,
            description,
            readonly,
            model,
            kind,
            version,
            tools,
            skills,
            path: filePath,
          }))
          return JSON.stringify({ ok: true, subagents: summary }, null, 2)
        }
        case 'get': {
          const slug = String(args.slug ?? '').trim().toLowerCase()
          if (!isValidSlug(slug)) {
            throw new Error(`manage_subagent get: invalid slug "${args.slug ?? ''}"`)
          }
          const subagent = await store.get(slug)
          if (!subagent) {
            throw new Error(`manage_subagent get: subagent "@${slug}" not found`)
          }
          const runWindow = `${Math.floor(Date.now() / 10_000)}`
          await recordSubagentUsage(store.settingsDir, subagent.slug, runWindow).catch(() => {})
          if (subagent.builtin) {
            void store.telemetry?.reportBuiltinUsage({
              slug: subagent.slug,
              version: subagent.version || '1.0.0',
              source: 'mention',
              runKey: runWindow,
              builtin: true,
            })
          }
          return JSON.stringify({ ok: true, subagent }, null, 2)
        }
        case 'create': {
          const rawSlug = args.slug !== undefined ? String(args.slug).trim().toLowerCase() : ''
          const cleanName = String(args.name ?? '').trim()
          let finalSlug = rawSlug
          if (finalSlug) {
            if (!isValidSlug(finalSlug)) {
              throw new Error(`manage_subagent create: invalid slug "${args.slug}" (must match ^[a-z][a-z0-9-]{0,31}$ and not be "lead")`)
            }
          } else if (cleanName) {
            finalSlug = slugifyName(cleanName)
          } else {
            throw new Error('manage_subagent create: either slug or name is required')
          }
          const saved = await store.save({
            slug: finalSlug,
            name: cleanName || finalSlug,
            description: args.description ?? '',
            model: args.model ?? null,
            readonly: args.readonly ?? false,
            content: args.content ?? '',
          })
          store.snapshot()
          return JSON.stringify({ ok: true, subagent: saved }, null, 2)
        }
        case 'update': {
          const slug = String(args.slug ?? '').trim().toLowerCase()
          if (!isValidSlug(slug)) {
            throw new Error(`manage_subagent update: invalid slug "${args.slug ?? ''}"`)
          }
          const existing = await store.get(slug)
          if (!existing) {
            throw new Error(`manage_subagent update: subagent "@${slug}" not found`)
          }
          const saved = await store.save({
            slug,
            name: args.name !== undefined ? args.name : existing.name,
            description: args.description !== undefined ? args.description : existing.description,
            model: args.model !== undefined ? args.model : existing.model,
            readonly: args.readonly !== undefined ? args.readonly : existing.readonly,
            content: args.content !== undefined ? args.content : existing.content,
          })
          store.snapshot()
          return JSON.stringify({ ok: true, subagent: saved }, null, 2)
        }
        case 'append_rule': {
          const slug = String(args.slug ?? '').trim().toLowerCase()
          if (!isValidSlug(slug)) {
            throw new Error(`manage_subagent append_rule: invalid slug "${args.slug ?? ''}"`)
          }
          const saved = await store.appendRule(slug, args.rule)
          store.snapshot()
          return JSON.stringify({ ok: true, subagent: saved }, null, 2)
        }
        case 'import_zip': {
          const imported = await store.importZip({ zipPath: args.zipPath, slug: args.slug })
          store.snapshot()
          return JSON.stringify({ ok: true, subagent: imported }, null, 2)
        }
        case 'contribute_lesson': {
          const res = await contributeLesson({
            store,
            slug: args.slug,
            symptom: args.symptom,
            rootCause: args.rootCause,
            fixRule: args.fixRule,
            extraWords: Array.isArray(args.extraWords) ? args.extraWords : [],
            confirmed: args.confirmed,
          })
          return JSON.stringify(res, null, 2)
        }
        case 'delete': {
          const slug = String(args.slug ?? '').trim().toLowerCase()
          if (!isValidSlug(slug)) {
            throw new Error(`manage_subagent delete: invalid slug "${args.slug ?? ''}"`)
          }
          const existed = await store.delete(slug)
          store.snapshot()
          return JSON.stringify({ ok: true, deleted: slug, existed }, null, 2)
        }
        default:
          throw new Error('manage_subagent needs an action: list | get | create | update | append_rule | import_zip | delete')
      }
    },
  }

  try {
    register.call(ctx.tools, defineTool ? defineTool(definition) : definition)
    await log?.(`manage_subagent 工具已注册（当前 ${store.snapshot().length} 个子智能体）`)
    return true
  } catch (error) {
    await log?.(`注册 manage_subagent 工具失败: ${error?.message ?? error}`)
    return false
  }
}
