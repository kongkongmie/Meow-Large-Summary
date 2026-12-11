# 喵喵大总结 · 开发指引（给 AI 和维护者）

SillyTavern（ST）扩展：把较早的聊天楼层整理成一份总结，存进插件自己的存档文件（2.0 起不再用世界书），由插件注入上下文，再隐藏已总结的原文，让长聊天省上下文又不失忆。用户说明见 `README.md` / `USAGE.md`，界面原则见 `DESIGN.md`，给其他脚本的接口见 `INTEGRATION.md`，宿主兼容记录见 `COMPATIBILITY.md`。`CLAUDE.md` 只有一行 `@AGENTS.md`，这份是权威版本。

## 目录

| 位置 | 内容 |
|---|---|
| `manifest.json` | ST 扩展清单：入口、版本号、`generate_interceptor` |
| `index.js` | 主流程：存档、总结、保存、切档、注入、发送前检查、旧世界书搬家、面板编辑、界面绑定（大文件，按函数名 `grep -n` 定位，别通读） |
| `modules/` | 拆出去的独立部分：`memory-store.js` 插件存档读写与宏转义，`world-book.js` 只剩读旧世界书（搬家用），`host-api.js` 宿主版本适配，`gemini-shield.js` 抗外审/抗截断，`summary-*.js` 提示词与流式，`settings*.js` 设置与界面模板，`floating-panel.js` 悬浮窗 |
| `style.css` / `assets/` | 样式 / 图片 |
| `tests/` | 回归测试（Node 内置 test runner，无依赖）；`ui-smoke.mjs` 是本地模拟酒馆页面，不是测试文件 |
| `scripts/` | `fetch-compat-hosts.mjs` 下载固定版本的宿主源码到 `output/hosts/`（已忽略），供宿主契约测试 |
| `package.json` | 只放开发命令，没有依赖 |

## 环境与命令

- Node.js 22（已验证）。不需要 `npm install`。
- `npm test`：语法检查 + 全部回归（2.2.0 时 408 项）。宿主契约测试没有 `output/hosts/` 时会标为 skipped。
- `npm run hosts`：拉取 ST 1.14–1.18、TauriTavern 2.3.0 / Canary 的固定源码，之后 `npm test` 就不再跳过。
- `npm run smoke`：打开 `http://127.0.0.1:8786` 的模拟酒馆（`?host=1.14`、`?host=tauri` 切换宿主），用 Playwright 点界面、截图。它不是真实酒馆，不能证明真机行为。

## 必须守住的设计

