import test from "node:test";
import assert from "node:assert/strict";

/** 用最小模块加载门面载入浏览器产物。 */
let definition;
globalThis.window = {
	__ModuleLoader__: {
		load(candidate) {
			definition = candidate;
		}
	}
};
await import("../client.js");
const plugin = definition.factory(() => ({}));
const { normalizeSettings, normalizeTab, normalizePinned, latestActivityAt, organizeWorkspaceItems, normalizePanelOrder } =
	plugin.__test;

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-04T12:00:00.000Z");

/** 造一个工作区实体。 */
function workspace(id, sessionIds, updatedAt) {
	return { workspaceId: id, title: id, sessionIds, updatedAt };
}

/** 造一个会话摘要。 */
function session(updatedAt, extra = {}) {
	return { updatedAt, blank: false, ...extra };
}

/** 按天偏移的时间戳。 */
const daysAgo = (n) => NOW - n * DAY;

test("新的对话把工作区推到最前", () => {
	const byId = { "s-old": session(daysAgo(30)), "s-new": session(daysAgo(0)), "s-mid": session(daysAgo(3)) };
	const items = [
		workspace("a", ["s-old"], "2026-10-01T00:00:00.000Z"),
		workspace("b", ["s-new"], "2026-11-04T00:00:00.000Z"),
		workspace("c", ["s-mid"], "2026-11-01T00:00:00.000Z")
	];
	const result = organizeWorkspaceItems(items, byId, { pinned: [], idleMs: 7 * DAY, now: NOW });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["b", "c", "a"]);
	assert.deepEqual(items.map((item) => item.workspaceId), ["a", "b", "c"], "输入顺序不被修改");
});

test("置顶永远在最前，且按置顶时间倒序", () => {
	const byId = { "s-a": session(daysAgo(0)), "s-b": session(daysAgo(1)), "s-c": session(daysAgo(2)) };
	const items = [workspace("a", ["s-a"]), workspace("b", ["s-b"]), workspace("c", ["s-c"])];
	const result = organizeWorkspaceItems(items, byId, { pinned: ["c", "a"], idleMs: null, now: NOW });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["c", "a", "b"]);
});

test("闲置工作区进合集并排在最后", () => {
	const byId = {
		"s-fresh": session(daysAgo(1)),
		"s-edge": session(daysAgo(6)),
		"s-stale": session(daysAgo(9)),
		"s-ancient": session(daysAgo(40))
	};
	const items = [
		workspace("stale", ["s-stale"]),
		workspace("fresh", ["s-fresh"]),
		workspace("ancient", ["s-ancient"]),
		workspace("edge", ["s-edge"])
	];
	const result = organizeWorkspaceItems(items, byId, { pinned: [], idleMs: 7 * DAY, now: NOW });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["fresh", "edge", "stale", "ancient"]);
	assert.deepEqual([...result.idleIds].sort(), ["ancient", "stale"]);
});

test("闲置判定用「严格早于阈值」，置顶的工作区不进合集", () => {
	const byId = { "s-a": session(daysAgo(30)), "s-b": session(daysAgo(30)) };
	const items = [workspace("a", ["s-a"]), workspace("b", ["s-b"])];
	const result = organizeWorkspaceItems(items, byId, { pinned: ["a"], idleMs: 7 * DAY, now: NOW });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["a", "b"]);
	assert.deepEqual([...result.idleIds], ["b"]);
});

test("关掉合集时 idleIds 为空，但顺序仍按最近活动", () => {
	const byId = { "s-a": session(daysAgo(30)), "s-b": session(daysAgo(1)) };
	const items = [workspace("a", ["s-a"]), workspace("b", ["s-b"])];
	const result = organizeWorkspaceItems(items, byId, { pinned: [], idleMs: null, now: NOW });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["b", "a"]);
	assert.equal(result.idleIds.size, 0);
});

test("关掉自动排序时活跃区保留宿主相对顺序，闲置仍排最后", () => {
	const byId = { "s-a": session(daysAgo(2)), "s-b": session(daysAgo(1)), "s-c": session(daysAgo(40)) };
	const items = [workspace("c", ["s-c"]), workspace("a", ["s-a"]), workspace("b", ["s-b"])];
	const result = organizeWorkspaceItems(items, byId, { pinned: [], idleMs: 7 * DAY, now: NOW, sortByActivity: false });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["a", "b", "c"]);
	assert.deepEqual([...result.idleIds], ["c"]);
});

test("忽略空白会话与子代理会话，回落到注册表时间", () => {
	const byId = {
		"s-blank": session(NOW, { blank: true }),
		"s-child": session(NOW, { origin: "subagent" })
	};
	const quiet = workspace("quiet", ["s-blank", "s-child"], "2026-09-01T00:00:00.000Z");
	assert.equal(latestActivityAt(quiet, byId), Date.parse("2026-09-01T00:00:00.000Z"));
	assert.equal(latestActivityAt(workspace("empty", [], undefined), byId), -1);
	assert.equal(latestActivityAt(workspace("empty", []), null), -1);
});

