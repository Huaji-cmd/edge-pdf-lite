/**
 * 文档类型识别 —— 全应用**唯一**判断"这是什么文档"的地方。
 *
 * ## 为什么按扩展名而不是 MIME
 * 浏览器给的 `File.type` 对 `.md` / `.txt` 极不稳定：Windows 上常是 `text/plain`，
 * 有些环境甚至是空串。按 MIME 分流会出现"同一个文件在这台机器能开、在另一台打不开"。
 * 扩展名至少是**用户和磁盘说话时用的那个东西**，也跟 Rust 侧的闸门完全一致。
 *
 * ## 为什么单独成文件
 * 类型判断散落过：`fileList.ts` 的 `isPdf`、`App.vue` 拖放里的 `/\.pdf$/i`、
 * Rust 的 `ensure_pdf_ext`、`FilesPanel` 的 `accept`。加一种格式要改四处，
 * 漏一处就是"文件能打开但列表里看不见"这种半坏状态。现在前端只从这里取。
 *
 * ## 三类文档
 * · `pdf`                —— 页式版面 + 批注 + 写回（PdfDocument / PdfViewer）
 * · 连续重排通道（reflow）—— `markdown` / `txt` / `epub`：一组会重排的文字，
 *   共用 MarkdownViewer 的滚动 / 字号缩放 / 大纲 / 查找 / 位置记忆
 * · `mobi`               —— **不原生解析**：打开时弹「先转成 EPUB」的引导框。
 *   这一类包含 `.mobi` / `.azw3` / `.azw`（Kindle 私有格式），统一按同一种 kind 处理；
 *   自己解不划算，详见 docs/M16。
 */

export type DocKind = 'pdf' | 'markdown' | 'txt' | 'epub' | 'mobi'

/** 走"连续滚动 + 字号缩放重排"通道的类型（共用同一个阅读器组件） */
export type ReflowKind = 'markdown' | 'txt' | 'epub'

/** 支持的扩展名（小写，带点）。顺序即提示里的顺序 */
export const DOC_EXTENSIONS = [
  '.pdf',
  '.md',
  '.markdown',
  '.txt',
  '.epub',
  '.mobi',
  '.azw3',
  '.azw',
] as const

/** `<input accept>` / 对话框过滤器共用的一份清单 */
export const OPEN_ACCEPT =
  '.pdf,.md,.markdown,.txt,.epub,.mobi,.azw3,.azw,application/pdf,text/markdown,text/plain,application/epub+zip'

/** 给用户看的类型名 */
export const DOC_KIND_LABEL: Record<DocKind, string> = {
  pdf: 'PDF',
  markdown: 'Markdown',
  txt: 'TXT',
  epub: 'EPUB',
  mobi: 'Kindle（MOBI / AZW3 / AZW）',
}

/**
 * 一次性解析文档的**软上限**（前端这一道；Rust 侧 `ensure_doc_size` 是另一道）。
 *
 * 低配机（8 GB，目标是这个）上，十几到几十 MB 的纯文本已经是几百万字：
 * 这类文件要**一次性解析完并建完整个 DOM**，再大就不是"阅读"而是"考验渲染器"了。
 * PDF 那边仍然是 2 GiB —— 那是二进制，页是按需渲染的，不是同一类成本。
 *
 * · Markdown 16 MiB（HTML 渲染 + 语法分析，比纯文本更贵）
 * · TXT 32 MiB（下载的长篇小说全集常见 5–20 MB；只做转义和分段，便宜一些）
 * · EPUB 32 MiB（压缩包大小；解压后的总量上限在 epubDocument 里另有一道）
 */
export const MD_MAX_BYTES = 16 * 1024 * 1024
export const TXT_MAX_BYTES = 32 * 1024 * 1024
export const EPUB_MAX_BYTES = 32 * 1024 * 1024

/** 拖进来的 File 对象没有真实路径、到不了 Rust 的 stat 闸门，前端按这个上限兜底 */
export function maxBytesOf(kind: DocKind): number {
  switch (kind) {
    case 'markdown':
      return MD_MAX_BYTES
    case 'txt':
      return TXT_MAX_BYTES
    case 'epub':
      return EPUB_MAX_BYTES
    default:
      // PDF 的 2 GiB 闸门在 Rust 侧；mobi 不读取字节（只弹引导框）
      return Number.POSITIVE_INFINITY
  }
}

/** 从文件名判断类型；不认识的返回 `null`（调用方负责给提示，别静默当 PDF 试） */
export function docKindOf(name: string): DocKind | null {
  const n = name.toLowerCase()
  if (n.endsWith('.pdf')) return 'pdf'
  if (n.endsWith('.md') || n.endsWith('.markdown')) return 'markdown'
  if (n.endsWith('.txt')) return 'txt'
  if (n.endsWith('.epub')) return 'epub'
  // Kindle 私有格式统一归到 `mobi` 这一类：都只弹「先转 EPUB」引导，不解析
  if (n.endsWith('.mobi') || n.endsWith('.azw3') || n.endsWith('.azw')) return 'mobi'
  return null
}

export function isSupportedDocument(name: string): boolean {
  return docKindOf(name) !== null
}

/** 是不是走连续重排通道的文档（markdown / txt / epub） */
export function isReflowKind(k: DocKind | null | undefined): k is ReflowKind {
  return k === 'markdown' || k === 'txt' || k === 'epub'
}

/** 类型徽标（文件列表 / 标题栏用得到） */
export function docKindBadge(name: string): string {
  const k = docKindOf(name)
  return k ? DOC_KIND_LABEL[k] : ''
}

/**
 * 徽标的**短标签**：PDF / MD / TXT / EPUB / MOBI / AZW3 / AZW。
 * 和 DOC_KIND_LABEL 分开是因为文件列表的行宽有限 —— "Markdown" 8 个字符
 * 会把文件名挤掉一截，"MD" 两个字符刚刚好。
 */
export function docKindTag(
  name: string,
): 'PDF' | 'MD' | 'TXT' | 'EPUB' | 'MOBI' | 'AZW3' | 'AZW' | '' {
  const k = docKindOf(name)
  if (k === 'pdf') return 'PDF'
  if (k === 'markdown') return 'MD'
  if (k === 'txt') return 'TXT'
  if (k === 'epub') return 'EPUB'
  if (k === 'mobi') {
    const n = name.toLowerCase()
    if (n.endsWith('.azw3')) return 'AZW3'
    if (n.endsWith('.azw')) return 'AZW'
    return 'MOBI'
  }
  return ''
}

/** 拒绝时的统一说法 —— 别让用户猜"到底支持什么" */
export const UNSUPPORTED_HINT =
  '只支持 PDF（.pdf）、Markdown（.md / .markdown）、TXT（.txt）、EPUB（.epub）与 Kindle 格式（MOBI / AZW3 / AZW）文件'
