# 写 blog 的计划

## 两个目标，两个地址

| 目标                   | 放哪                           | 为什么                                                                     |
| ---------------------- | ------------------------------ | -------------------------------------------------------------------------- |
| 宣传 loom              | `loombot.ai/blog/`             | 产品的地址                                                                 |
| 个人在 AI 领域的影响力 | 你自己的域名（notes / essays） | **个人影响力不该住在产品的子域下**——否则每篇都在替产品说话，而不是替你自己 |

**X 只是分发，不是家。** 主站是你控制的地址；X 是**已在那里的人**看见你的地方。

## 为什么不做 CMS

markdown 进仓库 → 构建时渲染成静态 HTML → 和主页同一个构建、同一份 `page.css`、同一个 header/footer。

**理由：今晚已经为「页面 + 文案 + 构建」付过一次代价。再引入一个 CMS、一个编辑器、一个数据库，是给一个不存在的需求加机械。**

## 两篇候选（都在看板上）

| 卡                      | 是什么                                       | 给谁             |
| ----------------------- | -------------------------------------------- | ---------------- |
| `t20261025-225302-80de` | **产品故事**：为什么有这个产品、给谁、凭什么 | 考虑要不要用的人 |
| `t20261106-200921-bb1b` | **工程文**：一个 harness 真正要付的代价      | 做 agent 的同行  |

**顺序：先 `80de`（短、对外），再用同一批数据写 `bb1b`（长、对内）。**

## `bb1b` 的骨架——全部来自 2026-11-06 的实测

1. **「你在吗」这个问题的代价**——一台机器,800 ms 的预算,63/68 答上来;预算改成 1500 ms 之后 90/90,p90 231 ms。**一个从来没量过的数字,被当成一个圆整的数字用在生产里。**
2. **一个回执,22 ms,和它在丢的那一天说的话**——消息到了,页面却说「还在输入框里」,而它唯一的那条回执丢了。
3. **一个缺失的时间戳,变成了 498327 小时**——从 1970 年算起的等待。
4. **四个承诺了不存在的控件的页面**——「同意 loom 使用你的数据」而根本没有这个用途;「撤销」下面挂着一个列表,而列表里没有任何东西可以按。
5. **一次部署换掉了一个 Durable Object**——机器安安静静地坐在一条死掉的 socket 上,**代码里没有任何东西能发现它**。

**每一节一个数字,每个数字一次实测。这就是这类文章唯一有价值的地方。**

## X 的用法（一条规则）

> **帖子的第一句必须是一个具体数字或一个具体反常事实**——不是「我们发布了 blog」。
>
> **帖子要能独立成立**;链接只是「更多」。

X Articles（长文）可以作为**镜像**——但去掉代码块、留数字和图、结尾一句「全文在这里」。**永远不要把唯一的一份发在那里。**

## 节奏

**每月两篇。节奏比渠道重要。**

# 07 — Loom: the harness is a runtime

**Status:** proposed (2026-11-06) · **Testbed:** loom (`~/workspace/loom`) · **Related:** ideas 01 (file-based memory), 02 (ASD, SWE under loom)
**Goal:** blogs and a paper that put loom in the field's current conversation about harnesses, and build Xiaohu's profile as its designer.

## 1. Why now

Three threads that are current in the field all point at what loom already is:

1. **Code mode.** The model writes code against an API; it does not emit one tool call per step.
2. **Asynchronous, always-on agents.** Long work runs in the background; the conversation never blocks on it.
3. **Harnesses that improve themselves through files.** Skills, memory and harness edits accumulate across a stream of tasks.

Loom does all three in one design, and has a set of honest internal measurements behind it. That combination is rare.

## 2. Sources

### 2.1 Cloudflare, "Code Mode: the better way to use MCP" (2025)

<https://blog.cloudflare.com/code-mode/>

- MCP tools are converted into a TypeScript API, and the LLM writes code that calls it in a sandbox.
- Claim: agents handle **more tools and more complex tools** this way. The likely reason is that LLMs have seen far more real TypeScript than synthetic tool-call examples.
- Claim: chained calls no longer pass every intermediate result back through the model, which saves tokens, time and energy. The model "only reads back the final results it needs".
- This is mostly a design argument, not a benchmark paper.

**Relation to loom:** loom is code mode taken further.

- **Fixed tool list.** The native surface is five tools (`repl_run`, `repl_sh`, `repl_stop`, `repl_list`, `wait`), and it does not grow when MCP servers are mounted (`workers.<name>.<tool>`).
- **Catalogue outside the prompt.** The tool catalogue lives in the bridge, not the system prompt, so the request prefix stays byte-identical and the prompt cache stays warm.
- **Explicit output.** The value an exec returns is the only output, so context stays bounded by construction.
- **A persistent REPL**, plus sub-agents and shell workers reached from inside the code.

### 2.2 Harness^2: Recursive Agent Harnessing for an Open World (arXiv 2610.14224, 9 Oct 2026)

<https://arxiv.org/abs/2610.14224> (PDF: <https://arxiv.org/pdf/2610.14224>)

Xu, Chen, CuiZhu, Dalvi Mishra, Ming, Yu, Han, Lee, Pfister. Google Cloud AI Research and Northwestern. Code: <https://github.com/google-research/harness2> · project page: <https://harness2.github.io>

- **Definition:** a harness is "the prompts, memory, skills, tools, and orchestration through which the model performs tasks". The paper argues that the same model performs very differently under different harnesses.
- **Problem:** recursive self-improvement of the harness in the open world. Test tasks are novel, there is no ground-truth verifier, and improvement methods tend to be task-specific.
- **Method, two levels of recursion:**
  - _Task-level:_ a contrastive **Propose–Probe–Compose** step edits the current task's harness without a verifier. It scales in parallel (k proposals composed) or sequentially.
  - _Harnessing-level:_ experience from those edits updates a **continual improvement harness**, so later tasks are improved better.
