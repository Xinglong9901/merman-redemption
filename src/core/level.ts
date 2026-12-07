import type {
  CellId,
  ColorMask,
  ColorName,
  Coord,
  LevelDefinitionV1,
  NormalizedLevel,
} from './types';

export const COLOR_MASK = {
  NONE: 0,
  R: 0b001,
  Y: 0b010,
  O: 0b011,
  B: 0b100,
  P: 0b101,
  G: 0b110,
  ILLEGAL: 0b111,
} as const satisfies Record<string, ColorMask>;

export const COLOR_NAMES: Readonly<Record<ColorName, ColorMask>> = {
  R: COLOR_MASK.R,
  Y: COLOR_MASK.Y,
  B: COLOR_MASK.B,
  O: COLOR_MASK.O,
  P: COLOR_MASK.P,
  G: COLOR_MASK.G,
};

export const FIRST_LEVEL: LevelDefinitionV1 = {
  schemaVersion: 1,
  id: 'neoncity-0',
  ruleset: 'ryb-flow-v1',
  grid: {
    rows: 8,
    cols: 8,
    routeMask: [
      '..#..#..',
      '.#####..',
      '..#..###',
      '.##..###',
      '.##..##.',
      '......#.',
      '#######.',
      '........',
    ],
    stagingCell: [7, 0],
    stagingLinks: [[6, 0]],
  },
  sources: [
    { id: 'source_y_top', at: [0, 2], color: 'Y' },
    { id: 'source_b_top', at: [1, 4], color: 'B' },
    { id: 'source_b_left', at: [3, 1], color: 'B' },
    { id: 'source_r_bottom', at: [6, 0], color: 'R' },
    { id: 'source_y_bottom', at: [6, 6], color: 'Y' },
  ],
  sinks: [
    { id: 'sink_y_top', at: [0, 5], requires: 'Y' },
    { id: 'sink_g_upper', at: [1, 1], requires: 'G' },
    { id: 'sink_g_lower', at: [3, 2], requires: 'G' },
    { id: 'sink_b_middle', at: [4, 2], requires: 'B' },
    { id: 'sink_r_bottom', at: [6, 5], requires: 'R' },
  ],
};

export const cellId = ([row, col]: Coord): CellId => `${row},${col}`;

export const parseCellId = (id: CellId): Coord => {
  const [row, col] = id.split(',').map(Number);
  return [row, col];
};

export const edgeKey = (left: CellId, right: CellId): string =>
  left < right ? `${left}|${right}` : `${right}|${left}`;

export function normalizeLevel(definition: LevelDefinitionV1): NormalizedLevel {
  if (definition.schemaVersion !== 1 || definition.ruleset !== 'ryb-flow-v1') {
    throw new Error('Unsupported Merman level schema.');
  }
  const { rows, cols, routeMask } = definition.grid;
  if (routeMask.length !== rows || routeMask.some((row) => row.length !== cols)) {
    throw new Error(`routeMask must be exactly ${rows}×${cols}.`);
  }

  const routeCells = new Set<CellId>();
  const assertInBounds = ([row, col]: Coord, label: string): void => {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= rows || col >= cols) {
      throw new Error(`${label} [${row},${col}] is outside the ${rows}×${cols} grid.`);
    }
  };
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const marker = routeMask[row][col];
      if (marker !== '#' && marker !== '.') throw new Error(`Unknown route marker ${marker}.`);
      if (marker === '#') routeCells.add(cellId([row, col]));
    }
  }

  assertInBounds(definition.grid.stagingCell, 'Staging cell');
  const stagingCell = cellId(definition.grid.stagingCell);
  if (routeCells.has(stagingCell)) throw new Error('Staging cell cannot be a required route cell.');

  const adjacency = new Map<CellId, Set<CellId>>();
  const navigable = new Set<CellId>([...routeCells, stagingCell]);
  for (const id of navigable) adjacency.set(id, new Set());

  const cardinal: readonly Coord[] = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const id of routeCells) {
    const [row, col] = parseCellId(id);
    for (const [dr, dc] of cardinal) {
      const neighbor = cellId([row + dr, col + dc]);
      if (routeCells.has(neighbor)) adjacency.get(id)?.add(neighbor);
    }
  }
  for (const link of definition.grid.stagingLinks) {
    assertInBounds(link, 'Staging link');
    const linked = cellId(link);
    if (!routeCells.has(linked)) throw new Error(`Staging link ${linked} is not a route cell.`);
    adjacency.get(stagingCell)?.add(linked);
    adjacency.get(linked)?.add(stagingCell);
  }

  const sourceById = new Map<string, NormalizedLevel['sources'][number]>();
  const sourceByCell = new Map<CellId, NormalizedLevel['sources'][number]>();
  const sources = definition.sources.map((source) => {
    assertInBounds(source.at, `Source ${source.id}`);
    const normalized = { id: source.id, cell: cellId(source.at), color: COLOR_NAMES[source.color] };
    if (sourceById.has(source.id) || sourceByCell.has(normalized.cell)) throw new Error('Duplicate source.');
    if (!routeCells.has(normalized.cell)) throw new Error(`Source ${source.id} is outside route cells.`);
    sourceById.set(source.id, normalized);
    sourceByCell.set(normalized.cell, normalized);
    return normalized;
  });

  const sinkById = new Map<string, NormalizedLevel['sinks'][number]>();
  const sinkByCell = new Map<CellId, NormalizedLevel['sinks'][number]>();
  const sinks = definition.sinks.map((sink) => {
    assertInBounds(sink.at, `Sink ${sink.id}`);
    const normalized = { id: sink.id, cell: cellId(sink.at), required: COLOR_NAMES[sink.requires] };
    if (sinkById.has(sink.id) || sinkByCell.has(normalized.cell)) throw new Error('Duplicate sink.');
    if (!routeCells.has(normalized.cell)) throw new Error(`Sink ${sink.id} is outside route cells.`);
    sinkById.set(sink.id, normalized);
    sinkByCell.set(normalized.cell, normalized);
    return normalized;
  });

  return {
    id: definition.id,
    rows,
    cols,
    routeCells,
    requiredCells: new Set(routeCells),
    stagingCell,
    adjacency,
    sources,
    sinks,
    sourceById,
    sourceByCell,
    sinkById,
    sinkByCell,
  };
}

export const FIRST_LEVEL_NORMALIZED = normalizeLevel(FIRST_LEVEL);
