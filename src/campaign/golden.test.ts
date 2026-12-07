import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe,it,expect } from 'vitest';
import { derive } from '../core/engine';
import { initialRuntime,normalizeGraph,reduceRuntime,type RuntimeAction } from './runtime';
import { restoreRuntime } from './storage';
import { BOX_HOME, moveBox, recoverBox } from './forestBox';
import type { LevelDefinitionV2 } from './types';

describe('campaign replays through the browser reducer',()=>{
  for(const n of [1,2,3,5])it(`chapter ${n}: real movement, cumulative color, mechanisms and exactly one completion`,()=>{
    const bundle=JSON.parse(readFileSync(resolve('public/assets/campaign',`level${n}.json`),'utf8'));
    const level=normalizeGraph(bundle.definition as LevelDefinitionV2);let state=initialRuntime(level),wins=0;
    const dispatch=(action:RuntimeAction)=>{const result=reduceRuntime(level,state,action);if(!result.ok)throw Error(`${n}: ${JSON.stringify(action)} @ ${state.flow.playerCell}: ${result.error.message}`);state=result.state;wins+=result.events.filter(e=>e.type==='level-won').length;
      expect(derive(level.normalized,state.flow).preview.valid).toBe(true);
    };
    for(const action of bundle.golden.actions){
      if(state.pending==='truth')dispatch({type:'CompleteCue',id:'truth'});
      if(action.type==='move')dispatch({type:'MoveOne',to:action.to});
      else if(action.type==='start')dispatch({type:'StartRoute',sourceId:action.sourceId});
      else if(action.type==='commit')dispatch({type:'CommitAtSink',sinkId:action.sinkId});
      else if(action.type==='complete-stage'&&state.pending===action.stageId)dispatch({type:'CompleteCue',id:action.stageId});
    }
    for(let i=0;i<10&&state.pending;i++)dispatch({type:'CompleteCue',id:state.pending});
    expect(state.flow.phase).toBe('victory');expect(wins).toBe(1);
    const board=derive(level.normalized,state.flow).canonical;
    expect([...board.sinkStates.values()].every(s=>s.satisfied)).toBe(true);
    expect([...level.normalized.requiredCells].every(c=>board.coveredCells.has(c))).toBe(true);
    expect([...board.cellMasks.values()].includes(7)).toBe(false);
    expect(restoreRuntime(level,JSON.parse(JSON.stringify(state)))?.flow).toEqual(state.flow);
    expect(reduceRuntime(level,state,{type:'CommitAtSink'}).ok).toBe(false);
  });
});

it('keeps the original desert tableau at its spawn until next',()=>{
  const bundle=JSON.parse(readFileSync(resolve('public/assets/campaign/level4.json'),'utf8'));
  const level=normalizeGraph(bundle.definition),state=initialRuntime(level);
  expect(level.definition.completion).toBe('exhibit');
  expect([...level.nodes.keys()]).toEqual(['5,4']);
  expect(level.definition.edges).toEqual([]);
  expect(bundle.overrides).toBeNull();
  expect(reduceRuntime(level,state,{type:'MoveOne',to:'5,3'}).ok).toBe(false);
  expect(reduceRuntime(level,state,{type:'Resume'})).toEqual({ok:true,state,events:[]});
});

it('pushes the forest crate on contact and restores a fallen crate at a clear spawn',()=>{
  const {definition}=JSON.parse(readFileSync(resolve('public/assets/campaign/level3.json'),'utf8'));
  const level=normalizeGraph(definition);
  const path=['1,6','2,6','3,6','4,6'].map(id=>level.nodes.get(id)!.position);
  const first=moveBox(level,BOX_HOME,path[0],path[1]);
  expect(first.contact).toBeGreaterThan(0);
  expect(first.end![0]).toBeGreaterThan(BOX_HOME[0]);
  expect(first.fall).toBe(false);
  const second=moveBox(level,first.end,path[1],path[2]);
  const offEdge=moveBox(level,second.end,path[2],path[3]);
  expect(offEdge.fall).toBe(true);
  expect(offEdge.end).toEqual(BOX_HOME);
  expect(recoverBox(level,null,path[1])).toBeNull();
  expect(recoverBox(level,null,path[2])).toEqual(BOX_HOME);
});

