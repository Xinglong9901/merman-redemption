import { describe, expect, it } from 'vitest';
import { createInitialState, derive, deriveRoutes, expandStraightPath, reduce, satisfies } from './engine';
import { COLOR_MASK, FIRST_LEVEL_NORMALIZED, cellId, normalizeLevel } from './level';
import { restoreGameState, serializeGameState } from './persistence';
import type { CellId, CommittedRoute, GameAction, GameState, LevelDefinitionV1 } from './types';

const level = FIRST_LEVEL_NORMALIZED;

const dispatch = (state: GameState, action: GameAction): GameState => {
  const result = reduce(level, state, action);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.state;
};

function navigate(state: GameState, target: CellId): GameState {
  if (state.playerCell === target) return state;
  const queue: CellId[] = [state.playerCell];
  const previous = new Map<CellId, CellId | null>([[state.playerCell, null]]);
  while (queue.length) {
    const current = queue.shift()!;
    for (const neighbor of level.adjacency.get(current) ?? []) {
      if (previous.has(neighbor)) continue;
      previous.set(neighbor, current);
      queue.push(neighbor);
    }
  }
  if (!previous.has(target)) throw new Error(`No navigation path to ${target}.`);
  const path: CellId[] = [];
  for (let current: CellId | null = target; current && current !== state.playerCell; current = previous.get(current) ?? null) {
    path.push(current);
  }
  path.reverse();
  return path.reduce((candidate, cell) => dispatch(candidate, { type: 'MoveOne', to: cell }), state);
}

const GOLDEN = [
  { source: 'source_r_bottom', sink: 'sink_r_bottom', cells: ['6,0','6,1','6,2','6,3','6,4','6,5'] },
  { source: 'source_y_bottom', sink: 'sink_y_top', cells: ['6,6','5,6','4,6','4,5','3,5','3,6','3,7','2,7','2,6','2,5','1,5','0,5'] },
  { source: 'source_b_top', sink: 'sink_b_middle', cells: ['1,4','1,3','1,2','2,2','3,2','4,2'] },
  { source: 'source_y_top', sink: 'sink_g_upper', cells: ['0,2','1,2','1,1'] },
  { source: 'source_b_left', sink: 'sink_g_lower', cells: ['3,1','4,1','4,2','3,2'] },
] as const;

function drawRoute(state: GameState, route: (typeof GOLDEN)[number]): GameState {
  state = navigate(state, route.cells[0] as CellId);
  state = dispatch(state, { type: 'StartRoute', sourceId: route.source });
  for (const cell of route.cells.slice(1)) state = dispatch(state, { type: 'MoveOne', to: cell as CellId });
  return dispatch(state, { type: 'CommitAtSink', sinkId: route.sink });
}

describe('level topology', () => {
  it('contains the original 28 required cells and five endpoints', () => {
    expect(level.requiredCells.size).toBe(28);
    expect(level.sources).toHaveLength(5);
    expect(level.sinks).toHaveLength(5);
    expect(level.adjacency.get('7,0')).toEqual(new Set(['6,0']));
  });

  it('rejects jumping across the void between [0,2] and [0,5]', () => {
    const result = expandStraightPath(level, '0,2', '0,5');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('PATH_BLOCKED');
  });

  it('expands a continuous straight line', () => {
    expect(expandStraightPath(level, '6,0', '6,5')).toEqual({
      ok: true,
      cells: ['6,1', '6,2', '6,3', '6,4', '6,5'],
    });
  });
});

describe('color propagation', () => {
  it('uses idempotent RYB bitmasks and containment at sinks', () => {
    expect(COLOR_MASK.R | COLOR_MASK.Y).toBe(COLOR_MASK.O);
    expect(COLOR_MASK.R | COLOR_MASK.B).toBe(COLOR_MASK.P);
    expect(COLOR_MASK.Y | COLOR_MASK.B).toBe(COLOR_MASK.G);
    expect(COLOR_MASK.B | COLOR_MASK.G).toBe(COLOR_MASK.G);
    expect(satisfies(COLOR_MASK.G, COLOR_MASK.B)).toBe(true);
    expect(satisfies(COLOR_MASK.B, COLOR_MASK.G)).toBe(false);
  });

  it('rejects a three-primary merge anywhere downstream', () => {
    const tiny: LevelDefinitionV1 = {
      schemaVersion: 1,
      id: 'triple-test',
      ruleset: 'ryb-flow-v1',
      grid: { rows: 2, cols: 3, routeMask: ['.##', '###'], stagingCell: [0, 0], stagingLinks: [[0, 1]] },
      sources: [
        { id: 'r', at: [1, 0], color: 'R' },
        { id: 'y', at: [0, 1], color: 'Y' },
        { id: 'b', at: [0, 2], color: 'B' },
      ],
      sinks: [],
    };
    const tinyLevel = normalizeLevel(tiny);
    const board = deriveRoutes(tinyLevel, [
      { id: 'r-route', sourceId: 'r', cells: ['1,0', '1,1', '1,2'] },
      { id: 'y-route', sourceId: 'y', cells: ['0,1', '1,1'] },
      { id: 'b-route', sourceId: 'b', cells: ['0,2', '1,2'] },
    ]);
    expect(board.valid).toBe(false);
    expect(board.error?.code).toBe('THREE_PRIMARY_MIX');
  });

  it('rejects a third route in one cell before color propagation', () => {
    const tiny = normalizeLevel({
      schemaVersion: 1,
      id: 'capacity-test',
      ruleset: 'ryb-flow-v1',
      grid: { rows: 3, cols: 3, routeMask: ['.##', '###', '###'], stagingCell: [0, 0], stagingLinks: [[0, 1]] },
      sources: [
        { id: 'r', at: [1, 0], color: 'R' },
        { id: 'y', at: [0, 1], color: 'Y' },
        { id: 'b', at: [1, 2], color: 'B' },
      ],
      sinks: [],
    });
    const board = deriveRoutes(tiny, [
      { id: 'r-route', sourceId: 'r', cells: ['1,0', '1,1'] },
      { id: 'y-route', sourceId: 'y', cells: ['0,1', '1,1'] },
      { id: 'b-route', sourceId: 'b', cells: ['1,2', '1,1'] },
    ]);
    expect(board.error?.code).toBe('CELL_CAPACITY');
  });
});

