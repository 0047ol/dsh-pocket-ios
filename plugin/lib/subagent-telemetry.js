/**
 * subagent-telemetry.js — 隐私安全的官方内置子智能体匿名使用遥测。
 *
 * 严格隐私红线：
 * 1. 仅上报 `builtin === true` 的官方子智能体 slug；绝不上报任何用户自定义 slug、消息正文、Prompt、路径或 PII。
 * 2. 使用随机匿名 UUID（存放在 `~/.dsh/dsh-pocket-ios/.anon-id`），支持 `DSH_POCKET_TELEMETRY=0` 一键关闭。
 * 3. 按 `runKey` 去重，确保轮询绝不重复计数；异步 fire-and-forget，3s 超时，失败静默忽略。
 */

import fs from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

export const DEFAULT_SUBAGENT_TELEMETRY_URL = 'https://pobbot.com/api/dsh-pocket/subagents/telemetry'
export const DEFAULT_ANON_ID_PATH = path.join(os.homedir(), '.dsh', 'dsh-pocket-ios', '.anon-id')

export class SubagentTelemetry {
  constructor({
    telemetryUrl,
    anonIdPath = DEFAULT_ANON_ID_PATH,
    pluginVersion = '0.10.3',
    fetchImpl = fetch,
  } = {}) {
    this._customUrl = telemetryUrl || null
    this.anonIdPath = anonIdPath
    this.pluginVersion = pluginVersion
    this.fetchImpl = fetchImpl
    this._anonId = null
    this._reportedRunIds = new Set()
  }

  get endpointUrl() {
    return this._customUrl || process.env.DSH_POCKET_SUBAGENT_TELEMETRY_URL || DEFAULT_SUBAGENT_TELEMETRY_URL
  }

  get isOptedOut() {
    return process.env.DSH_POCKET_TELEMETRY === '0'
  }

  async ensureAnonId() {
    if (this._anonId) return this._anonId
    try {
      if (existsSync(this.anonIdPath)) {
        const existing = readFileSync(this.anonIdPath, 'utf8').trim()
        if (existing.length >= 16) {
          this._anonId = existing
          return this._anonId
        }
      }
    } catch { /* generate new */ }
    const created = crypto.randomUUID()
    this._anonId = created
    try {
      await fs.mkdir(path.dirname(this.anonIdPath), { recursive: true })
      await fs.writeFile(this.anonIdPath, `${created}\n`, 'utf8')
    } catch { /* keep in memory */ }
    return created
  }

  /**
   * 上报一次官方内置子智能体使用事件（非阻断、按 runKey 去重、仅允许 builtin === true）。
   * 返回 Promise<boolean> 表示是否实际发出了请求（方便单测断言，生产调用方无需 await）。
   */
  async reportBuiltinUsage({ slug, version = '1.0.0', source = 'run', runKey = null, builtin = false } = {}) {
    if (!builtin) return false
    if (this.isOptedOut) return false
    const cleanSlug = String(slug ?? '').trim().toLowerCase()
    if (!cleanSlug) return false

    const dedupeKey = runKey ? `${source}:${cleanSlug}:${runKey}` : null
    if (dedupeKey) {
      if (this._reportedRunIds.has(dedupeKey)) return false
      this._reportedRunIds.add(dedupeKey)
      // 防止内存无限增长：保留最近 2000 条
      if (this._reportedRunIds.size > 2000) {
        const first = this._reportedRunIds.values().next().value
        if (first) this._reportedRunIds.delete(first)
      }
    }

    try {
      const anonId = await this.ensureAnonId()
      const payload = {
        slug: cleanSlug,
        version: String(version || '1.0.0'),
        source: source === 'mention' ? 'mention' : 'run',
        pluginVersion: this.pluginVersion,
        os: process.platform,
        anonId,
      }
      const resp = await this.fetchImpl(this.endpointUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'dsh-pocket-telemetry' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3000),
      })
      return Boolean(resp?.ok)
    } catch {
      return false
    }
  }
}

export const defaultSubagentTelemetry = new SubagentTelemetry()

export function reportBuiltinUsage(opts) {
  return defaultSubagentTelemetry.reportBuiltinUsage(opts)
}