1. **存档不在世界书里**（2.0）：所有总结存在 `user/files/meow-large-summary__store.json`（`modules/memory-store.js`，形状仍是 `{ entries: { uid: entry } }`，条目字段沿用 1.x 世界书条目，所以历史、恢复、分支代码都没变）；每个聊天的当前正文另存一份在 `chatMetadata.auto_large_summary.memoryBackup`。代码里所有「书名」比较都换成了常量 `STORE_NAME`；`settings.worldBookName` 只用来找旧书搬家。
2. **热路径不碰网络**：切聊天、每次发送前只读内存。注入由 `refreshMemoryInjection()` 用 `setExtensionPrompt` 完成，在拦截器、`GENERATION_STARTED`（含 dry run）、切档和同步完成时刷新；来源是 `currentSummaryEntry`，同步完成前用聊天里的副本顶上（`currentMemoryText()`）。
3. **注入前转义、发出前还原**：酒馆会对扩展提示词展开宏，`escapeMacros()` 在 `{{` `}}` `<USER>` `<%` 中间插零宽字符；`onMainApiRequest`（聊天补全，最后一站）和 `onFinalPromptData`（文本补全）调 `finalizeOutgoingText()` 还原。别在更早的事件里还原，EJS 等扩展在那之后还会处理提示词。
4. **位置**：`settings.memoryPosition` = `auto` / `top` / `depth`。`auto` 时预设里写了 `{{meowSummary}}`（`presetUsesMemoryMacro()`）就只由宏输出（带不可见标记 `MACRO_MARK`），`onMemoryPromptReady()` 去掉标记；宏所在条目被关掉时补插在开头的 system 段之后。固定位置时宏返回空，绝不发两份。宏名必须是 ASCII（ST 新宏引擎只认 `[a-zA-Z][\w-]*`）。
5. **生成拦截器是同步的**（`meowLargeSummaryGenerationInterceptor`）：只做内存判断，要么放行要么 `abort`，不 `await`。
6. **发送前保护**（`memoryBlockReason()`）：搬家没完成且这个聊天没有副本、或第一次打开还没读到总结时拦下；存档文件没了（`memoryLost`）时拦下普通发送（`quiet` 放行），等用户在首页选择：从聊天存档恢复 / 恢复隐藏原文 / 继续。在记录页删除的存档写进 `deleted` 标记，不会被聊天里的副本「复活」。
7. **读到网页不能当成空存档**：`readStore()` 遇到 HTML 先用 `/api/files/verify` 核实文件真的不存在才返回 null，否则报错——把登录页当空存档会覆盖所有人的总结。
8. **旧世界书只读一次**：`migrateLegacyBook()` 把旧书里的条目复制进存档（已有的 archiveId、带删除标记的不搬），记 `settings.legacyMigration`；旧书一个字节都不改。1.7 及更早存过「常驻开启」的条目，所以 `silenceLegacyEntries()` 在每次世界书扫描时把带本插件标记的条目从内存里拿掉（2.0.2）。列世界书失败算搬家失败。没搬到、又没副本的老聊天，`recoverFromLegacyBook()` 按 `archive.legacyBook` 去原来的书里找，找不到就标 `memoryLost.cause = 'legacy-missing'` 拦下，绝不静默归零。
9. **原文核对先于调用模型**：总结前核对来源指纹，失配就停，不悄悄改写旧总结或楼层显隐。隐藏前 `verifySummaryInjection()` 做一次 dry run，确认正文出现在最终提示词里。
10. **总结请求由插件自己拼**（2.1，结构是咩咩定的）：`modules/summary-request.js`——system「【任务说明】+`SUMMARY_TASK_INSTRUCTION`+以下是所需资料：」→（`settings.summaryWorldInfo` 时）【世界书】→ `visibleHistory()` 原轮次（跳过 is_system，酒馆正则按 isPrompt/depth 跑）→【历史大总结】→ user「总结模板：…【资料结束】…」。分段 / 合并 / 压缩用 `sourceRequestText()` 同样布局的一条消息，资料标【资料段 N · 名字】。经 `requestMainApiSummary(..., { messages })` 在 `onMainApiRequest` 整份替换宿主组装的 messages，预设和其他插件注入不会带上；旧的原文覆盖核对、指令位置注入对这条路不再生效。token 由 `addRunTokens()` 累加，提交时写 `archive.lastRunTokens` 并提示。一次发完还是分段由 `generateSummaryJob({ nativeText })` 按实际要发的整份请求（`flattenRequest(buildDirectRequest(...))`）判断，不能只量新增楼层（2.2）。世界书默认发送（2.2），`settings.summaryWorldInfoDefault = 2` 标记已把 2.1.0 存的 false 翻过一次；首页 `.als-home-world-info` 与设置页 `.als-summary-world-info` 是同一个设置。记录页每行和合计的 token 来自 `summarySize()`（按正文摘要缓存）。
11. **面板编辑**（`editCurrentMemory()`）：写一条 `manual-edit` 记录 + 可撤销的 `lastOperation`，同步副本和注入；基于过时正文的编辑拒绝保存。
12. **兼容范围**：ST 1.14–1.18 和 TauriTavern。用到宿主新接口时走 `modules/host-api.js`，并在 `tests/host-contracts.mjs` 加对应的源码契约（文件接口、`setExtensionPrompt`、`registerMacro` 已有契约）。
13. **加载中的聊天一个字都不写**（2.0.1）：酒馆开聊天时先清空再下载，下载完才盖 `integrity`。`chatStillLoading()` 为真时 `ensureArchive()` 返回 null；所有元数据保存只能走 `saveChatMetadata()` / `saveChatMetadataSoon()`，别直接调 `context.saveMetadata` 或 `saveMetadataDebounced`。否则会把整份聊天覆盖成空壳。
14. 不在设置、日志、存档里存密钥或连接地址；外部线路的连接信息只在内存里。

## 改动流程

1. 先 `git status`。不干净说明有人手改过，先单独提交一笔再动手。
2. 小步改，优先复用已有函数，不为一处用途新建抽象。行为变化必须配回归测试（`tests/regression.mjs` 的 `fixture()`；只看最终注入什么就用 `litUids(f)`）。
3. `npm test` 全过；动了界面就用 `npm run smoke` 在 390px 和桌面宽度各看一次。
4. 版本号写在 `manifest.json` 和 `index.js` 的 `EXTENSION_VERSION` 两处：修 bug 动第三位，新功能或行为变化动第二位。`CHANGELOG.md` 顶部加一节，写给用户看的话。
5. 仓库：`origin` = 蓝图维护版 `github.com/kongkongmie/meow-large-summary`（2026-12-02 起和原项目分开维护，蓝图只认这个仓库）；`upstream` = 原项目 `AYUUKI-K/Meow-Large-Summary`，只拉取参考，不往那边推。提交说明一句话说清改了什么，正文写为什么。用户从 GitHub `main` 更新（酒馆扩展管理或蓝图的「检测与安装更新」），所以**推送就等于发布**：推送前要有明确授权。
6. 换行由 `.gitattributes` 统一（`* text=auto`）；Windows 上的克隆用 `core.autocrlf=true`、`core.filemode=false`，否则会出现整仓的假修改或权限位变化。
