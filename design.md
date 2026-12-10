# B站直播弹幕 +1 架构设计文档

## 项目概述

Tampermonkey 油猴脚本。在 B站直播间悬停弹幕时显示 `+1` 按钮，点击重发该弹幕内容（含文字和表情）。

目标：在普通/赛事/活动页/全屏场景下稳定工作，尽量减少对原页面 DOM 和事件的副作用，同时保证性能和可维护性。

## 文件结构

```
src/
  core/
    observer.js       # MutationObserver：O(1) 冻结节点救援与弹幕遍历/计数工具
    hit-test.js       # 鼠标命中检测（currentHit 短路 + safeContainer + Y 轨道预筛 laneScan）
    danmu-parser.js   # 弹幕内容按需提取（文字/表情IMG/span.emoji/特殊表情）
    emoji.js          # 表情 hash 提取、可用性接口拉取（含 /blanc/{roomId}）与权限校验
    freeze.js         # 弹幕冻结/解冻、leaveTimer 生命周期与 ghost 清理
    env-detector.js   # 环境检测：全屏scope、活动页外壳（isActivityShell）
  ui/
    button.js         # +1 按钮 UI：创建、定位、显示/隐藏、事件绑定
    control-panel.js  # 页内设置面板：控制栏齿轮入口 + 浮层（冷却/透明度/调试/重置）
    debug-panel.js    # 固定定位调试面板，微任务合并渲染，全屏时迁移到 fullscreenElement
    safe-container.js # 冻结弹幕安全容器 + rescue
  sender/
    cooldown.js       # 全局发送冷却校验（canSend）
    input-sender.js   # 文本/普通表情发送：优先全屏输入框、查找发送按钮、派发输入与发送
    special-emoji-sender.js # 特殊大图表情发送：打开表情面板、切换分页、防重入点击
  config.js           # 常量（TIMING/UI/DM_SELECTORS）+ 持久化（GM_getValue→localStorage）
  emoji-map.js        # 表情 resource_id → name 映射（由 bilibili-emoji/bilibili-emoji.csv 生成）
  state.js            # 全局状态：{currentHit,frozenRect,lastSendAt,...}
  utils.js            # 工具：root(),isElementAlive(),clamp(),pointInRect(),firstMatch()
  index.js            # 入口：组装模块、按需主循环与懒解析调度
build.js              # esbuild 打包：注入==UserScript==头（含@match blanc*），输出IIFE格式
bili-danmu-plus1.user.js              # 构建产物
```

### 模块依赖原则

- `observer.js` 只依赖 `env-detector.js` / `safe-container.js` / `debug-panel.js`，不再做新增节点预解析
- `hit-test.js` 为纯命中检测（优先检测 `currentHit` 与 `safeContainer`，再按行内 `--top`/`--translateY` 预筛轨道后测 `getBoundingClientRect`）
- `freeze.js` 统一管理弹幕冻结/解冻、ghost 清理与 `leaveTimer`（`scheduleLeave` / `cancelLeaveTimer`）
- `core/emoji.js` 专注表情 hash 与权限可用性；`sender/cooldown.js` 专注冷却；`sender/special-emoji-sender.js` 与 `sender/input-sender.js` 并列
- `button.js` 专注按钮 UI 与交互，直接通过 `setupButtonEvents(sendDanmaku)` 注入发送函数
- `control-panel.js` 接受 `plusBtn` DOM 元素作为参数，负责控制栏入口重挂载与设置浮层

## 弹幕命中与懒解析策略

B站弹幕DOM特征：
- 容器：`.danmaku-item-container`（`overflow: hidden; contain: paint`）
- 父层 `.web-player-danmaku` 显式设置了 `pointer-events: none`，且 `.bili-danmaku-x-dm` 未覆写 `pointer-events`，导致 `elementsFromPoint` 对正常弹幕无法命中
- 弹幕节点：`div.bili-danmaku-x-dm[role="comment"]`，可见态带 `.bili-danmaku-x-show`（禁用态带 `.bili-danmaku-x-disable`）
- 动画与纵向定位：滚动类（`roll` / `reverse` / `bidirection-reverse`）通过 `--top` + `--translateX` + `--duration` 驱动；居中类（`.bili-danmaku-x-center`）通过 `top: 0; transform: translate(-50%, var(--translateY, 0))` 定位

