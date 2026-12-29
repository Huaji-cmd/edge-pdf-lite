<script setup lang="ts">
/**
 * 「Kindle 格式先转 EPUB」引导框（MOBI / AZW3 / AZW）。
 *
 * ## 为什么不是原生打开
 * MOBI / AZW3 / AZW 是 Amazon/Kindle 的私有容器（PalmDOC / MOBI6 / KF8 多套结构），
 * 自己写解析器 3–6 人日起步且质量难保证。更划算的路：让本机 Calibre 转成 EPUB ——
 * EPUB 通道已经能吃，转换没有额外成本。
 *
 * ## 说什么、不说什么
 * · 给**能走通的路**：Calibre 图形界面怎么点、命令行怎么写、常见安装位置；
 * · 说清**本应用不参与转换**：不上传、不联网、不自动探测或调用本机 Calibre；
 * · 给官网入口时只用**硬编码的官方地址**（系统浏览器打开）+ 防钓鱼提醒；
 * · 说清 **DRM**：带加密的文件转不了，本应用也不提供解密。
 *
 * 与 `ConvertGuideDialog`（Markdown → PDF）同一套结构和交互约定（复制路径 / 打开文件夹）。
 */
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import { revealInFolder } from './settings'

const props = defineProps<{
  fileName: string
  /** 真实路径（桌面端）。浏览器版是空串 —— 那时复制/打开文件夹都做不了 */
  filePath: string
}>()

const emit = defineEmits<{ close: []; toast: [msg: string]; 'open-url': [url: string] }>()

/**
 * Calibre 官方下载页。
 *
 * 🔴 **硬编码**，不从任何输入/配置拼出来：这个按钮是给"还没装 Calibre"的人指路的，
 *    绝对不能把人带到第三方下载站。点击后由 App 走现有的 `open_external_url`
 *    （Rust 再校验一次协议）交给**系统浏览器**打开，不在 WebView 内导航。
 *    打不开官网时，文案里给的备用地址也是官方 GitHub Releases。
 */
const DOWNLOAD_URL = 'https://calibre-ebook.com/download_windows'
const GITHUB_URL = 'https://github.com/kovidgoyal/calibre/releases'

/** 命令行示例里的输出文件名：同目录同名，后缀换成 .epub（.mobi / .azw3 / .azw 都适用） */
const epubName = computed(() => props.fileName.replace(/\.(mobi|azw3|azw)$/i, '') + '.epub')

/** 文案里称呼当前格式用：MOBI / AZW3 / AZW */
const fileKindWord = computed(() => {
  const n = props.fileName.toLowerCase()
  if (n.endsWith('.azw3')) return 'AZW3'
  if (n.endsWith('.azw')) return 'AZW'
  return 'MOBI'
})

const copyState = ref<'idle' | 'ok' | 'no-response' | 'denied'>('idle')

/**
 * 复制路径。
 *
 * ⚠️ 同 `fileList.copyPath` / `ConvertGuideDialog`：WebView2 里 `clipboard.writeText`
 *    有可能**既不 resolve 也不 reject**（剪贴板被别的进程占着时实测三次全悬停）。
 *    所以给超时，并把"没回音"当成一种独立结果说出来 —— 静默失败最不能接受。
 */
const COPY_TIMEOUT = 2000

async function copyPath(): Promise<void> {
  if (!props.filePath) {
    copyState.value = 'denied'
    return
  }
  try {
    copyState.value = await Promise.race([
      navigator.clipboard.writeText(props.filePath).then(() => 'ok' as const),
      new Promise<'no-response'>((r) => window.setTimeout(() => r('no-response'), COPY_TIMEOUT)),
    ])
  } catch {
    copyState.value = 'denied'
  }
}

async function openDir(): Promise<void> {
  if (!props.filePath) {
    emit('toast', '浏览器版没有真实路径，请在桌面版里操作')
    return
  }
  if (await revealInFolder(props.filePath)) emit('close')
  else emit('toast', `打不开：${props.filePath}`)
}
</script>

