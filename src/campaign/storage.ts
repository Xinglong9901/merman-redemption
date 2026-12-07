import { recoverBox } from './forestBox';
import { derive, indexRoutesBySink } from '../core/engine';
import { FIRST_LEVEL_NORMALIZED } from '../core/level';
import { restoreGameState } from '../core/persistence';
import type { GameState } from '../core/types';
import { initialRuntime, runtimeWon, stageSatisfied } from './runtime';
import type { CampaignSaveV2, RuntimeLevel, RuntimeSnapshot, RuntimeState } from './types';

export const CAMPAIGN_SAVE_KEY = 'merman:campaign:v2';
export const OLD_SAVE_KEY = 'merman:web-remake:neoncity-0:v1';
export const freshCampaign = (): CampaignSaveV2 => ({ schemaVersion: 2, current: 1, unlocked: 1, completed: [], prologueSeen: false, endingSeen: false, muted: false, levels: {} });
export function parseCampaign(text: string | null): CampaignSaveV2 {
  if (!text) return freshCampaign();
  try {
    const data = JSON.parse(text) as CampaignSaveV2;
    if (data.schemaVersion !== 2 || !Number.isInteger(data.current) || data.current < 1 || data.current > 5 || !Number.isInteger(data.unlocked) || data.unlocked < 1 || data.unlocked > 5 || !data.levels || typeof data.levels !== 'object' || Array.isArray(data.levels)) return freshCampaign();
    return { ...freshCampaign(), ...data, completed: [...new Set((data.completed ?? []).filter(n => Number.isInteger(n) && n >= 1 && n <= 5))] };
  } catch { return freshCampaign(); }
}
function checkedSnapshot(level: RuntimeLevel, value: RuntimeSnapshot): RuntimeSnapshot | null {
  try {
    const f = value.flow;
    if (!f || f.levelId !== level.definition.id || !level.nodes.has(f.playerCell)) return null;
    if (!Array.isArray(f.committedRoutes) || !Array.isArray(f.redoStack) || !Number.isSafeInteger(f.nextRouteSequence)) return null;
    if (!Array.isArray(value.stages) || value.stages.some(s => !level.definition.stages.some(d => d.id === s))) return null;
    if (!Array.isArray(value.seen) || value.seen.some(s => typeof s !== 'string')) return null;
    if (f.activeRoute && f.activeRoute.cells.at(-1) !== f.playerCell) return null;
    const flow = { ...f, usedSourceIds: f.committedRoutes.map(r => r.sourceId), sinkRouteIdsById: indexRoutesBySink(f.committedRoutes) };
    const board = derive(level.normalized, flow);
    if (!board.canonical.valid || !board.preview.valid) return null;
    const stages = [...value.stages];
    // Old saves may contain the completed walk but lack its proximity cue.
    for (const stage of level.definition.stages) {
      if (!stage.triggerSphere || !stage.at || stages.includes(stage.id)) continue;
      const node = stage.at;
      if (flow.playerCell === node || flow.activeRoute?.cells.includes(node) ||
          flow.committedRoutes.some(route => route.cells.includes(node))) stages.push(stage.id);
    }
    const blue = level.definition.stages.find(stage => stage.cue === 'TreeBlueAnimator');
    if (blue) {
      const current = stages.indexOf(blue.id);
      const active = stageSatisfied(level, {flow, stages, seen:value.seen}, blue.id);
      if (active && current < 0) stages.push(blue.id);
      if (!active && current >= 0) stages.splice(current, 1);
    }
    const box=level.definition.chapter===3?recoverBox(level,value.box,level.nodes.get(flow.playerCell)!.position):undefined;
    return { flow, stages, seen: value.seen, ...(box!==undefined?{box}:{}) };
  } catch { return null; }
}
export function restoreRuntime(level: RuntimeLevel, value: RuntimeState | undefined): RuntimeState | null {
  if (!value) return null;
  if(level.definition.chapter===3&&value.box===undefined&&value.pending==='box-crossing')
    value={...value,box:[-146,125]};
  const base = checkedSnapshot(level, value);
  if (!base) return null;
  const undo = (Array.isArray(value.undo) ? value.undo : []).map(s => checkedSnapshot(level, s));
  const redo = (Array.isArray(value.redo) ? value.redo : []).map(s => checkedSnapshot(level, s));
  if (undo.some(s => !s) || redo.some(s => !s)) return null;
  const pending = value.pending==='truth'&&level.definition.truthNode===base.flow.playerCell&&!base.seen.includes('truth')?'truth':typeof value.pending === 'string' && level.definition.stages.some(s => s.id === value.pending) && !base.stages.includes(value.pending) ? value.pending : null;
  const state: RuntimeState = { ...base, undo: undo as RuntimeSnapshot[], redo: redo as RuntimeSnapshot[], pending };
  if(state.pending&&state.pending!=='truth'&&!stageSatisfied(level,state,state.pending))state.pending=null;
  if (value.routeOrigin) state.routeOrigin = checkedSnapshot(level, value.routeOrigin) ?? undefined;
  state.flow = { ...state.flow, phase: runtimeWon(level, state) ? 'victory' : state.flow.activeRoute ? 'routing' : 'navigation' };
  return state;
}
export function migrateFirstLevel(level: RuntimeLevel, text: string | null): RuntimeState | null {
  if (!text || level.definition.chapter !== 1) return null;
  const old = restoreGameState(FIRST_LEVEL_NORMALIZED, text);
  if (!old) return null;
  const remap = (flow: GameState): GameState => {
    const route = (r: GameState['committedRoutes'][number]) => ({ ...r,
      sourceId: level.normalized.sourceByCell.get(FIRST_LEVEL_NORMALIZED.sourceById.get(r.sourceId)!.cell)!.id,
      sinkId: r.sinkId ? level.normalized.sinkByCell.get(FIRST_LEVEL_NORMALIZED.sinkById.get(r.sinkId)!.cell)!.id : undefined,
    });
    return { ...flow, levelId: level.definition.id, committedRoutes: flow.committedRoutes.map(r => route(r) as typeof r), redoStack: [],
      activeRoute: flow.activeRoute ? route(flow.activeRoute as GameState['committedRoutes'][number]) : null };
  };
  try { return restoreRuntime(level, { ...initialRuntime(level), flow: remap(old) }); } catch { return null; }
}