it('crossing the factory lift triggers it once, including uncolored walks and old saves',()=>{
  const {definition}=JSON.parse(readFileSync(resolve('public/assets/campaign/level2.json'),'utf8'));
  const level=normalizeGraph(definition), initial=initialRuntime(level);
  const atSource={...initial,flow:{...initial.flow,playerCell:'1,7'}};
  let state=atSource;
  const doAction=(action:RuntimeAction)=>{
    const result=reduceRuntime(level,state,action);
    if(!result.ok)throw Error(result.error.message);
    state=result.state;
    return result.events.filter(e=>e.type==='cue'&&e.id==='lift-reveal').length;
  };
  expect(definition.stages.find((s:{id:string})=>s.id==='lift-reveal').triggerSphere).toEqual({center:[-125,0,25],radius:25});
  expect(doAction({type:'MoveStraight',to:'1,3'})).toBe(1);
  expect(doAction({type:'MoveStraight',to:'1,6'})).toBe(0);
  state=atSource;
  doAction({type:'StartRoute',sourceId:'source-1,7'});
  expect(doAction({type:'MoveStraight',to:'1,2'})).toBe(1);
  expect(state.flow.committedRoutes).toHaveLength(0);
  expect(restoreRuntime(level,{...state,stages:[]})?.stages).toContain('lift-reveal');
  doAction({type:'CancelRoute'});
  expect(state.stages).not.toContain('lift-reveal');
  doAction({type:'StartRoute',sourceId:'source-1,7'});
  expect(doAction({type:'MoveStraight',to:'1,2'})).toBe(1);
  doAction({type:'CommitAtSink',sinkId:'sink-1,2'});
  expect(restoreRuntime(level,{...state,stages:[]})?.stages).toContain('lift-reveal');
  doAction({type:'Undo'});
  expect(state.stages).not.toContain('lift-reveal');
  expect(doAction({type:'Redo'})).toBe(0);
  expect(state.stages).toContain('lift-reveal');
});

it('grows blue leaves at the live tributary and green leaves at the final forest offering',()=>{
  const bundle=JSON.parse(readFileSync(resolve('public/assets/campaign/level3.json'),'utf8'));
  const level=normalizeGraph(bundle.definition),actions=bundle.golden.actions as {type:string;to?:string;sourceId?:string;sinkId?:string;stageId?:string}[];
  let state=initialRuntime(level);
  const doAction=(action:RuntimeAction)=>{
    const result=reduceRuntime(level,state,action);
    if(!result.ok)throw Error(result.error.message);
    state=result.state;
    return result.events;
  };
  const apply=(action:typeof actions[number])=>{
    if(action.type==='move')return doAction({type:'MoveOne',to:action.to!});
    if(action.type==='start')return doAction({type:'StartRoute',sourceId:action.sourceId!});
    if(action.type==='commit')return doAction({type:'CommitAtSink',sinkId:action.sinkId!});
    if(state.pending===action.stageId)return doAction({type:'CompleteCue',id:action.stageId!});
    return [];
  };
  const start=actions.findIndex(a=>a.type==='start'&&a.sourceId==='source-7,5');
  for(const action of actions.slice(0,start+2))apply(action);
  expect(state.flow.playerCell).toBe('6,5');
  expect(state.stages).toEqual(['box-crossing']);
  expect(derive(level.normalized,state.flow).preview.sinkStates.get('sink-7,4')?.satisfied).toBe(false);
  const before=state;
  expect(doAction({type:'MoveStraight',to:'6,1'})).toContainEqual({type:'cue',id:'blue-tree'});
  expect(state.flow.playerCell).toBe('6,1');
  expect(state.pending).toBeNull();
  expect(state.flow.activeRoute?.sourceId).toBe('source-7,5');
  state=before;
  expect(doAction({type:'MoveOne',to:'6,4'})).toContainEqual({type:'cue',id:'blue-tree'});
  const mixed=state;
  expect(state.stages).toContain('blue-tree');
  const board=derive(level.normalized,state.flow);
  expect(board.canonical.sinkStates.get('sink-7,4')?.satisfied).toBe(false);
  expect(board.preview.sinkStates.get('sink-7,4')?.satisfied).toBe(true);
  const legacy={...mixed,stages:['box-crossing'],pending:'blue-tree'};
  const loaded=restoreRuntime(level,JSON.parse(JSON.stringify(legacy)))!;
  expect(loaded.stages).toContain('blue-tree');
  expect(loaded.pending).toBeNull();
  expect(loaded.flow.activeRoute).toEqual(mixed.flow.activeRoute);
  state=loaded;
  expect(doAction({type:'MoveOne',to:'6,5'})).toContainEqual({type:'cue-reverted',id:'blue-tree'});
  expect(state.stages).not.toContain('blue-tree');
  expect(restoreRuntime(level,{...state,stages:['box-crossing','blue-tree']})?.stages).not.toContain('blue-tree');
  expect(doAction({type:'MoveOne',to:'6,4'})).toContainEqual({type:'cue',id:'blue-tree'});
  doAction({type:'CancelRoute'});
  expect(state.stages).not.toContain('blue-tree');
  expect(state.flow.playerCell).toBe('7,5');
  state=mixed;
  let green=0,blue=0,wins=0;
  for(const a of actions.slice(start+3)){
    for(const e of apply(a)){
      if(e.type==='cue'&&e.id==='green-tree'){expect(a.type).toBe('commit');expect(state.flow.activeRoute).toBeNull();green++;}
      if(e.type==='cue'&&e.id==='blue-tree')blue++;
      if(e.type==='level-won')wins++;
    }
  }
  expect([blue,green,wins]).toEqual([0,1,1]);
  const completed=state;
  doAction({type:'Undo'});expect(state.stages).toEqual(['box-crossing']);
  doAction({type:'Redo'});expect(state.stages).toEqual(completed.stages);
});