test("未知时间的工作区不算闲置，排在活跃区尾部", () => {
	const byId = { "s-a": session(daysAgo(1)) };
	const items = [workspace("unknown", ["s-missing"]), workspace("a", ["s-a"])];
	const result = organizeWorkspaceItems(items, byId, { pinned: [], idleMs: 7 * DAY, now: NOW });
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["a", "unknown"]);
	assert.equal(result.idleIds.size, 0);
});

test("空列表与缺参数不抛错", () => {
	assert.deepEqual(organizeWorkspaceItems([], {}, {}).items, []);
	assert.deepEqual(organizeWorkspaceItems(undefined, undefined, undefined).items, []);
});

test("设置规范化：缺省全开、7 天、紧凑布局开，天数夹在 1–365", () => {
	assert.deepEqual(normalizeSettings(null), {
		autoOrder: true,
		idleCollection: true,
		idleDays: 7,
		compactPanels: true
	});
	assert.equal(normalizeSettings({ idleDays: 0 }).idleDays, 7);
	assert.equal(normalizeSettings({ idleDays: 999 }).idleDays, 365);
	assert.equal(normalizeSettings({ idleDays: 2.4 }).idleDays, 2);
	assert.equal(normalizeSettings({ idleDays: "14" }).idleDays, 14);
	assert.equal(normalizeSettings({ autoOrder: false, idleCollection: false }).idleCollection, false);
	assert.equal(normalizeSettings({ compactPanels: false }).compactPanels, false);
	assert.equal(normalizeSettings({ compactPanels: "yes" }).compactPanels, true);
	/* 旧版本的合集折叠偏好不再属于设置，读到时直接丢弃。 */
	assert.equal("collectionCollapsed" in normalizeSettings({ collectionCollapsed: false }), false);
});

test("Tab 规范化：只认 active / idle，其余回落「工作区」", () => {
	assert.equal(normalizeTab("idle"), "idle");
	assert.equal(normalizeTab("active"), "active");
	assert.equal(normalizeTab("nope"), "active");
	assert.equal(normalizeTab(null), "active");
	assert.equal(normalizeTab(undefined), "active");
	assert.equal(normalizeTab(42), "active");
});

test("置顶集合规范化：去空、去重、保序", () => {
	assert.deepEqual(normalizePinned(["a", " a ", "", null, "b", "a"]), ["a", "b"]);
	assert.deepEqual(normalizePinned("nope"), []);
});

test("面板顺序规范化：丢弃消失的、追加新的、去重、不断用户已有顺序", () => {
	/* 用户拖过：c 在最前；a 已卸载（不再存在）；d 是刚装的新插件。 */
	assert.deepEqual(normalizePanelOrder(["c", "a", "b"], ["b", "c", "d"]), ["c", "b", "d"]);
	/* 重复 id 只留第一次出现的那份。 */
	assert.deepEqual(normalizePanelOrder(["b", "b", "a"], ["a", "b"]), ["b", "a"]);
	/* 没有保存过顺序：跟随宿主渲染顺序。 */
	assert.deepEqual(normalizePanelOrder([], ["a", "b"]), ["a", "b"]);
	/* 宿主还没渲染（可用集合为空）：原样保留保存值，绝不清空用户数据。 */
	assert.deepEqual(normalizePanelOrder(["b", "a"], []), ["b", "a"]);
	/* 脏数据不抛错。 */
	assert.deepEqual(normalizePanelOrder(null, ["a"]), ["a"]);
	assert.deepEqual(normalizePanelOrder(["a"], null), ["a"]);
});

test("识别官方 WorkspaceBrowser，且拒绝自己的包装", () => {
	function WorkspaceBrowser() {}
	assert.equal(plugin.__test.isWorkspaceBrowser(WorkspaceBrowser), true);
	const wrapper = function WorkspaceBrowserOrganizer() {};
	wrapper.__dshWorkspaceOrganizer = true;
	assert.equal(plugin.__test.isWorkspaceBrowser(wrapper), false);
	assert.equal(plugin.__test.isWorkspaceBrowser(null), false);
	assert.equal(plugin.__test.isWorkspaceBrowser(() => {}), false);
});

test("闲置工作区归入哪个 Tab：置顶不因闲置被藏起来", () => {
	const byId = {
		"s-live": session(daysAgo(1)),
		"s-idle": session(daysAgo(40)),
		"s-pinnedIdle": session(daysAgo(40))
	};
	const items = [workspace("live", ["s-live"]), workspace("idle", ["s-idle"]), workspace("pin", ["s-pinnedIdle"])];
	const result = organizeWorkspaceItems(items, byId, { pinned: ["pin"], idleMs: 7 * DAY, now: NOW });
	/* 置顶的就算 40 天没动也不进 idleIds，所以它永远留在「工作区」Tab。 */
	assert.deepEqual([...result.idleIds], ["idle"]);
	assert.deepEqual(result.items.map((item) => item.workspaceId), ["pin", "live", "idle"]);
});
