import { BOX_HOME, isDocked, moveBox } from './forestBox';
import { createInitialState, derive, expandStraightPath, reduce } from '../core/engine';
import type { GameAction, GameEvent, GameState } from '../core/types';
import type { GraphEdge, LevelDefinitionV2, RuntimeLevel, RuntimeSnapshot, RuntimeState } from './types';

export type RuntimeAction = GameAction | { type: 'CompleteCue'; id: string } | {type:'Resume'};
export type RuntimeEvent = GameEvent | { type: 'cue'; id: string } | { type: 'cue-reverted'; id: string } | { type: 'travel'; edge: GraphEdge };
export type RuntimeResult = { ok: true; state: RuntimeState; events: readonly RuntimeEvent[] } | { ok: false; state: RuntimeState; error: { message: string; code: string } };
export const directedKey = (a: string, b: string): string => `${a}>${b}`;

export function normalizeGraph(definition: LevelDefinitionV2): RuntimeLevel {
  if (definition.schemaVersion !== 2 || !definition.nodes.length) throw new Error('关卡版本或道路数据无效');
  const nodes = new Map(definition.nodes.map(node => [node.id, node]));
  if (nodes.size !== definition.nodes.length || !nodes.has(definition.spawn)) throw new Error('道路编号重复或出生点缺失');
  const adjacency = new Map([...nodes.keys()].map(id => [id, new Set<string>()]));
  const edges = new Map<string, GraphEdge>();
  for (const edge of definition.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) throw new Error(`道路连接不存在: ${edge.id}`);
    adjacency.get(edge.from)!.add(edge.to); edges.set(directedKey(edge.from, edge.to), edge);
    if (edge.bidirectional) {
      adjacency.get(edge.to)!.add(edge.from);
      edges.set(directedKey(edge.to, edge.from), { ...edge, from: edge.to, to: edge.from });
    }
  }
  const sources = definition.sources.map(s => ({ id: s.id, cell: s.node, color: s.color }));
  const sinks = definition.sinks.map(s => ({ id: s.id, cell: s.node, required: s.required }));
  if ([...sources, ...sinks].some(s => !nodes.has(s.cell))) throw new Error('泉眼或洞口不在道路上');
  if (new Set(sources.map(s => s.id)).size !== sources.length || new Set(sinks.map(s => s.id)).size !== sinks.length) throw new Error('泉眼或洞口编号重复');
  if (definition.requiredNodes.some(id => !nodes.has(id))) throw new Error('必填道路不存在');
  return { definition, nodes, edges, normalized: {
    id: definition.id, rows: 8, cols: 8, corridors: definition.corridors, deferVictory: true,
    requireAllSources: definition.completion !== 'offering', routeCells: new Set(nodes.keys()),
    requiredCells: new Set(definition.requiredNodes), stagingCell: definition.spawn, adjacency, sources, sinks,
    sourceById: new Map(sources.map(s => [s.id, s])), sourceByCell: new Map(sources.map(s => [s.cell, s])),
    sinkById: new Map(sinks.map(s => [s.id, s])), sinkByCell: new Map(sinks.map(s => [s.cell, s])),
  } };
}

export function initialRuntime(level: RuntimeLevel): RuntimeState {
  return { ...(level.definition.chapter===3?{box:BOX_HOME}:{}), flow: createInitialState(level.normalized), stages: [], seen: [], undo: [], redo: [], pending: null };
}
const snapshot = (state: RuntimeState): RuntimeSnapshot => ({ ...(state.box!==undefined?{box:state.box}:{}), flow: state.flow, stages: state.stages, seen: state.seen });
const failure = (state: RuntimeState, message: string, code = 'PATH_BLOCKED'): RuntimeResult => ({ ok: false, state, error: { message, code } });

