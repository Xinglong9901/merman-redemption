import { COLOR_MASK, edgeKey, parseCellId } from './level';
import type {
  BoardDerivation,
  CellId,
  ColorMask,
  CommittedRoute,
  DerivedGameState,
  DraftRoute,
  GameAction,
  GameEvent,
  GameState,
  NormalizedLevel,
  ReducerResult,
  RouteDerivation,
  RuleError,
  RuleErrorCode,
  SinkDerivation,
} from './types';

const fail = (state: GameState, code: RuleErrorCode, message: string, cell?: CellId): ReducerResult => ({
  ok: false,
  state,
  error: { code, message, cell },
});

const invalidBoard = (error: RuleError): BoardDerivation => ({
  valid: false,
  error,
  routes: new Map(),
  cellMasks: new Map(),
  cellOccupancy: new Map(),
  edgeOccupancy: new Map(),
  coveredCells: new Set(),
  sinkStates: new Map(),
});

export function createInitialState(level: NormalizedLevel): GameState {
  return {
    levelId: level.id,
    phase: 'navigation',
    playerCell: level.stagingCell,
    activeRoute: null,
    committedRoutes: [],
    redoStack: [],
    usedSourceIds: [],
    sinkRouteIdsById: {},
    nextRouteSequence: 1,
  };
}

export function indexRoutesBySink(
  routes: readonly CommittedRoute[],
): Readonly<Record<string, readonly string[]>> {
  const indexed: Record<string, string[]> = {};
  for (const route of routes) {
    (indexed[route.sinkId] ??= []).push(route.id);
  }
  return indexed;
}

export function satisfies(arriving: ColorMask, required: ColorMask): boolean {
  return (arriving & required) === required;
}

export function expandStraightPath(
  level: NormalizedLevel,
  from: CellId,
  to: CellId,
): { ok: true; cells: CellId[] } | { ok: false; error: RuleError } {
  if (from === to) return { ok: true, cells: [] };
  if (level.corridors) {
    if (level.adjacency.get(from)?.has(to)) return { ok: true, cells: [to] };
    for (const corridor of level.corridors) {
      const start = corridor.indexOf(from), end = corridor.indexOf(to);
      if (start < 0 || end < 0) continue;
      const path = start < end ? corridor.slice(start + 1, end + 1) : corridor.slice(end, start).reverse();
      let previous = from;
      if (path.every((next) => { const ok = level.adjacency.get(previous)?.has(next); previous = next; return ok; })) {
        return { ok: true, cells: [...path] };
      }
    }
    return { ok: false, error: { code: 'PATH_BLOCKED', message: '请沿连通道路前进；转弯或换层需要再次点击。', cell: to } };
  }
  const [fromRow, fromCol] = parseCellId(from);
  const [toRow, toCol] = parseCellId(to);
  if (fromRow !== toRow && fromCol !== toCol) {
    return { ok: false, error: { code: 'NOT_STRAIGHT', message: '一次移动只能沿横向或纵向前进。', cell: to } };
  }
  const rowStep = Math.sign(toRow - fromRow);
  const colStep = Math.sign(toCol - fromCol);
  const cells: CellId[] = [];
  let current = from;
  let row = fromRow;
  let col = fromCol;
  while (row !== toRow || col !== toCol) {
    row += rowStep;
    col += colStep;
    const next = `${row},${col}` as CellId;
    if (!level.adjacency.get(current)?.has(next)) {
      return { ok: false, error: { code: 'PATH_BLOCKED', message: '中间存在断路，不能跨越。', cell: next } };
    }
    cells.push(next);
    current = next;
  }
  return { ok: true, cells };
}

