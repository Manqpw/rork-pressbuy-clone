import { CHAIN_WINDOW_MS, CHAIN_WINDOW_SEC, type ContentState, type Phase } from "../types/contracts.js";
import type { Clock } from "../types/ports.js";
import { systemClock } from "../types/ports.js";
import { buildLiveActivityRequest, type ApnsSender } from "../apns/apns.js";

export { CHAIN_WINDOW_MS, CHAIN_WINDOW_SEC };
export const ROTATION_SETTLE_MS = 350;

export interface RotationState {
  readonly runID: string;
  readonly phase: Phase;
  readonly chainGeneration: number;
  readonly chainWindowStartedAtMs: number;
  readonly chainWindowEndsAtEpochSec: number | null;
  readonly activityPushToken: string | null;
  readonly pushToStartToken: string | null;
  readonly livePinningEnabled: boolean;
  readonly thumbnailFilename: string;
  readonly contentState: ContentState;
}

export type RotationStatePatch = Partial<Omit<RotationState, "runID">>;

/** Narrow store port; compareAndSetState is the compare-and-set on chainGeneration. */
export interface RotationStore {
  getState(runID: string): Promise<RotationState | null>;
  compareAndSetState(runID: string, expectedGeneration: number, patch: RotationStatePatch): Promise<boolean>;
}

export type RotationTickResult =
  | { readonly kind: "rotated"; readonly runID: string; readonly fromGeneration: number; readonly toGeneration: number; readonly previousActivityPushToken: string | null; readonly nextWindowEndsAtEpochSec: number }
  | { readonly kind: "not_due"; readonly runID: string; readonly nextRotationAtMs: number }
  | { readonly kind: "paused"; readonly runID: string }
  | { readonly kind: "not_active"; readonly runID: string; readonly phase: Phase }
  | { readonly kind: "already_rotated"; readonly runID: string }
  | { readonly kind: "not_found"; readonly runID: string };

const ROTATABLE: ReadonlySet<string> = new Set(["purchased", "shipped"]);

export function nextRotationAtMs(state: RotationState): number | null {
  if (!ROTATABLE.has(state.phase) || !state.livePinningEnabled) return null;
  return state.chainWindowStartedAtMs + CHAIN_WINDOW_MS;
}
export function isRotationDue(state: RotationState, nowMs: number): boolean {
  const due = nextRotationAtMs(state);
  return due !== null && nowMs >= due;
}

export interface ActivityRotationSchedulerDeps {
  readonly store: RotationStore;
  readonly apns: ApnsSender;
  readonly clock?: Clock;
  readonly settleMs?: number;
}

export class ActivityRotationScheduler {
  private readonly store: RotationStore;
  private readonly apns: ApnsSender;
  private readonly clock: Clock;
  private readonly settleMs: number;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(deps: ActivityRotationSchedulerDeps) {
    this.store = deps.store;
    this.apns = deps.apns;
    this.clock = deps.clock ?? systemClock;
    this.settleMs = deps.settleMs ?? ROTATION_SETTLE_MS;
  }

  private withLock<T>(runID: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(runID) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.locks.set(runID, run.then(() => undefined, () => undefined));
    return run;
  }

  async tick(runID: string): Promise<RotationTickResult> {
    return this.withLock(runID, async () => {
      const state = await this.store.getState(runID);
      if (state === null) return { kind: "not_found", runID };
      if (!state.livePinningEnabled) return { kind: "paused", runID };
      if (!ROTATABLE.has(state.phase)) return { kind: "not_active", runID, phase: state.phase };
      const now = this.clock.nowMs();
      const dueAt = state.chainWindowStartedAtMs + CHAIN_WINDOW_MS;
      if (now < dueAt) return { kind: "not_due", runID, nextRotationAtMs: dueAt };
      const nextStartMs = dueAt;
      const nextEndsAtSec = Math.floor(nextStartMs / 1000) + CHAIN_WINDOW_SEC;
      const claimed = await this.store.compareAndSetState(runID, state.chainGeneration, {
        chainGeneration: state.chainGeneration + 1,
        chainWindowStartedAtMs: nextStartMs,
        chainWindowEndsAtEpochSec: nextEndsAtSec,
        activityPushToken: null,
      });
      if (!claimed) return { kind: "already_rotated", runID };
      const nowSec = Math.floor(this.clock.nowMs() / 1000);
      if (state.activityPushToken !== null) {
        await this.apns.sendBuilt(buildLiveActivityRequest({
          event: "end", token: state.activityPushToken, contentState: state.contentState,
          priority: 5, dismissalDateEpochSec: nowSec, nowEpochSec: nowSec,
        }));
      }
      await this.clock.sleepMs(this.settleMs);
      if (state.pushToStartToken !== null) {
        const nextState: ContentState = { ...state.contentState, chainWindowEndsAt: nextEndsAtSec };
        await this.apns.sendBuilt(buildLiveActivityRequest({
          event: "start", token: state.pushToStartToken, contentState: nextState,
          attributes: { runID: state.runID, chainGeneration: state.chainGeneration + 1, thumbnailFilename: state.thumbnailFilename },
          priority: 5, nowEpochSec: Math.floor(this.clock.nowMs() / 1000),
        }));
      }
      return { kind: "rotated", runID, fromGeneration: state.chainGeneration, toGeneration: state.chainGeneration + 1, previousActivityPushToken: state.activityPushToken, nextWindowEndsAtEpochSec: nextEndsAtSec };
    });
  }

  async pause(runID: string): Promise<RotationTickResult | { readonly kind: "paused"; readonly runID: string }> {
    return this.withLock(runID, async () => {
      const state = await this.store.getState(runID);
      if (state === null) return { kind: "not_found", runID };
      const ok = await this.store.compareAndSetState(runID, state.chainGeneration, { livePinningEnabled: false });
      return ok ? { kind: "paused" as const, runID } : { kind: "already_rotated" as const, runID };
    });
  }

  async resume(runID: string): Promise<RotationTickResult> {
    return this.withLock(runID, async () => {
      const state = await this.store.getState(runID);
      if (state === null) return { kind: "not_found", runID };
      const now = this.clock.nowMs();
      const ok = await this.store.compareAndSetState(runID, state.chainGeneration, {
        livePinningEnabled: true,
        chainWindowStartedAtMs: now,
        chainWindowEndsAtEpochSec: Math.floor(now / 1000) + CHAIN_WINDOW_SEC,
      });
      if (!ok) return { kind: "already_rotated", runID };
      return { kind: "not_due", runID, nextRotationAtMs: now + CHAIN_WINDOW_MS };
    });
  }
}

export function createActivityRotationScheduler(deps: ActivityRotationSchedulerDeps): ActivityRotationScheduler {
  return new ActivityRotationScheduler(deps);
}
