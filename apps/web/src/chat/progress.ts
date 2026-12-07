import type { ToolBlock } from "./model.ts";

/**
 * 한 턴의 트랙: 그 턴의 도구 호출 전부, 사용자가 이미 다음 턴으로 넘어갔는지(`closed`), 그리고 스레드가 아직 그
 * 턴을 돌리고 있는지(`live`). `live`인 턴에서만 "도는 호출"이 트랙을 붙잡는다 — 중단으로 결과가 끝내 오지 않은
 * 호출이 남은 지난 턴은 그냥 지나간 것이므로 줄을 남겨야 한다.
 */
export type ProgressRun = { members: ToolBlock[]; closed: boolean; live: boolean };

/**
 * 로드맵 진행 행의 런 묶음 (TUI roadmap 모드와 같은 규칙): 한 턴의 도구 호출 전부를 하나의 트랙으로 묶는다.
 * 도구 사이의 생각·답변·알림은 트랙을 끊지 않는다 — 진행 보기는 개별 호출을 나열하지 않는다. 턴을 시작하는 것은
 * 사용자 메시지와 호스트 깨움(`nudge`: 서브에이전트 완료·예약 깨움)이다. 둘 다 사용자 턴과 같은 경계로 본다.
 * `lastRunClosed`는 마지막 런을 닫힌 것으로 볼지: 스레드에 진행 중인 런이 없으면 그 턴은 이미 끝났으므로, 중단으로
 * 실행되지 못한 pending 호출이 남아도 행이 영영 나오지 않는 일은 없어야 한다.
 * 반환 맵은 런의 머리 도구 id → 런 전체, 머리가 아닌 도구 id → 빈 런.
 */
export function buildProgressRuns(order: readonly string[], blocks: ReadonlyMap<string, { kind: string; streaming?: boolean } | undefined>, live = false): Map<string, ProgressRun> {
	const map = new Map<string, ProgressRun>();
	let run: ToolBlock[] = [];
	let last: ProgressRun | undefined;
	const flush = (closed: boolean) => {
		if (!run.length) return;
		const record: ProgressRun = { members: run, closed, live: false };
		for (const [index, member] of run.entries()) map.set(member.id, index === 0 ? record : { members: [], closed, live: false });
		last = record;
		run = [];
	};
	for (const id of order) {
		const block = blocks.get(id);
		if (block?.kind === "tool") {
			run.push(block as ToolBlock);
			continue;
		}
		if (block?.kind === "user" || block?.kind === "nudge") flush(true);
	}
	flush(!live);
	// 스레드가 아직 돌리는 턴은 마지막 하나뿐이다.
	if (live && last !== undefined) last.live = true;
	return map;
}

/** 로드맵 트랙이 숨기지 않는 상태: 실패와 취소는 끝나고 나서도 보인다. */
export const hiddenInRunning = (block: ToolBlock): boolean => block.status === "done" || block.status === "cancelled";

/** 호출 하나가 끝났는가: 로드맵 트랙은 턴의 모든 호출이 이 상태가 되면 처음 나타난다. */
export const turnSettled = (block: ToolBlock): boolean => block.status === "done" || block.status === "error" || block.status === "cancelled";

/**
 * 이 턴이 한 번이라도 끝났는가 (TUI의 turnFinished와 같은 규칙): 도는 호출이 없고, 모든 호출이 끝났거나 사용자가
 * 이미 다음 턴으로 넘어갔으면(`closed`) 참이다 — 중단으로 실행되지 못한 pending 호출이 남아도 그 턴을 통째로
 * 삼키지 않는다. 도는 호출이 있으면 steer로 프롬프트가 끼어들었더라도 그 턴은 열려 있다: 사용자가 지켜보는
 * 그 호출이 끝날 때 트랙이 나타난다(한 번 나타난 트랙은 이후 사라지지 않는다 — Transcript의 shownRuns).
 */
export const runSettled = (run: ProgressRun): boolean =>
	run.members.length > 0 && (run.closed || run.members.every(turnSettled)) && !(run.live && run.members.some((m) => m.status === "running"));

/** 힌트 바의 Ctrl+G 라벨: 지금 화면의 모드 이름(다음 모드가 아니다). */
export const progressHint = (mode: "standard" | "running" | "roadmap"): string =>
	mode === "standard" ? "All tools" : mode === "running" ? "Running tools" : "Roadmap";

/** Ctrl+G 사이클: 기본 → 실행 중만 → 로드맵 → 기본. */
export function nextToolProgress(current: "standard" | "running" | "roadmap"): "standard" | "running" | "roadmap" {
	return current === "standard" ? "running" : current === "running" ? "roadmap" : "standard";
}
