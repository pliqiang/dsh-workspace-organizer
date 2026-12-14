# dsh-workspace-organizer

DSH 侧栏工作区整理插件，把四条需求做进同一个插件：

| # | 功能 | 实现方式 |
|---|---|---|
| ① | **交流后自动置顶** | 工作区按组内最新一次对话时间重排，刚聊过的浮到最前；置顶区永远在上面 |
| ② | **置顶** | 工作区（文件夹）行 hover 出现图钉按钮，点一下固定到最前；宿主持久化 |
| ③ | **闲置 Tab** | 工作区列表顶部多一个分段切换「工作区 / 闲置」，超过 N 天（默认 7 天）没活动的自动转入「闲置」 |
| ④ | **模块化面板入口** | 侧栏顶部面板入口改为双列紧凑网格，可拖拽调序，折叠态对齐官方导轨 |

不改 DSH 源码，不新增运行时依赖，不写宿主的 durable 工作区顺序。

![侧栏：闲置 Tab、工作区行、双列面板入口](docs/images/preview-sidebar.png)

## 四条需求的细节

### ① 交流后自动置顶

- 每个工作区的「最后活动时间」取它自己那批会话里最新的 `updatedAt`；空白
  New Session 占位行和子代理会话不算活动，工作区注册表里的 `updatedAt` 在会话
  摘要未加载时兜底。
- 排序结果：置顶 → 活跃（最新在前）→ 闲置（最新在前）。
- 这是**浏览器侧投影**：宿主的 `workspace.json` 里的 `workspaceIds` 顺序不变。
  关掉开关或卸载插件，原始顺序立刻回来。
- 投影只在 **分组方式 = 按工作区** 时生效。「按工作区树」有父子层级语义，
  「单列表」没有工作区分组，两者原样放行。
- 自动排序生效期间，工作区拖拽提交被吞掉——拖出来的顺序下一帧就会被投影覆盖，
  想固定在前面请用图钉。会话行拖拽、搜索、归档过滤、右键菜单全部保持原生。

### ② 置顶

- hover 工作区行，行尾（「…」和「+」旁边）出现一个 16×16 的图钉按钮；置顶后
  变成实心图钉，并在行尾留一个静止态灰色标记，和官方会话置顶的交互一致。
- 按钮的 `className` 直接复用旁边官方按钮的 CSS Modules 类名，所以尺寸、圆角、
  颜色、hover 全部继承官方样式，深浅色主题自动跟随。
- **宿主持久化**：置顶集合存在
  `<DSH_HOME>/storages/dsh-workspace-organizer/state.json`，跨浏览器、清缓存、
  换设备都不丢。浏览器 localStorage 只作首帧缓存与宿主不可用时的回退。

### ③ 闲置 Tab

- 工作区列表**最上方**是官方的 `SegmentedTabs`（和 im-connect 等插件用同一个原语、
  同一个位置），两格：「工作区」和「闲置 · N」。点「闲置」只看被收走的那批，
  点「工作区」回到主列表。
- 切换是**投影级**的，不是 CSS 隐藏：选中的那一份工作区（和它名下的会话）才进
  `useWorkspaces` / `useSessions` 的快照，官方组件自己渲染出来的就是当前 Tab 的
  内容，所以不会出现「点了没反应、下一次渲染又回来」。
- 从「工作区」移除工作区后，它名下的会话若还留在会话表里就会被官方当成「未分组」
  行重新渲染出来。因此会话 ids 也一起投影：主 Tab 滤掉闲置工作区名下的会话，
  闲置 Tab 只留它们的会话。
- 闲置判定是 `最后活动时间 < 现在 − N 天`；工作区注册表时间也缺失时（还没加载
  任何会话）**不算**闲置，避免刚加的工作区一闪就进 Tab。
- 置顶的工作区永不进「闲置」Tab——图钉的意思就是「我要一直看见它」。
- 关闭「闲置 Tab」开关、或分组方式不是「按工作区」、或侧栏折叠成图标窄栏时，
  Tab 条整体隐藏，列表回到单份渲染。
- 天数在设置里可改，1–365。

### ④ 模块化面板入口

侧栏顶部那排「全局面板入口」（插件 / 插件市场 / 自动化任务 / 上下文洞察 / 技能中心 /
SSH / MCP 连接器 / 更多）官方是**单列 flex、每行 36px**，8 个入口要占 324px。
这里改成双列网格、行高 32px，块高压到约 136px，**文字标签全部保留、全部显示**。

| 规则 | 官方原值 | 本插件 |
|---|---|---|
| 容器 `nav[class*=panelList]` | 单列 flex · `gap 2px` | `display:grid` · `repeat(2, minmax(0,1fr))` · `gap 2px 6px` |
| 入口行 `button[class*=panelRow]` | `min-height 36px` · `padding 7px 8px` | `min-height 32px` · `padding 5px 8px` |
| 折叠态（图标窄栏） | 单列图标轨道 | **只改列数**回到 1 列 + `justify-items:center`，不动 `display` |
| 折叠态「新会话」按钮 | 部分标题栏模式下被压暗 | `opacity:1` + `label-primary`，常驻高对比 |

为什么不钉死类名：官方用 CSS Modules，类名是「哈希前缀 + 模块名后缀」，
前缀每个版本都变（`GgXflG_` / `x-Wl6W_` / `bJOniG_`…），后缀 `panelList` /
`panelRow` 才是跨版本稳定的部分。所以这里用 `[class*=]` 子串匹配 —— 官方升级、
重装、换安装路径都**不需要重打补丁**，这是它比改 `app.asar` 更耐升级的原因。