当前实现：
1. `mousemove` 设置 `mouseDirty` 标记 + 唤醒主循环（支持 `resize` / `scroll` 被动失效容器矩形缓存）
2. `tick()` 内仅在 `mouseDirty=true` 时执行 `hitTest`，完成后置 false
3. `hitTest` 按优先级短路：当前命中节点 `currentHit` → 安全容器 `safeContainer` 救援节点 → `.danmaku-item-container` 内 `laneScan`（先过滤可见类，再读行内 `--top` / `--translateY` 做 Y 轨道零重排预筛，最后才对候选节点调 `getBoundingClientRect()`）
4. 命中时才通过 `getDmText(el)` 按需懒解析，无需后台 300ms 扫描或预解析缓存
5. `MutationObserver` 仅在变化回调中 O(1) 检查当前冻结的 `state.currentHit.el` 是否脱离 DOM，及时移入安全容器救援
6. 命中后 freeze，按钮跟随鼠标 X（clamp 到弹幕矩形内）
7. 鼠标静止且无命中时循环停止，等待下次 mousemove 唤醒
8. 活动页外壳（`isActivityShell()`）跳过初始化，iframe（`/blanc/*`）内正常初始化

## 关键技术细节

### freeze/unfreeze（弹幕冻结）
- freeze：`el.style.setProperty('animation-play-state','paused','important')` + 保存原始值到`el.dataset.dm1OldAnimPlay`
- unfreeze：恢复`animationPlayState`，若在安全容器中则监听`animationend`自清理 + 30s超时兜底

### ghost模式（弹幕被B站JS清理后保留）
- MutationObserver removedNodes回调中检测`el.dataset.dm1Frozen==='1'`
- 移到dmSafeContainer（position:fixed;inset:0;overflow:visible;pointer-events:none）
- 先 append 再设置 `pointer-events:auto`，避免原容器短暂可点击
- 鼠标离开后unfreeze→`shouldRemoveGhostNow()`检查：
  - 动画已结束（`animationName==='none'` 或 `duration===0`）→ 立即 remove
  - 动画未结束 → `animationend` 监听自清理 + 30s 超时兜底

### 按钮定位与防闪烁
- 按钮 `position:fixed`，命中时按 `state.mouse.x` 计算位置，clamp 到弹幕矩形 `[r.left+半宽, r.right-半宽]`
- 弹幕太窄放不下按钮时回退到弹幕中心
- Y 始终为弹幕矩形垂直中心
- viewport 边距 clamp 防止按钮溢出屏幕
- 弹幕mouseleave→50ms setTimeout延迟隐藏
- 按钮mouseenter→clearTimeout取消隐藏
- 按钮mouseleave→50ms延迟隐藏（鼠标可能回弹幕）
- fullscreenchange→设dmObserverTarget=null强制重绑MO

### 页内控制面板（control-panel.js）
- 入口：旧版作为 `.control-panel-icon-row.superChat .icon-right-part` 的首个子元素插入（点赞按钮左侧）；新版 UI 没有图标行，改挂到 `.chat-main-row` 首个子元素（输入框左侧）。2s 轮询检测控制栏重建并重挂载；两者都缺失时兜底为右下角悬浮齿轮。`document.fullscreenElement` 存在时隐藏入口并关闭面板，退出全屏后恢复。图标颜色跟随当前可见弹幕输入框的文字色（白底深色、黑底白色），透明底、无边框，随主题变化自动刷新
- 浮层：`position:fixed` 锚定在入口图标上方（空间不足则下方），视口内 clamp，追加到 `root()` 以兼容全屏
- 交互：外部 `mousedown` 或 `Esc` 关闭；设置变更即写 `CONFIG` 并 `storageSet`，存储 key 保持不变
- 设置项：发送冷却开关 + 间隔下拉（关闭时禁用）、按钮透明度 5 档、调试面板开关、重置（二次确认后清配置并 reload）
- 已移除 `GM_registerMenuCommand`，设置入口统一走页内面板

