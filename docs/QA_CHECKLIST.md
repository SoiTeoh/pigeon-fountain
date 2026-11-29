# 坏鸽子抢喷泉 — 专项质检与发布验收清单 (`QA_CHECKLIST`)

> 本清单结合工作区本地技能 [`wx-minigame-qa`](../../.agents/skills/wx-minigame-qa/SKILL.md) 与 [docs/DEVELOPMENT_PLAN.md](./DEVELOPMENT_PLAN.md) 制定，作为 **M3 → M4/M5** 之间的轻量体验体检与后续发布前门禁依据（**不替代 DEVELOPMENT_PLAN 的里程碑卡片**）。

---

## 一、工程与确定性基线（每次发布前重跑）

- [x] `npm.cmd run typecheck` 通过（0 TS 错误）
- [x] `npm.cmd test` 全部通过（61 项单测，含 `rng` 确定性与 `replay` 同种子一致性校验）
- [x] `npm.cmd run build` 成功（当前 `dist/` JS 主包约 146 kB，距离微信首包 2MB 红线余量充足）
- [x] `npm.cmd run balance` 达到锯齿曲线与胜率目标（Stage 1–4 全面达成 `expert >= normal`，第 4 关达到 100 结束率 `82.0%`–`90.0%`）
- [x] 仓库与提交历史无 API 密钥、Cookie 或测试后门；无多余重型第三方物理/引擎依赖

---

## 二、M3.5 体验查漏（推荐在进入 M4 或 M4 间隙顺手补齐）

对照 `sakurai-feel`、`disney-12` 与 `minigame-qa` 核查，下列为当前可感知的细节缺口：

### 1. 庆祝演出与正反馈升级
- [x] **结算数字滚动**：[overlays.ts](../src/scenes/overlays.ts) 结算页 `我方 X% vs Y%` 与无尽分数按 `resultAnimSec` 前 `0.48s` 做 `easeOutCubic` 滚动跳动，卡片入场带 `easeOutBack` 微弹性，无尽破纪录显示 `🎉 历史新高！` 贴纸徽章。
- [x] **失败重开节奏**：败局点击“再来一局”立即重建确定性世界，状态（`knockbackTimerSec`、`photoFlashSec`、`assistEnabled`）完全清零无残留，耗时 **≤ 2 秒**。

### 2. 迪士尼 12 动画与 UI 动效细修
- [x] **弹窗与标签微弹性**：结算卡入场带 `easeOutBack` 弹性缩放与顺序弹入星星；后续 M4 新增弹窗沿用同一缓动。
- [x] **Boss 与混战可读性**：已通过 `360×640` 小屏截图标注验证 3 场 Boss 战（`big_white`、`sparrow_gang`、`pigeon_king`）在双喷与网红拍照金框期间，主角黑小坏、对手造型、皇冠与红色 `!` 暴喷预警仍一目了然。
- [x] **1 帧操作响应核查**：`knockbackTimerSec === 0` 时摇杆反向仍保持 1 帧清零旧方向速度，操作响应不被预备动作拖慢。

### 3. 音频与失焦健壮性（微信前置重点）
- [x] **切后台 / 页面失焦冻结**：[main.ts](../src/main.ts) 在 `visibilitychange`（隐藏）与 `window.blur` 时自动暂停并调用 `sound.suspend()`，恢复时调用 `sound.resume()`，防止音轨堆叠。
- [ ] **Web Audio 打击感加固**（[audio.ts](../src/game/audio.ts)）：保持零外部音频文件方案以保微信首包轻量，重点检查“猛顶命中”“暴喷轰飞”“憋大招”的起振瞬态力度与并发限流。
- [x] **减弱震动/闪屏开关**（无障碍加分项）：暂停菜单新增“特效：震屏开启 / 减弱震屏/闪光”切换并持久化至 [storage.ts](../src/platform/storage.ts)，开启后震屏降为 `0.2×` 且关闭强闪白。

---

## 三、M4（留存与传播）专题验收项

进入 [DEVELOPMENT_PLAN.md](./DEVELOPMENT_PLAN.md) M4 开发完成后逐项核对：

- [x] **好友 PK 幽灵录像**：已落地 [ghost.ts](../src/meta/ghost.ts) 与 `world.ts`/`worldRivals.ts` 1:1 幽灵回放对抗；支持 `?pk=` 战书链接接收与携带对方皮肤、昵称及专属结算轰飞计数（零分享得奖励）。
- [x] **每日挑战**：已落地 [daily.ts](../src/meta/daily.ts)，按日期生成固定种子 + 每日特殊规则，每日免费 3 次（预留加次接口）与当日成绩隔离存储。
- [x] **瓜子币、皮肤与坏事图鉴**：已落地 `src/meta/economy.ts` 与首页“鸽舍图鉴”，5 款皮肤全为纯外观装饰且可在首页试玩与对局/拍立得中直接展示；后续 M4-3 幽灵录像中需同步携带对手皮肤外观。
- [x] **微信合规红线（一票否决）**：全部分享入口均为零奖励纯战书转发；激励广告全部通过 [platform/index.ts](../src/platform/index.ts) 与 [platform/web.ts](../src/platform/web.ts) 抽象接口封装、玩家自愿触发，且插屏严格执行前 10 分钟静默与 ≥3 局间隔守卫。

---

## 四、M5 微信真机与雄心四问外部证据（上线前终检）

- [ ] **双视口 + 真机 60fps 实测**：`390×844`（含安全区）与 `360×640` 截图无裁切无遮挡；千元安卓机混战（5 鸟 + 暴喷 + 150 粒子）FPS 曲线稳定，无明显 GC 卡顿。
- [ ] **首包体积盘点**：微信开发者工具真机预览主包严格 **≤ 2MB**；章节扩充素材按需拆包；字体子集裁剪达标。
- [ ] **微信强制合规项**：启动页“健康游戏忠告”、隐私指引与用户协议弹窗、实名/防沉迷配置、`platform/wx/*` 全接口真机跑通。
- [ ] **雄心四问外部实证（拒绝 AI 自评）**：
  - [ ] 至少 **5 位未看过玩法介绍的新玩家** 盲测录屏（验证首局 30 秒看懂率、主动打到第 4 关学会堵泉比例 ≥ 70%–80%）。
  - [ ] 朋友群小范围 M4 测试，观察是否有 **自发转发好友 PK 战书链接** 行为。
