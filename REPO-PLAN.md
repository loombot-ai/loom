# 两个仓库，一层依赖

Xiaohu，2026-10-17 晚。你说的形状我把它写成一份设计，加上今晚量出来的数字。
**一句话：依赖只朝一个方向走，`loom-hq` 依赖 `loom`，`loom` 不知道 `loom-hq` 存在。**
这一条一旦立住，你要的那件事（源码里不出现后台部署的东西）就不是纪律，而是结构。

## 一、代码分三种，按「谁用」分，不按「像不像后台」分

第一，**只有本地用的**：`loom/`（那个 harness）、`loomd/`（守护进程）、`client/`（客户端）、`shared/`（两个客户端
共用的那一层 UI）。

第二，**只有后台用的**：那个部署的边缘 Worker、账号服务、以及所有部署配置和远程客户端的传输。

第三，**共用的**，而它只有两样，正好对应你想到的那两件事：

**（甲）客户端的 UI。** `shared/` 里是文档的骨架、样式表、账户行、图标，七个小文件。今晚量的：**两个客户端的界面
该有九成是同一份字节**，而这九成不是「尽量复用」，它是同一份源码的两个构建。

**（乙）线上的格式。** `protocol.ts`、`admission.ts`、`lease.ts` 这一类，加上 `crypto.ts`、`device.ts`、`door.ts`、
`device_url.ts`。今晚数的：**那个部署的 Worker 自己只用到其中两样**（`admission.ts` 的一个名字、`lease.ts` 的五个），
而 `loomd` 也读同一批。**读的人和写的人必须一致，而那是包解决的问题。**

你说「两个客户端的传输部分可能各不相同」—— 是，而且今晚已经分好了：本地那个是 79 行的 `platform.js`（普通
`fetch`），远程那个是 234 行的 `platform.tunnel.js`（过隧道）。它们是同一个接口的两个实现，页面本身不知道自己在哪一个
里面。

## 二、仓库怎么分

**`loom`（以后开源）**：`harness/`（现在的 `loom/` 目录，建议改名，否则会出现 `loom/loom/`）、`loomd/`、`client/`、
`shared/`、`wire/`（现在的 `relay/*.ts` 里那些共用的），加上本地那个构建器 `tools/page_build.ts`。

**`loom-hq`（后台，私有）**：

`apps/loom-account/` —— 已经有，账号服务。
`apps/loom-relay/` —— 新的，那个部署的边缘 Worker：`index.ts`、`routing.ts`、`say.ts`、`remote.ts`、`object.ts`、
`workerd.ts`、`contract.ts`，加 `wrangler.toml` 和它的测试。今晚数的：这七个文件**每一个都不从本地仓库导入任何东西**
（零个 `../../` 导入），所以它是一个自足的单元，可以整个搬。
`apps/loom-client/` —— 新的，远程客户端的构建、它的边缘资产、它的传输（今晚写的 `platform.tunnel.js` 和它用的
`relay/peer/` 那 3,386 行）。

**那个名字 `relay/` 该消失。** 它现在的意思是「后台」，而里面装了三样性质不同的东西。搬完之后：共用的格式叫 `wire/`
（它是格式，不是后台），部署的东西在 `loom-hq/apps/` 里，客户端的东西在 `client/` 里。

## 三、共用怎么共用：两条边，都朝同一个方向

**第一条边，UI。** 远程客户端的构建**从 `loom` 的一个 tag 导入** `client/panel.js` 和 `shared/`，再加上写在
`loom-hq` 里的那个隧道平台。这样一来，**远程客户端就是最新发布版** —— 不是「尽量像」，是同一份字节，而版本对齐就是那个
tag。这正是你在 `docs/client-split.md` 里拍的那句「远程客户端 = 最新发布版」。

**第二条边，格式。** 那个 Worker **从同一个 tag 导入** `wire/`。于是读的人和写的人不是一个约定，而是同一份源码。

两条边都朝一个方向，而它们解决的是两个不同的对齐问题：UI 那条让「远程的界面永远是最新版」，格式那条让「边和机器对同
一个字节的理解一致」。

**代价说清楚**：`loom-hq` 的构建要能拿到 `loom` 的那个 tag（网络，或者一个缓存的克隆）。这是这套安排唯一新增的运行
依赖，而它换来的是「不可能漂」。

## 四、这条规则替你把那件事挡在外面