### 弹幕文本提取（danmu-parser.js）
- 遍历el.childNodes（直接子节点，非递归）
- TEXT_NODE → 去空白后加入
- IMG → data-name || alt → `[name]`
- SPAN.emoji → textContent
- 空文本弹幕 → 返回{type:'unknown',text:''}，不显示按钮

补充：当前版本可正常支持标准 emoji（Unicode 字符）与 B 站特殊表情。
补充：通过 `npm run update:emoji-map` 从 `bilibili-emoji/bilibili-emoji.csv` 生成 `src/emoji-map.js`，从 IMG 的 `resource_id` 或 `src` 提取表情名并发送为 `[名称]`。

### 选择器策略
- DM_NODE_SELECTOR = `.bili-danmaku-x-dm[role="comment"]`
- DM_CONTAINER_SELECTORS = 优先级链：`#live-player .web-player-danmaku .danmaku-item-container` → `.danmaku-item-container` → `.web-player-danmaku` → `.live-player-dm-wrap`
- CHAT_INPUT_SELECTORS = 新版 `.chat-main-row .chat-input-ctnr textarea.chat-input` → 旧版 `.chat-input-ctnr textarea.chat-input` → 全屏 `#fullscreen-danmaku-vm textarea/input.chat-input` → `.chat-input`
- SEND_BUTTON_SELECTORS = 在输入框自己的容器（`.chat-input-ctnr` / `#fullscreen-danmaku-vm` / `.fullscreen-danmaku-container`）内查找：`.send-btn-wrapper` → `button.send-btn` / `.bl-button.send-btn` → `.send-danmaku` → 文案匹配；容器内找不到就用 Enter，不跨 scope 取侧栏按钮
- PLAYER_SELECTORS = 按优先级 `#live-player` → `#live-player-ctnr` → `.live-player-mounter` → `.bilibili-live-player-video` → `.live-player-container` → `.player-section`
- 选择器链通过`firstMatch(scope,selectors)`遍历，返回首个存在的元素

### 活动页支持

活动页（Eva 框架）结构：
- 顶层 `<html lang="zh-Hans" data-match-theme="dark">`，无弹幕 DOM
- 直播播放器在 `<iframe src="//live.bilibili.com/blanc/{roomId}?liteVersion=true">` 内
- iframe 内部结构与正常直播间一致（同一 webpack `live-room` 打包）
- Eva 框架：`window.__BILIACT_ENV__`、`EraLiveNonRevenuePlayer` 组件管理多房间标签页

适配方案：
- `isActivityShell()` 检测顶层活动页 → 跳过初始化（顶层无弹幕）
- `@match *://live.bilibili.com/blanc*` → 脚本注入 iframe 内部正常运行
- iframe 内弹幕 DOM 结构、选择器、CSS 完全一致，无需额外适配
- 顶层 iframe 预检仅处理 `live.bilibili.com` 域，减少跨域异常

### 实测结论（来自 dev/inspector）

- 活动页外层是活动页 `<html lang="zh-Hans" ...>`，直播间在 iframe（`/blanc/{roomId}`）内，iframe 内是正常页面 `<html lab-style="dark">`
- 弹幕节点稳定特征：`div.bili-danmaku-x-dm[role="comment"]`（ARIA `role="comment"` + `aria-live="polite"`）
- 常见修饰类：`.bili-danmaku-x-roll`、`.bili-danmaku-x-show`
- 弹幕类型：roll（滚动）、reverse（反向）、center（居中）、bidirection-reverse
- 表情节点主要为 `IMG.bili-danmaku-x-dm-emoji`（未见 `span.emoji`）
- 部分节点在动画未开始时 `rect` 为 0，应在 freeze 后再取 rect 定位按钮


