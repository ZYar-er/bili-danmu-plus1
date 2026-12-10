# Release v0.0.9

## 更改

- **零重排轨道预筛命中** — 移除无效 `elementsFromPoint`，优先短路当前冻结节点与安全容器，按行内 `--top`/`--translateY` 过滤轨道后再测 `getBoundingClientRect`
- **hover 懒解析与 O(1) 监听** — 移除 300ms 全量弹幕轮询与 `MutationObserver` 新增节点预解析，顺带修复纯表情弹幕节点复用缓存错乱
- **降低后台与控制栏重排开销** — 定时检查增加 `document.hidden` 守卫，设置入口按主题变化按需刷新颜色，调试面板微任务合并渲染
- **活动页特殊表情与并发修复** — 修复 `/blanc/{roomId}` 房间号匹配，防止连点特殊表情产生并发定时器冲突
- **模块结构整理** — 拆分 `special-emoji` 到 `core/emoji`、`sender/cooldown`、`sender/special-emoji-sender`，收口 `leaveTimer` 生命周期

## 安装方法

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 浏览器扩展。
2. 打开 [介绍页](https://zyar-er.github.io/bili-danmu-plus1/) 点击「安装脚本」。
3. Tampermonkey 自动弹出安装页，点击「安装」即可。

## 说明

- Release 产物包含最新构建的 `bili-danmu-plus1.user.js`。
- 脚本内置自动更新指向 latest release，Tampermonkey 会定期检查更新。