你要的「`loom` 里不出现 loombot.ai 后台部署的东西」，在这套安排下是这样成立的：**`loom` 里只有形状，没有部署。**
它定义客户端的界面和线上的格式，而它从不指向任何一个部署、不含任何密钥、不知道有哪个 Cloudflare 账号。
`loom-hq` 依赖它，反过来不成立。所以一个开源的人在 `loom` 里读到的是一份干净的东西，而它可以被部署到任何地方。

今晚已经有一个先例，而且它是同一条规则在另一个尺度上的样子：**本地客户端的构建里不能出现 relay 的传输。** 2026-10-14
量过，用 define 切掉分支之后 `@noble` 和传输还是进了本地产物，**81,503 变成 143,800 字节**。所以 `client/` 里任何文件
都不许从 `relay/` 导入，一行都不行 —— 不是「不该用」，是「进不了包」。你要的那条和这条是同一件事的两种尺度。

## 五、要动的，按顺序

第一步，`loom-hq/apps/loom-relay/`：把那七个文件和 `wrangler.toml` 搬过去，把它的四个测试跟着搬
（`relay_worker_test.ts`、`relay_worker_contract_test.ts`、`relay_mux_test.ts`、`relay_edge_document_test.ts`）。
本地的 rig（`dev_stack.ts`、`account_e2e.ts`、`relay_asset_headers.ts`）留着，因为它们要驱动一个真实的栈、需要看到两边。
**这一步不依赖别的选择，现在就能做。**

第二步，`loom-hq/apps/loom-client/`：把 `relay/peer/` 和远程的平台搬过去，让它的构建从 `loom` 的 tag 导入 UI。
**这一步就是把 `docs/client-split.md` 的第 2 步落到两个仓库上的样子**，而今晚已经把它在同一个仓库里做成了
（远程客户端 93,550 字节，裁掉之后 88,898）。

第三步，`relay/` 改名为 `wire/`，并把共用的格式留在 `loom`。

第四步，仓库改名 —— **做完了，2026-10-17，而且 Xiaohu 把它提到了最前面**：`xiao-hu/loombot` 已经是
`xiao-hu/loom`。`gh repo rename` 一行，两个工作树的 remote 跟着改成了新名，而 **GitHub 仍然把旧名重定向到新名**
（量过：`gh repo view xiao-hu/loombot` 答 `xiao-hu/loom`），所以所有已经克隆的人不会断。

**而那个名字本来就是它的**：2026-10-09 的两张卡（`loom-hq/board/done/t20261009-210701-bbc5-git-71.md`、
`board/open/t20261009-223835-3292-org-repo.md`）记着当时 `git remote -v` 就是 `https://github.com/xiao-hu/loom.git`，
1716 个提交。也就是说这次是**改回去**，而 `loombot` 才是中间那一段。理由也清楚：`loombot` 是公司的名字
（后台在 `loombot-ai/`），而本地这个要开源 ⇒ 它不该和公司同名。

**而它在 GitHub 上仍然是 PRIVATE。** 那是另一件事，而且还没有拍：那两张卡都写着开源和许可（MIT/Apache/AGPL 对
「loomd 跑 `--allow-all`」的差别）要 Xiaohu 定，而定之前不改可见性。改名和开源不是同一件事，所以这里不把它们
说成一件。

而 `loom/` 目录改成 `harness/` **还没有做** —— 它和改名不同：改名是 GitHub 上一个仓库的元数据，而这个目录名是树
里的一条路径，会碰每一个引用它的地方。它跟着第五、六节那些搬动一起做更便宜。

## 六、我没做而要说出来的

`loom-hq` 有自己的约定（格式 120 列、它自己的门 `fmt-check`、`test`、`dev-check`），而那个 Worker 的代码是按本地仓库的
约定写的。搬过去要过它的门，可能要改格式 —— 那是真实的代价，不是细节。
另外，`apps/loom-relay` 和 `apps/loom-account` 会在同一个 Cloudflare 账号下部署两个 worker，而它们的 `wrangler.toml`
目前一个在 `loom` 的 `relay/worker/`（名字 `loom-relay`）、一个在 `loom-hq` 的 `apps/loom-account/`（名字 `loom-account`）。
搬到一起之后，部署顺序那件事（wire 格式改变时没有无缝顺序，今晚量过：选窗口短的，先 relay 后 account，13 秒）会变成
同一个仓库里的一件事，那比现在好。

