import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolProgressRow } from "../src/chat/blocks.tsx";
import type { ToolBlock } from "../src/chat/model.ts";
import { buildProgressRuns, hiddenInRunning, nextToolProgress, progressHint, runSettled, turnSettled } from "../src/chat/progress.ts";
import { loadSettings, normalizeToolProgress } from "../src/lib/settings.ts";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let saved: Map<string, string>;
beforeEach(() => {
	saved = new Map();
	Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
		getItem: (key: string) => saved.get(key) ?? null,
		setItem: (key: string, value: string) => { saved.set(key, value); },
	} });
});
afterEach(() => {
	if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
	else Reflect.deleteProperty(globalThis, "localStorage");
});

let ids = 0;
const tool = (status: ToolBlock["status"], name = "bash", args: Record<string, unknown> = { command: "pwd" }): ToolBlock =>
	({ kind: "tool", id: `c${++ids}`, version: 1, name, args, status, output: "", startedAt: 1, endedAt: status === "running" ? undefined : 2 }) as ToolBlock;
const thinking = (streaming = false) => ({ kind: "thinking", id: `t${++ids}`, version: 1, text: "plan", startedAt: 1, endedAt: streaming ? undefined : 2, streaming }) as { kind: string; streaming?: boolean; id: string };

test("Ctrl+G 사이클은 기본 → 실행 중만 → 로드맵 → 기본으로 순환한다", () => {
	let mode = nextToolProgress("standard");
	expect(mode).toBe("running");
	mode = nextToolProgress(mode);
	expect(mode).toBe("roadmap");
	mode = nextToolProgress(mode);
	expect(mode).toBe("standard");
});

test("설정은 저장된 진행 모드를 검증해 보관하고 기본값은 standard다", () => {
	expect(normalizeToolProgress("roadmap")).toBe("roadmap");
	expect(normalizeToolProgress("running")).toBe("running");
	for (const bad of ["compact", "3", null, undefined, true]) expect(normalizeToolProgress(bad as never)).toBe("standard");
	saved.delete("dn-settings");
	expect(loadSettings().toolsProgress).toBe("standard");
	saved.set("dn-settings", JSON.stringify({ toolsProgress: "roadmap" }));
	expect(loadSettings().toolsProgress).toBe("roadmap");
	saved.set("dn-settings", JSON.stringify({ toolsProgress: "nonsense" }));
	expect(loadSettings().toolsProgress).toBe("standard");
});

test("실행 중만 모드는 완료·취소된 호출을 숨기고 실패는 남긴다", () => {
	expect(hiddenInRunning(tool("done"))).toBe(true);
	expect(hiddenInRunning(tool("cancelled"))).toBe(true);
	expect(hiddenInRunning(tool("error"))).toBe(false);
	expect(hiddenInRunning(tool("running"))).toBe(false);
	expect(hiddenInRunning(tool("pending"))).toBe(false);
});

test("로드맵 런은 한 턴의 도구를 하나로 묶고 생각·답변은 트랙을 끊지 않는다", () => {
	const first = tool("done");
	const middle = tool("running", "read", { path: "src/a.ts" });
	const last = tool("error", "bash", { command: "exit 1" });
	const settled = thinking(false);
	const live = thinking(true);
	const prose = { kind: "agent", id: "a1" };
	const order = [first.id, settled.id, "a1", middle.id, live.id, last.id, "user-1"];
	const blocks = new Map<string, { kind: string; streaming?: boolean } | undefined>([
		[first.id, first], [settled.id, settled], [middle.id, middle], [live.id, live], [last.id, last], ["a1", prose], ["user-1", { kind: "user" }],
	]);
	const runs = buildProgressRuns(order, blocks);
	// 생각·답변은 트랙을 끊지 않는다; user만 새 턴의 트랙을 시작한다.
	expect(runs.get(first.id)?.members).toEqual([first, middle, last]);
	expect(runs.get(middle.id)?.members).toEqual([]);
	expect(runs.get(last.id)?.members).toEqual([]);
	expect(runs.has("user-1")).toBe(false);
	// user 뒤에 정리된 런은 closed, 트랜스크립트 끝의 런은 아직 열려 있다(도는 턴일 수 있다).
	expect(runs.get(first.id)?.closed).toBe(true);
});