## 数据流与状态

### 数据流（简化）
```
mousemove -> mouseDirty=true + scheduleFrame()
  -> tick()
    -> mouseDirty? hitTest (currentHit -> safeContainer -> laneScan)
      -> resolvePayload (hover 按需 getDmText)
      -> freeze + showBtn

MutationObserver
  -> 仅检查当前冻结的 state.currentHit.el 是否已脱离 DOM -> rescue (移入安全容器)
```

### 主循环启停策略
- `mousemove` 唤醒循环（`scheduleFrame()`）
- `tick()` 末尾仅在 `mouseDirty` 时 reschedule
- 无命中 + 鼠标静止 → 循环停止，零 CPU 占用
- 有活跃命中但鼠标静止 → 循环停止，按钮保持在命中时位置
- `bindObserverTarget` 仅在容器变化或无绑定时触发，避免每帧重查

### 全局状态字段（state.js）

当前实现字段：
- `currentHit`: 当前命中的弹幕节点（`{ el, text, type }`）
- `frozenRect`: 冻结时的 rect 快照（用于按钮稳定定位）
- `lastSendAt`: 最近一次发送时间戳
- `lastClickAt`: 最近一次点击时间戳
- `clickLocked`: 发送冷却锁
- `mouse`: 最新鼠标坐标
- `rafScheduled`: 主循环是否已排队
- `noPlayerCount`: 连续找不到容器的计数
- `dmObserverTarget`: 当前 MO 绑定目标
- `leaveTimer`: 悬停离开延迟计时器

## 边界与异常处理

- 解析失败：返回空文本，按钮不展示
- input/发送按钮缺失：显示提示并自动退避（例如 10s 以内不重试）
- 发送过快：冷却中按钮置灰并显示倒计时
- 弹幕节点被复用：若 text 变化则更新 WeakMap 缓存
- 容器查找失败：进入“降级模式”，只做鼠标命中不做 MO

## 选择器与环境检测策略

- 活动页外壳跳过初始化，iframe 内正常初始化
- 选择器优先级链维护在 `config.js`
- 支持通过调试面板实时查看命中选择器和节点结构

## 命中检测模块（core/hit-test.js）

职责边界：

- 负责”从鼠标坐标找到弹幕节点”的逻辑
- 只返回命中结果，不直接操作 UI/发送逻辑
- 弹幕内容改为 hover 命中时按需解析，不再维护全局或 WeakMap 预解析缓存

核心流程：

1. 快速路径：若当前有活跃命中 `state.currentHit.el`，优先检测其矩形（`source: 'currentHit'`）
2. 救援层：遍历 `_safeContainer.children`（`source: 'safeContainer'`）
3. 容器边界短路：校验鼠标是否在 `.danmaku-item-container` 矩形内
4. 轨道预筛 `laneScan`（`source: 'laneScan'`）：跳过未带 `.bili-danmaku-x-show` 或带 `.bili-danmaku-x-disable` 的不可见节点，读取行内 `--top`（滚动类）或 `--translateY`（`.bili-danmaku-x-center`）做纵向带过滤（旋转容器或非 px 值安全回退），仅对可能相交的节点调用 `getBoundingClientRect()`

容器范围职责：

- `hit-test.js` 内部获取容器与 `rect`，并先做范围短路
- 若容器为 `null`，不做全局降级扫描，避免全局 querySelectorAll

## Debug 面板字段规范

字段由 `debug-panel.js` 维护，`setDbg(k,v)` 为统一入口，非 debug 模式直接跳过。