## 七、`client-split.md` 第 2 步的欠账，以及每一块落在哪个仓库

2026-10-17 夜里的状态，从 `docs/client-split.md` 的第 8 节的第 0 步和第 2 步逐条对出来的。
**每一块后面是它做完之后住的地方。**

**已经做完的（今晚，都在 `loom` 里）：**

第 0 步，客户端成了真模块：`shared/` 的七个文件从 `loomd/` 搬出来，**字节没变**（同一个 hash `8ef145bc`），
那是设计要的判官。顺手补上一个真的缺口：`tools/page_build.ts` 的入口**从来只打印、从不写文件**，而那个守卫的失败信息
却写着「run `deno run -A tools/page_build.ts`」—— 一个指向做不到的命令的提示。它现在写了。

第 2 步的前半，一份源码两个构建：接缝是 `client/platform.js`（79 行，本地的 `fetch`）和
`client/platform.tunnel.js`（234 行，过隧道），`panel.js` 只认 `./platform.js` 而由构建决定它是什么意思。
**量出来的**：`tools/client_build.ts` 打出的远程客户端 93,550 字节，把设备那一节按构建期常量裁掉之后 88,898
（少 4,652）。而本地产物 41,245 字节 —— **没有越过 143,800 那条线**，那说明 relay 的传输确实没有进本地包。

剪枝按「不进包」做了：`panel.js` 里那 310 行设备管理包在 `if (LOOM_CAPS_DEVICES)` 里，本地给 `true`、远程给
`false`，于是它是被构建器删掉的，而不是画出来又藏起来。而 `drawDevices`、`devRevoke`、`devRevokeAll` 三个名字
留在块外 —— 那不是猜的，是那个假 DOM 的测试伸手要的（`return { drawDevices, devRevoke, devRevokeAll }`）。

**还没做完的，逐条，带它该落在哪**（②③④ 三条是 2026-10-17 夜里的状态，① 已经做完）：

**一、那六个红的测试 —— 做完了（2026-10-17 夜里）。** 它们都在假 DOM 里跑真实页面，而指向的是平台的接线，
**而根因是一行**：`client/platform.js` 的 `whenCarried` 跑了它的回调，而被它替换掉的 `remote.local.js` 什么都不做。
`panel.js` 的 `provLoad` 在一个没有内嵌 provider 状态的页面上调 `whenCarried(provRefresh)`，所以那个钩子会问
`GET /provider` —— 而那正是 2026-10-15 的那个缺陷（「the control said add model on a machine that HAS a model, and
nothing ever asked」）。把它改成空动作，**五个修好了**；第六个是产物过期，重建即好。现在那一组 52 个全绿。

**而它的教训要留着**：我一开始假设那六个是同一个原因，那是错的 —— 它们是三组不同的失败，而其中一个是我自己的
包装改变了行为。让它们唯一的，是它们都看见页面对服务器问了什么。

**二、契约。** 能力名而不是版本号；客户端声明 `MIN_PROTOCOL`；`loomd` 的 `GET /version` 报告协议和能力；
**太旧连绑定都不许**（你拍的）；拒绝的话要是一句人能照着做的事。
而起点已经在树里了：`loomd/version.ts` 的 `CAPABILITIES` 和 `PROTOCOL`，`loomd/account.ts` 已经在读它们。
**读的那一半落在 `loom`，写的那一半（账号页那一步的拒绝）落在 `loom-hq/apps/loom-account`。**
这是这次唯一一件真正跨两个仓库的新功能，所以它的形状要在动手前定下来。

**三、账户那半的文档 —— 做完了，而它比想的简单（2026-10-17 夜里）。** `ACCOUNT_SLOT` 在 `panel.js` 里一个都没有：
那一行是 **loomd 在服务端填的**（`shared/web_page_html.ts`），而填它的是 `accountBlock(view, onRelay)` —— **那个
`onRelay` 参数本来就存在**，注释里写着 2026-10-16 那次测量（主人的手机上出现了 Unbind）。所以「远程的账户行不带本地
操作」不需要新的能力名：给它一个真实的 view 和一个 `true`。

**而我的第一次实现是一个恒等**，要说出来：我写 `PAGE.replace(ACCOUNT_SLOT, () => accountBlock(ACCOUNT_SLOT, true))`，
而 `accountBlock` 收到字符串时**直接返回它**（那是它留槽的方式），所以替换什么都没换，槽还在文档里。它没有报错。
真实的是 `accountBlock({ signedIn: false, relayOn: true }, true)`；量过之后：槽没了、没有 Bind 表单、那一行是
「bind to enable remote access」。

