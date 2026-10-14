# 第 2 步设计草稿（远程客户端 + 能力契约）

## 1. "太旧不许绑定"这句话，由谁来执行

绑定发生在 **loomd ↔ 账户服务** 之间（机器打印一个 device code ⇒ 人在 `/device?user_code=` 输入 ⇒ 账户页批准 ✓）。
**账户服务从不跟 loomd 说话** ✗ ⇒ ⇒ 唯一能在"绑定之前"判断的地方，就是**账户页那一按** ✓。

所以：**loomd 的能力必须随 device code 一起上传** ✓ —— 落点就是 `device_codes` 的插入（`src/db.ts` 的
`insertDeviceCode` ✓，它今天已经在存 `name` ✓ ⇒ 加一列 `protocol` / `capabilities` 即可 ✓）。

账户页在**批准之前**：显示"这台机器：loomd vX，能力：[…]" ✓，低于最低要求就**拒绝绑定** ✓，话术：
"这台 loomd 太旧（vX，需要 ≥Y），请升级后再绑定" ✓。

⚠️ **诚实的代价** ✓：最低要求会在**两个仓库各写一处**（客户端 ✓ / 账户服务 ✓ —— 它们不在同一个仓库里 ✗）。
各自用一个测试钉住 ✓，并且这一条要进"发版检查单" ✓。

## 2. loomd 侧：`GET /version`

- 返回 `{ protocol: <n>, capabilities: [...] }` ✓；
- **两条路都要能到** ✓（本机直连 ✓、经隧道 ✓）⇒ **不能复用 `/instance`** ✗（它故意只在 loopback 应答 ✓，非 loopback 回 404 ✓）；
- **不要秘密** ✓（能力不是秘密 ✓），也不需要认证 ✓；
- **能力名而不是版本号** ✓（已拍 ✓）：会被引用的东西是"我需要 `devices.revoke`" ✓，而版本号会漂 ✓。

## 3. 远程客户端的家

**`loombot.ai`** ✓（你要的），但 **`/d/<device>/*` 必须绑到 relay 的 worker** ✓ ——
Cloudflare 的 route 是 **host + path** ✓，所以完全可以："`loombot.ai/d/*` ⇒ relay worker ✓，`loombot.ai/*` ⇒ 主页/账户 worker ✓"。
⇒ **一个 origin** ✓ ⇒ **无 CORS** ✓、资产与数据同源 ✓。

⚠️ **这条要动 DNS/route ⇒ 只有你能点** ✓（我的 token 没有 `Zone.DNS.Write` ✓）。

## 4. 发布

一次发布 = 远程客户端的**资产 + 它的文档**，**都在边缘** ✓（内容哈希 ✓、不可变 ✓、Cloudflare 免费 brotli + 缓存 ✓ ——
实测 relay 自己的页 147,027 → 38,581 字节 ✓）。⇒ ⇒ **relay 那条"缺哈希就转隧道"的兜底不需要了** ✗（文档与资产同一次发布 ✓）。

**本地客户端不变** ✓：文档和资产仍由 loomd 自己发 ✓（离线 ✓）。

## 5. 迁移顺序（每步单独可验）

- **0** ✓（已落 main ✓）：客户端成为真模块；
- **2a** loomd 加 `GET /version`（只加路由，不带策略 ✓）；
- **2b** 远程构建（同一份源码 + `apiBase=/d/<device>/` ✓）⇒ 先在**本机静态服务**对照，不动生产 ✓；
- **2c** 账户页加握手 + 拒绝（含 `device_codes` 的新列 ✓）；
- **2d** 远程客户端上边缘 + `loombot.ai/d/*` 的 route（**你点** ✓）；
- **2e** 裁掉本地客户端的 relay / 账户代码 ⇒ 它更小更快 ✓。

## 6. 每步的判官

- 2a：路由测试 + **经隧道可达**（`tests/` 里已有 viaRelay 的先例 ✓）；
- 2b：**同一份源码两个构建**的断言（远程那份不得出现本地面板的符号 ✓）；
- 2c：账户服务的契约检查 + 一条"太旧 ⇒ 拒绝绑定"的用例 ✓；
- 2d：**真手机**上开一次 ✓（顺带把那个一直欠着的"手机真实收到多少字节"量掉 ✓）；
- 2e：本地页面测试全绿 + 真浏览器 ✓。

## 修正（2026-10-13，2a/2b 做完时，用实测换掉的三个假设）

**① 不需要 `apiBase`** ✗。原稿写"同一份源码 + `apiBase=/d/<device>/`" ✓ ⇒ 实测后作废：数据请求
**不改一行** ✓ —— 客户端里的绝对路径（`/sessions` ✓ `/close` ✓ `/provider*` ✓）照旧成立 ✓，理由见 ②。

**② 数据路径靠【边缘的 service worker】，不是靠拼前缀** ✓。三个实测事实：

- relay **只读路径里的一个 bit**、**原样转发** ✓（`relay/worker/routing.ts`：_"that is the only path the
  relay reads, and it reads it once"_ ✓）；
- **loomd 对 `/d/` 前缀零处理** ✓（`grep` 全空 ✓）；
- ⇒ 今天手机**能**经隧道看面板 ✓，靠的是 `relay/peer/sw.ts` ✓：_"sw.ts answers those requests by asking a
  window that holds the tunnel"_ ✓ —— **同源、无 CORS、客户端路径不变** ✓。
  ⇒ 所以远程客户端的**数据**那半复用这个形状 ✓；**资产**那半才是构建的事 ✓。

**③ sw 本身归 2d，不归 2b** ✓。2b = **资产**（第二份产物 ✓ 已落 `eb8df9b` ✓）；`/d/sw.js` 与它接管
`/d/<id>/…` 的转发是**边缘的事** ✓，和 route 一起在 2d ✓。

**④ device id 留在路径里** ✓（2026-10-13 讨论）。它是**每一层**的路由键 ✓（Worker → Durable Object →
隧道 → sw ✓），而且按设计**不是秘密** ✓（`routing.ts` 明说 ✓）。**sessionStorage 不行** ✗ —— sw 与边缘
Worker 都看不到 ✓，而且它是每个标签页的 ✓。**cookie 技术上行** ✓ 但**替代不了 URL** ✗：第一次导航还
没有 cookie ✓，而"1 台免费 + 5 元/月 2 台"意味着会有人有多台 ✓ ⇒ 多一个"cookie 与链接打架"的第二真相 ✗。

**⑤ 判官是量出来的** ✓：本地 session release **81,343** 字节 ✓、远程 **81,491** ✓ ⇒ **+148 字节** ✓ = 那句
sw 注册 ✓（`tests/relay_remote_assets_test.ts` 3 passed ✓：committed 产物可重建 ✓、本地那份**不得**出现
`serviceWorker` ✓、远程那份**必须**有 ✓、css 与 libs 两份**逐字节相同** ✓）。
