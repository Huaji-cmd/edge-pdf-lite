/**
 * TXT / EPUB / MOBI 引导的端到端验证（浏览器版）。
 *
 * 覆盖：
 *   1. TXT：UTF-8 渲染、硬换行合并、章节成 h2 / 大纲、能力矩阵（无 PDF 控件、无「转 PDF」）
 *   2. TXT 编码：GBK、UTF-16（带 BOM）正确解码
 *   3. TXT 安全：<script> / 事件属性 / Markdown 标记都只是纯文本
 *   4. 字号缩放 + 查找 + 位置记忆（沿用 Markdown 通道，确认真的合用）
 *   5. EPUB：多章合并、图片 Blob（真的画出来了）、远程/缺图占位、危险链接/脚本/样式不生效、
 *      EPUB3 nav 目录、EPUB2 NCX 目录
 *   6. EPUB 带 DRM：明确报错
 *   7. MOBI：只弹引导框、不读取内容；.docx 仍被拒绝
 *   8. PDF 回归冒烟
 *
 * 用法：
 *   1) npm run build
 *   2) npm run serve:dist        （另开一个终端）
 *   3) node scripts/test-ebooks.mjs
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TID } from './testids.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOTS = resolve(ROOT, 'ebook-shots')
await mkdir(SHOTS, { recursive: true })

const URL_TARGET = process.argv[2] ?? 'http://localhost:4173/'
const TD = resolve(ROOT, 'public/testdata')
const TXT_BASIC = resolve(TD, 'txt-basic.txt')
const TXT_GBK = resolve(TD, 'txt-gbk.txt')
const TXT_UTF16 = resolve(TD, 'txt-utf16.txt')
const TXT_UNSAFE = resolve(TD, 'txt-unsafe.txt')
const TXT_LARGE = resolve(TD, 'txt-large.txt')
const EPUB3 = resolve(TD, 'book.epub')
const EPUB2 = resolve(TD, 'book2.epub')
const EPUB_DRM = resolve(TD, 'book-drm.epub')
const MOBI = resolve(TD, 'sample.mobi')
const AZW3 = resolve(TD, 'sample.azw3')
const AZW = resolve(TD, 'sample.azw')
const PDF = resolve(TD, 'sample-text-20p.pdf')
const PORT = Number(process.env.EPL_EBOOK_PORT ?? 9531)

const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((p) => existsSync(p))

if (!EDGE) {
  console.error('找不到浏览器')
  process.exit(1)
}
for (const p of [TXT_BASIC, TXT_GBK, TXT_UTF16, TXT_UNSAFE, TXT_LARGE, EPUB3, EPUB2, EPUB_DRM, MOBI, AZW3, AZW, PDF]) {
  if (!existsSync(p)) {
    console.error(`找不到 ${p}\n先跑一次：npm run testdata:ebooks（或 npm run testdata:local）`)
    process.exit(1)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const userDataDir = await mkdtemp(join(tmpdir(), 'epl-ebook-'))
let child
let ws
let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`)
  } else {
    failed++
    console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`)
  }
  return ok
}

try {
  child = spawn(
    EDGE,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--window-size=1280,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let wsUrl = null
  for (let i = 0; i < 80 && !wsUrl; i++) {
    await sleep(250)
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null
    } catch {
      /* 还没起来 */
    }
  }
  if (!wsUrl) throw new Error('DevTools 没起来')

  ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res)
    ws.addEventListener('error', rej)
  })

  let id = 0
  const pending = new Map()
  const consoleErrors = []
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id !== undefined && pending.has(m.id)) {
      const { resolve: res, reject } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? reject(new Error(JSON.stringify(m.error))) : res(m.result)
      return
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(
        (m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300),
      )
    }
    if (m.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(
        'EXCEPTION: ' + (m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300),
      )
    }
    // 任何 JS 弹窗（未保存批注确认框等）都别把 CDP 挂住
    if (m.method === 'Page.javascriptDialogOpening') {
      send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    }
  })
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const n = ++id
      pending.set(n, { resolve: res, reject: rej })
      ws.send(JSON.stringify({ id: n, method, params }))
    })

  const evaluate = async (expression, awaitPromise = true) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    }
    return r.result?.value
  }

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'))
  }

  /** 通过 App 的隐藏 input 打开一个文件（浏览器版的唯一入口） */
  async function openViaInput(path) {
    const { root } = await send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: `input[data-tid="${TID.openInput ?? 'open-input'}"]`,
    })
    if (!nodeId) throw new Error('找不到打开文件的 input')
    await send('DOM.setFileInputFiles', { files: [path], nodeId })
  }

  /** 等重排阅读器把内容真的画出来（不是等固定 sleep） */
  /*
   * 等"这一份文档真的画出来了"：除了 blocks/忙遮罩，还必须命中它的专属文字 ——
   * 否则刚 openViaInput 完、新文档还没开始解析时，上一份还在屏幕上，
   * waitReflow 会立刻通过，读到的是**上一篇**的内容（实测踩到过一次偶发假红）。
   */
  async function waitReflow(minBlocks = 1, attempts = 60, expect = '') {
    for (let i = 0; i < attempts; i++) {
      const st = await evaluate(`(() => {
        const v = document.querySelector('[data-tid="${TID.mdViewer}"]');
        if (!v) return null;
        const body = document.querySelector('.md-body');
        if (!body) return null;
        return {
          blocks: body.querySelectorAll('p,h1,h2,h3,li,blockquote').length,
          headings: Number(v.dataset.mdHeadings || 0),
          text: body.innerText || '',
          busy: !!document.querySelector('.overlay'),
        };
      })()`)
      if (st && !st.busy && st.blocks >= minBlocks && (!expect || st.text.includes(expect))) return st
      await sleep(120)
    }
    return null
  }

  async function click(tid) {
    return evaluate(`(() => {
      const b = document.querySelector('[data-tid="${tid}"]');
      if (!b) return false;
      b.click();
      return true;
    })()`)
  }

  const bodyText = () => evaluate(`document.querySelector('.md-body')?.innerText ?? ''`)

  async function openAndWait(path, minBlocks = 1, expect = '') {
    await openViaInput(path)
    return waitReflow(minBlocks, 60, expect)
  }

  await send('Page.enable')
  await send('Runtime.enable')
  console.log(`→ 打开 ${URL_TARGET}`)
  await send('Page.navigate', { url: URL_TARGET })
  await sleep(1500)

  // ================================================================ 1. TXT（UTF-8）
  console.log('\n[1] TXT（UTF-8）：渲染 / 硬换行合并 / 章节')
  const t0 = Date.now()
  const st1 = await openAndWait(TXT_BASIC, 3, '硬换行')
  check('TXT 在重排阅读器里打开了', !!st1, `${Date.now() - t0} ms`)
  const txt1 = JSON.parse(
    await evaluate(`(() => {
      const b = document.querySelector('.md-body');
      const ps = [...b.querySelectorAll('p')].map(p => p.textContent);
      return JSON.stringify({
        ps,
        h2: [...b.querySelectorAll('h2')].map(h => h.textContent),
        headings: Number(document.querySelector('[data-tid="md-viewer"]').dataset.mdHeadings || 0),
      });
    })()`),
  )
  check('有段落渲染出来', txt1.ps.length >= 4, `p=${txt1.ps.length}`)
  check(
    '中文硬换行被合并成一句',
    txt1.ps.some((p) => p.includes('这是第一段中文正文，带着一点硬换行：这两行在原文里被拆开了')),
    txt1.ps[0]?.slice(0, 40),
  )
  check(
    '英文硬换行合并时保留一个空格',
    txt1.ps.some((p) => p.includes('hard-wrapped across two lines')),
    txt1.ps.find((p) => p.includes('English'))?.slice(0, 60),
  )
  check(
    '章节行变成 h2（第一章 / 第二章）',
    txt1.h2.length === 2 && /第一章/.test(txt1.h2[0] ?? '') && /第二章/.test(txt1.h2[1] ?? ''),
    JSON.stringify(txt1.h2),
  )
  check('大纲条目数 = 2', txt1.headings === 2, `headings=${txt1.headings}`)
  await shot('01-txt-basic')

  // ================================================================ 2. 能力矩阵
  console.log('\n[2] 能力矩阵（重排文档不该有 PDF 专属控件）')
  const absent = JSON.parse(
    await evaluate(`(() => {
      const tids = ['annot-toggle','save','unsaved','page-input','prev','next','mode-single','mode-dual','pm-select','fit-width','fit-page','undo','redo','side-thumbs'];
      const missing = tids.filter(t => !document.querySelector('[data-tid="'+t+'"]'));
      return JSON.stringify({
        missing, total: tids.length,
        convert: !!document.querySelector('[data-tid="md-convert"]'),
        outlineTip: document.querySelector('[data-tid="side-outline"]')?.title ?? '',
      });
    })()`),
  )
  check('批注/保存/页码/单双页/缩略图入口全部不存在', absent.missing.length === absent.total, `缺 ${absent.missing.length}/${absent.total}`)
  check('TXT 不显示「转 PDF 后批注」（那是 Markdown 专属）', absent.convert === false)
  check('目录提示改成通用标题/章节', /目录（标题 \/ 章节）/.test(absent.outlineTip), absent.outlineTip)

  // ================================================================ 3. 大纲跳转 + 缩放
  console.log('\n[3] 大纲跳转 + 字号缩放')
  await click(TID.sideOutline)
  await sleep(350)
  const outlineCount = Number(
    await evaluate(`document.querySelectorAll('[data-tid="${TID.mdOutline}"] [data-heading-id]').length`),
  )
  check('大纲列出来了', outlineCount === 2, `${outlineCount} 条`)
  await evaluate(`document.querySelectorAll('[data-tid="${TID.mdOutline}"] [data-heading-id]')[1].click()`)
  await sleep(300)
  const jumpedTop = Number(await evaluate(`document.querySelector('[data-tid="md-viewer"]').scrollTop`))
  check('点大纲能跳到第二章', jumpedTop > 0, `scrollTop=${jumpedTop}`)

  const beforeFs = Number(await evaluate(`parseFloat(getComputedStyle(document.querySelector('.md-page')).fontSize)`))
  await click(TID.zoomIn)
  await sleep(250)
  const afterFs = Number(await evaluate(`parseFloat(getComputedStyle(document.querySelector('.md-page')).fontSize)`))
  check('放大后字号真的变大了', afterFs > beforeFs, `${beforeFs}px → ${afterFs}px`)
  await click(TID.zoom)
  await sleep(200)

  // ================================================================ 4. 查找（Ctrl+F）
  console.log('\n[4] 页内查找（Ctrl+F 走同一条链路）')
  await evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`,
  )
  await sleep(250)
  check('Ctrl+F 打开了查找条', await evaluate(`!!document.querySelector('[data-tid="md-find"]')`))
  await evaluate(`(() => {
    const i = document.querySelector('[data-tid="md-find-input"]');
    i.value = '硬换行';
    i.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await sleep(400)
  const findCount = await evaluate(`document.querySelector('[data-tid="md-find-count"]')?.textContent?.trim() ?? ''`)
  check('查找到了 TXT 里的词', /1 \/ 1/.test(findCount), findCount)
  await evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
  )
  await sleep(200)

  // ================================================================ 5. TXT 编码
  console.log('\n[5] TXT 编码：GBK / UTF-16')
  await openAndWait(TXT_GBK, 2, '中文编码测试')
  const gbkText = await bodyText()
  check('GBK 文本正确解码为中文', gbkText.includes('中文编码测试：这是 GBK 编码的文本。'), gbkText.slice(0, 40))
  check('GBK 文本的章节行也被认出来了', gbkText.includes('第一章 开始') && gbkText.includes('这一段用来确认 GBK 能正确解码为中文'))
  await shot('02-txt-gbk')

  await openAndWait(TXT_UTF16, 2, 'UTF-16 编码测试')
  const u16Text = await bodyText()
  check('UTF-16（BOM）文本正确解码', u16Text.includes('UTF-16 编码测试') && u16Text.includes('第二段文字，确认 BOM 识别正确。'), u16Text.slice(0, 50))

  // ================================================================ 6. TXT 安全
  console.log('\n[6] TXT 安全：标签与 Markdown 标记都只是文字')
  await openAndWait(TXT_UNSAFE, 3, 'TXT 安全样本')
  const unsafe = JSON.parse(
    await evaluate(`(() => {
      const b = document.querySelector('.md-body');
      return JSON.stringify({
        text: b.innerText,
        scripts: b.querySelectorAll('script').length,
        imgs: b.querySelectorAll('img').length,
        xss: typeof window.__txtXss,
        h1: b.querySelectorAll('h1').length,
        strong: b.querySelectorAll('strong').length,
        code: b.querySelectorAll('code').length,
      });
    })()`),
  )
  check('<script> 没有执行（也没被创建成元素）', unsafe.xss === 'undefined' && unsafe.scripts === 0, `xss=${unsafe.xss} script=${unsafe.scripts}`)
  check('<script> 原样显示为文字', unsafe.text.includes('<script>window.__txtXss = 1</script>') && unsafe.text.includes('<img src="x"'), '')
  check('`# 井号` 不当 Markdown 标题、`**` 不加粗', unsafe.h1 === 0 && unsafe.strong === 0 && unsafe.code === 0, `h1=${unsafe.h1} strong=${unsafe.strong} code=${unsafe.code}`)
  check('没有凭空造出 <img>', unsafe.imgs === 0)

  // ================================================================ 7. EPUB3
  console.log('\n[7] EPUB3：多章合并 / 图片 / 链接 / 安全 / 目录')
  const tEpub = Date.now()
  const stEpub = await openAndWait(EPUB3, 4, '第一章的正文')
  check('EPUB 在重排阅读器里打开了', !!stEpub, `${Date.now() - tEpub} ms`)

  // 图片是异步解码的，轮询等它 load
  let epubImg = { ok: false, w: 0, src: '' }
  for (let i = 0; i < 40; i++) {
    epubImg = JSON.parse(
      await evaluate(`(() => {
        const img = document.querySelector('.md-body img');
        return JSON.stringify({
          ok: !!img,
          w: img ? img.naturalWidth : 0,
          src: img ? (img.src.startsWith('blob:') ? 'blob:' : img.src.slice(0, 30)) : '',
        });
      })()`),
    )
    if (epubImg.ok && epubImg.w > 0) break
    await sleep(150)
  }
  check('EPUB 里的图片从 zip 解出并真的画出来了', epubImg.ok && epubImg.w === 240, `${epubImg.w}px ${epubImg.src}`)
  check('图片走 Blob URL（不联网、不读磁盘）', epubImg.src === 'blob:')

  const epub = JSON.parse(
    await evaluate(`(() => {
      const b = document.querySelector('.md-body');
      const byId = (id) => b.querySelector('#' + CSS.escape(id));
      const next = byId('next-link');
      const back = byId('back-link');
      const ext = byId('ext-link');
      const bad = byId('js-link');
      const ph = [...b.querySelectorAll('.md-img-ph')].map(s => s.textContent);
      const ps = [...b.querySelectorAll('p')];
      const pColor = ps.length ? getComputedStyle(ps[0]).color : '';
      return JSON.stringify({
        text: b.innerText,
        h1: [...b.querySelectorAll('h1')].map(h => h.textContent),
        sections: b.querySelectorAll('section.epub-sec').length,
        placeholders: ph,
        nextHref: next?.getAttribute('href') ?? '',
        backHref: back?.getAttribute('href') ?? '',
        extHref: ext?.getAttribute('data-md-href') ?? '',
        extRel: ext?.getAttribute('rel') ?? '',
        badDead: bad ? bad.classList.contains('md-link-dead') : false,
        badHref: bad?.hasAttribute('href') ?? true,
        scripts: b.querySelectorAll('script').length,
        xss: typeof window.__epubXss,
        pColor,
        bodyDisplay: getComputedStyle(document.body).display,
        headings: Number(document.querySelector('[data-tid="md-viewer"]').dataset.mdHeadings || 0),
        selfAnchor: (() => {
          const p = b.querySelector('#after-self-anchor');
          return JSON.stringify({
            hasP: !!p,
            text: p ? p.textContent : '',
            // 自闭合锚点展开后应是空元素：文字不能在 <a> 里面
            aHasText: p ? [...p.querySelectorAll('a')].some((a) => (a.textContent || '').trim().length > 0) : true,
            anchorId: !!b.querySelector('#selfclose-anchor'),
          });
        })(),
      });
    })()`),
  )
  check('两章都合并进来了（h1 两个 + 两个 section）', epub.h1.length === 2 && epub.sections === 2 && /第一章 起点/.test(epub.h1[0] ?? '') && /第二章 继续/.test(epub.h1[1] ?? ''), epub.h1.join(' | '))
  check('正文都能读到', epub.text.includes('这是第一章的正文，用来确认 EPUB 文本真的渲染出来了。') && epub.text.includes('第二章的段落，确认两章都合并进同一篇文档了。'))
  const selfAnchor = JSON.parse(epub.selfAnchor)
  check(
    'XHTML 的自闭合锚点 <a id="…"/> 不会把后面的文字吞进链接元素',
    selfAnchor.hasP && selfAnchor.aHasText === false && selfAnchor.text.includes('自闭合锚点后面') && selfAnchor.anchorId,
    JSON.stringify(selfAnchor).slice(0, 170),
  )
  check('远程图 / 缺图给出占位说明', epub.placeholders.some((t) => /远程图片不自动加载/.test(t)) && epub.placeholders.some((t) => /图片缺失/.test(t)), JSON.stringify(epub.placeholders))
  check('跨章链接改写成文档内锚点（next → 第二章 section）', /^#epub-sec-\d+$/.test(epub.nextHref), epub.nextHref)
  check('带 #fragment 的书内链接指向被映射后的 id', epub.backHref === '#para2', epub.backHref)
  check('外链保留 data-md-href + rel=noopener', epub.extHref === 'https://example.com/docs' && /noopener/.test(epub.extRel), `${epub.extHref} / ${epub.extRel}`)
  check('javascript: 链接变成死链（没有 href）', epub.badDead && epub.badHref === false)
  check('<script> 不执行也不在正文里（__epubXss 未定义）', epub.xss === 'undefined' && epub.scripts === 0, `xss=${epub.xss}`)
  check('书内 CSS 没有生效（那页不该被 display:none / 染红）', epub.pColor !== 'rgb(255, 0, 0)' && epub.bodyDisplay !== 'none', `p=${epub.pColor} body=${epub.bodyDisplay}`)
  check('EPUB3 nav 目录解析出来了（3 条）', epub.headings === 3, `headings=${epub.headings}`)
  await shot('03-epub')

  // 点大纲跳转（第二章 → section）
  await click(TID.sideOutline)
  await sleep(300)
  const outlineTexts = JSON.parse(
    await evaluate(`JSON.stringify([...document.querySelectorAll('[data-tid="${TID.mdOutline}"] [data-heading-id]')].map(b => b.textContent.trim()))`),
  )
  check(
    '大纲文字来自 nav（含嵌套的小节）',
    outlineTexts.length === 3 && /第一章/.test(outlineTexts[0]) && /第二章/.test(outlineTexts[1]) && /小节 A/.test(outlineTexts[2]),
    JSON.stringify(outlineTexts),
  )
  await evaluate(`document.querySelectorAll('[data-tid="${TID.mdOutline}"] [data-heading-id]')[1].click()`)
  await sleep(400)
  check('点 EPUB 大纲能跳过去', Number(await evaluate(`document.querySelector('[data-tid="md-viewer"]').scrollTop`)) > 0)
  await click(TID.sideOutline)
  await sleep(200)

  // ================================================================ 8. EPUB2（NCX）
  console.log('\n[8] EPUB2：toc.ncx 目录回退')
  await openAndWait(EPUB2, 2, 'EPUB2 的正文段落')
  const epub2 = JSON.parse(
    await evaluate(`(() => {
      const b = document.querySelector('.md-body');
      return JSON.stringify({
        text: b.innerText,
        h1: b.querySelector('h1')?.textContent ?? '',
        headings: Number(document.querySelector('[data-tid="md-viewer"]').dataset.mdHeadings || 0),
      });
    })()`),
  )
  check('EPUB2 正文渲染出来了', epub2.text.includes('EPUB2 的正文段落，目录走的是 toc.ncx。') && /序章/.test(epub2.h1), epub2.h1)
  check('NCX 目录解析出 2 条（序章 / 内节）', epub2.headings === 2, `headings=${epub2.headings}`)

  // ================================================================ 9. DRM
  console.log('\n[9] 带 DRM 的 EPUB：明确报错')
  await evaluate(`document.querySelector('.err')?.click()`)
  await openViaInput(EPUB_DRM)
  await sleep(900)
  const drmErr = await evaluate(`document.querySelector('.err pre')?.textContent ?? ''`)
  check('报错说清了是 DRM（不提供解密）', /DRM/.test(drmErr) && /解密/.test(drmErr), drmErr.slice(0, 80))
  check('打不开的不会把上一篇挤掉', await evaluate(`!!document.querySelector('[data-tid="md-viewer"]')`))

  // ================================================================ 10. MOBI 引导
  console.log('\n[10] MOBI：只弹转换引导框，不读取内容')
  await evaluate(`document.querySelector('.err')?.click()`)
  await openViaInput(MOBI)
  await sleep(500)
  const mobi = JSON.parse(
    await evaluate(`(() => {
      const d = document.querySelector('[data-tid="mobi-guide-dialog"]');
      if (!d) return JSON.stringify({ open: false });
      return JSON.stringify({
        open: true,
        text: d.textContent || '',
        copy: !!d.querySelector('[data-tid="mobi-guide-copy"]'),
        reveal: !!d.querySelector('[data-tid="mobi-guide-reveal"]'),
        download: !!d.querySelector('[data-tid="mobi-guide-download"]'),
        downloadTitle: d.querySelector('[data-tid="mobi-guide-download"]')?.getAttribute('title') ?? '',
        close: !!d.querySelector('[data-tid="mobi-guide-close"]'),
        err: document.querySelector('.err')?.textContent ?? '',
      });
    })()`),
  )
  check('MOBI 弹出了引导框', mobi.open === true)
  check('文案提到 Calibre / EPUB / DRM', /Calibre/.test(mobi.text) && /EPUB/.test(mobi.text) && /DRM/.test(mobi.text))
  check('引导文案覆盖 MOBI / AZW3 / AZW', /MOBI \/ AZW3 \/ AZW/.test(mobi.text))
  check(
    '给出了图形界面 / 命令行 / 常见安装位置 / 官网',
    /图形界面/.test(mobi.text) &&
      /命令行/.test(mobi.text) &&
      /ebook-convert/.test(mobi.text) &&
      /Program Files\\Calibre2/.test(mobi.text) &&
      /calibre-ebook\.com/.test(mobi.text),
  )
  check(
    '安装引导：固定官网地址 + 官方 GitHub 备用 + 防钓鱼提醒',
    /calibre-ebook\.com\/download_windows/.test(mobi.text) &&
      /github\.com\/kovidgoyal\/calibre\/releases/.test(mobi.text) &&
      /不要点.*(广告|高速下载)/.test(mobi.text.replace(/\s+/g, '')),
  )
  check(
    '「打开官网下载页」按钮在，且指向硬编码的官方 https 地址',
    mobi.download === true && /^https:\/\/calibre-ebook\.com\/download_windows$/.test(mobi.downloadTitle.replace(/^用系统浏览器打开官网下载页：/, '')),
    mobi.downloadTitle,
  )
  check('四个动作都在（复制路径 / 打开文件夹 / 打开官网 / 关闭）', mobi.copy && mobi.reveal && mobi.close)
  check('没有报错条（不尝试解析 MOBI）', !mobi.err, mobi.err.slice(0, 40))
  await shot('04-mobi-guide')
  await click('mobi-guide-close')
  await sleep(200)
  check('引导框能关闭', !(await evaluate(`!!document.querySelector('[data-tid="mobi-guide-dialog"]')`)))

  // .azw3 / .azw 走同一条引导（文案里的格式名跟着当前文件变）
  for (const [label, file, note] of [
    ['AZW3', AZW3, '把 AZW3 文件拖进书库'],
    ['AZW', AZW, '把 AZW 文件拖进书库'],
  ]) {
    await openViaInput(file)
    await sleep(450)
    const g = JSON.parse(
      await evaluate(`(() => {
        const d = document.querySelector('[data-tid="mobi-guide-dialog"]');
        return JSON.stringify({ open: !!d, text: d?.textContent || '' });
      })()`),
    )
    check(`${label} 也弹出转换引导框（不当成文档读）`, g.open === true)
    check(`${label} 的引导文案称呼当前格式`, g.text.includes(note))
    await click('mobi-guide-close')
    await sleep(150)
  }

  // ================================================================ 11. 不支持的类型
  console.log('\n[11] 不支持的类型仍是明确提示')
  const DOCX = join(userDataDir, 'nope.docx')
  await writeFile(DOCX, 'hello\n')
  await openViaInput(DOCX)
  await sleep(500)
  const errText = await evaluate(`document.querySelector('.err')?.innerText ?? ''`)
  check('.docx 被拒绝并说明支持范围', /只支持/.test(errText) && /EPUB/.test(errText) && /MOBI/.test(errText), errText.slice(0, 60))

  // ================================================================ 12. 位置记忆（TXT 大文件）
  console.log('\n[12] 大 TXT 首屏 + 阅读位置记忆')
  const tLarge = Date.now()
  const stLarge = await openAndWait(TXT_LARGE, 5, '第1章')
  const msLarge = Date.now() - tLarge
  check('2 MB TXT 能渲染（章节行很多）', !!stLarge && (stLarge?.headings ?? 0) > 20, `${msLarge} ms, headings=${stLarge?.headings}`)
  check('首屏耗时在可接受范围（< 8s，记录用）', msLarge < 8000, `${msLarge} ms`)
  const largeScroll = JSON.parse(
    await evaluate(`(() => {
      const v = document.querySelector('[data-tid="md-viewer"]');
      return JSON.stringify({ sw: v.scrollWidth, cw: v.clientWidth, sh: v.scrollHeight });
    })()`),
  )
  check('大 TXT 也没有整页横向滚动', largeScroll.sw <= largeScroll.cw + 1, `sw=${largeScroll.sw} cw=${largeScroll.cw}`)

  const targetTop = Math.round(largeScroll.sh * 0.4)
  await evaluate(`document.querySelector('[data-tid="md-viewer"]').scrollTop = ${targetTop}`)
  await sleep(1100) // 600ms 防抖落盘
  await openAndWait(TXT_BASIC, 3, '硬换行')
  await openViaInput(TXT_LARGE)
  let restored = 0
  for (let i = 0; i < 40; i++) {
    await sleep(150)
    restored = Number(await evaluate(`document.querySelector('[data-tid="md-viewer"]')?.scrollTop ?? 0`))
    if (restored > 1000) break
  }
  check('重开 TXT 能回到上次的阅读位置', restored > targetTop * 0.6, `target=${targetTop} restored=${restored}`)

  // ================================================================ 13. PDF 回归
  console.log('\n[13] PDF 通道回归')
  await openViaInput(PDF)
  let pdfOk = false
  for (let i = 0; i < 40; i++) {
    pdfOk = await evaluate(`document.querySelectorAll('.pdf-page-canvas').length > 0`)
    if (pdfOk) break
    await sleep(200)
  }
  check('PDF 仍然能打开并画出页面', pdfOk)
  check(
    'PDF 的批注 / 页码 / 双页入口回来了',
    JSON.parse(
      await evaluate(`(() => {
        const t = ['annot-toggle','page-input','mode-dual','save'];
        return JSON.stringify(t.every(x => !!document.querySelector('[data-tid="'+x+'"]')));
      })()`),
    ),
  )
  check('切回 PDF 后重排阅读器消失', !(await evaluate(`!!document.querySelector('[data-tid="md-viewer"]')`)))

  // ================================================================ 14. 控制台
  console.log('\n[14] 控制台没有未预期的错误')
  const realErrors = consoleErrors.filter(
    (e) => !/favicon|Failed to load resource: net::ERR_FAILED/i.test(e),
  )
  check('没有控制台错误 / 未捕获异常', realErrors.length === 0, realErrors.slice(0, 3).join(' | '))

  console.log(`\n${failed === 0 ? '✅ 全部通过' : '❌ 有失败项'}: ${passed} passed, ${failed} failed`)
} finally {
  try {
    ws?.close()
  } catch {
    /* ignore */
  }
  try {
    child?.kill()
  } catch {
    /* ignore */
  }
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
}

process.exit(failed === 0 ? 0 : 1)
