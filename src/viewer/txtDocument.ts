/**
 * TXT 文档模型 —— 从字节到"可以安全塞进 DOM 的 HTML"。
 *
 * 和 Markdown 通道同属**连续重排**（不共用解析器，但共用阅读器）：
 * 产物同样是 `{ html, headings, fingerprint }`，交给 `MarkdownViewer` 渲染。
 *
 * ## 三件真正麻烦的事
 * 1. **编码**：中文下载站的 txt 有大量是 GBK / GB18030，直接按 UTF-8 解是满屏乱码。
 *    顺序：BOM（UTF-8 / UTF-16LE / UTF-16BE）→ 严格 UTF-8 试解码 → 回退 GB18030
 *    （GBK / GB2312 的超集）。UTF-8 能解通就绝不走 GB18030 —— 反过来的话
 *    ASCII 文本虽也能解，但 UTF-8 的中文会被拆成乱码。
 * 2. **硬换行**：txt 里的换行是"排版折行"不是"段落边界"（每 40–80 字就断一行）。
 *    直接显示会到处断行。这里按 **空行或行首缩进** 分段，段内的单换行合并回去；
 *    中文两侧直接拼，英文断行补一个空格。
 * 3. **安全**：不做任何 Markdown / HTML 解析 —— 原文全部转义，`#`、`*`、`<script>`
 *    都只是普通文字。输出 markup 全部由本文件生成，没有任何用户字符串进属性。
 *
 * ## 章节识别（给大纲用）
 * `第X章 / 第X回 / 第X节 / 序章 / 楔子 / 番外 ...` 这种短行当作章节标题（h2），
 * 这样长篇小说也能有目录，位置记忆也有锚点。识别不了（没有章节行）就退化成
 * 纯段落 —— 大纲空、位置按整体滚动比例记，照常能读。
 */
import type { ReflowDocument, ReflowHeading } from './reflowDoc'
import { fingerprintOf } from './docFingerprint'

export interface TxtDecode {
  text: string
  /** 实际用的解码方式，调试 / 提示用 */
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030'
}

/**
 * 字节 → 文本。永不抛错（实在解不了就按 UTF-8 宽松替换，至少能显示 ASCII 部分）。
 *
 * ⚠️ `TextDecoder` 的 `gb18030` 是 WHATWG Encoding 标准的一部分，Chromium（WebView2 / Edge）
 *    都内置；不支持的极端环境退回 UTF-8（乱码但不会崩）。
 */
export function decodeTxtBytes(bytes: Uint8Array): TxtDecode {
  // ① BOM 优先 —— 它比任何猜测都可信
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      text: new TextDecoder('utf-8').decode(bytes.subarray(3)),
      encoding: 'utf-8',
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      encoding: 'utf-16le',
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      encoding: 'utf-16be',
    }
  }
  // ② 严格 UTF-8：能解通就用它（英文 / 现代中文文本的绝大多数）
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      encoding: 'utf-8',
    }
  } catch {
    /* 不是合法 UTF-8 —— 继续往下试 */
  }
  // ③ 中文 txt 最常见的"老编码"：GB18030（GBK / GB2312 的超集）
  try {
    return {
      text: new TextDecoder('gb18030').decode(bytes),
      encoding: 'gb18030',
    }
  } catch {
    return {
      text: new TextDecoder('utf-8').decode(bytes),
      encoding: 'utf-8',
    }
  }
}

const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => HTML_ESC[c] ?? c)
}

/** 章节行：「第一章」「第 12 回 标题」「序章」「番外 3」这类，且不能太长（避免误伤正文） */
const CHAPTER_RE = /^第[0-9０-９零〇一二三四五六七八九十百千万两]+[章回节卷集部篇](?:[\s:：、.．\-]|$)/
const SPECIAL_RE = /^(?:序章|序言|前言|楔子|引子|尾声|后记|番外|终章)(?:[\s:：、.．\-]|$)/

function isChapterLine(trimmed: string): boolean {
  if (!trimmed || trimmed.length > 50) return false
  return CHAPTER_RE.test(trimmed) || SPECIAL_RE.test(trimmed)
}

/**
 * 宽字符（CJK 汉字 / 标点 / 全角符号）—— 段内合并时两侧直接拼，不加空格。
 * 英文单词被硬换行拆开时（两侧都是 ASCII）才补一个空格，否则 `hello` + `world` 变成 `helloworld`。
 */
const WIDE_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/

function joinWrapped(prev: string, next: string): string {
  if (!prev) return next
  const last = prev[prev.length - 1]!
  const first = next[0]!
  if (WIDE_RE.test(last) || WIDE_RE.test(first)) return prev + next
  return `${prev} ${next}`
}

export interface TxtHtml {
  html: string
  headings: ReflowHeading[]
}

/**
 * 纯文本 → 安全 HTML + 章节大纲。
 *
 * 规则（尽量简单、可预测）：
 *   · 空行 = 段落边界
 *   · 行首缩进（全角空格 / 制表符 / 多个空格）= 新段落开始（中文 txt 常见写法）
 *   · 章节行 = 独立的 `<h2>`（同时记进大纲）
 *   · 其余行 = 接着上一段（硬换行合并）
 */
export function txtToHtml(text: string): TxtHtml {
  // 统一换行；去掉 NUL（有些下载站的 txt 末尾有一串 \0 填充）
  const src = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '')
  const lines = src.split('\n')
  const out: string[] = []
  const headings: ReflowHeading[] = []
  let para = ''
  let sec = 0

  const flush = (): void => {
    const t = para.trim()
    if (t) out.push(`<p>${escapeHtml(t)}</p>`)
    para = ''
  }

  for (const raw of lines) {
    const line = raw.replace(/\uFEFF/g, '')
    const trimmed = line.trim()
    if (!trimmed) {
      flush()
      continue
    }
    if (isChapterLine(trimmed)) {
      flush()
      sec++
      const id = `txt-sec-${sec}`
      headings.push({ id, level: 2, text: trimmed })
      out.push(`<h2 id="${id}">${escapeHtml(trimmed)}</h2>`)
      continue
    }
    // 行首缩进 = 新段落（全角空格 U+3000 也算空白；JS 的 trim 会去掉它）
    if (/^[\s\u3000]/.test(line)) flush()
    para = joinWrapped(para, trimmed)
  }
  flush()

  return { html: out.join('\n'), headings }
}

export class TxtDocument implements ReflowDocument {
  private constructor(
    readonly name: string,
    readonly path: string,
    readonly fingerprint: string,
    readonly html: string,
    readonly headings: readonly ReflowHeading[],
    readonly byteLength: number,
    readonly encoding: TxtDecode['encoding'],
  ) {}

  static async open(bytes: Uint8Array, name: string, path = ''): Promise<TxtDocument> {
    const { text, encoding } = decodeTxtBytes(bytes)
    const { html, headings } = txtToHtml(text)
    const fingerprint = await fingerprintOf(bytes)
    return new TxtDocument(name, path, fingerprint, html, headings, bytes.length, encoding)
  }

  get hasHeadings(): boolean {
    return this.headings.length > 0
  }

  close(): void {
    /* 没有需要释放的原生资源；保留方法以对齐 ReflowDocument 契约 */
  }
}
