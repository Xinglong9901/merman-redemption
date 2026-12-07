export type Coord = readonly [row: number, col: number];
// V1 uses row,col; V2 uses stable graph IDs, independent of world coordinates.
export type CellId = string;
export type ColorName = 'R' | 'Y' | 'B' | 'O' | 'P' | 'G';
export type ColorMask = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface LevelDefinitionV1 {
  schemaVersion: 1;
  id: string;
  ruleset: 'ryb-flow-v1';
  grid: {
    rows: number;
    cols: number;
    routeMask: readonly string[];
    stagingCell: Coord;
    stagingLinks: readonly Coord[];
  };
  sources: readonly {
    id: string;
    at: Coord;
    color: 'R' | 'Y' | 'B';
  }[];
  sinks: readonly {
    id: string;
    at: Coord;
    requires: ColorName;
  }[];
}

export interface LevelPresentationV1 {
  levelId: string;
  theme: string;
  camera: {
    yaw: number;
    pitch: number;
    minPitch: number;
    maxPitch: number;
  };
  assets: readonly {
    id: string;
    source: string;
    position: readonly [number, number, number];
    rotation: readonly [number, number, number];
    scale: readonly [number, number, number];
  }[];
}

export interface SourceDefinition {
  id: string;
  cell: CellId;
  color: ColorMask;
}

export interface SinkDefinition {
  id: string;
  cell: CellId;
  required: ColorMask;
}

export interface NormalizedLevel {
  id: string;
  corridors?: readonly (readonly CellId[])[];
  requireAllSources?: boolean;
  deferVictory?: boolean;
  rows: number;
  cols: number;
  routeCells: ReadonlySet<CellId>;
  requiredCells: ReadonlySet<CellId>;
  stagingCell: CellId;
  adjacency: ReadonlyMap<CellId, ReadonlySet<CellId>>;
  sources: readonly SourceDefinition[];
  sinks: readonly SinkDefinition[];
  sourceById: ReadonlyMap<string, SourceDefinition>;
  sourceByCell: ReadonlyMap<CellId, SourceDefinition>;
  sinkById: ReadonlyMap<string, SinkDefinition>;
  sinkByCell: ReadonlyMap<CellId, SinkDefinition>;
}

export interface DraftRoute {
  id: string;
  sourceId: string;
  cells: readonly CellId[];
}

export interface CommittedRoute extends DraftRoute {
  sinkId: string;
}

export interface GameState {
  levelId: string;
  phase: 'navigation' | 'routing' | 'victory';
  playerCell: CellId;
  activeRoute: DraftRoute | null;
  committedRoutes: readonly CommittedRoute[];
  redoStack: readonly CommittedRoute[];
  usedSourceIds: readonly string[];
  sinkRouteIdsById: Readonly<Record<string, readonly string[]>>;
  nextRouteSequence: number;
}

export type GameAction =
  | { type: 'MoveOne'; to: CellId }
  | { type: 'MoveStraight'; to: CellId }
  | { type: 'StartRoute'; sourceId?: string }
  | { type: 'CommitAtSink'; sinkId?: string }
  | { type: 'StepBack' }
  | { type: 'CancelRoute' }
  | { type: 'Undo' }
  | { type: 'Redo' }
  | { type: 'Restart' };

export type RuleErrorCode =
  | 'GAME_LOCKED'
  | 'NOT_ADJACENT'
  | 'NOT_STRAIGHT'
  | 'PATH_BLOCKED'
  | 'NO_ACTIVE_ROUTE'
  | 'ROUTE_ALREADY_ACTIVE'
  | 'SOURCE_NOT_FOUND'
  | 'SOURCE_NOT_HERE'
  | 'SOURCE_USED'
  | 'SINK_NOT_FOUND'
  | 'SINK_NOT_HERE'
  | 'SELF_INTERSECTION'
  | 'CELL_CAPACITY'
  | 'EDGE_CAPACITY'
  | 'THREE_PRIMARY_MIX'
  | 'NOTHING_TO_UNDO'
  | 'NOTHING_TO_REDO'
  | 'INVALID_ROUTE';

export interface RuleError {
  code: RuleErrorCode;
  message: string;
  cell?: CellId;
}

export type GameEvent =
  | { type: 'route-started'; routeId: string }
  | { type: 'route-committed'; routeId: string; sinkId: string }
  | { type: 'route-cancelled'; routeId: string }
  | { type: 'route-undone'; routeId: string }
  | { type: 'route-redone'; routeId: string }
  | { type: 'sink-activated'; sinkId: string }
  | { type: 'sink-deactivated'; sinkId: string }
  | { type: 'level-won' }
  | { type: 'level-restarted' };

export type ReducerResult =
  | { ok: true; state: GameState; events: readonly GameEvent[] }
  | { ok: false; state: GameState; error: RuleError };

export interface RouteDerivation {
  routeId: string;
  masks: readonly ColorMask[];
}

export interface SinkDerivation {
  sinkId: string;
  routeIds: readonly string[];
  contributions: readonly { routeId: string; terminalMask: ColorMask }[];
  arriving: ColorMask;
  required: ColorMask;
  satisfied: boolean;
}

export interface BoardDerivation {
  valid: boolean;
  error?: RuleError;
  routes: ReadonlyMap<string, RouteDerivation>;
  cellMasks: ReadonlyMap<CellId, ColorMask>;
  cellOccupancy: ReadonlyMap<CellId, number>;
  edgeOccupancy: ReadonlyMap<string, number>;
  coveredCells: ReadonlySet<CellId>;
  sinkStates: ReadonlyMap<string, SinkDerivation>;
}

export interface DerivedGameState {
  canonical: BoardDerivation;
  preview: BoardDerivation;
  won: boolean;
}
