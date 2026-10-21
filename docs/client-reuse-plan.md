> **History — the design below is built (2026-10-17/18); the record is the commits.**

# 两个客户端共用的代码结构（设计）

2026-10-17。起因：Xiaohu 说 _"两个客户端的代码不要重复，尽量复用，你得设计代码结构看怎么才能复用"_，
而在此之前他说 _"loombot 客户端应该和 loomd 几乎一样，一个走 relay 一个走直连"_。

## 一、那个约束，而它决定了整个结构

本地构建**不能**带 relay 的传输。这是测量过的，不是推断：`client/remote.local.js` 的注释里记着
2026-10-14 的数字 —— 用 define 把分支切掉之后，`@noble` 和传输还是进了 `loomd/page_assets.json`，
会话页从 **81,503 变成 143,800 字节**（一个顶层调用函数的模块，打包器不能丢）。

⇒ **`client/` 里不能有一行 import 自 `relay/`**，除了那一个远程专用的文件。

## 二、机制：一份源码，两个入口（不用任何打包器特性）

两个构建的工具不同 —— 本地是 `tools/page_build.ts` 里的 **esbuild**（有 `alias`），远程是
`relay/peer/build.ts` 里的 **`deno bundle`**（没有 alias）。所以替换**不能用打包器特性**，用一个
入口文件，两边都成立：

```
client/platform.local.js    export * from "./platform.local.js"     ← 本地构建的入口
client/platform.relay.js   export * from "./platform.relay.js"    ← 远程构建的入口
```

`client/panel.js` 只 import 一个名字（今天它 import 的就是 `./remote.local.js`），而每个构建指向自己的那一个。

## 三、三层

### `shared/` —— 文档，它 import 任何东西都不行

| 文件        | 内容                          | 今天在哪                                                       |
| ----------- | ----------------------------- | -------------------------------------------------------------- |
| `shell.ts`  | `documentShell()` ＋ 整份 CSS | `loomd/web_page_html.ts` ＋ `loomd/web_shell_css.ts`（687 行） |
| `panel.ts`  | `panelHtml()`                 | `loomd/web_page_html.ts`                                       |
| `tokens.ts` | 六个变量、字体栈、量度        | `ui/tokens.ts`（已在）                                         |

**为什么必须在中间而在哪一边都不行**：这份文档有**两个**消费者 —— loomd 的服务器（它渲染 `/`、`/a/<id>`、
`/settings`）和 relay 的构建（它要发同一份文档给边缘的浏览器）。放在 `loomd/` 里，relay 就得从服务器
目录里 import；放在 `client/` 里，服务器就得从浏览器代码里 import。两边都不对。

`loomd/web_page_html.ts` 自己已经写下了这条规则：**"The markup both pages are built from … two copies
of a panel is how two pages come to disagree about what a session row is"**。它早就说了，只是那个
"both" 当时指的是 loomd 的三个页面，而现在要指的是两个客户端。

### `client/` —— 浏览器代码，一份源码

面板、对话、设备、markdown、katex、boot —— 全部原样留下，一行不改。

**唯一不同的一个接口**（`platform`），而两个实现各自是它：

| 接口               | 本地                                             | 远程                                                               |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------ |
| `fetch(url, init)` | 浏览器自己的（同源）                             | 过隧道：`LoomClient.call(method, target, body)` ⇒ `toResponse`     |
| 凭据               | loomd 的会话 cookie（`auth.ts`）                 | `sessionStorage['loom.client.lease']`，由票换来（`credential.ts`） |
| `startRemote()`    | 空                                               | 建 `LoomClient`、`connect()`、开 tick                              |
| `whenCarried(fn)`  | 立刻 `fn()`                                      | 连上之后 `fn()`                                                    |
| 能力               | `account: false` —— 本地面板只管本机（你拍板的） | `pairing: false` —— 边缘没有本机配对面板                           |
| `door`             | `loomDevice.DOOR`                                | **待定**                                                           |

### 两个服务器

- `loomd/`：导入 `shared/`，用**本地 platform** 构建 `client/`，自己发文档和资产（离线可用）。
- relay 的构建：导入 `shared/`，用**隧道 platform** 构建 `client/`，发到边缘。