function validateStructure(
  level: NormalizedLevel,
  routes: readonly (DraftRoute | CommittedRoute)[],
): { ok: true; cellOccupancy: Map<CellId, number>; edgeOccupancy: Map<string, number> } | { ok: false; error: RuleError } {
  const cellRoutes = new Map<CellId, Set<string>>();
  const edgeRoutes = new Map<string, Set<string>>();
  const routeIds = new Set<string>();
  const sourceIds = new Set<string>();

  for (const route of routes) {
    if (routeIds.has(route.id)) {
      return { ok: false, error: { code: 'INVALID_ROUTE', message: `路线编号 ${route.id} 重复。` } };
    }
    routeIds.add(route.id);
    if (sourceIds.has(route.sourceId)) {
      return { ok: false, error: { code: 'SOURCE_USED', message: '同一个泉眼只能引出一股水流。' } };
    }
    sourceIds.add(route.sourceId);
    const source = level.sourceById.get(route.sourceId);
    if (!source || route.cells.length === 0 || route.cells[0] !== source.cell) {
      return { ok: false, error: { code: 'INVALID_ROUTE', message: `路线 ${route.id} 没有从自己的泉眼开始。` } };
    }
    if ('sinkId' in route) {
      const sink = level.sinkById.get(route.sinkId);
      if (!sink || route.cells.at(-1) !== sink.cell) {
        return { ok: false, error: { code: 'INVALID_ROUTE', message: `路线 ${route.id} 没有在绑定的洞口结束。` } };
      }
    }
    const visited = new Set<CellId>();
    for (let index = 0; index < route.cells.length; index += 1) {
      const cell = route.cells[index];
      if (!level.routeCells.has(cell)) {
        return { ok: false, error: { code: 'INVALID_ROUTE', message: '路线进入了不可通行区域。', cell } };
      }
      if (visited.has(cell)) {
        return { ok: false, error: { code: 'SELF_INTERSECTION', message: '同一条路线不能形成自环。', cell } };
      }
      visited.add(cell);
      const occupyingRoutes = cellRoutes.get(cell) ?? new Set<string>();
      occupyingRoutes.add(route.id);
      cellRoutes.set(cell, occupyingRoutes);
      if (occupyingRoutes.size > 2) {
        return { ok: false, error: { code: 'CELL_CAPACITY', message: '同一个格子最多容纳两股水流。', cell } };
      }
      if (index === 0) continue;
      const previous = route.cells[index - 1];
      if (!level.adjacency.get(previous)?.has(cell)) {
        return { ok: false, error: { code: 'NOT_ADJACENT', message: '路线中包含不相邻的格子。', cell } };
      }
      const key = edgeKey(previous, cell);
      const occupyingEdges = edgeRoutes.get(key) ?? new Set<string>();
      occupyingEdges.add(route.id);
      edgeRoutes.set(key, occupyingEdges);
      if (occupyingEdges.size > 2) {
        return { ok: false, error: { code: 'EDGE_CAPACITY', message: '同一段水路最多容纳两股水流。', cell } };
      }
    }
  }

  return {
    ok: true,
    cellOccupancy: new Map([...cellRoutes].map(([key, value]) => [key, value.size])),
    edgeOccupancy: new Map([...edgeRoutes].map(([key, value]) => [key, value.size])),
  };
}

interface Occurrence {
  routeId: string;
  routeIndex: number;
  cell: CellId;
}