export function stageSatisfied(level: RuntimeLevel, state: RuntimeSnapshot, stageId: string): boolean {
  const stage = level.definition.stages.find(s => s.id === stageId);
  if (!stage || (stage.requires ?? []).some(id => !state.stages.includes(id))) return false;
  if(stage.id==='box-crossing'&&!isDocked(state.box))return false;
  const network = derive(level.normalized, state.flow);
  // Blue leaves respond to the current water on the board, even while the
  // traveler is still drawing the tributary that feeds an already bound sink.
  const live = stage.cue === 'TreeBlueAnimator';
  const board = live ? network.preview : network.canonical;
  return board.valid && (live || stage.passive || !state.flow.activeRoute) &&
    (!stage.at || state.flow.playerCell === stage.at) &&
    stage.sinks.every(id => board.sinkStates.get(id)?.satisfied) &&
    stage.coverage.every(id => board.coveredCells.has(id));
}

export function runtimeWon(level: RuntimeLevel, state: RuntimeState): boolean {
  if(level.definition.completion==='exhibit')return false;
  if (state.pending || state.flow.activeRoute) return false;
  if (!level.definition.stages.every(s => state.stages.includes(s.id))) return false;
  const flowWon = derive({ ...level.normalized, deferVictory: false }, state.flow).won;
  if (level.definition.completion === 'stages') return level.definition.stages.length > 0;
  return flowWon;
}

function settle(level: RuntimeLevel, state: RuntimeState, events: RuntimeEvent[]): RuntimeState {
  if (state.pending) return state;
  if(level.definition.truthNode===state.flow.playerCell&&state.flow.activeRoute&&!state.seen.includes('truth')){events.push({type:'cue',id:'truth'});return {...state,pending:'truth'};}
  for (const stage of level.definition.stages) {
    if (stage.cue === 'TreeBlueAnimator') {
      const wasActive = state.stages.includes(stage.id);
      const active = stageSatisfied(level, state, stage.id);
      if (active !== wasActive) {
        state = { ...state, stages: active ? [...state.stages, stage.id] : state.stages.filter(id => id !== stage.id) };
        events.push({ type: active ? 'cue' : 'cue-reverted', id: stage.id });
      }
      continue;
    }
    if (!stage.passive) continue;
    if (!state.stages.includes(stage.id) && stageSatisfied(level, state, stage.id)) {
      state = { ...state, stages: [...state.stages, stage.id] }; events.push({ type: 'cue', id: stage.id });
    }
  }
  const stage = level.definition.stages.find(s => !s.passive && s.cue !== 'TreeBlueAnimator' && !state.stages.includes(s.id) && stageSatisfied(level, state, s.id));
  if (stage) { events.push({ type: 'cue', id: stage.id }); return { ...state, pending: stage.id }; }
  if (runtimeWon(level, state) && state.flow.phase !== 'victory') {
    events.push({ type: 'level-won' }); return { ...state, flow: { ...state.flow, phase: 'victory' } };
  }
  return state;
}