describe('reducer atomicity', () => {
  it('rolls back the entire straight move when a later step is blocked', () => {
    const state = navigate(createInitialState(level), '0,2');
    const result = reduce(level, state, { type: 'MoveStraight', to: '0,5' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe(state);
    expect(result.state.playerCell).toBe('0,2');
  });

  it('treats an immediate reverse step as route backtracking', () => {
    let state = navigate(createInitialState(level), '6,0');
    state = dispatch(state, { type: 'StartRoute' });
    state = dispatch(state, { type: 'MoveOne', to: '6,1' });
    state = dispatch(state, { type: 'MoveOne', to: '6,2' });
    state = dispatch(state, { type: 'MoveOne', to: '6,1' });
    expect(state.activeRoute?.cells).toEqual(['6,0', '6,1']);
  });

  it('rejects revisiting an earlier cell as a self-intersection', () => {
    let state = navigate(createInitialState(level), '6,6');
    state = dispatch(state, { type: 'StartRoute' });
    for (const cell of ['5,6', '4,6', '3,6', '3,5', '4,5'] as CellId[]) {
      state = dispatch(state, { type: 'MoveOne', to: cell });
    }
    const result = reduce(level, state, { type: 'MoveOne', to: '4,6' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SELF_INTERSECTION');
    expect(result.state).toBe(state);
  });
});

describe('sink accumulation', () => {
  it('accepts blue into a green sink, then activates it after yellow arrives', () => {
    let state = navigate(createInitialState(level), '3,1');
    state = dispatch(state, { type: 'StartRoute', sourceId: 'source_b_left' });
    state = dispatch(state, { type: 'MoveOne', to: '3,2' });
    state = dispatch(state, { type: 'CommitAtSink', sinkId: 'sink_g_lower' });

    let sink = derive(level, state).canonical.sinkStates.get('sink_g_lower')!;
    expect(sink.arriving).toBe(COLOR_MASK.B);
    expect(sink.satisfied).toBe(false);
    expect(sink.routeIds).toEqual(['route-1']);

    state = navigate(state, '0,2');
    state = dispatch(state, { type: 'StartRoute', sourceId: 'source_y_top' });
    for (const cell of ['1,2', '2,2', '3,2'] as CellId[]) {
      state = dispatch(state, { type: 'MoveOne', to: cell });
    }
    state = dispatch(state, { type: 'CommitAtSink', sinkId: 'sink_g_lower' });

    sink = derive(level, state).canonical.sinkStates.get('sink_g_lower')!;
    expect(sink.arriving).toBe(COLOR_MASK.G);
    expect(sink.satisfied).toBe(true);
    expect(sink.routeIds).toEqual(['route-1', 'route-2']);
    expect(sink.contributions.map((item) => item.terminalMask)).toEqual([COLOR_MASK.G, COLOR_MASK.G]);
    expect(state.sinkRouteIdsById.sink_g_lower).toEqual(['route-1', 'route-2']);

    state = dispatch(state, { type: 'Undo' });
    sink = derive(level, state).canonical.sinkStates.get('sink_g_lower')!;
    expect(sink.arriving).toBe(COLOR_MASK.B);
    expect(sink.satisfied).toBe(false);
    expect(state.sinkRouteIdsById.sink_g_lower).toEqual(['route-1']);

    state = dispatch(state, { type: 'Redo' });
    sink = derive(level, state).canonical.sinkStates.get('sink_g_lower')!;
    expect(sink.arriving).toBe(COLOR_MASK.G);
    expect(sink.satisfied).toBe(true);
  });
});

describe('golden solution', () => {
  it('solves the original first level and covers every path cell', () => {
    let state = createInitialState(level);
    for (const route of GOLDEN) state = drawRoute(state, route);
    const solved = derive(level, state);
    expect(state.phase).toBe('victory');
    expect(solved.won).toBe(true);
    expect(solved.canonical.coveredCells.size).toBe(28);
    expect([...solved.canonical.sinkStates.values()].every((sink) => sink.satisfied)).toBe(true);
    expect([...solved.canonical.cellOccupancy].filter(([, count]) => count === 2).map(([cell]) => cell).sort())
      .toEqual(['1,2', '3,2', '4,2']);
  });

  it('propagates green down the already committed blue route', () => {
    let state = createInitialState(level);
    for (const route of GOLDEN.slice(0, 4)) state = drawRoute(state, route);
    const routeThree = derive(level, state).canonical.routes.get('route-3');
    expect(routeThree?.masks).toEqual([
      COLOR_MASK.B,
      COLOR_MASK.B,
      COLOR_MASK.G,
      COLOR_MASK.G,
      COLOR_MASK.G,
      COLOR_MASK.G,
    ]);
  });

  it('undoes and redoes dependent routes by recomputing all colors', () => {
    let state = createInitialState(level);
    for (const route of GOLDEN) state = drawRoute(state, route);
    state = dispatch(state, { type: 'Restart' });
    for (const route of GOLDEN.slice(0, 5)) state = drawRoute(state, route);
    // Victory locks input, so use the canonical pre-victory history to verify LIFO independently.
    state = { ...state, phase: 'navigation' };
    state = dispatch(state, { type: 'Undo' });
    state = dispatch(state, { type: 'Undo' });
    expect(derive(level, state).canonical.routes.get('route-3')?.masks.at(-1)).toBe(COLOR_MASK.B);
    state = dispatch(state, { type: 'Redo' });
    expect(derive(level, state).canonical.routes.get('route-3')?.masks.at(-1)).toBe(COLOR_MASK.G);
    state = dispatch(state, { type: 'Redo' });
    expect(derive(level, state).won).toBe(true);
  });

  it('is independent of route array order', () => {
    const routes: CommittedRoute[] = GOLDEN.map((route, index) => ({
      id: `r${index}`,
      sourceId: route.source,
      sinkId: route.sink,
      cells: route.cells as readonly CellId[],
    }));
    const first = deriveRoutes(level, routes);
    const second = deriveRoutes(level, [...routes].reverse());
    const snapshot = (entries: ReadonlyMap<CellId, number>) => [...entries].sort(([a], [b]) => a.localeCompare(b));
    expect(snapshot(first.cellMasks)).toEqual(snapshot(second.cellMasks));
  });

  it('emits the victory event once and locks subsequent actions', () => {
    let state = createInitialState(level);
    let victoryEvents = 0;
    for (const route of GOLDEN) {
      state = navigate(state, route.cells[0] as CellId);
      state = dispatch(state, { type: 'StartRoute', sourceId: route.source });
      for (const cell of route.cells.slice(1)) state = dispatch(state, { type: 'MoveOne', to: cell as CellId });
      const committed = reduce(level, state, { type: 'CommitAtSink', sinkId: route.sink });
      if (!committed.ok) throw new Error(committed.error.message);
      victoryEvents += committed.events.filter((event) => event.type === 'level-won').length;
      state = committed.state;
    }
    expect(victoryEvents).toBe(1);
    expect(reduce(level, state, { type: 'MoveOne', to: '4,2' }).ok).toBe(false);
  });

  it('round-trips a save and recomputes the same derived board', () => {
    let state = createInitialState(level);
    for (const route of GOLDEN.slice(0, 4)) state = drawRoute(state, route);
    const restored = restoreGameState(level, serializeGameState(state));
    expect(restored).not.toBeNull();
    expect(derive(level, restored!).canonical.cellMasks).toEqual(derive(level, state).canonical.cellMasks);
    expect(restoreGameState(level, '{broken json')).toBeNull();
  });

  it('migrates the old single-route sink save index', () => {
    let state = createInitialState(level);
    for (const route of GOLDEN.slice(0, 3)) state = drawRoute(state, route);
    const { sinkRouteIdsById: _newSinkIndex, ...legacyBase } = state;
    const legacyState = {
      ...legacyBase,
      sinkRouteById: Object.fromEntries(state.committedRoutes.map((route) => [route.sinkId, route.id])),
    };
    const restored = restoreGameState(level, JSON.stringify({ schemaVersion: 1, state: legacyState }));
    expect(restored).not.toBeNull();
    expect(restored?.sinkRouteIdsById.sink_r_bottom).toEqual(['route-1']);
    expect(restored?.sinkRouteIdsById.sink_y_top).toEqual(['route-2']);
  });
});
