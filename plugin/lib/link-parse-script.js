/**
 * link-parse-script.js — 零依赖通用链接解析 CLI (`link-parse.mjs`) 源码模板。
 * 随 `link-parser` 内置能力包落盘至 `cli/link-parse/bin/link-parse.mjs`，
 * 支持小红书、微信公众号、抖音、GitHub 与任意网页的结构化解析与离线 fixture 测试。
 */

export const LINK_PARSE_SCRIPT = `#!/usr/bin/env node
/**
 * link-parse — 零依赖通用链接解析 CLI（小红书 / 微信公众号 / 抖音 / GitHub / 通用网页）。
 *
 * 用法：
 *   node link-parse.mjs <url> [--out <dir>] [--download-images] [--json]
 *   node link-parse.mjs doctor
 *   node link-parse.mjs --fixture <provider> <htmlFile> [--url <url>] [--out <dir>]
 *
 * 严格遵守合规红线：绝不绕过验证码、登录墙或反爬挑战；遇到拦截时明确返回 blocked 状态与可操作建议。
 */
import fs from 'node:fs/promises'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import path from 'node:path'

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

const UA_DESKTOP =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function probeCommand(cmd) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const full = path.join(dir, cmd)
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      accessSync(full, fsConstants.X_OK)
      return full
    } catch { /* next */ }
  }
  return null
}

function decodeHtmlEntities(str) {
  return String(str ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
}

function stripTags(fragment) {
  const cleaned = String(fragment ?? '')
    .replace(/<script\\b[^>]*>[\\s\\S]*?<\\/script>/gi, '')
    .replace(/<style\\b[^>]*>[\\s\\S]*?<\\/style>/gi, '')
    .replace(/<noscript\\b[^>]*>[\\s\\S]*?<\\/noscript>/gi, '')
    .replace(/<br\\s*\\/?>/gi, '\\n')
    .replace(/<\\/(?:p|section|div|h[1-6]|li|blockquote|tr|article)>/gi, '\\n')
    .replace(/<[^>]+>/g, '')
  const decoded = decodeHtmlEntities(cleaned)
  return decoded
    .split(/\\r?\\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\\n')
}

function extractMetaMap(html) {
  const map = {}
  const re = /<meta\\b[^>]*?(?:property|name)=["']([^"']+)["'][^>]*?content=["']([^"']*)["'][^>]*>/gi
  let m
  while ((m = re.exec(html)) !== null) {
    map[m[1].toLowerCase()] = decodeHtmlEntities(m[2]).trim()
  }
  const rev = /<meta\\b[^>]*?content=["']([^"']*)["'][^>]*?(?:property|name)=["']([^"']+)["'][^>]*>/gi
  while ((m = rev.exec(html)) !== null) {
    const key = m[2].toLowerCase()
    if (!map[key]) map[key] = decodeHtmlEntities(m[1]).trim()
  }
  return map
}

function dedup(arr) {
  const seen = new Set()
  const out = []
  for (const item of arr) {
    const clean = String(item ?? '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

function extractLinks(text, html = '') {
  const rawUrls = []
  const textRe = /https?:\\/\\/[^\\s"'<>\\)\\]\\u3002\\uff0c\\uff1b\\uff1a\\u3001]+/g
  for (const source of [String(text ?? ''), String(html ?? '')]) {
    let m
    while ((m = textRe.exec(source)) !== null) {
      rawUrls.push(m[0].replace(/[.,;:!?\\)\\]]+$/, ''))
    }
  }
  const hrefRe = /<a\\b[^>]*href=["'](https?:\\/\\/[^"']+)["']/gi
  let hm
  while ((hm = hrefRe.exec(String(html ?? ''))) !== null) {
    rawUrls.push(decodeHtmlEntities(hm[1]))
  }
  const outboundLinks = dedup(rawUrls)
  const ghRe = /^https?:\\/\\/(?:www\\.)?github\\.com\\/([A-Za-z0-9_.-]+)\\/([A-Za-z0-9_.-]+)/i
  const githubLinks = []
  for (const u of outboundLinks) {
    const gm = u.match(ghRe)
    if (!gm) continue
    const owner = gm[1]
    const repo = gm[2].replace(/\\.git$/i, '')
    if (['features', 'pricing', 'topics', 'explore', 'settings', 'notifications', 'login', 'signup'].includes(owner.toLowerCase())) continue
    githubLinks.push(\`https://github.com/\${owner}/\${repo}\`)
  }
  return { outboundLinks: outboundLinks.slice(0, 60), githubLinks: dedup(githubLinks) }
}

function detectProvider(rawUrl) {
  let host = ''
  try {
    host = new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return 'webpage'
  }
  if (host === 'xhslink.cn' || host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com')) return 'xiaohongshu'
  if (host === 'mp.weixin.qq.com') return 'wechat'
  if (host === 'v.douyin.com' || host === 'douyin.com' || host.endsWith('.douyin.com') || host === 'iesdouyin.com' || host.endsWith('.iesdouyin.com')) return 'douyin'
  if (host === 'github.com' || host === 'www.github.com') return 'github'
  return 'webpage'
}

function baseResult({ provider, inputUrl, finalUrl }) {
  return {
    ok: true,
    provider,
    inputUrl,
    finalUrl: finalUrl || inputUrl,
    title: '',
    author: '',
    publishedAt: '',
    text: '',
    tags: [],
    images: [],
    videoUrls: [],
    outboundLinks: [],
    githubLinks: [],
    capabilities: [],
    warnings: [],
    blocked: null,
    outDir: null,
  }
}

function parseXiaohongshuHtml(html, inputUrl, finalUrl) {
  const res = baseResult({ provider: 'xiaohongshu', inputUrl, finalUrl })
  const stateMatch = html.match(/__INITIAL_STATE__\\s*=\\s*(\\{[\\s\\S]*?\\})\\s*<\\/script>/i)
  if (!stateMatch && html.includes('安全限制')) {
    res.ok = false
    res.blocked = 'risk_control'
    res.warnings.push('被小红书风控拦下（安全限制）；请稍后更换网络重试，或在真实浏览器中打开查看。')
    return res
  }

  const meta = extractMetaMap(html)
  let note = null
  if (stateMatch) {
    try {
      const normalized = stateMatch[1].replace(/\\bundefined\\b/g, 'null')
      const state = JSON.parse(normalized)
      note = state?.noteData?.data?.noteData || null
    } catch {
      res.warnings.push('__INITIAL_STATE__ JSON 解析失败，已回退到 OG 元数据。')
    }
  }

  res.title = (note?.title || '').trim() || (meta['og:title'] || '').replace(/\\s*-\\s*小红书$/, '').trim()
  res.author = (note?.user?.nickname || note?.user?.nickName || '').trim()
  res.text = (note?.desc || meta['og:description'] || '').trim()
  if (note?.time) {
    const ts = Number(note.time)
    if (Number.isFinite(ts) && ts > 0) res.publishedAt = new Date(ts > 1e12 ? ts : ts * 1000).toISOString()
  }
  res.tags = dedup((note?.tagList || []).map((t) => t?.name).filter(Boolean))

  const imgs = []
  for (const item of note?.imageList || []) {
    const u = item?.urlDefault || item?.urlPre || item?.infoList?.[0]?.url || item?.url
    if (u) imgs.push(String(u).replace(/^http:\\/\\//, 'https://'))
  }
  if (imgs.length === 0 && meta['og:image']) imgs.push(meta['og:image'])
  res.images = dedup(imgs)

  if (note?.type === 'video') {
    const streams = note?.video?.media?.stream || {}
    for (const codec of ['h264', 'h265', 'av1', 'h266']) {
      const entries = (streams[codec] || []).filter((e) => e && e.masterUrl)
      if (entries.length > 0) {
        entries.sort((a, b) => ((b.width || 0) - (a.width || 0)) || ((b.size || 0) - (a.size || 0)))
        res.videoUrls.push(String(entries[0].masterUrl))
        break
      }
    }
  }

  const links = extractLinks(res.text, html)
  res.outboundLinks = links.outboundLinks
  res.githubLinks = links.githubLinks
  if (res.text) res.capabilities.push('text')
  if (res.images.length > 0) res.capabilities.push('images')
  if (res.videoUrls.length > 0) res.capabilities.push('video')
  if (!res.title && !res.text) {
    res.ok = false
    res.blocked = 'login_required'
    res.warnings.push('未能从页面提取到正文（可能需要登录或页面结构已变化）。')
  }
  return res
}

function parseWechatHtml(html, inputUrl, finalUrl) {
  const res = baseResult({ provider: 'wechat', inputUrl, finalUrl })
  const hasContent = /id=["']js_content["']/.test(html)
  const captchaMarks = ['环境异常', 'tcaptcha', '完成验证', 'weui-msg']
  if (!hasContent && captchaMarks.some((mark) => html.includes(mark))) {
    res.ok = false
    res.blocked = 'captcha'
    res.warnings.push('微信公众号触发访问验证（环境异常/验证码）；请直接在浏览器中打开完成验证后复制正文。')
    return res
  }

  const meta = extractMetaMap(html)
  const titleVar = html.match(/var\\s+msg_title\\s*=\\s*['"]([^'"]*)['"]/)
  const h1Match = html.match(/<h1\\b[^>]*>([\\s\\S]*?)<\\/h1>/i)
  res.title = decodeHtmlEntities(titleVar?.[1] || meta['og:title'] || (h1Match ? stripTags(h1Match[1]) : '')).trim()

  const jsName = html.match(/id=["']js_name["'][^>]*>([\\s\\S]*?)<\\//i)
  const nickVar = html.match(/var\\s+nickname\\s*=\\s*['"]([^'"]*)['"]/)
  res.author = decodeHtmlEntities((jsName ? stripTags(jsName[1]) : '') || nickVar?.[1] || '').trim()

  const ctVar = html.match(/var\\s+ct\\s*=\\s*['"](\\d+)['"]/)
  if (ctVar) {
    const sec = Number(ctVar[1])
    if (Number.isFinite(sec) && sec > 0) res.publishedAt = new Date(sec * 1000).toISOString()
  }

  let bodyHtml = ''
  for (const pat of [/id=["']js_content["'][^>]*>([\\s\\S]*?)<\\/div>\\s*<\\/div>/i, /id=["']js_content["'][^>]*>([\\s\\S]*)$/i]) {
    const m = html.match(pat)
    if (m) {
      bodyHtml = m[1]
      const candidate = stripTags(bodyHtml)
      if (candidate.length > 40) {
        res.text = candidate
        break
      }
      if (!res.text) res.text = candidate
    }
  }
  if (res.title && res.text.startsWith(res.title)) {
    res.text = res.text.slice(res.title.length).trim()
  }

  const imgSource = bodyHtml || html
  const imgRe = /<img\\b[^>]+(?:data-src|src)=["']([^"']+)["']/gi
  const imgs = []
  let im
  while ((im = imgRe.exec(imgSource)) !== null) {
    const src = decodeHtmlEntities(im[1])
    if (src.includes('mmbiz.qpic.cn') || src.includes('mmbiz.qlogo.cn')) {
      imgs.push(src)
    }
  }
  res.images = dedup(imgs)

  const links = extractLinks(res.text, bodyHtml || html)
  res.outboundLinks = links.outboundLinks
  res.githubLinks = links.githubLinks
  if (res.text) res.capabilities.push('text')
  if (res.images.length > 0) res.capabilities.push('images')
  if (!res.title && !res.text) {
    res.ok = false
    res.warnings.push('未提取到微信文章正文。')
  }
  return res
}

function findKeyRecursive(obj, targetKey) {
  if (!obj || typeof obj !== 'object') return null
  if (Object.prototype.hasOwnProperty.call(obj, targetKey)) return obj[targetKey]
  const values = Array.isArray(obj) ? obj : Object.values(obj)
  for (const v of values) {
    const hit = findKeyRecursive(v, targetKey)
    if (hit !== null && hit !== undefined) return hit
  }
  return null
}

function parseDouyinHtml(html, inputUrl, finalUrl) {
  const res = baseResult({ provider: 'douyin', inputUrl, finalUrl })
  const idx = html.indexOf('_ROUTER_DATA')
  let routerData = null
  if (idx >= 0) {
    const eq = html.indexOf('=', idx)
    const end = html.indexOf('</script>', eq)
    if (eq >= 0 && end > eq) {
      const raw = html.slice(eq + 1, end).trim().replace(/;$/, '')
      try {
        routerData = JSON.parse(raw)
      } catch { /* handled below */ }
    }
  }

  const videoInfoRes = routerData ? findKeyRecursive(routerData, 'videoInfoRes') : null
  const item = Array.isArray(videoInfoRes?.item_list) ? videoInfoRes.item_list[0] : null
  if (!item) {
    const loader = routerData?.loaderData || {}
    const isSkeleton = Object.keys(loader).some((k) => k.startsWith('video_') || k.startsWith('note_'))
    res.ok = false
    res.blocked = isSkeleton ? 'rate_limited' : 'risk_control'
    res.warnings.push(
      isSkeleton
        ? '抖音分享页返回骨架页（可能触发限流或需签名接口）；请稍后重试或在浏览器打开。'
        : '未能从抖音分享页解析到视频/图文数据。',
    )
    return res
  }

  res.title = String(item.desc || '').trim()
  res.text = res.title
  res.author = String(item.author?.nickname || '').trim()
  if (item.create_time) {
    const sec = Number(item.create_time)
    if (Number.isFinite(sec) && sec > 0) res.publishedAt = new Date(sec * 1000).toISOString()
  }

  if (Array.isArray(item.images) && item.images.length > 0) {
    const imgs = item.images.map((img) => img?.url_list?.[0]).filter(Boolean)
    res.images = dedup(imgs)
  }

  const playAddr = item.video?.play_addr
  const videoUrls = []
  if (playAddr?.uri) {
    videoUrls.push(\`https://aweme.snssdk.com/aweme/v1/play/?video_id=\${encodeURIComponent(playAddr.uri)}&ratio=720p&line=0\`)
  }
  for (const u of playAddr?.url_list || []) {
    if (typeof u === 'string' && u) {
      videoUrls.push(u.replace('/playwm/', '/play/'))
    }
  }
  res.videoUrls = dedup(videoUrls)

  const links = extractLinks(res.text, '')
  res.outboundLinks = links.outboundLinks
  res.githubLinks = links.githubLinks
  if (res.text) res.capabilities.push('text')
  if (res.images.length > 0) res.capabilities.push('images')
  if (res.videoUrls.length > 0) res.capabilities.push('video')
  return res
}

function parseWebpageHtml(html, inputUrl, finalUrl) {
  const res = baseResult({ provider: 'webpage', inputUrl, finalUrl })
  const meta = extractMetaMap(html)
  const titleMatch = html.match(/<title\\b[^>]*>([\\s\\S]*?)<\\/title>/i)
  res.title = (meta['og:title'] || (titleMatch ? stripTags(titleMatch[1]) : '')).trim()
  res.author = (meta.author || meta['article:author'] || '').trim()
  res.publishedAt = (meta['article:published_time'] || '').trim()

  const mainMatch =
    html.match(/<article\\b[^>]*>([\\s\\S]*?)<\\/article>/i) ||
    html.match(/<main\\b[^>]*>([\\s\\S]*?)<\\/main>/i) ||
    html.match(/<body\\b[^>]*>([\\s\\S]*?)<\\/body>/i)
  const bodyText = stripTags(mainMatch ? mainMatch[1] : html)
  const desc = meta['og:description'] || meta.description || ''
  res.text = bodyText || desc
  if (res.text.length > 12000) res.text = res.text.slice(0, 12000) + '\\n...(truncated)'

  const imgs = []
  if (meta['og:image']) imgs.push(meta['og:image'])
  const imgRe = /<img\\b[^>]+src=["'](https?:\\/\\/[^"']+)["']/gi
  let im
  while ((im = imgRe.exec(mainMatch ? mainMatch[1] : html)) !== null && imgs.length < 20) {
    imgs.push(decodeHtmlEntities(im[1]))
  }
  res.images = dedup(imgs)

  const links = extractLinks(res.text, html)
  res.outboundLinks = links.outboundLinks
  res.githubLinks = links.githubLinks
  if (res.text) res.capabilities.push('text')
  if (res.images.length > 0) res.capabilities.push('images')
  return res
}

async function fetchText(url, { mobile = true, headers = {} } = {}) {
  const resp = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': mobile ? UA_MOBILE : UA_DESKTOP,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...headers,
    },
    signal: AbortSignal.timeout(25000),
  })
  const text = await resp.text()
  return { status: resp.status, finalUrl: resp.url || url, text }
}

async function fetchGitHubRepo(inputUrl) {
  const res = baseResult({ provider: 'github', inputUrl, finalUrl: inputUrl })
  const m = inputUrl.match(/^https?:\\/\\/(?:www\\.)?github\\.com\\/([A-Za-z0-9_.-]+)\\/([A-Za-z0-9_.-]+)/i)
  if (!m) {
    const page = await fetchText(inputUrl, { mobile: false })
    return parseWebpageHtml(page.text, inputUrl, page.finalUrl)
  }
  const owner = m[1]
  const repo = m[2].replace(/\\.git$/i, '')
  const canonical = \`https://github.com/\${owner}/\${repo}\`
  res.finalUrl = canonical
  res.githubLinks = [canonical]

  try {
    const api = await fetch(\`https://api.github.com/repos/\${owner}/\${repo}\`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'link-parse-cli' },
      signal: AbortSignal.timeout(15000),
    })
    if (api.ok) {
      const data = await api.json()
      res.title = data.full_name || \`\${owner}/\${repo}\`
      res.author = data.owner?.login || owner
      res.publishedAt = data.pushed_at || data.updated_at || ''
      res.tags = Array.isArray(data.topics) ? data.topics : []
      res.metrics = {
        stars: data.stargazers_count ?? 0,
        forks: data.forks_count ?? 0,
        language: data.language || '',
      }
      const parts = []
      if (data.description) parts.push(data.description)
      const branch = data.default_branch || 'main'
      try {
        const readmeResp = await fetch(\`https://raw.githubusercontent.com/\${owner}/\${repo}/\${branch}/README.md\`, {
          signal: AbortSignal.timeout(15000),
        })
        if (readmeResp.ok) {
          const readme = await readmeResp.text()
          parts.push(readme.slice(0, 8000))
        }
      } catch { /* optional */ }
      res.text = parts.join('\\n\\n').trim()
      const links = extractLinks(res.text, '')
      res.outboundLinks = links.outboundLinks
      res.githubLinks = dedup([canonical, ...links.githubLinks])
      res.capabilities = ['text', 'metrics']
      return res
    }
  } catch { /* fallback to HTML */ }

  const page = await fetchText(canonical, { mobile: false })
  const fallback = parseWebpageHtml(page.text, inputUrl, page.finalUrl)
  fallback.provider = 'github'
  fallback.githubLinks = dedup([canonical, ...fallback.githubLinks])
  return fallback
}

async function writeBundleOutput(result, outDir, downloadImages) {
  const dir = path.resolve(outDir)
  await fs.mkdir(dir, { recursive: true })
  result.outDir = dir

  const mdLines = [
    '---',
    \`provider: \${result.provider}\`,
    \`url: \${result.finalUrl}\`,
    ...(result.author ? [\`author: \${JSON.stringify(result.author)}\`] : []),
    ...(result.publishedAt ? [\`publishedAt: \${result.publishedAt}\`] : []),
    '---',
    '',
    \`# \${result.title || result.finalUrl}\`,
    '',
    result.text || '',
  ]
  if (result.githubLinks.length > 0) {
    mdLines.push('', '## GitHub 链接', ...result.githubLinks.map((u) => \`- \${u}\`))
  }
  await fs.writeFile(path.join(dir, 'note.md'), mdLines.join('\\n') + '\\n', 'utf8')
  await fs.writeFile(path.join(dir, 'metadata.json'), JSON.stringify(result, null, 2) + '\\n', 'utf8')

  if (downloadImages && result.images.length > 0) {
    const imgDir = path.join(dir, 'images')
    await fs.mkdir(imgDir, { recursive: true })
    for (let i = 0; i < Math.min(result.images.length, 12); i++) {
      try {
        const resp = await fetch(result.images[i], {
          headers: { 'User-Agent': UA_MOBILE, Referer: result.finalUrl },
          signal: AbortSignal.timeout(20000),
        })
        if (!resp.ok) continue
        const buf = Buffer.from(await resp.arrayBuffer())
        const ct = resp.headers.get('content-type') || ''
        const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg'
        await fs.writeFile(path.join(imgDir, \`\${String(i + 1).padStart(2, '0')}.\${ext}\`), buf)
      } catch { /* skip single failed image */ }
    }
  }
}

function parseCliArgs(argv) {
  const opts = { command: null, url: null, outDir: null, downloadImages: false, fixtureProvider: null, fixtureFile: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === 'doctor') {
      opts.command = 'doctor'
    } else if (a === '--fixture' && argv[i + 1] && argv[i + 2]) {
      opts.command = 'fixture'
      opts.fixtureProvider = argv[++i]
      opts.fixtureFile = argv[++i]
    } else if (a === '--url' && argv[i + 1]) {
      opts.url = argv[++i]
    } else if (a === '--out' && argv[i + 1]) {
      opts.outDir = argv[++i]
    } else if (a === '--download-images') {
      opts.downloadImages = true
    } else if (a === '--json') {
      // default output is JSON
    } else if (!a.startsWith('-') && !opts.url) {
      opts.url = a
    }
  }
  return opts
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))

  if (opts.command === 'doctor') {
    const tools = {}
    for (const name of ['node', 'curl', 'yt-dlp', 'ffmpeg']) {
      const p = probeCommand(name)
      tools[name] = { available: Boolean(p), path: p }
    }
    console.log(JSON.stringify({ ok: Boolean(tools.node.available), tools }, null, 2))
    process.exit(0)
  }

  let result
  if (opts.command === 'fixture') {
    const html = await fs.readFile(path.resolve(opts.fixtureFile), 'utf8')
    const url = opts.url || \`https://example.com/\${opts.fixtureProvider}\`
    switch (opts.fixtureProvider) {
      case 'xiaohongshu': result = parseXiaohongshuHtml(html, url, url); break
      case 'wechat': result = parseWechatHtml(html, url, url); break
      case 'douyin': result = parseDouyinHtml(html, url, url); break
      default: result = parseWebpageHtml(html, url, url); break
    }
  } else {
    if (!opts.url || !/^https?:\\/\\//i.test(opts.url)) {
      console.error('Usage: node link-parse.mjs <url> [--out <dir>] [--download-images] [--json] | doctor | --fixture <provider> <htmlFile>')
      process.exit(2)
    }
    const provider = detectProvider(opts.url)
    if (provider === 'github') {
      result = await fetchGitHubRepo(opts.url)
    } else if (provider === 'douyin') {
      const first = await fetchText(opts.url, { mobile: true })
      const vidMatch = first.finalUrl.match(/\\/(?:video|note|slides)\\/(\\d{6,})/) || first.finalUrl.match(/[?&]modal_id=(\\d{6,})/)
      if (vidMatch) {
        const shareUrl = \`https://www.iesdouyin.com/share/video/\${vidMatch[1]}/\`
        const share = await fetchText(shareUrl, { mobile: true })
        result = parseDouyinHtml(share.text, opts.url, share.finalUrl)
      } else {
        result = parseDouyinHtml(first.text, opts.url, first.finalUrl)
      }
    } else {
      const page = await fetchText(opts.url, { mobile: provider !== 'webpage' })
      if (provider === 'xiaohongshu') result = parseXiaohongshuHtml(page.text, opts.url, page.finalUrl)
      else if (provider === 'wechat') result = parseWechatHtml(page.text, opts.url, page.finalUrl)
      else result = parseWebpageHtml(page.text, opts.url, page.finalUrl)
    }
  }

  if (opts.outDir) {
    await writeBundleOutput(result, opts.outDir, opts.downloadImages)
  }
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.ok ? 0 : 1)
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: String(err?.message ?? err) }, null, 2))
  process.exit(1)
})
`