- `frame`: number，主循环计数
- `dmCount`: number，扫描到的弹幕数量
- `mouse`: string，`x,y`（仅 debug）
- `hitType`: string，`text/emoji/emoji-sm/mixed/unknown`
- `hitText`: string，当前命中文本
- `btnVisible`: boolean，按钮可见状态
- `frozen`: boolean，是否处于冻结状态
- `currentConnected`: boolean，命中节点是否仍在 DOM 中
- `lastSend`: string，最近一次发送摘要
- `lastErr`: string，最近一次错误摘要
- `enableCooldown`: boolean，是否开启发送冷却
- `cooldownMs`: number，冷却时长
- `fullscreen`: boolean，全屏状态

命中链路字段：
- `hitSource`: string，`currentHit`、`safeContainer` 或 `laneScan`
- `hitSelector`: string，命中节点的简短选择器路径
- `hitRect`: string，`left,top,width,height`（冻结时快照）

## 性能策略

- **主循环按需启停**：鼠标静止且无命中时 rAF 循环完全停止，等待 mousemove 唤醒
- **`mouseDirty` 标记**：mousemove 置 true，tick 内 hitTest 后置 false，避免鼠标静止时重复命中计算
- **`dmContainerCache` 守卫**：mousemove 仅在容器存在或活跃命中时唤醒循环，页面空白区域移动鼠标零开销
- **`hitTest` 零重排轨道预筛**：跳过 `elementsFromPoint`，先短路当前命中与救援层，再按行内 `--top` / `--translateY` 过滤轨道后才调用 `getBoundingClientRect()`
- **hover 懒解析 & O(1) MO**：不在 `MutationObserver` 中遍历新增弹幕，也不做 300ms 轮询扫描
- **`setDbg` 节流与合并**：非 debug 模式直接跳过；debug 模式下通过微任务合并同帧多次更新
- **页面可见性守卫**：`document.hidden` 时跳过后台定时检查，未开播达到阈值后切换为 2s 低频等待
- **控制栏主题防抖**：`ensureControlPanel` 仅在挂载模式或主题标记变化时更新颜色，避免 2s 周期重排

## 测试与验证清单

1. 普通直播间：能命中滚动弹幕，按钮稳定显示
2. 活动页/赛事页：iframe 内脚本正常注入，弹幕命中与发送正常
3. 全屏：按钮与调试面板正确迁移
4. 文字+小表情+大表情混合：复读文本正确
5. 弹幕消失后仍可点击：ghost 模式正常
6. 高频移动鼠标：无明显卡顿
7. 鼠标静止：CPU 占用降至零（无持续 rAF 循环）
8. 长弹幕：按钮跟随鼠标位置，不远离指针

### 构建
- esbuild: `entryPoints:['src/index.js']`, `format:'iife'`, `target:'es2015'`
- banner注入完整==UserScript==头部（含@match/@grant/@run-at）
- @grant 仅保留 `GM_getValue` / `GM_setValue` / `GM_deleteValue`（已移除 `GM_registerMenuCommand`）
- @icon 内嵌 `docs/logo.svg` 的 base64 data URI（B站粉 +1 logo，不依赖远程地址）
- @match: `*://live.bilibili.com/0*` ~ `9*`（数字房间号）+ `*://live.bilibili.com/blanc*`（活动页 iframe）
- 产物：`bili-danmu-plus1.user.js`

## 已知限制

1. **element回收导致漏检**：B站可能重用DOM元素（改textContent+重启动画），MO不会触发addedNodes，300ms扫描只能部分兜底
2. **全屏容器查找**：不同直播间类型容器class可能不同，选择器链需持续维护
3. **鼠标静止时新弹幕不可检测**：`mouseDirty=false` 时跳过 hitTest，新弹幕滚入鼠标位置直到鼠标再次移动才会触发检测（有意的性能/体验 tradeoff）
4. **活动页房间切换**：Eva 框架管理多房间标签页，切换房间时 iframe 重建，脚本在新 iframe 内自动重新初始化

## 环境信息

- 平台：Windows 11
- Shell：bash (Git Bash)
- 浏览器：Chrome (Tampermonkey)
- Node：用于esbuild打包
- 构建命令：`npm run build` 或 `node build.js`
