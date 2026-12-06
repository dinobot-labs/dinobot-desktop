import type { ToolBlock } from "./model.ts";

/** 한 턴의 트랙: 그 턴의 도구 호출 전부와, 사용자가 이미 다음 턴으로 넘어갔는지(`closed`). */
export type ProgressRun = { members: ToolBlock[]; closed: boolean };

/**
 * 로드맵 진행 행의 런 묶음 (TUI roadmap 모드와 같은 규칙): 한 턴의 도구 호출 전부를 하나의 트랙으로 묶는다.
 * 도구 사이의 생각·답변·알림은 트랙을 끊지 않는다 — 진행 보기는 개별 호출을 나열하지 않는다. 사용자 메시지만
 * 다음 턴의 트랙을 시작한다. 반환 맵은 런의 머리 도구 id → 런 전체, 머리가 아닌 도구 id → 빈 런.
 */
export function buildProgressRuns(order: readonly string[], blocks: ReadonlyMap<string, { kind: string; streaming?: boolean } | undefined>): Map<string, ProgressRun> {
	const map = new Map<string, ProgressRun>();
	let run: ToolBlock[] = [];
	const flush = (closed: boolean) => {
		if (!run.length) return;
		const record = { members: run, closed };
		for (const [index, member] of run.entries()) map.set(member.id, index === 0 ? record : { members: [], closed });
		run = [];
	};
	for (const id of order) {
		const block = blocks.get(id);
		if (block?.kind === "tool") {
			run.push(block as ToolBlock);
			continue;
		}
		if (block?.kind === "user") flush(true);
	}
	flush(false);
	return map;
}

/** 로드맵 트랙이 숨기지 않는 상태: 실패와 취소는 끝나고 나서도 보인다. */
export const hiddenInRunning = (block: ToolBlock): boolean => block.status === "done" || block.status === "cancelled";

/** 턴의 모든 호출이 끝났는가: 로드맵 트랙은 이때만 그린다(도는 턴은 줄을 남기지 않는다). */
export const turnSettled = (block: ToolBlock): boolean => block.status === "done" || block.status === "error" || block.status === "cancelled";

/**
 * 이 런이 로드맵 행을 남기는가 (TUI의 renderRoadmap과 같은 규칙): 실행 중인 호출이 없고, 모든 호출이 끝났거나
 * 사용자가 이미 다음 턴으로 넘어간(`closed`) 턴이면 한 줄이 된다 — 중단으로 실행되지 못한 pending 호출이
 * 남아도 그 턴을 통째로 삼키지 않는다.
 */
export const runSettled = (run: ProgressRun): boolean =>
	run.members.length > 0 && !run.members.some((m) => m.status === "running") && (run.closed || run.members.every(turnSettled));

/** 힌트 바의 Ctrl+G 라벨: 지금 화면의 모드 이름(다음 모드가 아니다). */
export const progressHint = (mode: "standard" | "running" | "roadmap"): string =>
	mode === "standard" ? "All tools" : mode === "running" ? "Running tools" : "Roadmap";

/** Ctrl+G 사이클: 기본 → 실행 중만 → 로드맵 → 기본. */
export function nextToolProgress(current: "standard" | "running" | "roadmap"): "standard" | "running" | "roadmap" {
	return current === "standard" ? "running" : current === "running" ? "roadmap" : "standard";
}
