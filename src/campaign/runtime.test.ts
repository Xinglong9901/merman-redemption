import { describe, expect, it } from 'vitest';
import { derive, expandStraightPath } from '../core/engine';
import { initialRuntime, normalizeGraph, reduceRuntime, type RuntimeAction } from './runtime';
import { parseCampaign, restoreRuntime } from './storage';
import type { LevelDefinitionV2, RuntimeState } from './types';

const definition: LevelDefinitionV2 = { schemaVersion: 2, id: 'test', revision: 1, chapter: 4, title: '传送测试',
  nodes: ['a','b','c','d'].map((id, i) => ({ id, position: [i * 50, i > 1 ? 50 : 0, 0] })),
  edges: [{ id:'ab', from:'a', to:'b', kind:'walk', bidirectional:true }, { id:'bc', from:'b', to:'c', kind:'portal' }, { id:'dc', from:'d', to:'c', kind:'walk', bidirectional:true }],
  corridors:[['a','b'],['d','c']], sources:[{id:'blue',node:'a',color:4},{id:'yellow',node:'d',color:2}],
  sinks:[{id:'green',node:'c',required:6}], spawn:'a', requiredNodes:['a','b','c','d'],
  stages:[{id:'restore',sinks:['green'],coverage:['a','b','c','d'],cue:'river'}], completion:'flow' };
const level = normalizeGraph(definition);
function actions(state: RuntimeState, list: RuntimeAction[]) {
  for (const a of list) { const next = reduceRuntime(level, state, a); if (!next.ok) throw Error(next.error.message); state = next.state; }
  return state;
}
const first: RuntimeAction[] = [{type:'StartRoute'}, {type:'MoveOne',to:'b'}, {type:'MoveOne',to:'c'}, {type:'CommitAtSink'}];
const second: RuntimeAction[] = [{type:'MoveOne',to:'d'}, {type:'StartRoute'}, {type:'MoveOne',to:'c'}, {type:'CommitAtSink'}];
describe('campaign graph and transactional stages', () => {
  it('does not invent a straight path across a portal or between stacked roads', () => {
    expect(expandStraightPath(level.normalized,'a','c').ok).toBe(false);
    expect(level.normalized.adjacency.get('c')?.has('b')).toBe(false);
  });
  it('carries blue through portal, then combines yellow at the green sink', () => {
    let state = actions(initialRuntime(level), first);
    expect(derive(level.normalized,state.flow).canonical.sinkStates.get('green')?.satisfied).toBe(false);
    state = actions(state, second);
    expect(state.pending).toBe('restore');
    expect(state.flow.phase).not.toBe('victory');
    const finish = reduceRuntime(level,state,{type:'CompleteCue',id:'restore'});
    expect(finish.ok).toBe(true);
    if (finish.ok) {
      expect(finish.state.flow.phase).toBe('victory');
      expect(finish.events.filter(e=>e.type==='level-won')).toHaveLength(1);
      expect(reduceRuntime(level,finish.state,{type:'CompleteCue',id:'restore'}).ok).toBe(false);
    }
  });
  it('undoes the second infusion and its mechanism, redo restores the result', () => {
    const completed = actions(initialRuntime(level), [...first,...second,{type:'CompleteCue',id:'restore'}]);
    const undone = actions(completed,[{type:'Undo'}]);
    expect(undone.stages).toEqual([]);
    expect(undone.flow.committedRoutes).toHaveLength(1);
    expect(derive(level.normalized,undone.flow).canonical.sinkStates.get('green')?.arriving).toBe(4);
    expect(actions(undone,[{type:'Redo'}]).flow.phase).toBe('victory');
  });
  it('restores active and complete state without storing derived colors', () => {
    const completed = actions(initialRuntime(level), [...first,...second,{type:'CompleteCue',id:'restore'}]);
    expect(restoreRuntime(level,JSON.parse(JSON.stringify(completed)))).toEqual(completed);
    expect(parseCampaign('{bad').current).toBe(1);
    expect(restoreRuntime(level,{...completed, flow:{...completed.flow,playerCell:'missing'}})).toBeNull();
  });
  it('continues a directly selected chapter before earlier chapters are complete', () => {
    const save = parseCampaign(null);
    expect(parseCampaign(JSON.stringify({ ...save, current: 3 })).current).toBe(3);
  });
  it('validates the entire long move before changing state', () => {
    const badDefinition: LevelDefinitionV2 = {...definition,corridors:[['a','b','c']],edges:definition.edges.map(e=>e.id==='bc'?{...e,requires:['restore']}:e)};
    const gated=normalizeGraph(badDefinition), state=initialRuntime(gated);
    const next=reduceRuntime(gated,state,{type:'MoveStraight',to:'c'});
    expect(next.ok).toBe(false); expect(next.state).toBe(state);
  });
  it('stops at a story node and only acknowledges it after reading, including reload',()=>{
    const story=normalizeGraph({...definition,truthNode:'b',corridors:[['a','b','c']]});let state=initialRuntime(story);
    const start=reduceRuntime(story,state,{type:'StartRoute'});if(!start.ok)throw Error('start');state=start.state;
    const moved=reduceRuntime(story,state,{type:'MoveStraight',to:'c'});if(!moved.ok)throw Error('move');
    expect(moved.state.flow.playerCell).toBe('b');expect(moved.state.pending).toBe('truth');expect(moved.state.seen).toEqual([]);
    const restored=restoreRuntime(story,JSON.parse(JSON.stringify(moved.state)))!;expect(restored.pending).toBe('truth');
    const ack=reduceRuntime(story,restored,{type:'CompleteCue',id:'truth'});expect(ack.ok&&ack.state.seen).toEqual(['truth']);
  });
  it('redoing a completed board emits the completion transition once',()=>{
    const completed=actions(initialRuntime(level),[...first,...second,{type:'CompleteCue',id:'restore'}]);
    const undone=actions(completed,[{type:'Undo'}]);const redo=reduceRuntime(level,undone,{type:'Redo'});
    expect(redo.ok&&redo.events.filter(e=>e.type==='level-won')).toHaveLength(1);
  });
});
