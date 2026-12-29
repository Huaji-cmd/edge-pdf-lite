/**
 * EPUB 文档模型 —— 从 zip 字节到"可以安全塞进 DOM 的 HTML"。
 *
 * ## 它是什么
 * EPUB 本质是**一个 zip，里面是一个小网站**：`META-INF/container.xml` → OPF（清单 + 阅读顺序
 * spine + 元数据）→ 一章一个 XHTML 文件 + 图片 + 样式表。所以这里做的事 =
 * **解包 → 把 spine 里的 XHTML 按顺序合并成一整篇 → 净化 → 重写链接和图片**，
 * 产物与 Markdown / TXT 同形状（`ReflowDocument`），直接复用连续滚动阅读器。
 *
 * ## 几条刻意的决策
 * 1. **书内 CSS 全部丢弃**：生产 CSP 的 `style-src` 是 `'self'`（没有 `unsafe-inline`），
 *    `<style>` 注进去也会被拦；而且书里的 CSS 是**不可信内容**（`@import` / `url()` 外链）。
 *    统一用应用自己的排版（与 Markdown 同一套字号缩放 / 主题）。
 * 2. **图片从 zip 里读，转 Blob URL**：不走磁盘、不联网。远程图（http/https）只留占位。
 * 3. **合并成一整篇**：章节间的锚点、目录跳转、查找、位置记忆全部按"同一篇文档"处理；
 *    每章包在 `<section class="epub-sec">` 里，老 id 加后缀做全局唯一化并记映射。
 * 4. **上限**：压缩包 ≤ 32 MiB（前端 + Rust 两道）；**解压后总量 ≤ 64 MiB**、
 *    条目数 ≤ 4000、章数 ≤ 2000、图片数 ≤ 500（防 zip 炸弹 / 漫画式清单一屏撑爆低配机）。
 * 5. **解压用 fflate（按需加载）**：纯 JS、~8 KB；`epubDocument.ts` 本身是动态 import 的 chunk，
 *    不打开 EPUB 的用户一个字节都不多付。
 * 6. **带 DRM 的直接拒绝并说清原因**：不提供解密。只放行"字体混淆"类的 encryption（不算 DRM）。
 */
import DOMPurify from 'dompurify'
import { unzipSync } from 'fflate'
import type { ReflowDocument, ReflowHeading } from './reflowDoc'
import { fingerprintOf } from './docFingerprint'
import { SANITIZE } from './docSanitize'

/** 解压后总量上限（防 zip 炸弹：1 MB 压缩包可以展开成几个 GB） */
const MAX_UNZIPPED = 64 * 1024 * 1024
const MAX_ENTRIES = 4000
const MAX_SPINE_DOCS = 2000
/** 单个章节 XHTML 的大小上限 */
const MAX_TEXT_ENTRY = 8 * 1024 * 1024
/** 单张图片大小上限 & 数量上限 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_IMAGES = 500

const DRM_MSG = '这本 EPUB 受 DRM 加密保护，无法打开（本应用不提供解密）'

// ---------------------------------------------------------------- zip 解包

/** 解压整个 EPUB，带条目数 / 解压总量 / 单个大文件的闸门 */
function unzipEpub(bytes: Uint8Array): Record<string, Uint8Array> {
  let entries = 0
  let total = 0
  let tooMany = false
  let tooBig = false
  const files = unzipSync(bytes, {
    filter: (f) => {
      entries++
      if (entries > MAX_ENTRIES) {
        tooMany = true
        return false
      }
      total += f.originalSize
      if (total > MAX_UNZIPPED) {
        tooBig = true
        return false
      }
      return true
    },
  })
  if (tooMany) throw new Error(`这本 EPUB 里的文件太多（超过 ${MAX_ENTRIES} 个），已拒绝`)
  if (tooBig) throw new Error('这本 EPUB 解压后太大（超过 64 MB），已拒绝')
  return files
}

/** zip 内路径查询：统一 `/`、去前导 `/`，并兼容 percent 编码 / 大小写差异 */
class ZipLookup {
  private readonly map = new Map<string, Uint8Array>()
  private readonly lower = new Map<string, Uint8Array>()

