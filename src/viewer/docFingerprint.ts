/**
 * 文档内容指纹（Markdown / TXT / EPUB 共用）。
 *
 * 用途与 PDF 的 pdf.js fingerprint 相同：按内容认文档——
 * 改名、换目录、换缩放，阅读位置都还认得出来。
 * 不追求密码学强度，但 SHA-256 可用时就用它（WebView2 / Edge 都有）。
 */

/** 32 位 FNV-1a（兜底：没有 `crypto.subtle` 的环境用） */
function fnv1a(bytes: Uint8Array): string {
  let h = 0x811c9dc5
  // 抽样到最多 64 KB：指纹只用来区分文档，不需要密码学强度，也不该为它多扫一遍大文件
  const step = Math.max(1, Math.floor(bytes.length / 65536))
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i]!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${h.toString(16)}-${bytes.length.toString(16)}`
}

/** 内容指纹：SHA-256 的前 16 字节（hex），拿不到 subtle 时退回 FNV-1a */
export async function fingerprintOf(bytes: Uint8Array): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle
    if (subtle) {
      // 只切一份 ArrayBuffer 视图，不复制整份字节
      const view = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      const digest = await subtle.digest('SHA-256', view as ArrayBuffer)
      return [...new Uint8Array(digest)]
        .slice(0, 16)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    }
  } catch {
    /* 非安全上下文 / 老 WebView：走下面的兜底 */
  }
  return fnv1a(bytes)
}
