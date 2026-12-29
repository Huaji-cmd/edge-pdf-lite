# edge-pdf-lite · TXT / EPUB 阅读通道 + MOBI 引导（M16）

> 状态：**已实现**（2026-12-29）。
> 结论：可行且不改 PDF 链路 —— TXT / EPUB 归约成 `ReflowDocument`（正文 HTML + 目录 + 指纹），
> 直接复用 Markdown 的连续滚动阅读器；MOBI 不做原生解析，只做「先转 EPUB」的引导。

---

## 1. 做了什么

| 格式 | 走法 | 说明 |
|---|---|---|
| **TXT** | 连续重排通道 | 编码检测 + 硬换行合并 + 章节行（`第 X 章`）当目录 |
| **EPUB** | 连续重排通道 | zip 解包 → OPF/spine → 多个 XHTML 合并成一篇 → 净化 → 大纲（nav / NCX） |
| **MOBI / AZW3 / AZW** | 只弹引导框 | 不读字节、不解析；说明用 Calibre 转 EPUB 的步骤（Kindle 私有格式统一归 `mobi` 这一类 kind，`.mobi` / `.azw3` / `.azw` 都走同一条引导） |

**一律只读**：三种格式都不批注、不写回 —— 与 Markdown 的定位一致。

---

## 2. 架构决定

### 2.1 统一成 `ReflowDocument`

```
documentKind.ts（唯一分流点）
   ├─ pdf                       → PdfDocument + PdfViewer（不动）
   ├─ markdown / txt / epub     → ReflowDocument + MarkdownViewer（连续重排阅读器）
   └─ mobi                      → MobiGuideDialog（引导，不产生文档）
```

`ReflowDocument`（`src/viewer/reflowDoc.ts`）= `{ name, path, fingerprint, html, headings, byteLength, close() }`。
三种解析器（`MarkdownDocument` / `TxtDocument` / `EpubDocument`）各写各的，产物同形状：
滚动、字号缩放、大纲、Ctrl+F、位置记忆、主题**只写一份**。
`MarkdownViewer.vue` 只改了 props 类型（`MarkdownDocument` → `ReflowDocument`），逻辑没动。

**没有**把 PDF 塞进这个抽象 —— 页、画布、批注是另一条链路。

### 2.2 按需加载（内置 + 懒加载，不是"插件"）

- `App.vue` 里 TXT / EPUB 解析器用 `await import(...)`：`txtDocument-*.js`（~2 KB）、
  `epubDocument-*.js`（~9 KB，含 fflate）各自成 chunk，**不进主包**；只读 PDF 的用户不付代价。
- Markdown 保持 v2.0 的静态引入（已发布行为不动）。
- 没有插件下载机制：不下载远程代码，CSP 仍是 `script-src 'self'`、无 `unsafe-inline`。

### 2.3 上限与安全

| 项 | 值 | 位置 |
|---|---|---|
| TXT / EPUB 压缩包大小 | 32 MiB（Markdown 16 MiB、PDF 2 GiB） | Rust `ensure_doc_size` + 前端 `maxBytesOf` |
| EPUB 解压后总量 | 64 MiB | `epubDocument.ts`（防 zip 炸弹） |
| EPUB 条目 / 章数 / 图片数 | 4000 / 2000 / 500 | 同上 |
| 单章 XHTML / 单图 | 8 MiB / 20 MiB | 同上 |
| 读取闸门 | `ensure_doc_ext` 收 pdf / md / markdown / txt / epub | Rust |
| Kindle 格式读取 | **不收** `.mobi` / `.azw3` / `.azw`（app 在读字节前就分流去弹引导） | Rust + App |
| 列表 / 对话框 / 拖放 | 收 .txt / .epub / .mobi / .azw3 / .azw（列表可见、可点） | `documentKind.ts` + `list_dir` + `pick_documents` |

**EPUB 的安全决定**：

- **书内 CSS 全部丢弃**：生产 CSP `style-src 'self'` 本就不允许内联 `<style>`；统一用应用排版。
- **净化**：`DOMPurify` 用与 Markdown 共用的 `SANITIZE`（`docSanitize.ts`），
  唯一的放宽是 `ALLOWED_URI_REGEXP` 加了 `blob:`（EPUB 的 zip 内图片用 Blob URL）；
  Markdown 侧 `classifyImg` 仍把 `blob:` 判成不支持，没有开新口子。
- **图片**：只从 zip 内读；远程 `http(s)` 只占位不联网；svg 不支持（可执行文档）。
- **链接**：`javascript:` / `data:` 等一律移除 href（死链样式）；`http/https/mailto` 走受控
  `data-md-href`（`MarkdownViewer` 已有拦截）；书内链接改写成文档内锚点。
- **DRM**：`META-INF/encryption.xml` 里的算法不是「字体混淆」（IDPF / Adobe）就拒绝并说清原因；
  **不提供解密**。
- **id 唯一化**：多章合并后原 id 可能重名；每个被引用的 id 加后缀映射，`#fragment` 链接与目录都按映射改写。

### 2.4 TXT 的三个真问题

1. **编码**：BOM（UTF-8 / UTF-16LE / UTF-16BE）→ 严格 UTF-8 试解码 → 回退 **GB18030**
   （GBK / GB2312 超集；`TextDecoder('gb18030')`，Chromium 内置）。