  constructor(files: Record<string, Uint8Array>) {
    for (const [raw, data] of Object.entries(files)) {
      const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '')
      this.map.set(norm, data)
      this.lower.set(norm.toLowerCase(), data)
      try {
        const dec = decodeURIComponent(norm)
        if (dec !== norm) {
          this.map.set(dec, data)
          this.lower.set(dec.toLowerCase(), data)
        }
      } catch {
        /* 畸形 % 序列：按原名查 */
      }
    }
  }

  get(path: string): Uint8Array | undefined {
    const norm = path.replace(/\\/g, '/').replace(/^\/+/, '')
    return this.map.get(norm) ?? this.lower.get(norm.toLowerCase())
  }
}

// ---------------------------------------------------------------- 路径 / 解码 / XML 小工具

function decodeText(bytes: Uint8Array): string {
  let b = bytes
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3)
  return new TextDecoder('utf-8', { fatal: false }).decode(b)
}

/** HTML 的"空元素"——这些 `<tag/>` 在 text/html 解析器里本来就是自闭合的，不用动 */
const HTML_VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
])

/**
 * XHTML → 交给 text/html 解析器前，把**非空元素**的自闭合写法展开成成对标签。
 *
 * 🔴 为什么必须做：EPUB 正文是 XHTML，经常用 `<a id="p1"/>` / `<span class="k"/>`
 *    这种自闭合的空锚点（XHTML 合法）。但 text/html 解析器**不认非空元素的自闭合**，
 *    会把 `<a id="p1"/>` 当成开标签 —— 后面的正文全被吞进这个 `<a>` 里，
 *    要么变成一大段链接样式、要么结构错位。展开成 `<a id="p1"></a>` 后解析器行为就对了。
 *
 * 只在 text/html 这一层做；OPF / NCX 走 XML 解析，本来就是严格的。
 */
export function expandSelfClosingTags(src: string): string {
  return src.replace(/<([a-zA-Z][\w:-]*)((?:\s[^<>]*?)?)\s*\/>/g, (m, name: string, attrs: string) => {
    if (HTML_VOID.has(name.toLowerCase())) return m
    return `<${name}${attrs}></${name}>`
  })
}

function dirOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i >= 0 ? p.slice(0, i) : ''
}

/** 把相对路径（href / src）解析成 zip 内路径，同时切出 #fragment */
function resolveHref(fromPath: string, href: string): { path: string; frag: string } {
  const hash = href.indexOf('#')
  const rawPath = hash >= 0 ? href.slice(0, hash) : href
  const rawFrag = hash >= 0 ? href.slice(hash + 1) : ''
  let frag = rawFrag
  try {
    frag = decodeURIComponent(rawFrag)
  } catch {
    /* 畸形转义按原文 */
  }
  let path = fromPath
  if (rawPath) {
    // 去掉查询串（zip 内文件名不会带 ?x=1；个别生成器会往图片地址后拼版本号）
    const noQuery = rawPath.split('?')[0] ?? rawPath
    let dec = noQuery
    try {
      dec = decodeURIComponent(noQuery)
    } catch {
      /* 同上 */
    }
    const base = dirOf(fromPath)
    const parts = (base ? base.split('/') : []).concat(dec.split('/'))
    const out: string[] = []
    for (const part of parts) {
      if (!part || part === '.') continue
      if (part === '..') {
        out.pop()
        continue
      }
      out.push(part)
    }
    path = out.join('/')
  }
  return { path, frag }
}

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml')
}

function xmlError(doc: Document): boolean {
  return !!doc.getElementsByTagName('parsererror')[0] || doc.documentElement?.localName === 'parsererror'
}

/** 按 localName 取所有后代元素（忽略命名空间前缀与大小写差异） */
function byLocal(root: Document | Element, local: string): Element[] {
  const want = local.toLowerCase()
  const out: Element[] = []
  const list = root.getElementsByTagName('*')
  for (let i = 0; i < list.length; i++) {
    const el = list[i]!
    if ((el.localName ?? '').toLowerCase() === want) out.push(el)
  }
  return out
}