export function deriveRoutes(
  level: NormalizedLevel,
  routes: readonly (DraftRoute | CommittedRoute)[],
): BoardDerivation {
  const structure = validateStructure(level, routes);
  if (!structure.ok) return invalidBoard(structure.error);

  const occurrences: Occurrence[] = [];
  const nodesByRoute = new Map<string, number[]>();
  const nodesByCell = new Map<CellId, number[]>();
  const outgoing: Set<number>[] = [];

  for (const route of routes) {
    const routeNodes: number[] = [];
    for (let index = 0; index < route.cells.length; index += 1) {
      const node = occurrences.length;
      const occurrence = { routeId: route.id, routeIndex: index, cell: route.cells[index] };
      occurrences.push(occurrence);
      outgoing.push(new Set());
      routeNodes.push(node);
      const cellNodes = nodesByCell.get(occurrence.cell) ?? [];
      cellNodes.push(node);
      nodesByCell.set(occurrence.cell, cellNodes);
      if (index > 0) outgoing[routeNodes[index - 1]].add(node);
    }
    nodesByRoute.set(route.id, routeNodes);
  }

  for (const nodes of nodesByCell.values()) {
    for (let left = 0; left < nodes.length; left += 1) {
      for (let right = left + 1; right < nodes.length; right += 1) {
        if (occurrences[nodes[left]].routeId === occurrences[nodes[right]].routeId) continue;
        outgoing[nodes[left]].add(nodes[right]);
        outgoing[nodes[right]].add(nodes[left]);
      }
    }
  }

  const masks = new Uint8Array(occurrences.length);
  const queue: number[] = [];
  for (const route of routes) {
    const firstNode = nodesByRoute.get(route.id)?.[0];
    const source = level.sourceById.get(route.sourceId);
    if (firstNode === undefined || !source) continue;
    masks[firstNode] = source.color;
    queue.push(firstNode);
  }

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const from = queue[cursor];
    for (const to of outgoing[from]) {
      const next = (masks[to] | masks[from]) as ColorMask;
      if (next === COLOR_MASK.ILLEGAL) {
        return invalidBoard({
          code: 'THREE_PRIMARY_MIX',
          message: '三种原色不能同时进入同一股水流。',
          cell: occurrences[to].cell,
        });
      }
      if (next !== masks[to]) {
        masks[to] = next;
        queue.push(to);
      }
    }
  }

  const routeStates = new Map<string, RouteDerivation>();
  const cellMasks = new Map<CellId, ColorMask>();
  for (const route of routes) {
    const routeMasks = (nodesByRoute.get(route.id) ?? []).map((node) => masks[node] as ColorMask);
    routeStates.set(route.id, { routeId: route.id, masks: routeMasks });
    route.cells.forEach((cell, index) => {
      cellMasks.set(cell, ((cellMasks.get(cell) ?? 0) | routeMasks[index]) as ColorMask);
    });
  }

  const sinkStates = new Map<string, SinkDerivation>();
  for (const sink of level.sinks) {
    const bound = routes.filter((route): route is CommittedRoute => 'sinkId' in route && route.sinkId === sink.id);
    const contributions = bound.map((route) => ({
      routeId: route.id,
      terminalMask: routeStates.get(route.id)?.masks.at(-1) ?? COLOR_MASK.NONE,
    }));
    let arriving: ColorMask = COLOR_MASK.NONE;
    for (const contribution of contributions) {
      arriving = (arriving | contribution.terminalMask) as ColorMask;
    }
    sinkStates.set(sink.id, {
      sinkId: sink.id,
      routeIds: bound.map((route) => route.id),
      contributions,
      arriving,
      required: sink.required,
      satisfied: bound.length > 0 && satisfies(arriving, sink.required),
    });
  }

  const coveredCells = new Set<CellId>();
  for (const route of routes) for (const cell of route.cells) coveredCells.add(cell);

  return {
    valid: true,
    routes: routeStates,
    cellMasks,
    cellOccupancy: structure.cellOccupancy,
    edgeOccupancy: structure.edgeOccupancy,
    coveredCells,
    sinkStates,
  };
}

export function derive(level: NormalizedLevel, state: GameState): DerivedGameState {
  const canonical = deriveRoutes(level, state.committedRoutes);
  const previewRoutes = state.activeRoute
    ? [...state.committedRoutes, state.activeRoute]
    : state.committedRoutes;
  const preview = state.activeRoute ? deriveRoutes(level, previewRoutes) : canonical;
  const won =
    !level.deferVictory && state.activeRoute === null &&
    canonical.valid &&
    (level.requireAllSources === false || level.sources.every((source) => state.usedSourceIds.includes(source.id))) &&
    level.sinks.every((sink) => canonical.sinkStates.get(sink.id)?.satisfied) &&
    [...level.requiredCells].every((cell) => canonical.coveredCells.has(cell));
  return { canonical, preview, won };
}

function moveOne(level: NormalizedLevel, state: GameState, to: CellId): ReducerResult {
  if (!level.adjacency.get(state.playerCell)?.has(to)) {
    return fail(state, 'NOT_ADJACENT', '只能移动到相邻且连通的格子。', to);
  }
  if (!state.activeRoute) {
    return { ok: true, state: { ...state, playerCell: to }, events: [] };
  }
  if (!level.routeCells.has(to)) return fail(state, 'PATH_BLOCKED', '引流时不能进入准备区域。', to);

  const cells = [...state.activeRoute.cells];
  if (cells.length > 1 && cells.at(-2) === to) {
    cells.pop();
  } else {
    if (cells.includes(to)) return fail(state, 'SELF_INTERSECTION', '同一条路线不能形成自环。', to);
    cells.push(to);
  }
  const candidateRoute: DraftRoute = { ...state.activeRoute, cells };
  const candidateState = { ...state, playerCell: to, activeRoute: candidateRoute };
  const preview = derive(level, candidateState).preview;
  if (!preview.valid && preview.error) return { ok: false, state, error: preview.error };
  return { ok: true, state: candidateState, events: [] };
}

