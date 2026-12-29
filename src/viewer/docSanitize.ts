/**
 * 重排文档（Markdown / EPUB）的 HTML 净化配置 —— 唯一的白名单定义。
 *
 * ## 为什么共用一份
 * 两种格式的输入都是**不可信文本 / 网页**，要防的东西完全一样
 * （脚本、内联样式、表单、iframe、远程图片、危险协议）。
 * 各自抄一份配置，迟早会有一边漏掉一条 —— 安全配置最忌讳分叉。
 *
 * ## 每一条闸门的理由
 * · `html:false`（Markdown 侧）挡"标签注入"；DOMPurify 是第二道；
 * · `FORBID_TAGS` 里的 `style` / `svg` / `math`：样式表能整页覆盖，svg 是脚本容器；
 * · `FORBID_ATTR` 里的 `style`：能盖住整个界面（position:fixed + opacity:0）；
 *   `srcset` 是浏览器自己挑 URL 的入口；
 * · `ALLOWED_URI_REGEXP`：净化器会**直接剥掉**它不认识的 URL 协议，
 *   只保留我们之后要分类处理的原料（见下）。
 *
 * ⚠️ 放行列表里的 `blob:` 只服务于 EPUB 的 zip 内图片（解析时转成 Blob URL）。
 *    Markdown 的 `classifyImg` 仍会把 `blob:` 判成不认识的形式并拦截，
 *    所以这里放行它不会成为 Markdown 侧的缺口。
 * ⚠️ 放行列表里的盘符 / `data:` 是给 Markdown 图片分类用的（详见 markdownDocument.ts 的说明）；
 *    最终的加载 / 拒绝决策仍然全部在各自的 `classifyImg` / 链接重写里。
 */
export const SANITIZE = {
  FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'svg', 'math'],
  FORBID_ATTR: ['style', 'srcset', 'formaction', 'action'],
  ALLOW_DATA_ATTR: true,
  ALLOWED_URI_REGEXP:
    /^(?:(?:https?|mailto|ftp|tel|callto|sms|cid|xmpp|data|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$)|[a-z]:(?:[/\\]|%5c))/i,
}