function imageMimeOf(p: string): string | null {
  const e = p.toLowerCase().split('.').pop() ?? ''
  switch (e) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    case 'bmp':
      return 'image/bmp'
    default:
      return null
  }
}

function imgPlaceholder(text: string): HTMLElement {
  const span = document.createElement('span')
  span.className = 'md-img-ph'
  span.textContent = text
  return span
}

// ---------------------------------------------------------------- 目录（nav / ncx）

interface NavEntry {
  label: string
  path: string
  frag: string
  depth: number
}

/** EPUB3 的 nav.xhtml：找 `epub:type` 含 toc 的 `<nav>`（没有就取第一个），按嵌套 ol/ul 算层级 */
function parseNav3(zip: ZipLookup, navPath: string): NavEntry[] {
  const raw = zip.get(navPath)
  if (!raw) return []
  const doc = new DOMParser().parseFromString(
    expandSelfClosingTags(decodeText(raw)),
    'text/html',
  )
  const navs = [...doc.querySelectorAll('nav')]
  if (!navs.length) return []
  const tocNav =
    navs.find((n) => (n.getAttribute('epub:type') ?? '').split(/\s+/).includes('toc')) ?? navs[0]!
  const out: NavEntry[] = []
  for (const a of [...tocNav.querySelectorAll('a[href]')]) {
    const href = (a.getAttribute('href') ?? '').trim()
    if (!href) continue
    let depth = 0
    let p: Element | null = a.parentElement
    while (p && p !== tocNav) {
      if (p.localName === 'ol' || p.localName === 'ul') depth++
      p = p.parentElement
    }
    const label = (a.textContent ?? '').replace(/\s+/g, ' ').trim()
    const { path, frag } = resolveHref(navPath, href)
    out.push({ label, path, frag, depth })
  }
  return out
}

/** EPUB2 的 NCX（toc.ncx）：递归 navPoint → navLabel/text + content[src] */
function parseNcx(zip: ZipLookup, ncxPath: string): NavEntry[] {
  const raw = zip.get(ncxPath)
  if (!raw) return []
  const doc = parseXml(decodeText(raw))
  if (xmlError(doc)) return []
  const out: NavEntry[] = []
  const walk = (parent: Element, depth: number): void => {
    for (const child of [...parent.children]) {
      if ((child.localName ?? '').toLowerCase() !== 'navpoint') continue
      let label = ''
      for (const c of [...child.children]) {
        if ((c.localName ?? '').toLowerCase() === 'navlabel') {
          label = (byLocal(c, 'text')[0]?.textContent ?? '').trim()
          break
        }
      }
      let src = ''
      for (const c of [...child.children]) {
        if ((c.localName ?? '').toLowerCase() === 'content') {
          src = (c.getAttribute('src') ?? '').trim()
          break
        }
      }
      if (src) {
        const { path, frag } = resolveHref(ncxPath, src)
        out.push({ label: label.replace(/\s+/g, ' ').trim(), path, frag, depth })
      }
      walk(child, depth + 1)
    }
  }
  walk(doc.documentElement, 0)
  return out
}

// ---------------------------------------------------------------- 正文构建

interface Section {
  /** zip 内的章节路径（链接解析的基准） */
  path: string
  /** 合并后的全局 section id */
  sectionId: string
  /** 书内原 id → 合并后唯一 id */
  idMap: Map<string, string>
  el: HTMLElement
}

interface BuildResult {
  html: string
  headings: ReflowHeading[]
}

