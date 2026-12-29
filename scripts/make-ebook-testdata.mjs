/**
 * 生成 TXT / EPUB / MOBI 的测试语料（供 `scripts/test-ebooks.mjs` 和手工验收用）。
 *
 * 用法：node scripts/make-ebook-testdata.mjs
 *
 * 产出（都在 public/testdata/，该目录不入库）：
 *   txt-basic.txt      UTF-8：章节行、硬换行段落、中英混排
 *   txt-gbk.txt        GBK 编码（中文下载站最常见的"老编码"）
 *   txt-utf16.txt      UTF-16 LE + BOM
 *   txt-unsafe.txt     含 <script> / 事件属性 / Markdown 标记（全部应显示为纯文本）
 *   txt-large.txt      ~2 MB（首屏性能记录用）
 *   book.epub          EPUB3：nav 目录、图片、远程图、危险链接、内联样式、字体混淆的 encryption
 *   book2.epub         EPUB2：toc.ncx 目录（验证 NCX 回退）
 *   book-drm.epub      带 AES 加密的 EPUB（应被拒绝并说明 DRM）
 *   sample.mobi        假 MOBI（只用于验证"打开弹引导框"）
 *   sample.azw3      假 AZW3（同上）
 *   sample.azw        假 AZW（同上）
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { zipSync } from 'fflate'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'public/testdata')

// ---------------------------------------------------------------- 一张最小的 PNG

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** 带横向渐变的 RGB PNG —— 一眼能看出"图真的画上去了" */
function makePng(width, height) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((width * 3 + 1) * height)
  let o = 0
  for (let y = 0; y < height; y++) {
    raw[o++] = 0
    for (let x = 0; x < width; x++) {
      raw[o++] = Math.round((x / width) * 255)
      raw[o++] = 90
      raw[o++] = Math.round((y / height) * 200)
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const text = (s) => new TextEncoder().encode(s)

// ---------------------------------------------------------------- TXT 样本

const filler = Array.from(
  { length: 15 },
  (_, i) =>
    `　　填充段落 ${i + 1}：这是一段用来把第二章推到屏幕下方的文字，确认大纲跳转真的滚动了。\n填充的第二行继续，用来检验硬换行合并。`,
).join('\n\n')

const txtBasic = `多格式阅读器 TXT 样本

第一章 起始

　　这是第一段中文正文，带着一点
硬换行：这两行在原文里被拆开了，读的时候应该连成一句。

This is the first English paragraph, hard-wrapped
across two lines so it should have a space.

${filler}

第二章 继续

最后一段，确认章节能进目录，也确认段落之间没有丢字。
`

const txtUnsafe = `TXT 安全样本：下面都是普通文字，不是标签

<script>window.__txtXss = 1</script>

<img src="x" onerror="window.__txtXss = 2">

# 这一行不是 Markdown 标题，只是一个井号开头的段落

**星号**和\`反引号\`也不该被解释成格式。

正常段落作为对照：这一段应该正常显示。
`

// GBK 字节：用 PowerShell 的 [System.Text.Encoding]::GetEncoding(936) 产出后抄在这里
// 原文："中文编码测试：这是 GBK 编码的文本。\n第一章 开始\n这一段用来确认 GBK 能正确解码为中文。"
const txtGbkHex =
  'd6d0cec4b1e0c2ebb2e2cad4a3bad5e2cac72047424b20b1e0c2ebb5c4cec4b1bea1a30a' +
  'b5dad2bbd5c220bfaacabc0ad5e2d2bbb6ced3c3c0b4c8b7c8cf2047424b20c4dcd5fdc8b7bde2c2ebceaa' +
  'd6d0cec4a1a3'

function txtLarge(targetBytes) {
  let out = 'TXT 大文件样本\n\n'
  let i = 1
  while (Buffer.byteLength(out, 'utf8') < targetBytes) {
    out += `第${i}章 第 ${i} 节\n\n`
    out += `这是第 ${i} 章的一段正文，用来撑大文件体积并检验章节识别与渲染。`.repeat(3) + '\n\n'
    i++
  }
  return out
}

// ---------------------------------------------------------------- EPUB 样本

const PNG = makePng(240, 120)

function makeEpub3() {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:epl-test-book-1</dc:identifier>
    <dc:title>EPUB 测试书</dc:title>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="pic" href="images/pic.png" media-type="image/png"/>
    <item id="font" href="font.otf" media-type="font/otf"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`

  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目录</title></head>
<body>
<nav epub:type="toc" id="toc">
  <ol>
    <li><a href="ch1.xhtml">第一章 起点</a></li>
    <li><a href="ch2.xhtml">第二章 继续</a>
      <ol>
        <li><a href="ch2.xhtml#sub1">小节 A</a></li>
      </ol>
    </li>
  </ol>
</nav>
</body>
</html>`

  const ch1 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第一章</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<h1 id="c1-title">第一章 起点</h1>
<p>这是第一章的正文，用来确认 EPUB 文本真的渲染出来了。</p>
<p id="para2">第二段有<b>加粗</b>和<em>斜体</em>，都应该能看到。</p>
<p><img src="images/pic.png" alt="本地插图"/></p>
<p><img src="https://example.com/remote.png" alt="远程图"/></p>
<p><img src="images/missing.png" alt="缺图"/></p>
<p><a id="next-link" href="ch2.xhtml">下一章</a> · <a id="ext-link" href="https://example.com/docs">外部链接</a> · <a id="js-link" href="javascript:alert(1)">坏链接</a></p>
<script>window.__epubXss = 1</script>
<div style="position:fixed;inset:0;background:red">带内联样式的块</div>
</body>
</html>`

  const ch2 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章</title></head>
<body>
<h1 id="c2-title">第二章 继续</h1>
<p id="sec2">第二章的段落，确认两章都合并进同一篇文档了。</p>
<h2 id="sub1">小节 A</h2>
<p><a id="back-link" href="ch1.xhtml#para2">回到第一段</a></p>
<p id="after-self-anchor"><a id="selfclose-anchor"/>这段文字写在一个自闭合锚点后面，如果解析器把 &lt;a id=&quot;…&quot;/&gt; 当开标签，这段就会被卷进链接元素里。</p>
</body>
</html>`

  // 样式表如果被应用会被 CSP 拦；这里写一条故意危险的规则，确认它**没有**生效
  const css = `body { display: none; } p { color: red; }`

  // 只含"字体混淆"的 encryption（IDPF 字体混淆，**不是** DRM）—— 应该能被正常打开
  const encryption = `<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/font.otf"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`

  return zipSync({
    mimetype: [text('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': text(containerXml),
    'META-INF/encryption.xml': text(encryption),
    'OEBPS/content.opf': text(opf),
    'OEBPS/nav.xhtml': text(nav),
    'OEBPS/ch1.xhtml': text(ch1),
    'OEBPS/ch2.xhtml': text(ch2),
    'OEBPS/style.css': text(css),
    'OEBPS/images/pic.png': PNG,
  })
}

function makeEpub2() {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:epl-test-book-2</dc:identifier>
    <dc:title>EPUB2 测试书</dc:title>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="part1" href="part1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="part1"/>
  </spine>
</package>`
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:epl-test-book-2"/></head>
  <docTitle><text>EPUB2 测试书</text></docTitle>
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>序章</text></navLabel>
      <content src="part1.xhtml"/>
      <navPoint id="np2" playOrder="2">
        <navLabel><text>内节</text></navLabel>
        <content src="part1.xhtml#inner"/>
      </navPoint>
    </navPoint>
  </navMap>
</ncx>`
  const part1 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>序章</title></head>
<body>
<h1 id="top">序章</h1>
<p>EPUB2 的正文段落，目录走的是 toc.ncx。</p>
<h2 id="inner">内节</h2>
<p>内节的内容。</p>
</body>
</html>`
  return zipSync({
    mimetype: [text('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': text(containerXml),
    'OEBPS/content.opf': text(opf),
    'OEBPS/toc.ncx': text(ncx),
    'OEBPS/part1.xhtml': text(part1),
  })
}

function makeDrmEpub() {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  const encryption = `<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`
  return zipSync({
    mimetype: [text('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': text(containerXml),
    'META-INF/encryption.xml': text(encryption),
    'OEBPS/content.opf': text('<?xml version="1.0"?><package/>'),
  })
}

// ---------------------------------------------------------------- 落盘

await mkdir(outDir, { recursive: true })

await writeFile(resolve(outDir, 'txt-basic.txt'), txtBasic, 'utf8')
await writeFile(resolve(outDir, 'txt-gbk.txt'), Buffer.from(txtGbkHex, 'hex'))
// UTF-16 LE + BOM
const u16 = Buffer.from('UTF-16 编码测试\n\n第二段文字，确认 BOM 识别正确。\n', 'utf16le')
await writeFile(resolve(outDir, 'txt-utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), u16]))
await writeFile(resolve(outDir, 'txt-unsafe.txt'), txtUnsafe, 'utf8')
await writeFile(resolve(outDir, 'txt-large.txt'), txtLarge(2 * 1024 * 1024), 'utf8')
await writeFile(resolve(outDir, 'book.epub'), makeEpub3())
await writeFile(resolve(outDir, 'book2.epub'), makeEpub2())
await writeFile(resolve(outDir, 'book-drm.epub'), makeDrmEpub())
await writeFile(resolve(outDir, 'sample.mobi'), Buffer.from('dummy mobi bytes — only used to test the guide dialog'))
await writeFile(resolve(outDir, 'sample.azw3'), Buffer.from('dummy azw3 bytes — only used to test the guide dialog'))
await writeFile(resolve(outDir, 'sample.azw'), Buffer.from('dummy azw bytes — only used to test the guide dialog'))

const names = [
  'txt-basic.txt',
  'txt-gbk.txt',
  'txt-utf16.txt',
  'txt-unsafe.txt',
  'txt-large.txt',
  'book.epub',
  'book2.epub',
  'book-drm.epub',
  'sample.mobi',
  'sample.azw3',
  'sample.azw',
]
const { stat } = await import('node:fs/promises')
console.log('电子书测试语料已生成：')
for (const f of names) {
  const s = await stat(resolve(outDir, f))
  console.log(`  · ${f}: ${(s.size / 1024).toFixed(1)} KB`)
}
