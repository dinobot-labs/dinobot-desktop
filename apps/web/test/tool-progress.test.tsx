import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolProgressRow } from "../src/chat/blocks.tsx";
import type { ToolBlock } from "../src/chat/model.ts";
import { buildProgressRuns, hiddenInRunning, nextToolProgress, runSettled, turnSettled } from "../src/chat/progress.ts";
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
		[first.id, first], [settled.id, settled], [middle.id, middle], [live.id, live], [last.id, last], ["a1", prose],
	]);
	const runs = buildProgressRuns(order, blocks);
	// 생각·답변은 트랙을 끊지 않는다; user만 새 턴의 트랙을 시작한다.
	expect(runs.get(first.id)).toEqual([first, middle, last]);
	expect(runs.get(middle.id)).toEqual([]);
	expect(runs.get(last.id)).toEqual([]);
	expect(runs.has("user-1")).toBe(false);
});

test("로드맵 트랙은 턴의 모든 호출이 끝났을 때만 그린다", () => {
	expect(turnSettled(tool("done"))).toBe(true);
	expect(turnSettled(tool("error"))).toBe(true);
	expect(turnSettled(tool("cancelled"))).toBe(true);
	expect(turnSettled(tool("running"))).toBe(false);
	expect(turnSettled(tool("pending"))).toBe(false);
	// Transcript가 행을 그리는 조건 그대로: 하나라도 도는 중이면 그 턴은 줄을 남기지 않는다.
	const running = tool("running", "bash", { command: "sleep 5" });
	expect(runSettled([tool("done", "bash", { command: "ls" }), running])).toBe(false);
	running.status = "done";
	expect(runSettled([tool("done", "bash", { command: "ls" }), running])).toBe(true);
	expect(runSettled([])).toBe(false);
});

test("로드맵 행은 트랙·완료 카운트·단계 요약을 한 행에 보여 준다", () => {
	const members = [tool("done"), tool("done"), tool("error", "bash", { command: "exit 1" }), tool("cancelled", "read", { path: "src/tui/screen.ts" })];
	const html = renderToStaticMarkup(<ToolProgressRow members={members} version={1} />);
	expect(html).toContain("2/4");
	expect(html).toContain("1 실패");
	// 실패한 호출의 요약이 대표 단계로 남는다.
	expect(html).toContain("exit 1");
});

test("로드맵 행은 끝난 런에서 마지막 단계 요약을 남긴다", () => {
	const members = [tool("done", "bash", { command: "ls" }), tool("done", "read", { path: "README.md" })];
	const html = renderToStaticMarkup(<ToolProgressRow members={members} version={1} />);
	expect(html).toContain("2/2");
	expect(html).toContain("README.md");
});