**而它留下一个空白，那是你的话**：「bind to enable remote access」是**对机器的主人**说的，而远程那个页面的读者不是
那个人。它该说什么，不在设计里，也不该由我编。

**四、退役那个第三个客户端 —— 做完了（2026-10-17 夜里）。** 删掉的：`relay/peer/client_page.ts`（589 行）、
`relay/peer/client_shell.ts`（176）、`ui/`（186，含 README）、它建出来的 `relay/worker/assets/client/index.html`，
以及它自己的两组 rig（`tests/relay_client_page_test.ts` 13 个测试、`tests/ui_test.ts` 5 个）。`build.ts` 少了一条
输出（它现在只写 `relay/peer/page.js`，那是手机那份），门里少了两个 `deno check`。**传输全部留下**，而
`relay/peer/build.ts` 还在，因为 `tools/client_build.ts` 用它的 `denoBundle` 给 `@noble` 生成那个入口。

**而它留下一个 404，要说出来**：`relay/worker/remote.ts` 的 `CLIENT_PAGE_PATH`（`/client/`）还在，而它指向的
文件没有了 —— 所以那边现在是 404，直到第五步把新的远程客户端送上去。那比现状好（现状是一个用不了的页面），
但它是一个真实的状态，而不是零。

**删的时候有两个区别要记住**：`tests/relay_client_artifacts_test.ts` 测的是**两个**页（手机的和客户端的），
所以它是**改**不是删；而 `relay_migration_test.ts` 的四个测试里，一个测那个页的字节（删），一个测那四个
路由还是 404（留），一个测名单（留，注释更新），一个测租约的类（留）。

**五、远程客户端上边缘。** 文档和资产都按内容哈希发布、brotli、边缘缓存（实测 relay 自己的页 147,027 → 38,581
字节）。`loombot.ai` 的入口指向它。**落在 `loom-hq/apps/loom-client/`** —— 而它的构建从 `loom` 的一个 tag 导入
`client/panel.js` 和 `shared/`，那就是「远程客户端 = 最新发布版」这句的实现。

**六、一个真实的浏览器量一遍新路。** 退役那些 rig 的时候，`REWRITE-PLAN.md` 明说「失去的是一件真实浏览器
做的抽屉/刷新/续期断言」，而新页面的 rig 还没有它们。**落在 `loom-hq`**，因为那是远程那条路。

**七、`?ticket=` 的寻址**，`credential` 已经按设计做了（`REWRITE-PLAN.md` 把它列为「WHAT IS NOT DONE」的两件之一）。
**核对一遍它在搬完之后还对**，因为它现在读的是 `relay/peer/credential.ts` 的路径，而那个文件要搬家。

**顺序**：一（收尾，`loom`）⇒ 三（文档那半，`loom`）⇒ 四（退役，两个仓库都碰）⇒ 二（契约，跨两个仓库，
要先定形状）⇒ 五、六（边缘，`loom-hq`）。

## 八、格式：一个宽度，两个仓库（2026-10-17）

Xiaohu: _「loom 和 loom-hq fmt 的格式应该要统一，不要用不同的格式」_。量出来的时候是**三个**宽度：
`loom` 是 100，`loom-hq` 的根是默认的 80（它没写 `lineWidth`），而 `apps/loom-account` 是 120 —— 所以不只是两个
仓库之间不一样，那个仓库**内部**也不一样。

**统一到 100**，理由是量的：`loom` 已经是 100 而且 556 个文件里只有 8 个不合格；`loom-hq` 的根是 80 而有 28 个；
`loom-account` 是 120 而它 51 个全部干净（它说「nothing under src/ exceeds 120 columns」，那是真的）。所以 100 是最小
的改动：`loom` 32 个代码文件、`loom-hq` 24 个。

**而第一次跑 `deno fmt` 出了 438 个文件，其中 416 个是 markdown** —— 256 个在 `board/`、152 个在 `docs/`。那些是
**记录**，重排它们会让历史不可读，而它们不是代码。所以配置里加了 `board` 和 `docs` 到 `exclude`，并加
`proseWrap: "preserve"`（`loom` 本来就有那一行）。**排除要写进配置，不能靠人记得**：没有它，下一个跑 `deno fmt`
的人会再把那 416 个重排一次。

