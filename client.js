/**
 * dsh-workspace-organizer — 浏览器半边。
 *
 * 四件事，一个插件：
 *
 *   ① 自动置顶排序：工作区按「最新一次对话时间」重排——刚聊过的排到最前；
 *      置顶区永远在最前。这是浏览器侧投影，不写宿主的 durable 顺序。
 *   ② 置顶：工作区（文件夹）行 hover 出现一个和官方会话置顶同款的图钉按钮，
 *      置顶集合由宿主半边持久化（跨浏览器、清缓存、换设备都不丢）。
 *   ③ 闲置工作区 Tab：侧栏工作区顶部多一个分段切换（「工作区」/「闲置」），
 *      超过 N 天（默认 7 天）没活动的工作区自动转入「闲置」Tab，主列表只剩
 *      还在用的。切换即时生效，不需要刷新。
 *   ④ 模块化面板入口：顶部那排全局面板入口改成双列紧凑网格，全部显示、不折叠；
 *      可以拖拽调序（顺序本地持久化）；侧栏折叠成图标轨道时自动回退单列、
 *      对齐官方 56px 导轨、新会话按钮常驻高对比。
 *
 * 实现方式（不改 dsh 源码、不新增依赖）：
 *   - 侧栏 `sidebar.workspaces` 的注册者是官方的 WorkspaceBrowser。插件不替换它，
 *     而是把注册项的 `component` 换成一层包装：用同一份 props 调官方组件，
 *     只把 `useWorkspaces` 的 `items` 投影成当前 Tab 该显示的那一份，其余原生
 *     行为（搜索、折叠、右键菜单、归档过滤、会话行）保持不变；
 *   - Tab 用官方 `@deepseek-ai/dsh-client-ui-primitives` 的 SegmentedTabs 渲染，
 *     和 im-connect / 自动化任务等插件放在同一位置、同一视觉；
 *   - 投影只在「按工作区」分组下生效；「按工作区树」有自己的层级语义，
 *     「单列表」没有工作区分组，两者都原样放行；
 *   - 图钉按钮用 DOM 补在官方行尾，类名直接复用旁边官方按钮的 `className`
 *     （官方 CSS Modules 哈希），因此尺寸、颜色、hover 全部继承官方样式；
 *     MutationObserver 负责在 React 重渲染后补回；
 *   - 置顶集合：宿主为准（`GET|POST /plugins/dsh-workspace-organizer/state`），
 *     浏览器 localStorage（`dsh.workspace-organizer.pins.v1`）只作首帧缓存、
 *     宿主不可用时回退、以及旧数据一次性迁移源；设置项本身是浏览器本地的
 *     （`dsh.workspace-organizer.settings.v1`）。
 *
 * @module dsh-workspace-organizer
 * @build 2026-11-04T22:32
 */
