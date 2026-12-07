import { derive, indexRoutesBySink } from './engine';
import type { CellId, CommittedRoute, GameState, NormalizedLevel } from './types';

export const SAVE_SCHEMA_VERSION = 2 as const;

interface SaveEnvelope {
  schemaVersion: 1 | typeof SAVE_SCHEMA_VERSION;
  state: GameState;
}

function isCell(level: NormalizedLevel, value: unknown): value is CellId {
  return typeof value === 'string' && level.adjacency.has(value as CellId);
}

function isRoute(level: NormalizedLevel, value: unknown, committed: boolean): value is CommittedRoute {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CommittedRoute>;
  if (typeof candidate.id !== 'string' || typeof candidate.sourceId !== 'string') return false;
  if (!Array.isArray(candidate.cells) || candidate.cells.length === 0 || !candidate.cells.every((cell) => isCell(level, cell))) {
    return false;
  }
  if (!level.sourceById.has(candidate.sourceId)) return false;
  return !committed || (typeof candidate.sinkId === 'string' && level.sinkById.has(candidate.sinkId));
}

export function serializeGameState(state: GameState): string {
  const envelope: SaveEnvelope = { schemaVersion: SAVE_SCHEMA_VERSION, state };
  return JSON.stringify(envelope);
}

export function restoreGameState(level: NormalizedLevel, serialized: string): GameState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const envelope = parsed as Partial<SaveEnvelope>;
  if ((envelope.schemaVersion !== 1 && envelope.schemaVersion !== SAVE_SCHEMA_VERSION) || !envelope.state) return null;
  const state = envelope.state as Partial<GameState>;
  if (state.levelId !== level.id || !isCell(level, state.playerCell)) return null;
  if (!['navigation', 'routing', 'victory'].includes(String(state.phase))) return null;
  if (!Array.isArray(state.committedRoutes) || !state.committedRoutes.every((route) => isRoute(level, route, true))) return null;
  if (!Array.isArray(state.redoStack) || !state.redoStack.every((route) => isRoute(level, route, true))) return null;
  if (state.activeRoute !== null && !isRoute(level, state.activeRoute, false)) return null;
  if (!Number.isSafeInteger(state.nextRouteSequence) || Number(state.nextRouteSequence) < 1) return null;

  const committedRoutes = state.committedRoutes as readonly CommittedRoute[];
  const usedSourceIds = committedRoutes.map((route) => route.sourceId);
  const allRoutes = [...committedRoutes, ...(state.redoStack as readonly CommittedRoute[])];
  if (state.activeRoute) allRoutes.push(state.activeRoute as CommittedRoute);
  const highestSequence = allRoutes.reduce((highest, route) => {
    const match = /^route-(\d+)$/.exec(route.id);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  const restored: GameState = {
    levelId: state.levelId,
    phase: state.phase as GameState['phase'],
    playerCell: state.playerCell,
    activeRoute: state.activeRoute as GameState['activeRoute'],
    committedRoutes,
    redoStack: state.redoStack as readonly CommittedRoute[],
    usedSourceIds,
    sinkRouteIdsById: indexRoutesBySink(committedRoutes),
    nextRouteSequence: Math.max(Number(state.nextRouteSequence), highestSequence + 1),
  };
  const preview = derive(level, restored).preview;
  if (!preview.valid) return null;
  const shouldBeVictory = derive(level, { ...restored, phase: 'navigation' }).won;
  if ((restored.phase === 'victory') !== shouldBeVictory) return null;
  if ((restored.activeRoute === null) !== (restored.phase !== 'routing')) return null;
  return restored;
}
