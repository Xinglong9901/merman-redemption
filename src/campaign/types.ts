import type { ColorMask, GameState, NormalizedLevel } from '../core/types';

export type Vec3 = readonly [number, number, number];
export interface GraphNode { id: string; position: Vec3; row?: number; col?: number; region?: string; }
export interface GraphEdge {
  id: string; from: string; to: string; kind: 'walk' | 'bridge' | 'portal' | 'boat';
  bidirectional?: boolean; requires?: readonly string[]; carrying?: 'required' | 'forbidden' | 'either';
}
export interface RestorationStage {
  id: string; sinks: readonly string[]; coverage: readonly string[];
  at?: string; transportTo?: string; cue: string; requires?: readonly string[];
  passive?: boolean;
  triggerSphere?: { center: Vec3; radius: number };
}
export interface LevelDefinitionV2 {
  schemaVersion: 2; id: string; revision: number; chapter: number; title: string;
  nodes: readonly GraphNode[]; edges: readonly GraphEdge[];
  corridors: readonly (readonly string[])[];
  sources: readonly { id: string; node: string; color: ColorMask }[];
  sinks: readonly { id: string; node: string; required: ColorMask }[];
  spawn: string; requiredNodes: readonly string[];
  stages: readonly RestorationStage[]; completion: 'flow' | 'stages' | 'offering' | 'exhibit';
  truthNode?: string;
}
export interface LevelPresentationV2 {
  schemaVersion: 2; levelId: string; scene: string;
  // Exported art is right-handed. Gameplay source remains Unity coordinates.
  worldScale: number; camera: { target: Vec3; yaw: number; pitch: number; span: number };
  background: string; lighting?: unknown; postprocess?: unknown;
  character: string; media?: string; metadata?: string;
}
export interface RuntimeSnapshot { box?:readonly [x:number,z:number]|null; flow: GameState; stages: readonly string[]; seen: readonly string[]; }
export interface RuntimeState extends RuntimeSnapshot {
  undo: readonly RuntimeSnapshot[]; redo: readonly RuntimeSnapshot[];
  pending: string | null;
  routeOrigin?: RuntimeSnapshot;
}
export interface RuntimeLevel {
  definition: LevelDefinitionV2; normalized: NormalizedLevel;
  nodes: ReadonlyMap<string, GraphNode>; edges: ReadonlyMap<string, GraphEdge>;
}
export interface CampaignSaveV2 {
  schemaVersion: 2; current: number; unlocked: number; completed: readonly number[];
  prologueSeen: boolean; endingSeen: boolean; muted: boolean;
  levels: Record<string, { revision: number; state: RuntimeState }>;
}
export interface CampaignChapter { id: string; title: string; subtitle: string; }
export const CHAPTERS: readonly CampaignChapter[] = [
  { id: 'level-1', title: '来访', subtitle: '霓虹之城' },
  { id: 'level-2', title: '工厂', subtitle: '顺流而下' },
  { id: 'level-3', title: '自由', subtitle: '森林之心' },
  { id: 'level-4', title: '渎职', subtitle: '破碎漠地' },
  { id: 'level-5', title: '重逢', subtitle: '河流尽头' },
];