window.__ModuleLoader__.load({
	id: "dsh-workspace-organizer",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");

		/*
		 * 官方原语：顶部 Tab 用宿主的 SegmentedTabs，视觉与侧栏其余控件一致。
		 * 拿不到时（宿主版本差异、注入表变化）退回自绘按钮，功能不受影响。
		 */
		const primitives = (() => {
			try {
				return require("@deepseek-ai/dsh-client-ui-primitives") ?? {};
			} catch {
				return {};
			}
		})();
		const SegmentedTabs = typeof primitives.SegmentedTabs === "function" ? primitives.SegmentedTabs : void 0;

		const PLUGIN_ID = "dsh-workspace-organizer";
		const NS = "workspace-organizer";
		const SETTINGS_KEY = "dsh.workspace-organizer.settings.v1";
		const PINS_KEY = "dsh.workspace-organizer.pins.v1";
		/** ④ 面板入口的自定义顺序（拖拽排序结果）。 */
		const PANEL_ORDER_KEY = "dsh.workspace-organizer.panels.v1";
		const STYLE_ID = "dsh-workspace-organizer/styles";
		const STATE_URL = "/plugins/dsh-workspace-organizer/state";

		const ROW_PREFIX = "workspace:";
		const DAY_MS = 24 * 60 * 60 * 1000;
		const MAX_IDLE_DAYS = 365;
		const IDLE_TICK_MS = 60 * 1000;

		/** ④ 紧凑面板布局在 <html> 上的开关属性。 */
		const COMPACT_ATTR = "data-dwo-compact-panels";
		/** ④ 正在被拖动的入口按钮。 */
		const DRAGGING_ATTR = "data-dwo-dragging";

		const DEFAULT_SETTINGS = Object.freeze({
			/** ① 按最新对话自动排序。 */
			autoOrder: true,
			/** ③ 闲置工作区 Tab。 */
			idleCollection: true,
			/** ③ 多少天算闲置。 */
			idleDays: 7,
			/** ④ 面板入口紧凑布局（双列网格）。 */
			compactPanels: true
		});

		/** 当前选中的 Tab（「工作区」/「闲置」），纯视图状态，单独存。 */
		const TAB_KEY = "dsh.workspace-organizer.tab.v1";

		const zh = {
			"settings.nav": "工作区整理",
			"settings.title": "工作区整理",
			"settings.description": "侧栏工作区列表的排序、置顶与闲置 Tab。改动立即生效，不需要刷新。",
			"settings.autoOrder.title": "交流后自动置顶",
			"settings.autoOrder.description":
				"有新对话的工作区自动排到最前（组内按最新一次对话时间排序）；置顶的工作区永远在最前。关掉后回到宿主的原始顺序。",
			"settings.idleCollection.title": "闲置工作区 Tab",
			"settings.idleCollection.description":
				"超过设定天数没有活动的工作区自动从「工作区」移到顶部的「闲置」Tab，主列表只留有活动的。",
			"settings.idleDays.title": "闲置天数",
			"settings.idleDays.description": "多少天没有新的对话就算闲置。范围 1–365 天。",
			"settings.idleDays.unit": "天",
			"settings.idleDays.invalid": "请输入 1–365 之间的整数。",
			"settings.compactPanels.title": "面板入口紧凑布局",
			"settings.compactPanels.description":
				"侧栏顶部那排面板入口（插件 / 自动化任务 / 上下文洞察 / MCP 连接器 …）由单列改为双列网格，文字标签保留；入口可以上下左右拖拽调序，顺序记在本地。",
			"settings.note":
				"置顶集合由宿主持久化，跨浏览器、清缓存都不会丢。自动排序生效时工作区拖拽不会写入宿主顺序——用图钉决定谁在上面。按工作区树分组时保持官方层级，不做重排。",
			"tab.active": "工作区",
			"tab.idle": "闲置",
			"tab.label": "工作区视图",
			"pin.button": "置顶工作区",
			"pin.buttonActive": "取消置顶工作区",
			"pin.badge": "已置顶工作区"
		};

		const en = {
			"settings.nav": "Workspaces",
			"settings.title": "Workspaces",
			"settings.description": "Ordering, pinning and the idle tab for the sidebar workspace list. Changes apply immediately.",
			"settings.autoOrder.title": "Raise a Workspace after a conversation",
			"settings.autoOrder.description":
				"A Workspace with newer conversation activity moves to the top; pinned Workspaces always stay above. Turn it off to return to the Host order.",
			"settings.idleCollection.title": "Idle Workspace tab",
			"settings.idleCollection.description":
				"Workspaces idle for the configured number of days move out of “Workspaces” into an “Idle” tab at the top of the list.",
			"settings.idleDays.title": "Idle days",
			"settings.idleDays.description": "Days without a new conversation before a Workspace counts as idle (1–365).",
			"settings.idleDays.unit": "days",
			"settings.idleDays.invalid": "Enter a whole number between 1 and 365.",
			"settings.compactPanels.title": "Compact panel entries",
			"settings.compactPanels.description":
				"Lays the sidebar panel entries (Plugins, Schedules, Context, MCP, …) out as a two-column grid instead of one tall column. Entries can be dragged to reorder, and the order is remembered locally.",
			"settings.note":
				"The pinned set is stored by the Host, so it survives other browsers and cleared storage. While auto ordering is on, Workspace drags do not write the Host order — use the pin to keep one on top. Workspace Tree grouping keeps the native hierarchy.",
			"tab.active": "Workspaces",
			"tab.idle": "Idle",
			"tab.label": "Workspace views",
			"pin.button": "Pin workspace",
			"pin.buttonActive": "Unpin workspace",
			"pin.badge": "Pinned workspace"
		};

		/* ---------------------------------------------------------------- 设置 */

		/**
		 * 规范化持久化的设置：缺失键回落到默认值，天数夹在合法区间。
		 * @param value - 解析后的 localStorage 值。
		 * @returns 完整设置对象。
		 */
		function normalizeSettings(value) {
			const parsed = value !== null && typeof value === "object" ? value : {};
			const days = Number(parsed.idleDays);
			const bool = (key) => (typeof parsed[key] === "boolean" ? parsed[key] : DEFAULT_SETTINGS[key]);
			return {
				autoOrder: bool("autoOrder"),
				idleCollection: bool("idleCollection"),
				idleDays:
					Number.isFinite(days) && days >= 1 ? Math.min(Math.round(days), MAX_IDLE_DAYS) : DEFAULT_SETTINGS.idleDays,
				compactPanels: bool("compactPanels")
			};
		}

		/** 合法的 Tab 名。 */
		const TABS = Object.freeze(["active", "idle"]);

		/** 规范化 Tab：非法值回落到「工作区」。 */
		function normalizeTab(value) {
			return TABS.includes(value) ? value : TABS[0];
		}

		/** 读浏览器本地设置；损坏的值回落默认。 */
		function readSettings() {
			try {
				const raw = localStorage.getItem(SETTINGS_KEY);
				return raw === null ? { ...DEFAULT_SETTINGS } : normalizeSettings(JSON.parse(raw));
			} catch {
				return { ...DEFAULT_SETTINGS };
			}
		}

		let settings = readSettings();
		const settingListeners = new Set();

		/** useSyncExternalStore 的稳定快照。 */
		const getSettings = () => settings;

		/** 订阅同标签页的设置写入。 */
		function subscribeSettings(listener) {
			settingListeners.add(listener);
			return () => settingListeners.delete(listener);
		}

		/** 发布一个原子的设置快照。 */
		function publishSettings(next) {
			settings = next;
			try {
				localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
			} catch {
				/* 无痕模式可能拒绝存储；内存值仍然生效。 */
			}
			for (const listener of [...settingListeners]) {
				try {
					listener();
				} catch (error) {
					console.warn(`[${PLUGIN_ID}] settings listener failed:`, error);
				}
			}
		}

		/** 写单个设置项。 */
		function setSetting(key, value) {
			publishSettings({ ...settings, [key]: value });
		}

		/* ---------------------------------------------------------------- Tab */

		/** 读当前 Tab；损坏的值回落到「工作区」。 */
		function readTab() {
			try {
				return normalizeTab(localStorage.getItem(TAB_KEY));
			} catch {
				return TABS[0];
			}
		}

		let activeTab = readTab();
		const tabListeners = new Set();

		/** Tab 的稳定快照。 */
		const getTab = () => activeTab;

		/** 订阅同标签页的 Tab 切换。 */
		function subscribeTab(listener) {
			tabListeners.add(listener);
			return () => tabListeners.delete(listener);
		}

		/** 切换 Tab。 */
		function setTab(value) {
			const next = normalizeTab(value);
			if (next === activeTab) return;
			activeTab = next;
			try {
				localStorage.setItem(TAB_KEY, next);
			} catch {
				/* 无痕模式可能拒绝存储；内存值仍然生效。 */
			}
			for (const listener of [...tabListeners]) {
				try {
					listener();
				} catch (error) {
					console.warn(`[${PLUGIN_ID}] tab listener failed:`, error);
				}
			}
		}

		/* -------------------------------------------------- ④ 面板入口顺序 */

		/**
		 * 把保存的自定义顺序套到当前实际存在的入口上。
		 *
		 * 借 codex-ui `normalizeLayout` 的不变式，但更保守：
		 *   - 存过但已经消失的入口直接丢弃；
		 *   - 新出现的入口追加到末尾，不打断用户已有顺序；
		 *   - 同一个 id 不会出现两次；
		 *   - 已知集合为空（宿主还没渲染）时原样返回保存值，避免清空用户数据。
		 *
		 * 纯函数：不碰 DOM、不读写存储。
		 *
		 * @param saved - 保存的 id 顺序。
		 * @param available - 当前 DOM 里实际存在的 id，按渲染顺序。
		 * @returns 新的 id 顺序。
		 */
		function normalizePanelOrder(saved, available) {
			const known = Array.isArray(available) ? available.filter((id) => typeof id === "string" && id !== "") : [];
			if (known.length === 0) return Array.isArray(saved) ? saved.slice() : [];
			const present = new Set(known);
			const seen = new Set();
			const order = [];
			for (const id of Array.isArray(saved) ? saved : []) {
				if (typeof id !== "string" || !present.has(id) || seen.has(id)) continue;
				seen.add(id);
				order.push(id);
			}
			for (const id of known) {
				if (seen.has(id)) continue;
				seen.add(id);
				order.push(id);
			}
			return order;
		}

		/**
		 * 一个入口的稳定 id：优先用宿主给按钮的 stable 标识，其次用标签文本。
		 *
		 * 面板入口按钮上没有现成的 data-id，但 `aria-label` 是本地化后的入口名，
		 * 而 `selectPanel(id)` 用的是稳定 id —— 所以这里从**渲染顺序**兜底：
		 * 由调用方传入索引作为前缀，保证同一份 DOM 内唯一且可复现。
		 *
		 * @param button - 入口按钮。
		 * @param index - 当前渲染位置。
		 * @returns 稳定 id。
		 */
		function panelKeyOf(button, index) {
			const label = button.getAttribute("aria-label");
			if (typeof label === "string" && label.trim() !== "") return `label:${label.trim()}`;
			const text = (button.textContent ?? "").trim();
			if (text !== "") return `text:${text}`;
			return `index:${index}`;
		}

		let panelOrder = readPanelOrder();
		const panelOrderListeners = new Set();

		/** 读面板顺序；损坏或缺失时返回空数组（= 保持宿主顺序）。 */
		function readPanelOrder() {
			try {
				const raw = localStorage.getItem(PANEL_ORDER_KEY);
				if (raw === null) return [];
				const parsed = JSON.parse(raw);
				return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string" && id !== "") : [];
			} catch {
				return [];
			}
		}

		/** 顺序的稳定快照。 */
		const getPanelOrder = () => panelOrder;

		/** 订阅面板顺序变化。 */
		function subscribePanelOrder(listener) {
			panelOrderListeners.add(listener);
			return () => panelOrderListeners.delete(listener);
		}

		/** 写面板顺序：空数组等价于「恢复宿主顺序」，同时清掉存储键。 */
		function setPanelOrder(next) {
			const value = Array.isArray(next) ? next.filter((id) => typeof id === "string" && id !== "") : [];
			panelOrder = value;
			try {
				if (value.length === 0) localStorage.removeItem(PANEL_ORDER_KEY);
				else localStorage.setItem(PANEL_ORDER_KEY, JSON.stringify(value));
			} catch {
				/* 无痕模式可能拒绝存储；内存值仍然生效。 */
			}
			for (const listener of [...panelOrderListeners]) {
				try {
					listener();
				} catch (error) {
					console.warn(`[${PLUGIN_ID}] panel order listener failed:`, error);
				}
			}
		}

		/* ------------------------------------------------------------ 置顶集合 */

		/** 规范化置顶集合：只留非空字符串，去重保序。 */
		function normalizePinned(value) {
			if (!Array.isArray(value)) return [];
			const seen = new Set();
			const pinned = [];
			for (const item of value) {
				if (typeof item !== "string") continue;
				const id = item.trim();
				if (id === "" || seen.has(id)) continue;
				seen.add(id);
				pinned.push(id);
			}
			return pinned;
		}

		let pins = { pinned: [] };
		const pinListeners = new Set();

		/** 置顶集合的稳定快照。 */
		const getPins = () => pins;

		/** 订阅置顶集合变化。 */
		function subscribePins(listener) {
			pinListeners.add(listener);
			return () => pinListeners.delete(listener);
		}

		/** 读 localStorage 缓存（首帧提示、离线回退、旧数据迁移源）。 */
		function readPinCache() {
			try {
				const raw = localStorage.getItem(PINS_KEY);
				if (raw === null) return [];
				return normalizePinned(JSON.parse(raw)?.pinned);
			} catch {
				return [];
			}
		}

		/** 写 localStorage 缓存；不可用时静默跳过（宿主才是数据源）。 */
		function writePinCache(pinned) {
			try {
				localStorage.setItem(PINS_KEY, JSON.stringify({ pinned }));
			} catch {
				/* 宿主仍是权威来源。 */
			}
		}

		/** 发布一个原子的置顶快照。 */
		function publishPins(next) {
			const same = pins.pinned.length === next.length && pins.pinned.every((id, index) => id === next[index]);
			pins = { pinned: next };
			writePinCache(next);
			if (same) return;
			for (const listener of [...pinListeners]) {
				try {
					listener();
				} catch (error) {
					console.warn(`[${PLUGIN_ID}] pin listener failed:`, error);
				}
			}
		}

		/**
		 * 调用宿主状态路由。响应必须是带 `pinned` 数组的 JSON，否则视为宿主半边
		 * 尚未加载（例如路由被 SPA 回退成 index.html），调用方退回本地缓存。
		 * @param method - "GET" 或 "POST"。
		 * @param body - POST 的操作体。
		 * @returns 宿主侧的权威置顶集合。
		 */
		async function requestHostState(method, body) {
			const headers = { accept: "application/json" };
			if (body !== undefined) headers["content-type"] = "application/json";
			const response = await window.fetch(STATE_URL, {
				method,
				credentials: "same-origin",
				cache: "no-store",
				headers,
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const text = await response.text();
			let payload;
			try {
				payload = JSON.parse(text);
			} catch {
				throw new Error("宿主返回的不是 JSON（状态路由可能尚未加载）");
			}
			if (payload === null || typeof payload !== "object" || !Array.isArray(payload.pinned)) {
				throw new Error("宿主返回缺少 pinned 数组");
			}
			return normalizePinned(payload.pinned);
		}

		/* -------------------------------------------------------------- 排序 */

		/**
		 * 一个工作区的「最后活动时间」：组内非空白、非子代理会话里最新的 updatedAt；
		 * 读不到会话时回落到工作区注册表里的 updatedAt。
		 * @param workspace - 工作区实体（含 sessionIds / updatedAt）。
		 * @param byId - 当前会话摘要表。
		 * @returns epoch 毫秒，或 -1 表示完全未知。
		 */
		function latestActivityAt(workspace, byId) {
			let latest = -1;
			const sessionIds = workspace === null || workspace === void 0 ? void 0 : workspace.sessionIds;
			if (Array.isArray(sessionIds) && byId !== null && byId !== void 0) {
				for (const sessionId of sessionIds) {
					const session = byId[sessionId];
					if (session === void 0 || session.blank === true || session.origin === "subagent") continue;
					const updatedAt = session.updatedAt;
					if (typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt > latest) latest = updatedAt;
				}
			}
			if (latest >= 0) return latest;
			const registry = workspace === null || workspace === void 0 ? void 0 : workspace.updatedAt;
			if (typeof registry === "string") {
				const parsed = Date.parse(registry);
				if (Number.isFinite(parsed)) return parsed;
			}
			return -1;
		}

		/**
		 * 把工作区分组投影成期望顺序，并标出哪些属于闲置合集。
		 *
		 * 置顶永远排在最前（最近置顶的在前，和官方会话置顶一致）。其余部分：
		 * `sortByActivity` 为真时按最新活动倒序，为假时保留宿主相对顺序。
		 * 闲置分组无论哪种模式都排在末尾，`idleMs` 为 null 时不区分闲置。
		 * 同分与未知时间保持宿主相对顺序；输入数组不被修改。
		 *
		 * @param items - 宿主顺序的工作区实体。
		 * @param byId - 当前会话摘要表。
		 * @param options - `{ pinned, idleMs, now, sortByActivity }`。
		 * @returns `{ items, idleIds }`，`idleIds` 是归入合集的工作区 id 集合。
		 */
		function organizeWorkspaceItems(items, byId, options) {
			const list = Array.isArray(items) ? items : [];
			const pinnedList = Array.isArray(options === null || options === void 0 ? void 0 : options.pinned) ? options.pinned : [];
			const sortByActivity = (options === null || options === void 0 ? void 0 : options.sortByActivity) !== false;
			const idleMs =
				typeof (options === null || options === void 0 ? void 0 : options.idleMs) === "number" && options.idleMs > 0
					? options.idleMs
					: null;
			const now = typeof (options === null || options === void 0 ? void 0 : options.now) === "number" ? options.now : Date.now();
			const idleIds = new Set();
			if (list.length === 0) return { items: list, idleIds };

			const pinIndex = new Map();
			pinnedList.forEach((id, index) => {
				if (!pinIndex.has(id)) pinIndex.set(id, index);
			});
			const idleSince = idleMs === null ? null : now - idleMs;
			const isPinned = (workspace) => pinIndex.has(workspace.workspaceId);

			const rows = list.map((workspace, index) => {
				const at = latestActivityAt(workspace, byId);
				const idle = idleSince !== null && at >= 0 && at < idleSince;
				if (idle && !isPinned(workspace)) idleIds.add(workspace.workspaceId);
				return { workspace, index, at, idle };
			});

			const pinnedRows = rows
				.filter((row) => isPinned(row.workspace))
				.sort((left, right) => pinIndex.get(left.workspace.workspaceId) - pinIndex.get(right.workspace.workspaceId));
			const otherRows = rows.filter((row) => !isPinned(row.workspace));

			const pinnedPart = pinnedRows.map((row) => row.workspace);
			if (!sortByActivity) {
				const activePart = otherRows.filter((row) => !row.idle).map((row) => row.workspace);
				const idlePart = otherRows.filter((row) => row.idle).map((row) => row.workspace);
				return { items: [...pinnedPart, ...activePart, ...idlePart], idleIds };
			}

			const byActivity = (left, right) => {
				if (left.at !== right.at) {
					if (left.at < 0) return 1;
					if (right.at < 0) return -1;
					return right.at - left.at;
				}
				return left.index - right.index;
			};
			const activePart = otherRows
				.filter((row) => !row.idle)
				.sort(byActivity)
				.map((row) => row.workspace);
			const idlePart = otherRows
				.filter((row) => row.idle)
				.sort(byActivity)
				.map((row) => row.workspace);
			return { items: [...pinnedPart, ...activePart, ...idlePart], idleIds };
		}

		/* ---------------------------------------------------------- DOM 辅助 */

		/** 从一行 `data-row-key` 取出工作区 id；「未分组」桶返回空串。 */
		function workspaceIdOfRow(row) {
			const key = row.getAttribute("data-row-key");
			if (key === null || !key.startsWith(ROW_PREFIX)) return "";
			return key.slice(ROW_PREFIX.length);
		}

		/**
		 * 该工作区行的 actions 容器（hover 才显示的那个 span，里面放着「…」和「+」）。
		 * @param row - 工作区行元素。
		 * @returns 容器，或 null。
		 */
		function findActions(row) {
			for (const child of row.children) {
				if (child.tagName === "SPAN" && child.querySelector(":scope > button") !== null) return child;
			}
			return null;
		}

		/**
		 * 旁边官方按钮的 className（官方 Rows.module.css 的 `*_iconButton`）。
		 * 复用它能继承官方全部视觉规则。
		 * @param actions - actions 容器。
		 * @returns 官方类名；拿不到时返回空串。
		 */
		function officialIconButtonClass(actions) {
			const reference = actions.querySelector(":scope > button");
			if (reference === null) return "";
			return reference.className === undefined ? "" : String(reference.className).trim();
		}

		/**
		 * 工作区分组容器（官方的 `*_groupSection`）：工作区行的最近祖先。
		 * @param row - 工作区行元素。
		 * @returns 分组容器，或 null。
		 */
		function groupSectionOf(row) {
			let node = row.parentElement;
			while (node !== null) {
				if (node.classList !== undefined && [...node.classList].some((name) => name.endsWith("_groupSection"))) return node;
				node = node.parentElement;
			}
			return null;
		}

		/* 自绘的图钉字形（16 视图框，currentColor），不复制官方图标资源。 */
		const PIN_OUTLINE = [
			'<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">',
			'<path d="M9.6 1.6 14.4 6.4 11.9 7.8 9.8 12.9 8.2 9.1 3.1 13.5 7.5 8.4 3.7 6.8Z" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
			"</svg>"
		].join("");
		const PIN_FILL = [
			'<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">',
			'<path d="M9.6 1.6 14.4 6.4 11.9 7.8 9.8 12.9 8.2 9.1 3.1 13.5 7.5 8.4 3.7 6.8Z" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
			"</svg>"
		].join("");
		/** 顶部 Tab 条的图标：四格（工作区）与沙漏（闲置）。 */
		const TAB_ICON_GRID = [
			'<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">',
			'<rect x="2.2" y="2.2" width="4.9" height="4.9" rx="1.3" stroke="currentColor" stroke-width="1.1"/>',
			'<rect x="8.9" y="2.2" width="4.9" height="4.9" rx="1.3" stroke="currentColor" stroke-width="1.1"/>',
			'<rect x="2.2" y="8.9" width="4.9" height="4.9" rx="1.3" stroke="currentColor" stroke-width="1.1"/>',
			'<rect x="8.9" y="8.9" width="4.9" height="4.9" rx="1.3" stroke="currentColor" stroke-width="1.1"/>',
			"</svg>"
		].join("");
		const TAB_ICON_CLOCK = [
			'<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">',
			'<circle cx="8" cy="8" r="5.9" stroke="currentColor" stroke-width="1.1"/>',
			'<path d="M8 4.6V8.2l2.4 1.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>',
			"</svg>"
		].join("");

		const CSS = `
.dwo-settings{display:flex;flex-direction:column;width:100%;max-width:720px;padding:4px 0 24px}
.dwo-title{font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0 0 4px}
.dwo-description{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);margin:0 0 16px}
.dwo-row{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;padding:14px 0;border-top:1px solid var(--dsw-alias-border-l2)}
.dwo-row:last-of-type{border-bottom:1px solid var(--dsw-alias-border-l2)}
.dwo-row-body{min-width:0;flex:1}
.dwo-row-title{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dwo-row-description{margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwo-row-value{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap;justify-content:flex-end}
.dwo-days{box-sizing:border-box;width:72px;height:28px;padding:0 8px;border-radius:var(--dsw-radius-sm);border:.5px solid var(--dsw-alias-border-l4);background:0 0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px}
.dwo-days:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dwo-unit{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwo-invalid{flex-basis:100%;text-align:right;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dwo-note{margin-top:14px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwo-switch{position:relative;display:inline-flex;flex:none;align-items:center;width:36px;height:20px;padding:0;border:none;border-radius:999px;cursor:pointer;background:var(--dsw-alias-bg-l3);transition:background .15s ease}
.dwo-switch[aria-checked="true"]{background:var(--dsw-alias-state-business-primary)}
.dwo-switch::after{content:"";position:absolute;left:2px;top:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-l1,#fff);transition:transform .15s ease}
.dwo-switch[aria-checked="true"]::after{transform:translateX(16px)}
.dwo-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dwo-pinButton{border-radius:var(--dsw-radius-xs);cursor:pointer;width:16px;height:16px;min-width:16px;color:var(--dsw-alias-label-tertiary);background:0 0;border:none;flex:none;justify-content:center;align-items:center;padding:0;display:inline-flex}
.dwo-pinButton:hover{color:var(--dsw-alias-label-primary)}
.dwo-pinButton[data-pinned="true"]{color:var(--dsw-alias-label-secondary)}
.dwo-pinIndicator{width:16px;height:20px;color:var(--dsw-alias-label-caption);flex:none;justify-content:center;align-items:center;display:inline-flex}
[data-row-key^="workspace:"]:hover .dwo-pinIndicator{display:none}
/* 顶部 Tab 条：贴在侧栏工作区区域的最上方，与官方 hover/选中态共用主题令牌。 */
.dwo-shell{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}
.dwo-tabsWrap{display:flex;flex:none;margin:2px var(--dsh-sidebar-inline-padding,12px) 8px 0}
.dwo-tabs{display:grid;width:100%}
.dwo-tabsWrap .dwo-tabs{display:grid !important;width:100% !important;box-sizing:border-box !important;height:32px !important;min-height:32px !important;max-height:32px !important;padding:2px !important;border:0 !important;border-radius:var(--dsw-radius-sm,8px) !important;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2) !important;background:var(--dsw-alias-bg-layer-1) !important}
.dwo-tabsWrap .dwo-tabs>span{inset:2px auto 2px 2px !important;width:calc((100% - 4px)/var(--dwo-tab-count,2)) !important;border-radius:6px !important;border:.5px solid var(--dsw-alias-border-l3) !important;background:var(--dsw-alias-bg-layer-3) !important;box-shadow:none !important}
.dwo-tabsWrap .dwo-tabs [role="tab"]{display:inline-flex !important;align-items:center !important;justify-content:center !important;gap:6px !important;height:28px !important;padding:0 10px !important;font-size:13px !important;line-height:20px !important;border-radius:6px !important;color:var(--dsw-alias-label-secondary) !important;text-align:center !important;white-space:nowrap !important;box-sizing:border-box !important;transition:color .15s ease !important}
.dwo-tabsWrap .dwo-tabs [role="tab"]>*{display:inline-flex !important;align-items:center !important;justify-content:center !important}
.dwo-tabsWrap .dwo-tabs [role="tab"]:hover{color:var(--dsw-alias-label-primary) !important}
.dwo-tabsWrap .dwo-tabs [role="tab"][aria-selected="true"]{color:var(--dsw-alias-label-primary) !important;font-weight:600 !important}
.dwo-tabIcon{flex:none;display:inline-flex;align-items:center}
.dwo-tabCount{flex:none;font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dwo-tabsWrap .dwo-tabs [role="tab"][aria-selected="true"] .dwo-tabCount{color:var(--dsw-alias-label-secondary)}
/* 原语缺失时的自绘兜底，外观与上面的 SegmentedTabs 对齐。 */
.dwo-fallbackTabs{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;box-sizing:border-box;width:100%;height:32px;padding:2px;border-radius:var(--dsw-radius-sm);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.dwo-fallbackTab{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:0;height:28px;padding:0 10px;border:none;border-radius:6px;cursor:pointer;background:0 0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;white-space:nowrap}
.dwo-fallbackTab[aria-selected="true"]{color:var(--dsw-alias-label-primary);font-weight:600;background:var(--dsw-alias-bg-layer-3);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)}
.dwo-fallbackTab:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
/* ---------------------------------------------------------------- ④ 面板入口紧凑布局
 *
 * 侧栏顶部那排「全局面板入口」（插件 / 自动化任务 / 上下文洞察 / MCP 连接器 …）
 * 官方是单列 flex、每行 36px，六个入口要占 244px。这里改成双列网格、行高 32px，
 * 块高降到约 108px，文字标签保留。
 *
 * 两条设计约束：
 *   1. 选择器按 CSS Modules 的**模块名后缀**做子串匹配（class*="panelList"），
 *      不钉死哈希前缀（GgXflG_ / x-Wl6W_ / bJOniG_ … 每个版本都不一样）。后缀在
 *      整个前端产物里只出现在 sidebar 包中，配合 [class*=] 才能在官方升级后自动
 *      跟上，不需要重打 asar 补丁。
 *   2. 这排入口不在本插件的包装树里（它在侧栏根上），所以开关不靠祖先元素，
 *      而是挂在 <html data-dwo-compact-panels> 上——关掉设置即整体失效，不留残余。
 * 列数用变量暴露，想改成 1/3 列不用改代码：--dwo-panel-columns。
 */
html[data-dwo-compact-panels="1"] nav[class*="panelList"]{display:grid;grid-template-columns:repeat(var(--dwo-panel-columns,2),minmax(0,1fr));align-content:start;gap:2px 6px;margin-bottom:8px}
html[data-dwo-compact-panels="1"] nav[class*="panelList"]>*{min-width:0}
html[data-dwo-compact-panels="1"] nav[class*="panelList"] button[class*="panelRow"]{min-height:32px;padding:5px 8px;min-width:0}
/*
 * 折叠成图标窄栏时回到单列：否则 36×36 的图标格会被摆成两列小方块。
 * 这里**只改列数，不改 display** —— 官方在 Windows 标题栏模式下用
 * display:none 整块藏掉面板入口，任何 display 覆盖都会把它重新显示出来。
 *
 * 对齐宿主官方 56px 原生导轨（借 codex-ui 的做法）：
 *   - 图标格保持 36×36 居中，不去改它的 width/height；
 *   - 只把行距收敛到官方轨道节奏，并确保「新会话」按钮在折叠态常驻且对比度足够，
 *     不依赖 hover 才可见（官方 CSS 在部分标题栏模式下会把它压暗）。
 */
html[data-dwo-compact-panels="1"] [class*="_collapsed"] nav[class*="panelList"],
html[data-dwo-compact-panels="1"] [data-sidebar-collapsed] nav[class*="panelList"]{grid-template-columns:minmax(0,1fr);justify-items:center;gap:10px;margin-bottom:12px}
html[data-dwo-compact-panels="1"] [class*="_collapsed"] nav[class*="panelList"] button[class*="panelRow"],
html[data-dwo-compact-panels="1"] [data-sidebar-collapsed] nav[class*="panelList"] button[class*="panelRow"]{min-height:0;padding:0;margin:0 auto;justify-content:center}
html[data-dwo-compact-panels="1"] [class*="_collapsed"] button[class*="newSession"],
html[data-dwo-compact-panels="1"] [data-sidebar-collapsed] button[class*="newSession"]{opacity:1;color:var(--dsw-alias-label-primary)}

/*
 * 拖拽调序：入口可以上下左右拖，落点由 dragOver 直接换位（见 installPanelDrag）。
 * 这里只管视觉 —— 拖动中的那一格半透明，其余不动。
 */
html[data-dwo-compact-panels="1"] nav[class*="panelList"] button[class*="panelRow"]{cursor:pointer}
html[data-dwo-compact-panels="1"] nav[class*="panelList"] button[data-dwo-dragging="true"]{opacity:.35;cursor:grabbing}
`;

		/* ------------------------------------------------------------ 设置页 */

		/** 手写开关（role="switch"），不依赖官方原语，样式走主题令牌。 */
		function Switch({ checked, label, onChange }) {
			return React.createElement("button", {
				type: "button",
				role: "switch",
				className: "dwo-switch",
				"aria-checked": checked === true,
				"aria-label": label,
				onClick: () => onChange(checked !== true)
			});
		}

		/** 一行设置。 */
		function SettingRow({ title, description, children }) {
			return React.createElement(
				"div",
				{ className: "dwo-row" },
				React.createElement(
					"div",
					{ className: "dwo-row-body" },
					React.createElement("div", { className: "dwo-row-title" }, title),
					React.createElement("div", { className: "dwo-row-description" }, description)
				),
				React.createElement("div", { className: "dwo-row-value" }, children)
			);
		}

		/** 空闲天数输入框：本地草稿，失焦/回车才提交，避免每敲一位就重排。 */
		function IdleDaysInput({ value, unit, invalidText, onCommit }) {
			const [draft, setDraft] = React.useState(String(value));
			const [invalid, setInvalid] = React.useState(false);
			React.useEffect(() => {
				setDraft(String(value));
				setInvalid(false);
			}, [value]);
			const commit = () => {
				const parsed = Number(draft);
				if (!Number.isFinite(parsed) || parsed < 1 || parsed > MAX_IDLE_DAYS || Math.round(parsed) !== parsed) {
					setInvalid(true);
					return;
				}
				setInvalid(false);
				if (parsed !== value) onCommit(parsed);
			};
			return React.createElement(
				React.Fragment,
				null,
				React.createElement("input", {
					className: "dwo-days",
					type: "number",
					min: 1,
					max: MAX_IDLE_DAYS,
					step: 1,
					value: draft,
					"aria-label": invalidText,
					onChange: (event) => {
						setDraft(event.target.value);
						setInvalid(false);
					},
					onBlur: commit,
					onKeyDown: (event) => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						commit();
					}
				}),
				React.createElement("span", { className: "dwo-unit" }, unit),
				invalid ? React.createElement("span", { className: "dwo-invalid" }, invalidText) : null
			);
		}

		/**
		 * 插件设置页：三个偏好项。写入浏览器本地存储，侧栏包装订阅同一份快照，
		 * 因此切换后无需刷新。
		 */
		function WorkspaceOrganizerSettings({ t }) {
			const tr = typeof t === "function" ? t : (key) => key;
			const value = React.useSyncExternalStore(subscribeSettings, getSettings, getSettings);
			return React.createElement(
				"div",
				{ className: "dwo-settings" },
				React.createElement("div", { className: "dwo-title" }, tr("settings.title")),
				React.createElement("div", { className: "dwo-description" }, tr("settings.description")),
				React.createElement(
					SettingRow,
					{ title: tr("settings.autoOrder.title"), description: tr("settings.autoOrder.description") },
					React.createElement(Switch, {
						checked: value.autoOrder,
						label: tr("settings.autoOrder.title"),
						onChange: (next) => setSetting("autoOrder", next)
					})
				),
				React.createElement(
					SettingRow,
					{ title: tr("settings.idleCollection.title"), description: tr("settings.idleCollection.description") },
					React.createElement(Switch, {
						checked: value.idleCollection,
						label: tr("settings.idleCollection.title"),
						onChange: (next) => setSetting("idleCollection", next)
					})
				),
				React.createElement(
					SettingRow,
					{ title: tr("settings.idleDays.title"), description: tr("settings.idleDays.description") },
					React.createElement(IdleDaysInput, {
						value: value.idleDays,
						unit: tr("settings.idleDays.unit"),
						invalidText: tr("settings.idleDays.invalid"),
						onCommit: (next) => setSetting("idleDays", next)
					})
				),
				React.createElement(
					SettingRow,
					{ title: tr("settings.compactPanels.title"), description: tr("settings.compactPanels.description") },
					React.createElement(Switch, {
						checked: value.compactPanels,
						label: tr("settings.compactPanels.title"),
						onChange: (next) => setSetting("compactPanels", next)
					})
				),
				React.createElement("div", { className: "dwo-note" }, tr("settings.note"))
			);
		}

		/* ------------------------------------------------------------ 侧栏包装 */

		/* 面板与 Tab 的 DOM id：两者都在本组件内生成，保持唯一即可。 */
		const PANEL_ID = "dwo-workspace-panel";

		/** Tab 项：图标 + 文案 +（闲置时）数量。 */
		function tabLabel(icon, text, count) {
			return React.createElement(
				React.Fragment,
				null,
				React.createElement("span", { className: "dwo-tabIcon", dangerouslySetInnerHTML: { __html: icon } }),
				React.createElement("span", null, text),
				typeof count === "number"
					? React.createElement("span", { className: "dwo-tabCount" }, String(count))
					: null
			);
		}

		/**
		 * 顶部 Tab 条：「工作区」/「闲置」。用官方的 SegmentedTabs —— 同宽的滑块、
		 * 左右方向键、aria-selected 全由宿主原语提供；原语不可用时退回自绘按钮。
		 * @param props.value - 当前 Tab。
		 * @param props.onChange - 切换回调。
		 * @param props.tabs - 已渲染好的 Tab 项数组。
		 * @param props.label - Tab 条的无障碍名称。
		 */
		function WorkspaceTabs({ value, onChange, tabs, label }) {
			if (SegmentedTabs !== void 0) {
				return React.createElement(
					"div",
					{ className: "dwo-tabsWrap", style: { "--dwo-tab-count": String(tabs.length) } },
					React.createElement(SegmentedTabs, {
						className: "dwo-tabs",
						label,
						value,
						onChange,
						/* 同一时刻只渲染一个面板，两个 Tab 都指向它。 */
						items: tabs.map((tab) => ({
							value: tab.value,
							id: `dwo-tab-${tab.value}`,
							panelId: PANEL_ID,
							label: tab.label
						}))
					})
				);
			}
			return React.createElement(
				"div",
				{ className: "dwo-tabsWrap" },
				React.createElement(
					"div",
					{ className: "dwo-fallbackTabs", role: "tablist", "aria-label": label },
					tabs.map((tab) =>
						React.createElement(
							"button",
							{
								key: tab.value,
								type: "button",
								role: "tab",
								id: `dwo-tab-${tab.value}`,
								"aria-controls": PANEL_ID,
								"aria-selected": tab.value === value,
								className: "dwo-fallbackTab",
								onClick: () => onChange(tab.value)
							},
							tab.label
						)
					)
				)
			);
		}

		/**
		 * 识别官方的 WorkspaceBrowser 注册。刻意做形状校验：认不出来就不接管，
		 * 让原生渲染继续，绝不因为侧栏换了形状而炸掉页面。
		 * @param component - 候选注册组件。
		 * @returns 是否官方浏览器组件。
		 */
		function isWorkspaceBrowser(component) {
			if (typeof component !== "function") return false;
			if (component.__dshWorkspaceOrganizer === true) return false;
			if (component.__dshWorkspaceRecentSort === true) return false;
			if (component.name === "WorkspaceBrowser") return true;
			let source;
			try {
				source = Function.prototype.toString.call(component);
			} catch {
				return false;
			}
			return source.includes("storedWorkspaces") && source.includes("useWorkspaces") && source.includes("useStore");
		}

		/* 模块级选择器：勾子身份跨渲染保持稳定。 */
		const selectGroupBy = (state) => state.groupBy;
		const selectItems = (state) => state.items;
		const selectSessionSummaries = (state) => state.byId;

		/* 投影生效时，拖拽提交写不出可见结果，直接吞掉。 */
		const ignoreWorkspaceReorder = async () => {};

		/* -------------------------------------------------- ④ 入口排序与拖拽落地 */

		/** 一个 nav 里当前实际渲染的入口按钮（不含「更多」以外的装饰节点）。 */
		function panelButtonsOf(nav) {
			return [...nav.children].filter((node) => node.tagName === "BUTTON" || node.querySelector(":scope > button") !== null);
		}

		/**
		 * 把保存的自定义顺序落到 DOM 上（借 codex-ui「只移动自己该动的项」的思路）。
		 *
		 * 只重排**直接子节点**的顺序，不插入、不删除、不克隆任何节点；
		 * 目标顺序与现状一致时零写入，因此宿主重渲染后重复调用也不会抖。
		 *
		 * @returns 命中的 nav 数量，测试与巡检都用得上。
		 */
		function applyPanelOrder() {
			if (typeof document === "undefined") return 0;
			const saved = getPanelOrder();
			let touched = 0;
			for (const nav of document.querySelectorAll('nav[class*="panelList"]')) {
				const buttons = panelButtonsOf(nav);
				if (buttons.length < 2) continue;
				touched += 1;
				if (saved.length === 0) continue;
				const ids = buttons.map((button, index) => panelKeyOf(button, index));
				const desired = normalizePanelOrder(saved, ids);
				const byId = new Map(ids.map((id, index) => [id, buttons[index]]));
				const ordered = desired.map((id) => byId.get(id)).filter((node) => node !== undefined);
				if (ordered.length !== buttons.length) continue;
				let same = true;
				for (let index = 0; index < ordered.length; index += 1) {
					if (nav.children[index] !== ordered[index]) {
						same = false;
						break;
					}
				}
				if (same) continue;
				/* appendChild 会移动已有节点：纯重排，节点实例与 React 引用都不变。 */
				for (const node of ordered) nav.appendChild(node);
			}
			return touched;
		}

		/**
		 * 面板入口的拖拽排序。用原生 HTML5 拖放：宿主不接管这块，
		 * 因此不会和官方的 workspace 拖拽抢事件。
		 *
		 * @returns 解绑函数。
		 */
		function installPanelDrag() {
			if (typeof document === "undefined") return () => {};
			let dragged = null;

			const onDragStart = (event) => {
				const nav = event.target?.closest?.('nav[class*="panelList"]');
				const button = event.target?.closest?.('button[class*="panelRow"]');
				if (nav === null || nav === void 0 || button === null || button === void 0) return;
				dragged = { nav, button };
				try {
					event.dataTransfer.effectAllowed = "move";
					event.dataTransfer.setData("text/plain", panelKeyOf(button, 0));
				} catch {
					/* 某些环境不允许写 dataTransfer；位置计算不依赖它。 */
				}
				button.setAttribute(DRAGGING_ATTR, "true");
			};

			const onDragOver = (event) => {
				if (dragged === null) return;
				const button = event.target?.closest?.('button[class*="panelRow"]');
				if (button === null || button === void 0 || button === dragged.button) return;
				if (button.parentElement !== dragged.nav) return;
				event.preventDefault();
				const rect = button.getBoundingClientRect();
				const after = event.clientX > rect.left + rect.width / 2;
				/* 只需把被拖的节点移动到目标前/后，其余交给最终 applyPanelOrder 落盘。 */
				if (after) button.after(dragged.button);
				else button.before(dragged.button);
			};

			const finish = () => {
				if (dragged === null) return;
				const { nav, button } = dragged;
				dragged = null;
				button.removeAttribute(DRAGGING_ATTR);
				const ids = panelButtonsOf(nav).map((node, index) => panelKeyOf(node, index));
				const next = normalizePanelOrder(ids, ids);
				/* 与原顺序一致就不写存储，避免「点一下拖动清了用户数据」。 */
				const previous = getPanelOrder();
				const changed = previous.length !== next.length || next.some((id, index) => id !== previous[index]);
				if (changed) setPanelOrder(next);
				applyPanelOrder();
			};

			const onDragEnd = () => finish();
			const onDrop = (event) => {
				if (dragged === null) return;
				event.preventDefault();
				finish();
			};

			document.addEventListener("dragstart", onDragStart, true);
			document.addEventListener("dragover", onDragOver, true);
			document.addEventListener("drop", onDrop, true);
			document.addEventListener("dragend", onDragEnd, true);
			return () => {
				document.removeEventListener("dragstart", onDragStart, true);
				document.removeEventListener("dragover", onDragOver, true);
				document.removeEventListener("drop", onDrop, true);
				document.removeEventListener("dragend", onDragEnd, true);
			};
		}

		/**
		 * 浏览器半边入口。
		 * @param ctx - 客户端 Cordis Context。
		 */
		function apply(ctx) {
			if (ctx === void 0 || ctx.slots === void 0) return;

			publishPins(readPinCache());
			panelOrder = readPanelOrder();

			const locale = typeof ctx.get === "function" ? ctx.get("locale") : void 0;
			const tr =
				locale !== void 0 && typeof locale.bind === "function"
					? locale.bind(NS)
					: (key) =>
							typeof document !== "undefined" && (document.documentElement.lang || "").startsWith("zh")
								? zh[key] ?? key
								: en[key] ?? key;

			if (locale !== void 0 && typeof locale.register === "function") {
				ctx.effect(() => locale.register(NS, { zh, en }), "workspace-organizer: dictionaries");
			}

			ctx.effect(() => {
				if (typeof document === "undefined") return () => {};
				if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ID)}]`) !== null) return () => {};
				const tag = document.createElement("style");
				tag.dataset.plugin = PLUGIN_ID;
				tag.dataset.pluginCss = STYLE_ID;
				tag.textContent = CSS;
				document.head.appendChild(tag);
				return () => tag.remove();
			}, "workspace-organizer: styles");

			/* ④ 入口拖拽排序：与紧凑布局相互独立，关掉紧凑布局也仍然可以拖。 */
			ctx.effect(() => installPanelDrag(), "workspace-organizer: panel drag order");

			/*
			 * ④ 紧凑布局的开关：样式挂在 <html data-dwo-compact-panels> 上。
			 * 那排面板入口不在本插件的包装树里，只能从根上开合；属性在这里同步，
			 * 设置一变立刻生效，插件卸载时一并摘掉。
			 */
			ctx.effect(() => {
				if (typeof document === "undefined") return () => {};
				const root = document.documentElement;
				const sync = () => {
					const on = getSettings().compactPanels === true;
					if (on) {
						if (root.getAttribute(COMPACT_ATTR) !== "1") root.setAttribute(COMPACT_ATTR, "1");
					} else if (root.hasAttribute(COMPACT_ATTR)) {
						root.removeAttribute(COMPACT_ATTR);
					}
				};
				applyPanelOrder();
				sync();
				const off = subscribeSettings(sync);
				const offOrder = subscribePanelOrder(() => applyPanelOrder());
				/*
				 * 侧栏是宿主渲染的，入口顺序会被宿主重渲染打回原样；
				 * 用一个极轻的观察者只在 childList 变化时补一次（不修改子节点内容）。
				 */
				let observer = null;
				let frame = 0;
				if (typeof MutationObserver === "function") {
					observer = new MutationObserver(() => {
						if (frame !== 0) return;
						frame = requestAnimationFrame(() => {
							frame = 0;
							if (getSettings().compactPanels !== true) return;
							applyPanelOrder();
						});
					});
					observer.observe(document.body, { childList: true, subtree: true });
				}
				return () => {
					off();
					offOrder();
					if (observer !== null) observer.disconnect();
					if (frame !== 0) cancelAnimationFrame(frame);
					root.removeAttribute(COMPACT_ATTR);
				};
			}, "workspace-organizer: compact panel layout");

			/*
			 * ④ 锚点巡检：侧栏那排入口的类名后缀是**跨版本约定**（class*="panelList"
			 * / "panelRow"），官方哪天真的改名了，规则会静默失效。这里启动后探几次，
			 * 失效只在控制台留一条提示 —— 不改 DOM、不弹窗，绝不干扰正常渲染。
			 */
			ctx.effect(() => {
				if (typeof window === "undefined" || typeof document === "undefined") return () => {};
				const timers = [];
				let reported = false;
				const probe = () => {
					if (reported || getSettings().compactPanels !== true) return;
					const nav = document.querySelector('nav[class*="panelList"]');
					if (nav === null) {
						/* 侧栏没挂载 / 折叠态被官方整块隐藏：都还不算失效。 */
						if (document.querySelector('aside, [class*="regionArea"], [class*="railIn"]') !== null) {
							reported = true;
							console.warn(
								`[${PLUGIN_ID}] 没找到侧栏的面板入口 nav[class*="panelList"]：官方可能改了 CSS Modules 的模块名后缀，` +
									"紧凑布局因此未生效（界面其余部分不受影响）。"
							);
						}
						return;
					}
					reported = true;
					const twoColumn = window.getComputedStyle(nav).gridTemplateColumns.split(" ").length > 1;
					if (!twoColumn) {
						console.warn(
							`[${PLUGIN_ID}] 面板入口 nav 已命中但仍是单列：可能有其它侧栏插件以更高优先级覆盖了 display/grid（紧凑布局未生效）。`
						);
					}
				};
				[0, 1500, 4000].forEach((delay) => {
					timers.push(window.setTimeout(probe, delay));
				});
				return () => {
					for (const timer of timers) window.clearTimeout(timer);
					timers.length = 0;
				};
			}, "workspace-organizer: compact panel anchor check");

			ctx.effect(() => {
				if (typeof window === "undefined") return () => {};
				const onStorage = (event) => {
					if (event.key === SETTINGS_KEY) {
						try {
							publishSettings(normalizeSettings(event.newValue === null ? null : JSON.parse(event.newValue)));
						} catch {
							/* 另一个标签页写了不可用的值；保留当前设置。 */
						}
						return;
					}
					if (event.key === PINS_KEY) {
						try {
							publishPins(normalizePinned(event.newValue === null ? [] : JSON.parse(event.newValue)?.pinned));
						} catch {
							/* 保留当前置顶集合。 */
						}
						return;
					}
					if (event.key === TAB_KEY) {
						activeTab = normalizeTab(event.newValue);
						for (const listener of [...tabListeners]) listener();
					}
				};
				window.addEventListener("storage", onStorage);
				return () => window.removeEventListener("storage", onStorage);
			}, "workspace-organizer: cross-tab sync");

			ctx.slots.inject("settings.section", () =>
				ctx.slots.register(
					{
						name: "settings.section",
						id: "workspace-organizer",
						order: 31,
						label: () => tr("settings.nav"),
						locale: NS
					},
					WorkspaceOrganizerSettings
				)
			);

			/* 宿主状态同步的串行队列：同页面内的 GET/POST 不互相踩踏。 */
			let syncTail = Promise.resolve();
			let disposed = false;
			const enqueueHostTask = (task) => {
				const next = syncTail
					.then(() => (disposed ? undefined : task()))
					.catch((error) => {
						if (disposed) return;
						console.warn(`[${PLUGIN_ID}] 宿主置顶状态同步失败，暂用本地缓存`, error);
					});
				syncTail = next;
				return next;
			};

			/** 从宿主拉取置顶集合；首次时把旧 localStorage 数据一次性迁移过去。 */
			const syncFromHost = async (migrate) => {
				let pinned = await requestHostState("GET");
				if (migrate && pinned.length === 0) {
					const cached = pins.pinned;
					if (cached.length > 0) pinned = await requestHostState("POST", { op: "set", pinned: cached });
				}
				publishPins(pinned);
			};

			/** 置顶/取消置顶：本地立即生效，然后写宿主。 */
			const togglePin = (workspaceId) => {
				const wasPinned = pins.pinned.includes(workspaceId);
				publishPins(wasPinned ? pins.pinned.filter((id) => id !== workspaceId) : [workspaceId, ...pins.pinned]);
				const body = wasPinned ? { op: "unpin", id: workspaceId } : { op: "pin", id: workspaceId };
				enqueueHostTask(async () => {
					publishPins(await requestHostState("POST", body));
				});
			};

			/** @type {{ entry: object, wrapper: Function, original: Function } | null} */
			let installed = null;

			const restore = () => {
				if (installed === null) return;
				if (installed.entry.component === installed.wrapper) installed.entry.component = installed.original;
				installed = null;
			};

			/**
			 * 找官方的 WorkspaceBrowser 注册项。
			 *
			 * HMR 会重新执行本模块、生成新的一代包装，但**上一代包装仍然挂在
			 * 注册项上**；它带 `__dshWorkspaceOrganizer` 标记，形状校验因此会拒绝它，
			 * 结果新代码永远找不到宿主组件、插件看起来「失效」，只能整页重载。
			 * 这里先把上一代包装摘掉（它记着原始组件），再继续查找。
			 */
			const findEntry = () => {
				const entries = ctx.slots.entries("sidebar.workspaces");
				for (const candidate of entries) {
					if (isWorkspaceBrowser(candidate.component)) return candidate;
					const stale = candidate.component;
					if (stale === null || stale === void 0 || stale.__dshWorkspaceOrganizer !== true) continue;
					const original = stale.__dshWorkspaceOrganizerOriginal;
					if (typeof original !== "function") continue;
					candidate.component = original;
					if (isWorkspaceBrowser(original)) return candidate;
				}
				return void 0;
			};

			const install = () => {
				let entry;
				try {
					entry = findEntry();
				} catch (error) {
					console.warn(`[${PLUGIN_ID}] 无法检查侧栏注册：`, error);
					return;
				}
				if (entry === void 0) return;
				if (installed !== null && installed.entry === entry && entry.component === installed.wrapper) return;

				restore();
				const Original = entry.component;

				function WorkspaceBrowserOrganizer(props) {
					if (
						typeof props.useStore !== "function" ||
						typeof props.useSessions !== "function" ||
						typeof props.useWorkspaces !== "function"
					) {
						/* 能力在注册时固定，勾子顺序因此保持稳定。 */
						return Original(props);
					}

					const groupBy = props.useStore(selectGroupBy);
					const sessionById = props.useSessions(selectSessionSummaries);
					const rawItems = props.useWorkspaces(selectItems);
					const prefs = React.useSyncExternalStore(subscribeSettings, getSettings, getSettings);
					const pinState = React.useSyncExternalStore(subscribePins, getPins, getPins);

					/* 闲置阈值需要「现在」：一分钟一跳就够，不必每帧读表。 */
					const [now, setNow] = React.useState(() => Date.now());
					React.useEffect(() => {
						const timer = window.setInterval(() => setNow(Date.now()), IDLE_TICK_MS);
						return () => window.clearInterval(timer);
					}, []);

					/* 树形分组有自己的层级语义，投影会破坏父子关系，因此不接管。 */
					const active = groupBy === "workspace";
					const idleMs = active && prefs.idleCollection ? prefs.idleDays * DAY_MS : null;
					const organized = React.useMemo(() => {
						if (!active) return { items: rawItems, idleIds: null };
						return organizeWorkspaceItems(rawItems, sessionById, {
							pinned: pinState.pinned,
							idleMs,
							now,
							sortByActivity: prefs.autoOrder
						});
					}, [active, rawItems, sessionById, pinState.pinned, idleMs, now, prefs.autoOrder]);

					const displayItems = active ? organized.items : rawItems;
					const idleIds = active ? organized.idleIds : null;
					const tab = React.useSyncExternalStore(subscribeTab, getTab, getTab);
					/*
					 * Tab 只在「按工作区分组」且侧栏展开时才有意义：
					 * 树形分组的层级投影会被打乱，折叠成图标的窄栏放不下这两格。
					 * 合集开关关掉后也就没有第二个 Tab 了。
					 */
					const showTabs = active && prefs.idleCollection && props.wide !== false;
					const idleCount = idleIds === null ? 0 : idleIds.size;
					const currentTab = showTabs ? tab : "active";
					/*
					 * Tab 切换在**投影层**完成，不靠 CSS 隐藏。
					 * 官方列表会把行重新渲染/重排，任何挂在包装根上的显示状态都会被
					 * 下一次 React 渲染抹掉；把工作区从投影里真正移除，React 自己渲染
					 * 的就是当前 Tab 的内容，状态与它完全一致。
					 * 「工作区」Tab 保留置顶项（置顶的工作区永远在可见的列表里），
					 * 「闲置」Tab 只放被判定闲置的工作区。
					 */
					const visibleItems = React.useMemo(() => {
						if (!showTabs || idleIds === null) return displayItems;
						if (currentTab === "idle") {
							return displayItems.filter((workspace) => idleIds.has(workspace.workspaceId));
						}
						return displayItems.filter((workspace) => !idleIds.has(workspace.workspaceId));
					}, [showTabs, currentTab, displayItems, idleIds]);

					/*
					 * 每个原生工作区快照投影出一份派生快照：缓存对象是让
					 * useSyncExternalStore 不再每次调用都看到新值的关键。
					 */
					const useWorkspaces = React.useMemo(() => {
						let previousState;
						let projected;
						return (selector) =>
							props.useWorkspaces((state) => {
								if (state !== previousState) {
									previousState = state;
									projected = active && state.items === rawItems ? { ...state, items: visibleItems } : state;
								}
								return selector(projected);
							});
					}, [active, visibleItems, rawItems, props.useWorkspaces]);

					/*
					 * 把工作区从投影里移除后，它名下的会话**不再被任何工作区认领**，
					 * 官方列表会把它们当作「未分组」行塞到列表末尾——那正是我们想藏起来
					 * 的东西。所以会话 ids 也要跟着投影：
					 *   - 「工作区」Tab 去掉闲置工作区名下的会话（留下的真正未分组会话，
					 *     比如刚开的新会话，仍然可见）；
					 *   - 「闲置」Tab 只留闲置工作区名下的会话，未分组分组整个消失。
					 */
					const idleSessionIds = React.useMemo(() => {
						const set = new Set();
						if (idleIds === null || idleIds.size === 0) return set;
						for (const workspace of rawItems) {
							if (!idleIds.has(workspace.workspaceId)) continue;
							const ids = workspace.sessionIds;
							if (!Array.isArray(ids)) continue;
							for (const id of ids) set.add(id);
						}
						return set;
					}, [rawItems, idleIds]);

					const useSessions = React.useMemo(() => {
						let previousState;
						let projected;
						return (selector, ...rest) =>
							props.useSessions((state) => {
								if (state !== previousState) {
									previousState = state;
									if (!showTabs || idleSessionIds.size === 0 || !Array.isArray(state.ids)) {
										projected = state;
									} else {
										const ids = state.ids.filter((id) =>
											currentTab === "idle" ? idleSessionIds.has(id) : !idleSessionIds.has(id)
										);
										projected = ids.length === state.ids.length ? state : { ...state, ids };
									}
								}
								return selector(projected);
							}, ...rest);
					}, [showTabs, currentTab, idleSessionIds, props.useSessions]);

					const rootRef = React.useRef(null);

					/*
					 * DOM 补丁：图钉按钮与静止态图钉标记。
					 * React 只管它自己的节点，我们补的节点靠观察者补回。
					 *
					 * 装饰是纯增强：任何一步抛错都必须被吞掉并记一条日志。侧栏本身不能
					 * 因为装饰失败而白屏——那会把用户的工作区列表一起带走。
					 */
					const decorate = React.useCallback(() => {
						try {
							decorateNow();
						} catch (error) {
							console.warn(`[${PLUGIN_ID}] 侧栏装饰失败，保持原生渲染`, error);
						}
					}, [tr]);

					/** 实际写 DOM 的部分；由 {@link decorate} 包住异常。 */
					const decorateNow = React.useCallback(() => {
						const root = rootRef.current;
						if (root === null) return;
						const pinnedNow = getPins().pinned;

						for (const row of root.querySelectorAll(`[data-row-key^="${ROW_PREFIX}"]`)) {
							const workspaceId = workspaceIdOfRow(row);
							if (workspaceId === "") continue;
							const actions = findActions(row);
							if (actions === null) continue;
							const pinned = pinnedNow.includes(workspaceId);
							const iconClass = officialIconButtonClass(actions);
							const buttonClass = iconClass === "" ? "dwo-pinButton" : `dwo-pinButton ${iconClass}`;

							/* 静止态灰色图钉：置顶后、未 hover 时给一行提示。
							   挂在官方 actions 容器里（不碰行的直接子节点），React 的
							   对账因此看不到额外节点。 */
							let indicator = actions.querySelector(':scope > [data-dsh-wo-indicator="1"]');
							if (!pinned) {
								if (indicator !== null) indicator.remove();
							} else {
								if (indicator === null) {
									indicator = document.createElement("span");
									indicator.dataset.dshWoIndicator = "1";
									indicator.className = "dwo-pinIndicator";
									indicator.setAttribute("role", "img");
									indicator.innerHTML = PIN_FILL;
									actions.insertBefore(indicator, actions.firstChild);
								} else if (indicator.parentNode !== actions) {
									actions.insertBefore(indicator, actions.firstChild);
								}
								const badge = tr("pin.badge");
								indicator.setAttribute("aria-label", badge);
								indicator.title = badge;
							}

							let button = actions.querySelector(':scope > [data-dsh-wo-pin="1"]');
							if (button === null) {
								button = document.createElement("button");
								button.type = "button";
								button.dataset.dshWoPin = "1";
								button.addEventListener("click", (event) => {
									event.preventDefault();
									event.stopPropagation();
									const id = button.dataset.workspaceId;
									if (id !== undefined && id !== "") togglePin(id);
								});
								actions.appendChild(button);
							} else if (button.parentNode !== actions || button.nextElementSibling !== null) {
								actions.appendChild(button);
							}
							button.dataset.workspaceId = workspaceId;
							const label = pinned ? tr("pin.buttonActive") : tr("pin.button");
							const state = pinned ? "true" : "false";
							if (button.dataset.pinned !== state) {
								button.dataset.pinned = state;
								button.innerHTML = pinned ? PIN_FILL : PIN_OUTLINE;
							}
							if (button.className !== buttonClass) button.className = buttonClass;
							if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
							button.title = label;
						}
					}, [tr]);

					React.useLayoutEffect(() => {
						const root = rootRef.current;
						if (root === null) return () => {};
						let frame = 0;
						const schedule = () => {
							if (frame !== 0) return;
							frame = requestAnimationFrame(() => {
								frame = 0;
								decorate();
							});
						};
						decorate();
						const observer = new MutationObserver(schedule);
						observer.observe(root, { childList: true, subtree: true });
						return () => {
							observer.disconnect();
							if (frame !== 0) cancelAnimationFrame(frame);
						};
					}, [decorate]);

					/* 置顶、设置、闲置集合变化时立即重画一次（不等 DOM 变化）。 */
					React.useLayoutEffect(() => {
						decorate();
					}, [decorate, idleIds, pinState, idleMs]);

					const tree = Original({
						...props,
						useWorkspaces,
						useSessions: showTabs ? useSessions : props.useSessions,
						insertWorkspaceBefore: active ? ignoreWorkspaceReorder : props.insertWorkspaceBefore
					});

					/* Tab 项：闲置 Tab 带数量角标，让人一眼看到有多少工作区被收走。 */
					const tabs = React.useMemo(
						() => [
							{ value: "active", label: tabLabel(TAB_ICON_GRID, tr("tab.active")) },
							{ value: "idle", label: tabLabel(TAB_ICON_CLOCK, tr("tab.idle"), idleCount) }
						],
						[tr, idleCount]
					);

					if (!showTabs) {
						return React.createElement(
							"div",
							{
								ref: rootRef,
								"data-dsh-workspace-organizer": "",
								style: { display: "contents" }
							},
							tree
						);
					}

					return React.createElement(
						"div",
						{ ref: rootRef, className: "dwo-shell", "data-dsh-workspace-organizer": "" },
						React.createElement(WorkspaceTabs, {
							value: currentTab,
							onChange: setTab,
							tabs,
							label: tr("tab.label")
						}),
						React.createElement(
							"div",
							{
								id: PANEL_ID,
								role: "tabpanel",
								"aria-labelledby": `dwo-tab-${currentTab}`,
								className: "dwo-shell",
								"data-dsh-wo-panel": currentTab
							},
							tree
						)
					);
				}

				WorkspaceBrowserOrganizer.__dshWorkspaceOrganizer = true;
				WorkspaceBrowserOrganizer.__dshWorkspaceOrganizerOriginal = Original;
				entry.component = WorkspaceBrowserOrganizer;
				installed = { entry, wrapper: WorkspaceBrowserOrganizer, original: Original };
			};

			ctx.effect(() => {
				install();
				const off = ctx.slots.subscribe("sidebar.workspaces", () => install());
				enqueueHostTask(() => syncFromHost(true));
				const onVisibility = () => {
					/* 别的浏览器/标签页可能刚改过置顶，重新对齐一次。 */
					if (document.visibilityState === "visible") enqueueHostTask(() => syncFromHost(false));
				};
				document.addEventListener("visibilitychange", onVisibility);
				return () => {
					off();
					document.removeEventListener("visibilitychange", onVisibility);
					disposed = true;
					restore();
					if (typeof document !== "undefined") {
						document
							.querySelectorAll('[data-dsh-wo-pin="1"], [data-dsh-wo-indicator="1"]')
							.forEach((node) => node.remove());
					}
				};
			}, "workspace-organizer: wrap the sidebar WorkspaceBrowser");
		}

		exports.apply = apply;
		exports.inject = ["slots", "locale"];
		exports.__test = {
			normalizeSettings,
			normalizeTab,
			normalizePinned,
			latestActivityAt,
			organizeWorkspaceItems,
			isWorkspaceBrowser,
			workspaceIdOfRow,
			findActions,
			groupSectionOf,
			normalizePanelOrder,
			panelKeyOf
		};
		return module.exports;
	}
});