2. **硬换行**：空行或行首缩进 = 段落边界；段内单换行合并（CJK 两侧直接拼，英文断行补空格）。
3. **纯文本不做 Markdown 解析**：全文转义后只由本模块生成 `<p>` / `<h2>` ——
   `#`、`*`、`<script>` 都只是文字。

章节识别：短行（≤50 字）匹配 `第[数字/中文数字]+[章回节卷集部篇]` 或 `序章/楔子/番外…` → `h2`，
进大纲、当位置锚点。识别不到就退化成纯段落（大纲空，位置按滚动比例记）。

---

## 3. 测试（`scripts/test-ebooks.mjs`，54 项）

语料由 `scripts/make-ebook-testdata.mjs` 现场生成（`public/testdata/` 不入库）：

| 样本 | 覆盖 |
|---|---|
| `txt-basic.txt` | 硬换行合并（中/英）、章节 h2、大纲跳转、缩放、Ctrl+F |
| `txt-gbk.txt` / `txt-utf16.txt` | GBK、UTF-16LE BOM 正确解码 |
| `txt-unsafe.txt` | `<script>`、事件属性、`#` / `**` 都只是文字（无元素被创建） |
| `book.epub` | 两章合并、图片 Blob 真画出来（naturalWidth=240）、远程/缺图占位、跨章/fragment 链接改写、外链与坏链接分流、书内 CSS/脚本不生效、nav 目录 3 条 |
| `book2.epub` | EPUB2 `toc.ncx` 目录回退（2 条） |
| `book-drm.epub` | 明确报 DRM、不挤掉已打开文档 |
| `sample.mobi` / `sample.azw3` / `sample.azw` | 只弹引导框、无报错、可关闭；后两者同时验证文案里的格式称呼跟着文件变 |

**实测数据**（无头 Edge，浏览器版，本机）：
- 2 MB TXT（6872 个章节）：首屏 **~0.5 s**
- EPUB 测试书：打开 ~130 ms（含解压 + 净化 + 图片 Blob）

已跑回归：`test-ebooks`（54/54）、`test-md`（85/85）、`test-csp`（26/26）、
`test-viewer`（59/59）、`test-pdf-find`（17/17）、`cargo test`（10/10）。

**旧断言更新**：`test-md.mjs` 里「`.txt` 被拒绝」改为 `.docx`（.txt 现在是合法格式）；
`test-exe.mjs` 里 `read_doc_bytes` 拒绝样本从 `.txt` 改为 `.docx`。

---

## 4. 已知边界（诚实清单）

- **EPUB 不还原作者排版**：书内 CSS 丢弃，只保留语义标签（标题、段落、加粗、斜体、列表、表格、图片）。
- **TXT 换行合并是启发式的**：没有空行也没有缩进、且全是短行的纯文本（比如诗）会被并成一段。
- **MOBI / AZW3 / AZW 不能直接读**：引导用 Calibre 转 EPUB；带 DRM 的转不了（也不提供解密）。
- **TXT / EPUB 不能批注**：只读；要批注先转 PDF（只有 Markdown 有「转 PDF 后批注」按钮）。
- **不带 BOM 的 UTF-16 TXT** 可能被当成 GBK/UTF-8 解出乱码（罕见，不做猜测）。

---

## 5. 补充（2026-12-29 晚，试用反馈）

| 改动 | 说明 |
|---|---|
| MOBI 引导补 Calibre 位置与安装引导 | 图形界面步骤、命令行示例（含 `C:\Program Files\Calibre2\ebook-convert.exe` 完整路径）、常见安装位置（`Program Files\Calibre2` / `Program Files (x86)\Calibre2`、开始菜单右键「打开文件位置」）、未装去官网 / 官方 GitHub Releases；**明确不自动探测或调用本机 Calibre** |
| 官网入口的安全约束 | `calibre-ebook.com/download_windows` **硬编码**在 `MobiGuideDialog.vue`；通过 App 现有的 `openExternalLink` → Rust `open_external_url`（只放行 http/https/mailto）交给**系统浏览器**打开，不在 WebView 内导航；同时页面显示完整 URL 供核对，并写明「不要点广告/高速下载/第三方下载站」 |
| XHTML 自闭合标签修复 | `text/html` 解析器不认非空元素的自闭合：`<a id="p1"/>` 会把后面正文吞进链接元素。解析前把非空元素的自闭合写法展开成成对标签（`expandSelfClosingTags`，空元素如 `br/img` 不动）；测试样本 `ch2.xhtml` 加了自闭合锚点用例 |
| 链接解析 | 相对地址去掉 `?query` 再查 zip 内文件；**没有 href 的 `<a>`（纯锚点）不再被套上死链样式** |
| 测试 | `test-ebooks` 增至 **58 项**（含自闭合锚点、官网按钮/防钓鱼文案断言）；`openAndWait` 改为必须等到新文档的专属文字，消除切换时的偶发竞态 |
| AZW3 / AZW 纳入引导 | `.azw3` / `.azw` 与 `.mobi` 走同一种 kind（`mobi`，即 Kindle 私有格式类）：文件列表/对话框/拖放都认（徽标分别是 AZW3 / AZW），读取闸门仍不收；引导框标题/正文按当前扩展名称呼格式；Rust `ensure_doc_ext` 仍拒绝、`list_dir` / `pick_documents` 放行。测试样本加 `sample.azw3` / `sample.azw`，`test-ebooks` 与 `test-exe` 各加断言 |