function commitRoute(level: NormalizedLevel, state: GameState, requestedSinkId?: string): ReducerResult {
  if (!state.activeRoute) return fail(state, 'NO_ACTIVE_ROUTE', '当前没有正在引导的水流。');
  const sink = requestedSinkId
    ? level.sinkById.get(requestedSinkId)
    : level.sinkByCell.get(state.playerCell);
  if (!sink) return fail(state, 'SINK_NOT_FOUND', '这里没有洞口。', state.playerCell);
  if (sink.cell !== state.playerCell) return fail(state, 'SINK_NOT_HERE', '必须站在目标洞口上才能提交。');

  const committed: CommittedRoute = { ...state.activeRoute, sinkId: sink.id };
  const candidateRoutes = [...state.committedRoutes, committed];
  const currentBoard = deriveRoutes(level, state.committedRoutes);
  const candidateBoard = deriveRoutes(level, candidateRoutes);
  if (!candidateBoard.valid && candidateBoard.error) return { ok: false, state, error: candidateBoard.error };

  let next: GameState = {
    ...state,
    phase: 'navigation',
    activeRoute: null,
    committedRoutes: candidateRoutes,
    redoStack: [],
    usedSourceIds: [...state.usedSourceIds, committed.sourceId],
    sinkRouteIdsById: indexRoutesBySink(candidateRoutes),
  };
  const events: GameEvent[] = [{ type: 'route-committed', routeId: committed.id, sinkId: sink.id }];
  for (const definition of level.sinks) {
    if (!currentBoard.sinkStates.get(definition.id)?.satisfied && candidateBoard.sinkStates.get(definition.id)?.satisfied) {
      events.push({ type: 'sink-activated', sinkId: definition.id });
    }
  }
  if (derive(level, next).won) {
    next = { ...next, phase: 'victory' };
    events.push({ type: 'level-won' });
  }
  return { ok: true, state: next, events };
}

