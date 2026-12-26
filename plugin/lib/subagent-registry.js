/**
 * subagent-registry.js — 官方内置子智能体能力包云端热更新客户端。
 *
 * 默认注册表：https://pobbot.com/dsh-pocket/subagents/catalog.json
 * 可通过环境变量 DSH_POCKET_SUBAGENT_REGISTRY_URL 覆盖；离线/失败静默降级不抛错。
 * 严格校验 SHA-256 与 zip-slip 路径穿越，原子替换 subagents-builtin/<slug>/。
 */

import fs from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

export const DEFAULT_SUBAGENT_REGISTRY_URL = 'https://pobbot.com/dsh-pocket/subagents/catalog.json'
export const DEFAULT_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000
const SLUG_RE = /^[a-z][a-z0-9-]{0,31}$/

function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug) && slug !== 'lead'
}

function isAllowedBundleUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    if (u.protocol === 'https:') return true
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true
    return false
  } catch {
    return false
  }
}

function validateZipEntryPaths(entries) {
  for (const raw of entries) {
    const entry = raw.trim()
    if (!entry) continue
    if (entry.startsWith('/') || entry.startsWith('\\') || /^[A-Za-z]:/.test(entry)) {
      throw new Error(`unsafe-zip-path:${entry}`)
    }
    if (entry.split(/[/\\]+/).includes('..')) {
      throw new Error(`unsafe-zip-path:${entry}`)
    }
  }
}

function safeReaddirSync(dirPath) {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return []
  }
}

async function chmodBundledClis(bundleDir) {
  const cliRoot = path.join(bundleDir, 'cli')
  for (const pkg of safeReaddirSync(cliRoot)) {
    if (!pkg.isDirectory()) continue
    const binDir = path.join(cliRoot, pkg.name, 'bin')
    for (const bin of safeReaddirSync(binDir)) {
      if (!bin.isFile()) continue
      await fs.chmod(path.join(binDir, bin.name), 0o755).catch(() => {})
    }
  }
}

async function readJsonSafe(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'))
  } catch {
    return null
  }
}

/**
 * 从云端 catalog.json 拉取并热更新官方内置子智能体能力包到 `builtinDir`。
 * 离线或网络异常时绝不抛错，静默返回 `{ ok: false, offline: true, ... }`。
 */