test("로드맵 트랙은 턴의 모든 호출이 끝났을 때만 그린다", () => {
	expect(turnSettled(tool("done"))).toBe(true);
	expect(turnSettled(tool("error"))).toBe(true);
	expect(turnSettled(tool("cancelled"))).toBe(true);
	expect(turnSettled(tool("running"))).toBe(false);
	expect(turnSettled(tool("pending"))).toBe(false);
	// Transcript가 행을 그리는 조건 그대로: 끝난 턴(또는 사용자가 넘어간 턴)만 줄을 남긴다.
	const running = tool("running", "bash", { command: "sleep 5" });
	const done = tool("done", "bash", { command: "ls" });
	expect(runSettled({ members: [done, running], closed: false, live: true })).toBe(false);
	// 도는 호출이 남아 있으면 steer로 프롬프트가 끼어들었어도 그 턴은 열려 있다(한 번 나타난 트랙은 sticky로 유지).
	expect(runSettled({ members: [done, running], closed: true, live: true })).toBe(false);
	running.status = "done";
	expect(runSettled({ members: [done, running], closed: false, live: true })).toBe(true);
	expect(runSettled({ members: [], closed: false, live: false })).toBe(false);
	// 중단으로 실행되지 못한 pending 호출이 남아도, 사용자가 다음 턴으로 넘어간 런은 끝난 것으로 본다.
	const skipped = tool("pending", "bash", { command: "echo skipped" });
	expect(runSettled({ members: [done, skipped], closed: false, live: true })).toBe(false);
	expect(runSettled({ members: [done, skipped], closed: true, live: true })).toBe(true);
});

test("로드맵 행은 트랙·완료 카운트·단계 요약을 한 행에 보여 준다", () => {
	const members = [tool("done"), tool("done"), tool("error", "bash", { command: "exit 1" }), tool("cancelled", "read", { path: "src/tui/screen.ts" })];
	const html = renderToStaticMarkup(<ToolProgressRow members={members} version={1} />);
	expect(html).toContain("2/4");
	expect(html).toContain("1 실패");
	// 실패한 호출의 요약이 대표 단계로 남는다.
	expect(html).toContain("exit 1");
	// 트랙의 마크도 그 상태를 그대로 보여 준다: 실패는 failed(빨강), 취소는 skipped, 완료는 done.
	expect(html).toContain('data-status="failed"');
	expect(html).toContain('data-status="skipped"');
	expect(html).toContain('data-status="done"');
});

test("로드맵 행은 끝난 런에서 마지막 단계 요약을 남긴다", () => {
	const members = [tool("done", "bash", { command: "ls" }), tool("done", "read", { path: "README.md" })];
	const html = renderToStaticMarkup(<ToolProgressRow members={members} version={1} />);
	expect(html).toContain("2/2");
	expect(html).toContain("README.md");
});

test("런이 끝난 턴에 running 잔여가 있어도 그 트랙은 나타난다", () => {
	// 중단으로 결과가 끝내 오지 않으면 호출이 running인 채 턴이 끝난다: 지난 턴이므로 줄을 남긴다.
	const stuck = tool("running", "bash", { command: "sleep 999" });
	// 스레드가 그 턴을 아직 돌리고 있으면(live) 그 호출을 지켜보는 중이라 트랙을 붙잡는다.
	expect(runSettled({ members: [stuck], closed: false, live: true })).toBe(false);
	// 런이 끝나 idle이 되면 같은 호출은 이력이다.
	expect(runSettled({ members: [stuck], closed: true, live: false })).toBe(true);
});

test("호스트 깨움(nudge)도 다음 턴의 트랙을 시작한다", () => {
	// 서브에이전트 완료 깨움은 사용자 메시지 없이 새 턴을 연다: 두 턴이 한 트랙으로 합쳐지면 안 된다.
	const call = (id: string) => ({ ...tool("done"), id, callId: id });
	const blocks = new Map<string, { kind: string } | undefined>([
		["t1", call("t1")],
		["n1", { kind: "nudge" }],
		["t2", call("t2")],
		["t3", call("t3")],
	]);
	const runs = buildProgressRuns(["t1", "n1", "t2", "t3"], blocks);
	expect(runs.get("t1")?.members.map((m) => m.id)).toEqual(["t1"]);
	expect(runs.get("t1")?.closed).toBe(true);
	expect(runs.get("t2")?.members.map((m) => m.id)).toEqual(["t2", "t3"]);
});

test("스레드가 유휴면 마지막 런은 닫힌 것으로 본다", () => {
	// 중단으로 pending 호출이 남아도, 진행 중인 런이 없으면 그 턴은 끝난 것이므로 행이 나와야 한다.
	const skipped = { ...tool("pending", "bash", { command: "echo skipped" }), id: "k1", callId: "k1" };
	const blocks = new Map<string, { kind: string } | undefined>([["k1", skipped]]);
	const running = buildProgressRuns(["k1"], blocks, true).get("k1");
	expect(running?.closed).toBe(false);
	expect(running?.live).toBe(true);
	const idle = buildProgressRuns(["k1"], blocks).get("k1");
	expect(idle?.closed).toBe(true);
	expect(idle?.live).toBe(false);
	// 유휴(닫힘)면 끝나지 않은 호출이 있어도 그 턴은 행을 남긴다.
	expect(runSettled({ members: [skipped], closed: idle?.closed ?? false, live: idle?.live ?? false })).toBe(true);
});

test("힌트 바 라벨은 지금 화면의 진행 모드를 이름으로 보여 준다", () => {
	// 다음 모드가 아니라 현재 모드: 'Roadmap'을 보고 있으면 실제로 로드맵 보기다.
	expect(progressHint("standard")).toBe("All tools");
	expect(progressHint("running")).toBe("Running tools");
	expect(progressHint("roadmap")).toBe("Roadmap");
});
