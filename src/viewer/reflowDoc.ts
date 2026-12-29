/**
 * 连续重排通道（Markdown / TXT / EPUB）共用的文档契约。
 *
 * 三种格式的解析各写各的（markdown-it / 纯文本分段 / zip 解包），
 * 但产物形状是一样的：**一段净化好的 HTML + 目录 + 内容指纹**。
 * 这样 `MarkdownViewer.vue`（本质是"重排阅读器"）只需要认这一个接口，
 * 不必知道背后是哪种格式 —— 滚动、字号缩放、查找、大纲、位置记忆全都只写一份。
 *
 * ⚠️ 别把 PDF 塞进这个接口：它有页、有画布、有批注，是另一条链路。
 */
export interface ReflowHeading {
  /** 稳定 id（同时写进 DOM 的 `id`，大纲跳转 / 位置锚点都按它找） */
  id: string
  /** 1–6，与 DOM 的 h1..h6 对应（目录层级也映射到这里） */
  level: number
  text: string
}

export interface ReflowDocument {
  readonly name: string
  /** 真实路径（桌面端）；浏览器端是空串 —— Markdown 本地图片靠它判断能不能读 */
  readonly path: string
  /** 内容指纹（SHA-256 前 16 字节）：位置记忆的键 */
  readonly fingerprint: string
  /** **已经安全化**的正文 HTML，可直接 v-html */
  readonly html: string
  /** 目录（大纲） */
  readonly headings: readonly ReflowHeading[]
  readonly byteLength: number
  /** 换文档 / 关窗口时释放（EPUB 的图片 Blob URL 在这里回收） */
  close(): void
}