/** 核心：把已解开的 EPUB 文件表变成"净化后的整篇 HTML + 目录" */
function buildEpubDocument(zip: ZipLookup, blobUrls: string[]): BuildResult {
  // ---- 1. DRM：只放行字体混淆，其余加密一律拒绝（不提供解密）
  const encRaw = zip.get('META-INF/encryption.xml')
  if (encRaw) {
    const encText = decodeText(encRaw)
    const algs = [...encText.matchAll(/Algorithm\s*=\s*"([^"]*)"/g)].map((m) => m[1] ?? '')
    const FONT_ALGS = new Set([
      'http://www.idpf.org/2008/embedding',
      'http://ns.adobe.com/pdf/enc#RC',
    ])
    if (algs.some((a) => a && !FONT_ALGS.has(a))) throw new Error(DRM_MSG)
  }

  // ---- 2. container.xml → OPF 路径
  const containerRaw = zip.get('META-INF/container.xml')
  if (!containerRaw) throw new Error('不是有效的 EPUB：缺少 META-INF/container.xml')
  const cdoc = parseXml(decodeText(containerRaw))
  if (xmlError(cdoc)) throw new Error('不是有效的 EPUB：container.xml 解析失败')
  const rootfiles = byLocal(cdoc, 'rootfile')
  const opfPath = rootfiles.map((e) => (e.getAttribute('full-path') ?? '').trim()).find(Boolean)
  if (!opfPath) throw new Error('不是有效的 EPUB：找不到 OPF 内容描述文件')

  // ---- 3. OPF：manifest + spine
  const opfRaw = zip.get(opfPath)
  if (!opfRaw) throw new Error(`EPUB 的内容描述文件缺失：${opfPath}`)
  const opf = parseXml(decodeText(opfRaw))
  if (xmlError(opf)) throw new Error('不是有效的 EPUB：OPF 解析失败')

  interface ManifestItem {
    path: string
    mediaType: string
    properties: string
  }
  const manifest = new Map<string, ManifestItem>()
  for (const item of byLocal(opf, 'item')) {
    const id = item.getAttribute('id')
    const href = (item.getAttribute('href') ?? '').trim()
    if (!id || !href) continue
    const { path } = resolveHref(opfPath, href)
    manifest.set(id, {
      path,
      mediaType: (item.getAttribute('media-type') ?? '').toLowerCase(),
      properties: item.getAttribute('properties') ?? '',
    })
  }

  const spineEl = byLocal(opf, 'spine')[0]
  if (!spineEl) throw new Error('不是有效的 EPUB：缺少 spine（阅读顺序）')
  const spineItems: ManifestItem[] = []
  for (const ref of [...spineEl.children]) {
    if ((ref.localName ?? '').toLowerCase() !== 'itemref') continue
    const idref = ref.getAttribute('idref')
    if (!idref) continue
    const it = manifest.get(idref)
    if (!it) continue
    const looksHtml =
      it.mediaType === 'application/xhtml+xml' ||
      it.mediaType === 'text/html' ||
      /\.x?html?$/i.test(it.path)
    if (!looksHtml) continue
    spineItems.push(it)
  }
  if (!spineItems.length) throw new Error('这本 EPUB 里没有可显示的正文')

  // ---- 4. 逐章：解析 → 清理 → 图片 → 链接用 id 唯一化 → 合并
  const usedIds = new Set<string>()
  const allocId = (want: string): string => {
    const base = want || 'sec'
    let id = base
    let n = 1
    while (usedIds.has(id)) id = `${base}__${n++}`
    usedIds.add(id)
    return id
  }

  const sections: Section[] = []
  const sectionByPath = new Map<string, Section>()
  let imgCount = 0
  let headingSeq = 0

  for (const item of spineItems) {
    if (sections.length >= MAX_SPINE_DOCS) break
    const raw = zip.get(item.path)
    if (!raw) continue
    if (raw.length > MAX_TEXT_ENTRY) throw new Error('EPUB 里的章节文件太大（超过 8 MB），已拒绝')
    const doc = new DOMParser().parseFromString(
      expandSelfClosingTags(decodeText(raw)),
      'text/html',
    )
    const body = doc.body
    if (!body) continue

    // 4a. 先摘掉脚本类 / 嵌入类 / 样式类节点（净化器也会挡，这里先拿掉减少噪音）
    for (const bad of [
      ...body.querySelectorAll(
        'script,style,link,iframe,object,embed,noscript,template,form,input,button,textarea,select,canvas,video,audio,svg,math',
      ),
    ]) {
      bad.remove()
    }

    // 4b. 图片：zip 内资源 → Blob URL；远程 / 缺失 / 不支持格式 → 占位
    for (const img of [...body.querySelectorAll('img')]) {
      const src = (img.getAttribute('src') ?? '').trim()
      const alt = (img.getAttribute('alt') ?? '').trim()
      let replacement: string | null = null
      if (!src) {
        replacement = alt ? `${alt}（图片地址是空的）` : '图片地址是空的'
      } else if (/^data:image\//i.test(src)) {
        // 内联图片：不联网、不读盘 —— 放行（CSP img-src data: 已允许）
        img.removeAttribute('srcset')
      } else if (/^https?:/i.test(src) || src.startsWith('//')) {
        replacement = alt ? `${alt}（远程图片不自动加载）` : '远程图片不自动加载'
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(src)) {
        replacement = alt ? `${alt}（不支持的图片地址）` : '不支持的图片地址'
      } else {
        const { path: imgPath } = resolveHref(item.path, src)
        const data = zip.get(imgPath)
        const mime = imageMimeOf(imgPath)
        if (!data || !mime) {
          replacement = alt ? `${alt}（图片缺失或格式不支持）` : '图片缺失或格式不支持'
        } else if (data.length > MAX_IMAGE_BYTES) {
          replacement = alt ? `${alt}（图片太大，未加载）` : '图片太大，未加载'
        } else if (imgCount >= MAX_IMAGES) {
          replacement = alt ? `${alt}（图片太多，未加载）` : '图片太多，未加载'
        } else {
          imgCount++
          const url = URL.createObjectURL(new Blob([data as unknown as BlobPart], { type: mime }))
          blobUrls.push(url)
          img.setAttribute('src', url)
          img.removeAttribute('srcset')
          img.removeAttribute('style')
          img.setAttribute('loading', 'lazy')
        }
      }
      if (replacement) img.replaceWith(imgPlaceholder(replacement))
    }

    // 4c. 包成 section（章节分隔 + 稳定锚点）
    const sec = document.createElement('section')
    sec.className = 'epub-sec'
    const sectionId = allocId(`epub-sec-${sections.length + 1}`)
    sec.id = sectionId
    while (body.firstChild) sec.appendChild(body.firstChild)

    // 4d. id 全局唯一化（不同章节可能都有 id="p1"），记下映射给链接和目录用
    const idMap = new Map<string, string>()
    for (const el of [...sec.querySelectorAll('[id]')]) {
      const old = el.getAttribute('id') ?? ''
      if (!old) continue
      const next = allocId(old)
      el.id = next
      if (!idMap.has(old)) idMap.set(old, next)
    }
    // 老式 `<a name="...">` 当作锚点处理（EPUB2 里很常见）
    for (const a of [...sec.querySelectorAll('a[name]')]) {
      const nm = a.getAttribute('name') ?? ''
      if (nm) {
        if (!a.id) {
          const next = allocId(nm)
          a.id = next
          if (!idMap.has(nm)) idMap.set(nm, next)
        }
      }
      a.removeAttribute('name')
    }
    // 没 id 的标题补一个（目录兜底 / 章节内定位用）
    for (const h of [...sec.querySelectorAll('h1,h2,h3,h4,h5,h6')]) {
      if (!h.id) h.id = allocId(`epub-h-${++headingSeq}`)
    }

    const rec: Section = { path: item.path, sectionId, idMap, el: sec }
    sections.push(rec)
    sectionByPath.set(item.path, rec)
  }
  if (!sections.length) throw new Error('这本 EPUB 里没有可显示的正文')

  // ---- 5. 链接重写（这一步需要所有章节的 idMap，所以放在合并之后）
  const dead = (a: Element): void => {
    a.removeAttribute('href')
    a.classList.add('md-link-dead')
    a.setAttribute('title', '暂不支持打开这类链接（只允许应用内跳转与 http / https / mailto）')
  }
  for (const rec of sections) {
    for (const a of [...rec.el.querySelectorAll('a')]) {
      const href = (a.getAttribute('href') ?? '').trim()
      a.removeAttribute('target')
      // 没有 href 的 <a> 只是锚点（原 XHTML 里常是自闭合的 <a id="..."/>）——不是链接，别给它套死链样式
      if (!href) continue
      if (href.startsWith('#')) {
        const frag = resolveHref(rec.path, href).frag
        const mapped = frag ? rec.idMap.get(frag) : undefined
        if (mapped) a.setAttribute('href', `#${mapped}`)
        else dead(a)
        continue
      }
      if (/^(https?|mailto):/i.test(href)) {
        a.setAttribute('rel', 'noopener noreferrer')
        a.setAttribute('data-md-href', href)
        continue
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
        dead(a)
        continue
      }
      // 书内相对链接：指向另一章（或本章）的某段
      const { path: targetPath, frag } = resolveHref(rec.path, href)
      const target = sectionByPath.get(targetPath)
      if (!target) {
        dead(a)
        continue
      }
      const mapped = frag ? target.idMap.get(frag) : undefined
      a.setAttribute('href', mapped ? `#${mapped}` : `#${target.sectionId}`)
    }
  }

  // ---- 6. 合并 + 净化
  const root = document.createElement('div')
  for (const rec of sections) root.appendChild(rec.el)
  const html = DOMPurify.sanitize(root.innerHTML, SANITIZE) as string

  // ---- 7. 目录：优先 EPUB3 nav → EPUB2 ncx → 退化成标题提取
  const headings: ReflowHeading[] = []
  const pushNav = (entries: NavEntry[]): void => {
    for (const e of entries) {
      const target = sectionByPath.get(e.path)
      if (!target) continue
      const mapped = e.frag ? target.idMap.get(e.frag) : undefined
      const id = mapped ?? target.sectionId
      if (headings.some((h) => h.id === id)) continue
      headings.push({
        id,
        level: Math.min(6, Math.max(1, e.depth + 1)),
        text: e.label || '（无标题）',
      })
    }
  }
  const navItem = [...manifest.values()].find((it) =>
    it.properties.split(/\s+/).includes('nav'),
  )
  if (navItem) pushNav(parseNav3(zip, navItem.path))
  if (!headings.length) {
    const tocId = spineEl.getAttribute('toc')
    const ncx = tocId ? manifest.get(tocId) : undefined
    if (ncx) pushNav(parseNcx(zip, ncx.path))
  }
  if (!headings.length) {
    for (const h of [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')]) {
      const text = (h.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      headings.push({
        id: h.id,
        level: Number(h.tagName.slice(1)) || 2,
        text: text.slice(0, 200),
      })
    }
  }

  return { html, headings }
}

// ---------------------------------------------------------------- 对外入口

export class EpubDocument implements ReflowDocument {
  private constructor(
    readonly name: string,
    readonly path: string,
    readonly fingerprint: string,
    readonly html: string,
    readonly headings: readonly ReflowHeading[],
    readonly byteLength: number,
    private readonly blobUrls: string[],
  ) {}

  static async open(bytes: Uint8Array, name: string, path = ''): Promise<EpubDocument> {
    const fingerprint = await fingerprintOf(bytes)
    let files: Record<string, Uint8Array>
    try {
      files = unzipEpub(bytes)
    } catch (e) {
      // 已经是我们自己的上限提示就原样抛；fflate 的 ZIP 错误换成能看懂的话
      if (e instanceof Error && /EPUB|解压/.test(e.message)) throw e
      throw new Error('不是有效的 EPUB 文件（不是 ZIP 或已损坏）')
    }
    const blobUrls: string[] = []
    try {
      const zip = new ZipLookup(files)
      const { html, headings } = buildEpubDocument(zip, blobUrls)
      return new EpubDocument(name, path, fingerprint, html, headings, bytes.length, blobUrls)
    } catch (e) {
      // 半途失败：已创建的 Blob URL 不能泄漏
      for (const u of blobUrls) {
        try {
          URL.revokeObjectURL(u)
        } catch {
          /* ignore */
        }
      }
      throw e
    }
  }

  get hasHeadings(): boolean {
    return this.headings.length > 0
  }

  close(): void {
    for (const u of this.blobUrls) {
      try {
        URL.revokeObjectURL(u)
      } catch {
        /* 已回收过，忽略 */
      }
    }
    this.blobUrls.length = 0
  }
}