#### 拖拽调序

入口可以上下左右拖着换位置，落点由 `dragover` 实时换位（原生 HTML5 拖放，
不接管宿主的 workspace 拖拽）。松手后把新顺序写进
`dsh.workspace-organizer.panels.v1`，重渲染时再落回去。

排序模型借了 codex-ui `normalizeLayout` 的不变式，但更保守：
存过但已消失的入口丢弃、新出现的追加到末尾不打断已有顺序、同一 id 不重复；
**宿主还没渲染（可用集合为空）时原样保留保存值**，绝不因为一次时序问题清空用户数据。

#### 两条实现约束

- 开关挂在 `<html data-dwo-compact-panels>` 上，而不是包装树内的祖先。这排入口在
  侧栏根上，不在本插件的 `sidebar.workspaces` 包装里，只能从根上开合。
- 折叠态**只改列数，不改 `display`**。官方在 Windows 标题栏模式下用 `display:none`
  整块藏掉面板入口，任何 `display` 覆盖都会把它重新显示出来。

启动后 0 / 1.5s / 4s 各探一次锚点：找不到 `nav[class*=panelList]` 或命中了却仍是
单列，只在控制台留一条 `[dsh-workspace-organizer]` 警告（说明是被别的侧栏插件
覆盖、还是官方真改了后缀），界面照常渲染。

想改成 3 列不用改代码：

```css
:root { --dwo-panel-columns: 3; }
```

## 设置

**设置 → 工作区整理** 四项：

| 项 | 默认 | 作用 |
|---|---|---|
| 交流后自动置顶 | 开 | 按最近活动排序工作区 |
| 闲置工作区 Tab | 开 | 把闲置工作区收进顶部「闲置」Tab |
| 闲置天数 | 7 | 多少天算闲置 |
| 面板入口紧凑布局 | 开 | 侧栏顶部面板入口排成双列网格，可拖拽调序 |

设置存在浏览器本地（`dsh.workspace-organizer.settings.v1`），当前 Tab 存在
`dsh.workspace-organizer.tab.v1`。切换即时生效，不需要刷新页面。

## 安装

本插件以 bundle 形式装进 profile：

```sh
dsh plugin --profile desktop add link:D:/PyProject/tools/dsh-plugins/dsh-workspace-organizer
```

装完确认 `dsh.profile.bundles` 里有 `dsh-workspace-organizer`，重启 `dsh web`
（或等 HMR 把 patch 热载）后刷新页面。

移除：

```sh
dsh plugin --profile desktop remove dsh-workspace-organizer
```

## 配置

条目 config 可覆盖状态文件位置：

```yaml
config:
  stateFile: 'D:\dsh-data\workspace-organizer.json'
```

## 结构

```
dsh-workspace-organizer/
├── package.json        # dsh.bundle.patch → cordis.patch.yml；dsh.client → client.js
├── cordis.patch.yml    # 插入 workspace-organizer 条目
├── index.js            # 宿主半边：持久化置顶集合的 GET|POST 路由
├── client.js           # 浏览器半边：排序投影 + 图钉 + 闲置 Tab + 设置页
├── locale/{zh,en}.json # 插件标题与描述
├── icon.svg
└── test/organizer.test.mjs
```

## 验证

```sh
node --check client.js
node --check index.js
node --test test/organizer.test.mjs
```

## 兼容性

基于 DSH `0.2.1-rc.2` 的 `@deepseek-ai/dsh-client-ui-workspace` 实现，Tab 条用
`@deepseek-ai/dsh-client-ui-primitives` 的 `SegmentedTabs`（`dsh.client.inject`
里声明）。原语取不到时自动退回自绘按钮，功能不受影响。

侧栏的 `sidebar.workspaces` 插槽没有公开的排序扩展点，所以插件用注册项自己的
`component` seam：把官方 `WorkspaceBrowser` 包一层，保留原来的 store、注入服务、
locale 与子插槽授权，只替换 `useWorkspaces` / `useSessions` 的投影。识别不出官方
组件时（侧栏形状变了）插件原样放行原生渲染，并只在控制台留一条提示，不会让页面
崩。包装本身把原始组件记在 `__dshWorkspaceOrganizerOriginal` 上，所以 HMR 换代码
后新一代包装能先摘掉上一代、再重新接管，不需要整页重载。

## 与旧方案的关系

功能 ④ 以前有两种实现，都已被本插件取代，**不需要再打任何补丁**：

| 旧方案 | 问题 | 现状 |
|---|---|---|
| 改官方 `dsh-client-ui-sidebar/lib/client.js` 的 CSS | 官方升级/重装整包覆盖，每次都要重打 | 已被功能 ④ 覆盖 |
| 改 `app.asar` 内等长字节替换 | 同样随重装丢失，且每次升级要重新核对偏移与 integrity | 已被功能 ④ 覆盖 |
| 独立插件 `dsh-sidebar-panel-grid` | 规则等价，但和本插件重复 | 已合并进来，并从 profile 移除 |

`_backups/sidebar-asar-patch/` 里的脚本与备份保留着，只在需要把 asar 恢复成官方
原样时用：`node patch-sidebar-asar.mjs --restore`。