export async function syncBuiltinSubagentsFromRegistry({
  builtinDir,
  registryUrl = process.env.DSH_POCKET_SUBAGENT_REGISTRY_URL || DEFAULT_SUBAGENT_REGISTRY_URL,
  force = false,
  minIntervalMs = DEFAULT_SYNC_INTERVAL_MS,
  timeoutMs = 8000,
  fetchImpl = fetch,
} = {}) {
  if (!builtinDir) {
    return { ok: false, updated: [], skipped: [], offline: false, error: 'missing-builtin-dir' }
  }
  const syncStatePath = path.join(builtinDir, '.sync-state.json')
  if (!force && minIntervalMs > 0) {
    const state = await readJsonSafe(syncStatePath)
    if (state?.lastSyncAt && (Date.now() - Number(state.lastSyncAt)) < minIntervalMs) {
      return { ok: true, updated: [], skipped: [], offline: false, throttled: true }
    }
  }

  let catalog
  try {
    const resp = await fetchImpl(registryUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'dsh-pocket-subagent-registry' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!resp.ok) {
      return { ok: false, updated: [], skipped: [], offline: true, error: `http-${resp.status}` }
    }
    catalog = await resp.json()
  } catch (err) {
    return { ok: false, updated: [], skipped: [], offline: true, error: String(err?.message ?? err) }
  }

  if (!catalog || catalog.schemaVersion !== 1 || !Array.isArray(catalog.bundles)) {
    return { ok: false, updated: [], skipped: [], offline: false, error: 'invalid-catalog' }
  }

  await fs.mkdir(builtinDir, { recursive: true })
  const updated = []
  const skipped = []
  const errors = []

  for (const item of catalog.bundles) {
    const slug = String(item?.slug ?? '').trim().toLowerCase()
    const version = String(item?.version ?? '').trim()
    const expectedSha = String(item?.sha256 ?? '').trim().toLowerCase()
    const bundleUrl = String(item?.bundleUrl ?? '').trim()

    if (!isValidSlug(slug) || !version || !/^[0-9a-f]{64}$/.test(expectedSha) || !isAllowedBundleUrl(bundleUrl)) {
      errors.push(`${slug || 'unknown'}:invalid-entry`)
      continue
    }

    const targetDir = path.join(builtinDir, slug)
    const metaPath = path.join(targetDir, '.registry-meta.json')
    const localMeta = await readJsonSafe(metaPath)
    if (localMeta && localMeta.version === version && localMeta.sha256 === expectedSha && existsSync(targetDir)) {
      skipped.push(slug)
      continue
    }

    const staging = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-reg-${slug}-`))
    try {
      const zipResp = await fetchImpl(bundleUrl, {
        headers: { 'User-Agent': 'dsh-pocket-subagent-registry' },
        signal: AbortSignal.timeout(Math.max(timeoutMs, 15000)),
      })
      if (!zipResp.ok) {
        errors.push(`${slug}:download-http-${zipResp.status}`)
        continue
      }
      const buf = Buffer.from(await zipResp.arrayBuffer())
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex')
      if (actualSha !== expectedSha) {
        errors.push(`${slug}:sha256-mismatch`)
        continue
      }

      const zipFile = path.join(staging, `${slug}.zip`)
      const extractDir = path.join(staging, 'extracted')
      await fs.writeFile(zipFile, buf)
      const listRes = await execFile('unzip', ['-Z1', zipFile], { maxBuffer: 4 * 1024 * 1024 })
      const entries = (listRes.stdout || '').split(/\r?\n/).filter((l) => l.trim().length > 0)
      if (entries.length === 0) {
        errors.push(`${slug}:empty-zip`)
        continue
      }
      validateZipEntryPaths(entries)

      await fs.mkdir(extractDir, { recursive: true })
      await execFile('unzip', ['-q', zipFile, '-d', extractDir], { maxBuffer: 4 * 1024 * 1024 })

      const topEntries = (await fs.readdir(extractDir, { withFileTypes: true }))
        .filter((e) => e.name !== '__MACOSX' && !e.name.startsWith('.'))
      let contentRoot = extractDir
      if (topEntries.length === 1 && topEntries[0].isDirectory()) {
        contentRoot = path.join(extractDir, topEntries[0].name)
      }

      // 写入 .registry-meta.json 后原子替换目标目录
      await fs.writeFile(
        path.join(contentRoot, '.registry-meta.json'),
        JSON.stringify({ slug, version, sha256: expectedSha, syncedAt: new Date().toISOString() }, null, 2) + '\n',
        'utf8',
      )
      const swapDir = `${targetDir}.next.${process.pid}.${Date.now()}`
      const oldDir = `${targetDir}.old.${process.pid}.${Date.now()}`
      await fs.cp(contentRoot, swapDir, { recursive: true })
      await chmodBundledClis(swapDir)
      if (existsSync(targetDir)) {
        await fs.rename(targetDir, oldDir)
      }
      try {
        await fs.rename(swapDir, targetDir)
      } catch (renameErr) {
        if (existsSync(oldDir) && !existsSync(targetDir)) {
          await fs.rename(oldDir, targetDir).catch(() => {})
        }
        throw renameErr
      }
      if (existsSync(oldDir)) {
        await fs.rm(oldDir, { recursive: true, force: true }).catch(() => {})
      }
      updated.push(slug)
    } catch (err) {
      errors.push(`${slug}:${String(err?.message ?? err)}`)
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  }

  await fs.writeFile(
    syncStatePath,
    JSON.stringify({ lastSyncAt: Date.now(), updated, skipped }, null, 2) + '\n',
    'utf8',
  ).catch(() => {})

  return {
    ok: errors.length === 0,
    updated,
    skipped,
    offline: false,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
  }
}
