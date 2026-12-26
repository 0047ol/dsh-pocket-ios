#!/usr/bin/env node
/**
 * publish-subagents-registry.mjs — 将全部官方内置子智能体打包为标准 Capability Bundle .zip + catalog.json。
 *
 * 用法：
 *   node scripts/publish-subagents-registry.mjs --out /tmp/subagents-registry \
 *     [--base-url https://pobbot.com/dsh-pocket/subagents/bundles/]
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

import {
  BUILT_IN_SUBAGENTS,
  renderBuiltInInstallGuide,
  renderBuiltInPluginJson,
} from '../plugin/lib/subagent-builtins.js'
import { serializeSubagentMarkdown } from '../plugin/lib/subagents.js'

const execFile = promisify(execFileCb)

function parseArgs(argv) {
  let outDir = null
  let baseUrl = 'https://pobbot.com/dsh-pocket/subagents/bundles/'
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i]
    else if (argv[i] === '--base-url' && argv[i + 1]) baseUrl = argv[++i]
  }
  return { outDir, baseUrl: baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/` }
}

async function main() {
  const { outDir, baseUrl } = parseArgs(process.argv.slice(2))
  if (!outDir) {
    console.error('Usage: node scripts/publish-subagents-registry.mjs --out <dir> [--base-url <url>]')
    process.exit(2)
  }
  const absOut = path.resolve(outDir)
  const bundlesOut = path.join(absOut, 'bundles')
  await fs.mkdir(bundlesOut, { recursive: true })

  const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-pub-subagents-'))
  const catalogBundles = []
  const definitions = []

  try {
    for (const preset of BUILT_IN_SUBAGENTS) {
      const bundleRoot = path.join(staging, preset.slug)
      const pluginDir = path.join(bundleRoot, 'plugin', preset.slug)
      await fs.mkdir(path.join(pluginDir, 'agents'), { recursive: true })
      await fs.writeFile(
        path.join(pluginDir, 'agents', `${preset.slug}.md`),
        serializeSubagentMarkdown(preset),
        'utf8',
      )
      await fs.writeFile(path.join(pluginDir, 'plugin.json'), renderBuiltInPluginJson(preset), 'utf8')
      if (preset.skill?.name && preset.skill?.content) {
        const skillDir = path.join(pluginDir, 'skills', preset.skill.name)
        await fs.mkdir(skillDir, { recursive: true })
        await fs.writeFile(path.join(skillDir, 'SKILL.md'), `${preset.skill.content.trimEnd()}\n`, 'utf8')
      }
      if (Array.isArray(preset.cliFiles)) {
        for (const cli of preset.cliFiles) {
          const target = path.join(bundleRoot, cli.relPath)
          await fs.mkdir(path.dirname(target), { recursive: true })
          await fs.writeFile(target, cli.content, 'utf8')
          if (cli.executable) await fs.chmod(target, 0o755)
        }
      }
      await fs.writeFile(path.join(bundleRoot, 'INSTALL.md'), renderBuiltInInstallGuide(preset), 'utf8')

      const zipName = `${preset.slug}.zip`
      const zipPath = path.join(bundlesOut, zipName)
      await fs.rm(zipPath, { force: true })
      await execFile('zip', ['-qr', zipPath, preset.slug], { cwd: staging })

      const buf = await fs.readFile(zipPath)
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
      catalogBundles.push({
        slug: preset.slug,
        version: preset.version || '1.0.0',
        sha256,
        size: buf.length,
        bundleUrl: `${baseUrl}${zipName}`,
        displayName: preset.displayName || { zh: preset.name, en: preset.name },
        descriptionI18n: preset.descriptionI18n || { zh: preset.description || '', en: preset.description || '' },
      })
      definitions.push({
        slug: preset.slug,
        version: preset.version || '1.0.0',
        name: preset.name || preset.slug,
        displayName: preset.displayName || { zh: preset.name || preset.slug, en: preset.name || preset.slug },
        description: preset.description || '',
        descriptionI18n: preset.descriptionI18n || { zh: preset.description || '', en: preset.description || '' },
        scenariosI18n: preset.scenariosI18n || { zh: [], en: [] },
        learningsI18n: preset.learningsI18n || { zh: [], en: [] },
        readonly: Boolean(preset.readonly),
        tools: Array.isArray(preset.tools) ? preset.tools : [],
        skillName: preset.skill?.name || '',
        skillMd: preset.skill?.content ? `${preset.skill.content.trimEnd()}\n` : '',
        agentMd: preset.content ? `${preset.content.trimEnd()}\n` : '',
        suggestedPrompts: Array.isArray(preset.suggestedPrompts) ? preset.suggestedPrompts : [],
        cliFiles: Array.isArray(preset.cliFiles)
          ? preset.cliFiles.map((c) => ({ relPath: c.relPath, content: c.content, executable: Boolean(c.executable) }))
          : [],
      })
    }

    const catalog = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      bundles: catalogBundles,
    }
    const catalogPath = path.join(absOut, 'catalog.json')
    await fs.writeFile(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8')
    const defsPath = path.join(absOut, 'definitions.json')
    await fs.writeFile(defsPath, JSON.stringify({ schemaVersion: 1, updatedAt: catalog.updatedAt, definitions }, null, 2) + '\n', 'utf8')
    console.log(JSON.stringify({ ok: true, count: catalogBundles.length, catalogPath, defsPath, bundlesDir: bundlesOut }, null, 2))
  } finally {
    await fs.rm(staging, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