## 四、接缝已经有一半（测量出来的）

| 事实                                           | 位置                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `client/panel.js` 只从一个名字 import 那个平台 | `panel.js:18`                                                                            |
| 全部请求走**一个**函数                         | `panel.js:1363` `authedFetch(url, init)`                                                 |
| `apiBase` 已经从 URL 推出来                    | `panel.js:3293` `deviceMount()` ⇒ `/d/<device>` 或 `""`                                  |
| 一个约定好的钩子已经在那                       | `panel.js:3596` `startRemote()`，注释写着 "THE ONE LINE THAT TELLS THE TWO BUILDS APART" |
| 隧道的构件都现成且有测试                       | `relay/peer/client.ts`（`LoomClient`）、`peer_http.ts`（`toResponse`）、`peer_ws.ts`     |

## 五、要裁掉的两块（设计说的，你拍板的）

- 远程那份：**本地配对面板 ＋ local-only 路由**不要（`docs/client-split.md:122`）。
- 本地那份：**账户 / 设备 UI** 不要（`:123`，_"本地面板只管本机"_，你拍板）。

⇒ 而这不是 `if (remote)` 的分支，是**能力名**：面板读 `platform.capabilities`。设计说过为什么：
_"契约只要能力名，不要版本号 —— 能力名不漂"_。

## 六、还没答的两个问题（可查，不要猜）

1. **远程那份的"门"是什么**：本地是 `loomDevice.DOOR`（登录/注册），而边缘的客户端认的是账户会话。
   要么它有一个等效的门，要么那部分 UI 在远程构建里关掉。
2. **票**：`client/` 现在不管票（grep 过，一行都没有）。远程那份要在 `startRemote()` 里花掉 ticket
   并把它变成 `sessionStorage` 里的租约 —— 而那条路已经有一个验证过的实现（`relay/peer/credential.ts`，
   `credential_check.ts` 42 个检查）。

## 七、不做的事

- **不再写第二个页面**。页面是 `client/`，它已经写了 5,839 行。
- **不把 `relay/` 的任何东西 import 进 `client/` 的共享部分**（那个 143,800 字节的测量）。
- **不删 `/version`**（它是 `docs/client-split.md` 的 2a 步，`loomd/version.ts` 是那份契约）。
- **不删 `client/remote.local.js`**（它是那个接缝的空实现，两个导出正是构建要替换的）。

## 2026-10-17 (night): start of step 2

Xiaohu: _"那把这些做完吧"_, after the audit showed the ONLY thing done off-design was `client-split.md`'s
step 2. Steps, in his order:

1. **The platform interface** (`client/platform.local.js` + `client/platform.relay.js`), because it is what
   makes "one source, two builds" real rather than a slogan. Measured: only TWO things differ between the two
   homes - where a request goes, and what happens on 401. `location`, `localStorage`, `sessionStorage` and the
   DOM are the browser's in both.
2. **`panel.js` goes through it** - zero behaviour change locally, which the existing page tests verify.
3. **The remote build**: `tools/page_build.ts` with esbuild `alias` so `./platform.js` resolves to the tunnel
   one, and an entry for it. Same esbuild for both builds (it is already a build-only dependency); `deno
   bundle` is what `relay/peer/build.ts` uses today for the page that is being retired.
4. **The document comes from `shared/`** (moved 2026-10-17): `documentShell` + SHELL_CSS + `panelHtml`, which
   both loomd and the edge's build import.
5. **The contract**: the client declares `MIN_PROTOCOL`; `GET /version` reports `protocol` + `capabilities`;
   too old means REFUSED AT BINDING (the account page's press), with a sentence a person can act on.
6. **The pruning**: remote drops the local pairing panel, local drops the account/device UI - by capability
   NAME, not by an `if (remote)`.
7. **Then** the page I wrote (`relay/peer/client_shell.ts` + `client_page.ts`) is retired: its transport
   stays (`relay/peer/client.ts`, `peer_http.ts`, `peer_ws.ts`, all tested), its page half goes.