- **Results:** GLM-5 and Gemini 3.5 Flash; two executors × two initial harnesses (incl. OpenCode). Gains up to **+11.5** on WorkBuddy-Bench, **+4.5** on JobBench and **+11.8 pp** on LAB, with more as the budget k grows. Beats Meta-Harness, the strongest baseline.
- **What it does not discuss:** code mode, CodeAct or asynchronous execution. Its harness is a set of editable components, not a runtime.

**Relation to loom:** the harnessing-level recursion is close to loom's **library**. The agent writes `README.md` / `README.md` entries ("describe when to read this", `as_of` dates, and delete an entry once its subject is fixed), and later runs read them on demand. In loom this is part of the ordinary tool surface, not a separate improver loop. Harness^2 is the natural baseline and competitor for loom's self-improvement claim, and its benchmarks are the natural testbed.

### 2.3 DeepSeek Harness, "Exploring Super-agent Design" (X Article, 1 Nov 2026)

<https://x.com/DeepSeekHarness/status/2116857257245987236> (X Article; it does not render without a browser, so the full text was fetched via api.fxtwitter.com)

Full text saved: [`lit-reviews/loom-sources/deepseek-superagent-2026-11-01.md`](../lit-reviews/loom-sources/deepseek-superagent-2026-11-01.md). It had about 3.2M views, which shows how much attention this topic gets.

- **Thesis:** human attention is now the bottleneck, since a person can follow about 3–5 sessions. The agent should be one continuous, productive, proactive and persistent entity, not a session the user drives by hand.
- **Five modules:**
  - a two-level **Router / Worker** architecture;
  - **event-driven triggers**: filtering on a fast path (code) or slow path (LLM), Thread subscriptions with pass-through, **Inline & Spill** context with a "Chain of Recall", and speculative "acting ahead";
  - **full-duplex** async `start()`/`stop()` tools, with channel-specific replies;
  - compute, state and execution environment kept apart (a cloud loop plus a daemon on the user's own machine);
  - an external **Watchdog** agent.
- **Experiments**, which they call indicative only:
  - the two-level design gives p50 12.4 / p95 15.7 min, against single-session designs that depend on the prompt and reach p95 29.5 min;
  - pass-through saves 37% of cache-read tokens;
  - Router batching cuts time per decision from 6.4 s to 1.6 s as load rises from 1 to 40 events per minute.
- **Admission in §4.1:** async tasks are implemented in DeepSeek Harness but **not enabled by default**.

**Relation to loom:**

- **Async is the default.** A `repl_run` that outlives its wait keeps running and reports back later.
- **Workers hand off, they are not polled.** A worker flushes and notifies when it stops producing, so N prints cost one message; `parked` vs `idle` says whether work continues below.
- **Sub-agents are opaque.** Only their response crosses over, which is roughly DeepSeek's Router/Worker isolation.
- **"Bounded context by construction"** is roughly Inline & Spill: the large-output preview names the log file holding the rest.
- **Not in loom:** event triggers, Thread subscriptions, the Watchdog, BYOM.

### 2.4 Further reading for the related-work section (to verify and fill in)

- CodeAct (Wang et al., ICML 2024): executable code actions.
- Anthropic, "Code execution with MCP" (2025).
- Anthropic, "Decoupling the brain from the hands" (cited by DeepSeek).
- Agent Skills (Anthropic).
- Meta-Harness and the harness-optimization line (from Harness^2's related work).
- CAMG (arXiv 2609.34422): file actions beat memory tools; see idea 01.
- OpenCode and Codex as base harnesses.

## 3. Initial assessment

### 3.1 Where loom is strong, with evidence in `~/workspace/loom/docs`

| Claim                                  | Evidence                                                                                                                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The harness costs almost nothing       | 80 ms fixed + 0.5 ms per exec; turns × model latency dominates (`efficiency-2026-09-07.md`)                                                                            |
| Pass rate matches Claude Code          | SWE-bench Verified 20-instance list: 6 loom runs, mean 17.8 / median 17.5; 1 CC run, 17 (`tracking/findings/loom-vs-claude-code.md`)                                   |
| Same operations, different mix         | loom 403 ops vs CC 399, cost per op within 8%. Loom writes 8.6× more scratch/repro files and does 2.25× more git work, i.e. **verification that SWE-bench cannot see** |
| Constant tool surface and a warm cache | by design; the prompt-cache work (`tracking/findings/prompt-cache.md`)                                                                                                 |
| Strict measurement practice            | the docs retract their own claims (phantom regression, the value-contract claim)                                                                                       |

### 3.2 Where the evidence is weak or negative. Say this out loud.

- **Models do not exploit code mode by default.** In one session **61 of 63 turns carried a single tool call**, and only 14 of 66 execs used three or more awaits; the REPL was driven like a shell. A later count gave 1.16 verification runs per turn.
- **The value contract** (return one value instead of `notify`) moved turns −6% and tokens +7%, which is noise.
- **Pass-rate parity is not a win.** The evidence is a mean of six runs against one run, on an easy subset.
- **No head-to-head yet** of code mode vs direct tools inside the same harness, and no benchmark built around tool scaling.

### 3.3 Positioning

The defensible and novel thesis is:

> **The harness is a runtime, not a prompt.** Code mode is necessary but not sufficient. The gains Cloudflare predicts appear only when the runtime makes batching, async execution and file-based learning the _default_, because models will not do them on their own.

The thesis builds on all three sources. Code mode is Cloudflare's; async is DeepSeek's, which they left off by default; file-based self-improvement is Harness^2's, which it implements as a separate loop. Loom's own negative results are what motivate it.