**而这一节顺带证明了第七节的第一步是对的**：改目录名之后，`loom-hq` 的 `apps/loom-account` 有**五个文件**指向
`/Users/xxie/Workspace/loombot/relay/lease.ts`（**绝对路径**），于是它的类型检查红了。而那正是第②步要解决的：
**那是 `loom-hq` 依赖 `loom` 的第一个真实消费者**，而绝对路径是错的形式，tag 才是对的。

## 九、第 ⑤ 步的形状，验过之后（2026-10-17）

**`loom-hq` 真的可以【从 `loom` 导 入 ⇒ 而【不 是【复 制**。量过两 个 形 式，都 通:

`git+https://github.com/xiao-hu/loom@v0.2.6/relay/protocol.ts` —— `deno check` 过 了。
而 `imports` 里 一 个 相 对 路 径 也 通（`"loom-wire/": "../../../../loom/relay/"`，四 层，从
`apps/loom-client/` 到 `Workspace/`）。

⇒ **生 产 用 那 个 tag，本 地 开 发 用 那 个 相 对 路 径，而 区 别 是 `deno.json` 里 的 一 行。** 两份 源 码 才 是 错 的。

**而 那 个 探 针 顺 便 说 出 一 件 事**：从 `v0.2.6` 导 入 `CLIENT_SOCKET_PATH` 失 败，因 为 那 个 常 量 是 今 晚 才
加 的（它 从 `relay/worker/routing.ts` 搬 到 了 `relay/protocol.ts`）。**所 以 第 ⑤ 步 的 完 整 版 需 要 一 个 新 的
tag，而 那 要 推** —— 那 是 Xiaohu 的 事（他 的 规 则 是 只 在 要 求 时 推）。在 那 之 前，`apps/loom-client` 用 本 地 的
相 对 路 径 就 能 建 起 来 而 验 得 了，而 换 成 tag 是 一 行。

**而 那 个 单 元 是 12 个 文 件**（`client/platform.tunnel.js` 的 闭 包）: `relay/{admission,clock,http,lease,peer,
peer_crypto,peer_http,protocol,stream}.ts`、`relay/peer/{client,credential}.ts`。它 里 面 **没 有 `relay/worker/`
、没 有 `loomd/`、没 有 `client/`** —— 那 是 它 可 以 搬 的 证 据，而 它 就 是 `wire/`。

而 `relay/peer/` 的 另 一 半（`main.ts`、`shell.ts`、`build.ts`、`dom.ts`、`dev_check.ts`）**不 搬**: 那 是
`relay/peer_page.ts` 服 务 的 页，是「在 浏 览 器 里 看 一 个 session」，不 是「一 个 客 户 端 看 一 台 机 器」。

## 十、边界是一条可以算的线，而它不是「像不像后台」（2026-10-17 夜里量的）

### 那个接口叫得出名字了：16 个文件

前面几节说「`loom` 里只有形状」，而没说过那个形状是什么。今天算出来了，判据是硬的：**一个文件的闭包
从不离开 `relay/`。** 满足的是 16 个 —— `protocol`、`admission`、`lease`、`clock`、`crypto`、`stream`、
`http`、`client`、`device`、`device_url`、`door`、`peer`、`peer_crypto`、`peer_http`、`peer_ws`、`lease_issue`。
唯一漏出去的是 `peer_page.ts`（它导入 `../loom/root.ts`），而它漏得对：它是那个 relay 自己的页，不是那个格式。

**这 16 个就是那个接口。** 它的消费者有四类而它们在两个仓库里：`loomd` 7 个文件（这台机器的那一半 ——
`RelayClient`、`StreamDoor`、`loopbackDoor`、`parseLease`）、`relay/worker` 10 个（边缘）、`relay/peer` 10 个
（那个 relay 的页，`loom` 的）、`client` 2 个（那个 UI 的平台）。

**顺带纠正一条我自己写错的**：那个 Worker 只导入这 16 个里的三个（`protocol`、`admission`、`lease`），零个外部依赖 ——
所以「可整块搬」对，但「`loomd` 不需要 relay」不对：`loomd/relay.ts` 是一个整文件，它自己就是那个 relay 的一个客户端，
它去注册、它保持隧道。relay 有两边 —— 边缘在 `loom-hq`，这台机器的那半在 `loom`，而两边共用那 16 个。