export function reduce(level: NormalizedLevel, state: GameState, action: GameAction): ReducerResult {
  if (action.type === 'Restart') {
    return { ok: true, state: createInitialState(level), events: [{ type: 'level-restarted' }] };
  }
  if (state.phase === 'victory') return fail(state, 'GAME_LOCKED', '关卡已经完成，请选择重新开始。');

  switch (action.type) {
    case 'MoveOne':
      return moveOne(level, state, action.to);

    case 'MoveStraight': {
      const expanded = expandStraightPath(level, state.playerCell, action.to);
      if (!expanded.ok) return { ok: false, state, error: expanded.error };
      let candidate = state;
      const events: GameEvent[] = [];
      for (const cell of expanded.cells) {
        const moved = moveOne(level, candidate, cell);
        if (!moved.ok) return { ok: false, state, error: moved.error };
        candidate = moved.state;
        events.push(...moved.events);
      }
      return { ok: true, state: candidate, events };
    }

    case 'StartRoute': {
      if (state.activeRoute) return fail(state, 'ROUTE_ALREADY_ACTIVE', '请先完成或取消当前水流。');
      const source = action.sourceId
        ? level.sourceById.get(action.sourceId)
        : level.sourceByCell.get(state.playerCell);
      if (!source) return fail(state, 'SOURCE_NOT_FOUND', '这里没有泉眼。', state.playerCell);
      if (source.cell !== state.playerCell) return fail(state, 'SOURCE_NOT_HERE', '必须站在泉眼上才能开始引流。');
      if (state.usedSourceIds.includes(source.id)) return fail(state, 'SOURCE_USED', '这个泉眼已经引出一股水流。');
      const route: DraftRoute = {
        id: `route-${state.nextRouteSequence}`,
        sourceId: source.id,
        cells: [source.cell],
      };
      const next = {
        ...state,
        phase: 'routing' as const,
        activeRoute: route,
        redoStack: [],
        nextRouteSequence: state.nextRouteSequence + 1,
      };
      const preview = derive(level, next).preview;
      if (!preview.valid && preview.error) return { ok: false, state, error: preview.error };
      return { ok: true, state: next, events: [{ type: 'route-started', routeId: route.id }] };
    }

    case 'CommitAtSink':
      return commitRoute(level, state, action.sinkId);

    case 'StepBack': {
      if (!state.activeRoute) return fail(state, 'NO_ACTIVE_ROUTE', '当前没有可以回退的路线。');
      if (state.activeRoute.cells.length === 1) {
        return reduce(level, state, { type: 'CancelRoute' });
      }
      const cells = state.activeRoute.cells.slice(0, -1);
      return {
        ok: true,
        state: { ...state, playerCell: cells.at(-1)!, activeRoute: { ...state.activeRoute, cells } },
        events: [],
      };
    }

    case 'CancelRoute': {
      if (!state.activeRoute) return fail(state, 'NO_ACTIVE_ROUTE', '当前没有可以取消的路线。');
      const source = level.sourceById.get(state.activeRoute.sourceId)!;
      return {
        ok: true,
        state: { ...state, phase: 'navigation', playerCell: source.cell, activeRoute: null },
        events: [{ type: 'route-cancelled', routeId: state.activeRoute.id }],
      };
    }

    case 'Undo': {
      if (state.activeRoute) return reduce(level, state, { type: 'CancelRoute' });
      const removed = state.committedRoutes.at(-1);
      if (!removed) return fail(state, 'NOTHING_TO_UNDO', '还没有可以撤销的路线。');
      const source = level.sourceById.get(removed.sourceId)!;
      const committedRoutes = state.committedRoutes.slice(0, -1);
      const beforeBoard = deriveRoutes(level, state.committedRoutes);
      const afterBoard = deriveRoutes(level, committedRoutes);
      const events: GameEvent[] = [{ type: 'route-undone', routeId: removed.id }];
      for (const sink of level.sinks) {
        if (beforeBoard.sinkStates.get(sink.id)?.satisfied && !afterBoard.sinkStates.get(sink.id)?.satisfied) {
          events.push({ type: 'sink-deactivated', sinkId: sink.id });
        }
      }
      return {
        ok: true,
        state: {
          ...state,
          playerCell: source.cell,
          committedRoutes,
          redoStack: [...state.redoStack, removed],
          usedSourceIds: state.usedSourceIds.filter((id) => id !== removed.sourceId),
          sinkRouteIdsById: indexRoutesBySink(committedRoutes),
        },
        events,
      };
    }

    case 'Redo': {
      if (state.activeRoute) return fail(state, 'ROUTE_ALREADY_ACTIVE', '引流过程中不能重做已提交路线。');
      const restored = state.redoStack.at(-1);
      if (!restored) return fail(state, 'NOTHING_TO_REDO', '没有可以重做的路线。');
      if (state.usedSourceIds.includes(restored.sourceId)) {
        return fail(state, 'INVALID_ROUTE', '当前棋盘已经占用了这条路线的泉眼。');
      }
      const committedRoutes = [...state.committedRoutes, restored];
      const beforeBoard = deriveRoutes(level, state.committedRoutes);
      const board = deriveRoutes(level, committedRoutes);
      if (!board.valid && board.error) return { ok: false, state, error: board.error };
      let next: GameState = {
        ...state,
        playerCell: restored.cells.at(-1)!,
        committedRoutes,
        redoStack: state.redoStack.slice(0, -1),
        usedSourceIds: [...state.usedSourceIds, restored.sourceId],
        sinkRouteIdsById: indexRoutesBySink(committedRoutes),
      };
      const events: GameEvent[] = [{ type: 'route-redone', routeId: restored.id }];
      for (const sink of level.sinks) {
        if (!beforeBoard.sinkStates.get(sink.id)?.satisfied && board.sinkStates.get(sink.id)?.satisfied) {
          events.push({ type: 'sink-activated', sinkId: sink.id });
        }
      }
      if (derive(level, next).won) {
        next = { ...next, phase: 'victory' };
        events.push({ type: 'level-won' });
      }
      return { ok: true, state: next, events };
    }
  }
}