<template>
  <div class="scrim" data-tid="mobi-guide-dialog" @click.self="emit('close')">
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="mobi-guide-title">
      <div class="head">
        <Icon name="file" />
        <h2 id="mobi-guide-title">MOBI / AZW3 需要先转成 EPUB</h2>
      </div>

      <p class="lead">
        本应用直接支持 PDF / Markdown / TXT / EPUB；<strong>MOBI / AZW3 / AZW</strong>（Kindle
        私有格式）暂不做原生解析。用 Calibre 把它转成 EPUB 就能在这里打开 ——
        <code>{{ fileName }}</code> 转完后再拖回本应用即可。
      </p>

      <div class="ways">
        <div class="way">
          <b>图形界面</b>
          <span>
            开始菜单搜「Calibre」打开 → 把 {{ fileKindWord }} 文件拖进书库 → 选中它点「转换书籍」→
            右上角输出格式选 <b>EPUB</b> → 确定；转好后在书旁找到同名的 <code>.epub</code>
          </span>
        </div>
        <div class="way">
          <b>命令行</b>
          <span>
            <code
              >"C:\Program Files\Calibre2\ebook-convert.exe" "{{ fileName }}" "{{
                epubName
              }}"</code
            ><br />
            如果 <code>ebook-convert</code> 已经在 PATH 里，直接写
            <code>ebook-convert "{{ fileName }}" "{{ epubName }}"</code> 就行
          </span>
        </div>
        <div class="way">
          <b>Calibre 常见位置</b>
          <span>
            Windows 默认装在 <code>C:\Program Files\Calibre2\</code>，命令行工具是里面的
            <code>ebook-convert.exe</code>；<br />
            装在别处或早期 32 位安装包在
            <code>C:\Program Files (x86)\Calibre2\</code>。找不到就在开始菜单里右键
            Calibre 图标 →「打开文件位置」，打开的就是安装目录。<br />
            还没装：官网 <code>calibre-ebook.com</code> 下载（免费开源）
          </span>
        </div>
        <div class="way">
          <b>还没装 Calibre？</b>
          <span>
            只从官网 <code>calibre-ebook.com/download_windows</code> 下载（打不开时用官方 GitHub：
            <code>github.com/kovidgoyal/calibre/releases</code>）。<br />
            <b class="warn-inline">不要点搜索引擎里的「广告」「高速下载」或第三方下载站</b>
            —— 那些安装包里常夹带别的东西。<br />
            安装：下载 Windows 64 位安装包 → 一路下一步（默认装到
            <code>C:\Program Files\Calibre2\</code>）→ 首次启动选一个书库目录即可。
          </span>
        </div>
        <div class="way">
          <b>转完之后</b>
          <span>把生成的 <code>.epub</code> 拖进本应用（或从左侧「文件」列表打开）</span>
        </div>
      </div>

      <div class="path">
        <span class="label">当前文件</span>
        <code class="val">{{ filePath || '（浏览器版没有真实路径）' }}</code>
      </div>

      <p v-if="copyState === 'ok'" class="ok">已复制路径</p>
      <p v-else-if="copyState === 'no-response'" class="warn">
        剪贴板没有回音（可能已经被占用）。多半其实复制上了，粘贴试一下
      </p>
      <p v-else-if="copyState === 'denied'" class="warn">这个环境不允许复制路径</p>

      <p class="foot-note">
        转换完全由你本机的 Calibre 完成 —— 本应用不上传、不联网、也不替你探测或调用本机的
        Calibre。<br />
        带 DRM 加密的 MOBI / AZW3 / AZW 转不了，本应用也不提供解密。
      </p>

      <p class="url-note">
        下载页地址（点下面按钮会用系统浏览器打开）：
        <code>{{ DOWNLOAD_URL }}</code><br />
        打不开时用官方 GitHub：<code>{{ GITHUB_URL }}</code>
      </p>

      <div class="actions">
        <button class="btn" data-tid="mobi-guide-copy" @click="copyPath">
          <Icon name="file" /> 复制文件路径
        </button>
        <button class="btn" data-tid="mobi-guide-reveal" @click="openDir">
          <Icon name="folder-open" /> 打开所在文件夹
        </button>
        <button
          class="btn"
          data-tid="mobi-guide-download"
          :title="`用系统浏览器打开官网下载页：${DOWNLOAD_URL}`"
          @click="emit('open-url', DOWNLOAD_URL)"
        >
          <Icon name="folder-open" /> 打开官网下载页
        </button>
        <button class="btn primary" data-tid="mobi-guide-close" @click="emit('close')">
          知道了
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--scrim);
}

.dlg {
  width: min(580px, calc(100vw - 48px));
  max-height: calc(100vh - 80px);
  overflow: auto;
  padding: 18px 20px 16px;
  background: var(--surface-2);
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  box-shadow: 0 18px 48px var(--shadow-lg);
  color: var(--fg);
  font-size: 13px;
  line-height: 1.7;
}

.head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.head h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.head :deep(svg) {
  width: 18px;
  height: 18px;
  color: var(--accent);
}

.lead {
  margin: 0 0 12px;
  color: var(--fg-2);
}
.lead strong {
  color: var(--fg);
}

.ways {
  display: grid;
  gap: 6px;
  margin: 0 0 12px;
  padding: 10px 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
}
.way {
  display: flex;
  gap: 10px;
  align-items: baseline;
  font-size: 12.5px;
}
.way b {
  flex: 0 0 132px;
  color: var(--fg);
  font-weight: 600;
}
.way span {
  color: var(--dim);
  min-width: 0;
  overflow-wrap: anywhere;
}
.way span b {
  flex: none;
  color: var(--fg-2);
}

.path {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
.label {
  font-size: 11.5px;
  color: var(--mute);
}
.val {
  display: block;
  padding: 6px 8px;
  background: var(--btn);
  border-radius: 6px;
  font-size: 11.5px;
  overflow-wrap: anywhere;
  color: var(--fg-2);
}

code {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 0.94em;
}

.ok {
  margin: 0 0 8px;
  color: var(--ok);
  font-size: 12px;
}
.warn {
  margin: 0 0 8px;
  color: var(--warn);
  font-size: 12px;
}
.warn-inline {
  color: var(--warn);
  font-weight: 600;
}
.url-note {
  margin: 12px 0 0;
  color: var(--mute);
  font-size: 11.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.foot-note {
  margin: 0 0 14px;
  color: var(--mute);
  font-size: 11.5px;
}

.actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  background: var(--btn);
  color: var(--fg);
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.btn:hover {
  background: var(--btn-hover);
}
.btn.primary {
  background: var(--accent-solid);
  border-color: var(--accent-solid);
  color: var(--on-accent);
}
.btn.primary:hover {
  background: var(--accent-solid-hover);
}
.btn :deep(svg) {
  width: 14px;
  height: 14px;
}
</style>