### 第二层依赖的第二个形式：一条生成的前缀，不是一份拷贝

边缘的文件必须用**相对**导入，理由不是风格而是经验，写在 `contract.ts` 里：wrangler 的打包器解析模块图，
而**一个裸 specifier 对没有注册表的运行时是解析不了的**」。`deno.json` 的 `imports` 是 Deno 的解析器，esbuild 不认它。
那条规则接受 `.` 和 `/`，只拒绝裸的。

**我先做的是拷贝 + 防漂**：把 `protocol`、`admission`、`lease` 拷进那个 app，加一个 `--check` 抓漂移。
**而它被一次测量推翻了**：`npx wrangler deploy --dry-run` 在**拷贝移走**之后照样打包一条指进另一个仓库的相对路径（24.34 KiB，
和拷贝那版一样）。一份线上格式的拷贝是最不该漂的东西，而一条相对路径不会漂 —— 因为只有一个文件。

**所以现在的形状是** `wire_source.ts`：一个生成的文件，里面三条 re-export 指向 `loom` 的真文件，而那个前缀从
`deno.json` 的 `loom/` 映射推出来（`wire_sync.ts` 写它，`--check` 进那个 app 的门）。发布时改映射那一行指向一个 tag，
再生成一次。**一行、一个地方、进门的检查。**

### 边缘搬走之后，谁在哪

`loom-hq/apps/loom-relay/`：七个源、`assets/`、`wrangler.toml`、`README.md`、**两个 rig**、8 个测试、3 个 fixture。
`loom` 那边：那 16 个、这台机器的那半、UI —— **而 `wrangler.toml` 没有了**，那是「后台部署的东西」里最直白的一件。

**`contract.ts` 的 `FILES` 名单是「哪些文件会部署」，而 rig 不在里面** —— 一个 rig 不部署，而那条相对导入规则的理由
（wrangler 要打包）对不部署的东西不成立。这是今天最后一处要收的。

**两个词要在文档里定义，因为我们混过**：一个 **rig** 是驱动真东西的架子（真浏览器 + 真 relay + 真 loomd，或一个真 workerd），
手动跑、不在门里 —— 它是「这件事我真的试过了」的证据。而那个 **contract**（`relay/worker/contract.ts`）是边缘的源码检查器，
它断言的四个性质（hibernation、auto-response、没有路由表、compat date）和一个次序（admission 在唤醒对象之前）。
它和第二节那个「契约」不是一件东西 —— 那个是 `MIN_PROTOCOL` 加 `/version` 握手，是 `loomd` 和账号服务之间的协议。

### 清了才算干净的三处

一、**`landing/` 整个搬去 `loom-hq`**：它是 loombot.ai 首页的构建器，而 `build.ts` 里 `DEFAULT_APP` 指着
`loom-hq/apps/loombot-homepage`。私有部署的 app 住在开源仓库里。

二、**`tools/dev_stack.ts` 和 `tests/dev_stack_test.ts` 搬去 `loom-hq`**（不是用环境变量驱动）。它自述是
「the whole product surface, on one origin」：它启动 relay 的 `wrangler dev`、账号的 `wrangler dev` 和首页的 `landing/dist`。
它是**那个部署面的本地版**，所以它属于那个部署所在的仓库 —— 而这样 `loom` 里就没有一个地方知道 `loom-hq` 这个名字。

三、**测试里的生产域名**：`relay.loombot.ai` 出现在 `relay_mux_test.ts` 和 `loomd_client_socket_test.ts`，那是一个 fixture 需要
一个主机名，改成 `relay.example.com`。而 `loomd_account_panel_test.ts` 里的 `https://loombot.ai` 要逐个看 —— 如果那个测试
是关于那个生产源的，它留下而**写出来**；如果它只是需要一「个」源，它跟着改。

### 还有一类东西设计里没有位置：内容是 `loom` 的、而家是边缘的产物

今天出现两个。客户端的文档（`assets/client/index.html`：app 从 `loom` 的 `panel.js` 建，写在边缘）和**手机的壳**
（`assets/index.html`：`loom` 的页，边缘的资产，150,136 字节）。规则该是：**构建者住在资产旁边，内容来自 `loom`。**
所以 `loom-hq/apps/loom-relay/build.ts` 从 `loom` 导入那个页而写出字节，而 `loom` 那边留一个能单独建它出来看的东西。