export function reduceRuntime(level: RuntimeLevel, state: RuntimeState, action: RuntimeAction): RuntimeResult {
  if(level.definition.completion==='exhibit'){
    if(action.type==='Restart'||action.type==='Resume')return {ok:true,state:initialRuntime(level),events:[]};
    return failure(state,'点击右下角 next 进入第五章。','GAME_LOCKED');
  }
  if(action.type==='Resume'){const events:RuntimeEvent[]=[];return {ok:true,state:settle(level,state,events),events};}
  if (action.type === 'Restart') return { ok: true, state: initialRuntime(level), events: [{ type: 'level-restarted' }] };
  if (action.type === 'Undo') {
    if (state.flow.activeRoute) return reduceRuntime(level, state, { type: 'CancelRoute' });
    const before = state.undo.at(-1);
    if (!before) return failure(state, '还没有可撤销的路线或机关。', 'NOTHING_TO_UNDO');
    return { ok: true, state: { ...before, undo: state.undo.slice(0, -1), redo: [...state.redo, snapshot(state)], pending: null }, events: [] };
  }
  if (action.type === 'Redo') {
    if (state.flow.activeRoute) return failure(state, '请先完成当前路线。');
    const next = state.redo.at(-1);
    if (!next) return failure(state, '没有可以重做的操作。', 'NOTHING_TO_REDO');
    const events:RuntimeEvent[]=next.flow.phase==='victory'&&state.flow.phase!=='victory'?[{type:'level-won'}]:[];
    return { ok: true, state: settle(level,{ ...next, undo: [...state.undo, snapshot(state)], redo: state.redo.slice(0, -1), pending: null },events), events };
  }
  if (action.type === 'CompleteCue') {
    if (state.pending !== action.id) return failure(state, '这段演出已经结束。', 'GAME_LOCKED');
    if(action.id==='truth'){const events:RuntimeEvent[]=[];return {ok:true,state:settle(level,{...state,pending:null,seen:[...new Set([...state.seen,'truth'])]},events),events};}
    const stage = level.definition.stages.find(s => s.id === action.id);
    if (!stage || !stageSatisfied(level, state, stage.id)) return failure(state, '机关条件已经改变。');
    const flow: GameState = { ...state.flow, playerCell: stage.transportTo ?? state.flow.playerCell };
    const next: RuntimeState = { ...state, flow, stages: [...state.stages, stage.id], pending: null };
    const events: RuntimeEvent[] = [];
    return { ok: true, state: settle(level, next, events), events };
  }
  if (state.pending || state.flow.phase === 'victory') return failure(state, '请等待演出结束。', 'GAME_LOCKED');
  let next = state;
  const events: RuntimeEvent[] = [];
  if (action.type === 'MoveOne' || action.type === 'MoveStraight') {
    const expanded = action.type === 'MoveOne' ? { ok: true as const, cells: [action.to] } : expandStraightPath(level.normalized, state.flow.playerCell, action.to);
    if (!expanded.ok) return failure(state, expanded.error.message);
    let boxMoved=false;
    for (const to of expanded.cells) {
      const edge = level.edges.get(directedKey(next.flow.playerCell, to));
      if (!edge) return failure(state, '这里没有连通的道路。');
      if (edge.requires?.some(id => !next.stages.includes(id))) return failure(state, '这一段通路尚未恢复，请先唤醒对应的洞口。');
      if (edge.carrying === 'required' && !next.flow.activeRoute) return failure(state, '带上泉水后才能通过这里。');
      if (edge.carrying === 'forbidden' && next.flow.activeRoute) return failure(state, '请先完成引流，再通过这里。');
      const moved = reduce(level.normalized, next.flow, { type: 'MoveOne', to });
      if (!moved.ok) return failure(state, moved.error.message, moved.error.code);
      if(level.definition.chapter===3&&!next.stages.includes('box-crossing')){
        const from=level.nodes.get(edge.from)!.position,toPosition=level.nodes.get(to)!.position;
        const box=moveBox(level,next.box===undefined?BOX_HOME:next.box,from,toPosition).end;
        boxMoved ||= box?.[0]!==next.box?.[0]||box?.[1]!==next.box?.[1];
        next={...next,box};
      }
      next = { ...next, flow: moved.state, redo: [] };
      if (edge.kind !== 'walk') events.push({ type: 'travel', edge });
      next=settle(level,next,events);
      // A story or transport node interrupts a long click at the real reached cell.
      if(next.pending)break;
    }
    // Outside a route the push itself is the undoable action. A long click records
    // one snapshot even when the box moves several times or falls back to its home.
    if(!state.flow.activeRoute&&boxMoved)next={...next,undo:[...state.undo,snapshot(state)],redo:[]};
  } else {
    const result = reduce(level.normalized, state.flow, action);
    if (!result.ok) return failure(state, result.error.message, result.error.code);
    next = { ...state, flow: result.state, redo: [] };
    events.push(...result.events);
    if (action.type === 'StartRoute') next.routeOrigin = snapshot(state);
    if (action.type === 'CommitAtSink') {
      next = { ...next, undo: [...state.undo, state.routeOrigin ?? snapshot(state)], routeOrigin: undefined };
    }
    if (action.type === 'CancelRoute' && state.routeOrigin) {
      next = { ...state, ...state.routeOrigin, pending: null, routeOrigin: undefined };
    }
  }
  next = settle(level, next, events);
  return { ok: true, state: next, events };
}
