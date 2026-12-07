import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import legacyLayout from '../content/generated/legacy-neoncity0-layout.json';
import { parseCellId } from '../core/level';
import type { CellId, ColorMask, DerivedGameState, GameState, NormalizedLevel } from '../core/types';

const CELL_SIZE = 2.08;
const UNITY_CELL_SIZE = 50;
const LEGACY_SCALE = CELL_SIZE / UNITY_CELL_SIZE;

const COLOR_HEX: Readonly<Record<ColorMask, number>> = {
  0: 0x8aa0ae,
  1: 0xff5f68,
  2: 0xf4d45f,
  3: 0xff9e4f,
  4: 0x64b8ff,
  5: 0xb982ff,
  6: 0x58dc96,
  7: 0xffffff,
};

const COLOR_SYMBOL: Readonly<Record<ColorMask, string>> = {
  0: '—', 1: 'R', 2: 'Y', 3: 'O', 4: 'B', 5: 'P', 6: 'G', 7: '!',
};

interface LegacyPlacement {
  voxelSource?: string;
  name?: string;
  position: readonly [number, number, number];
  rotation: readonly [number, number, number, number];
  scale: readonly [number, number, number];
  active?: boolean;
  activeInHierarchy?: boolean;
}

interface VoxManifestEntry {
  source: string;
  output: string;
  triangles: number;
}

interface VoxManifest {
  assets: VoxManifestEntry[];
}

interface MarkerLabelHandle {
  element: HTMLDivElement;
  position: THREE.Vector3;
}

export interface SceneAssetProgress {
  loaded: number;
  total: number;
  label: string;
  complete: boolean;
  failed?: boolean;
}

export interface GameSceneCallbacks {
  onCellClick: (cell: CellId) => void;
  onAssetProgress?: (progress: SceneAssetProgress) => void;
  onContextLost?: (lost: boolean) => void;
}

interface PointerSample {
  x: number;
  y: number;
}

export class GameScene {
  readonly canvas: HTMLCanvasElement;
  private readonly labelLayer = document.createElement('div');
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 120);
  private readonly cameraTarget = new THREE.Vector3(0, 0.55, 0);
  private readonly clock = new THREE.Clock();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly routeLayer = new THREE.Group();
  private readonly legacyArt = new THREE.Group();
  private readonly fallbackArt = new THREE.Group();
  private readonly markerLayer = new THREE.Group();
  private readonly markerHaloMaterial = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.32,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly sinkPoolMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  private readonly playerAnchor = new THREE.Group();
  private readonly playerVisual = new THREE.Group();
  private readonly cursor = new THREE.Mesh(
    new THREE.RingGeometry(0.62, 0.75, 32),
    new THREE.MeshBasicMaterial({ color: 0xe7f6ff, transparent: true, opacity: 0.72, side: THREE.DoubleSide }),
  );
  private readonly winWater = new THREE.Mesh(
    new THREE.PlaneGeometry(18.5, 18.5),
    new THREE.MeshBasicMaterial({
      color: 0x3ab8df,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  private readonly pickMeshes: THREE.Mesh[] = [];
  private readonly markerLabels = new Map<string, MarkerLabelHandle>();
  private readonly sinkPoolIndex = new Map<string, number>();
  private sinkPools!: THREE.InstancedMesh;
  private readonly pointerSamples = new Map<number, PointerSample>();
  private readonly callbacks: GameSceneCallbacks;
  private readonly level: NormalizedLevel;
  private frame = 0;
  private motionFrame = 0;
  private disposed = false;
  private interactionEnabled = false;
  private moving = false;
  private visibilityPaused = false;
  private yaw = 45;
  private pitch = 35;
  private zoom = 1;
  private gesturePointer: number | null = null;
  private gestureStart = new THREE.Vector2();
  private gestureYaw = 45;
  private gesturePitch = 35;
  private gestureDragged = false;
  private gestureAxis: 'horizontal' | 'vertical' | null = null;
  private pinchDistance = 0;
  private pinchZoom = 1;
  private pinchOccurred = false;
  private snapStartTime = 0;
  private snapFromYaw = 45;
  private snapToYaw = 45;
  private victoryStartedAt: number | null = null;

  constructor(container: HTMLElement, level: NormalizedLevel, callbacks: GameSceneCallbacks) {
    this.level = level;
    this.callbacks = callbacks;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'game-canvas';
    this.canvas.setAttribute('aria-label', 'Merman 第一关三维体素棋盘');
    container.append(this.canvas);
    this.labelLayer.className = 'scene-label-layer';
    this.labelLayer.setAttribute('aria-hidden', 'true');
    container.append(this.labelLayer);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.isMobile() ? 1.5 : 2));
    this.scene.background = new THREE.Color(0x06111e);
    this.scene.fog = new THREE.FogExp2(0x06111e, 0.024);

    this.scene.add(new THREE.HemisphereLight(0xa8d2ff, 0x07111e, 2.15));
    const key = new THREE.DirectionalLight(0xc9e0ff, 2.5);
    key.position.set(8, 15, 7);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x72b6d8, 0.8);
    fill.position.set(-10, 7, -8);
    this.scene.add(fill);

    this.scene.add(this.legacyArt, this.fallbackArt, this.routeLayer, this.markerLayer);
    this.buildBoardAndFallback();
    this.buildMarkers();
    this.buildFallbackPlayer();
    this.playerAnchor.add(this.playerVisual);
    this.scene.add(this.playerAnchor);

    this.cursor.rotation.x = -Math.PI / 2;
    this.cursor.position.y = 0.63;
    this.scene.add(this.cursor);
    this.winWater.rotation.x = -Math.PI / 2;
    this.winWater.position.y = -0.45;
    this.winWater.renderOrder = 1;
    this.scene.add(this.winWater);

    this.bindEvents();
    this.resize();
    this.updateCamera();
    this.frame = requestAnimationFrame(this.render);
    void this.loadLegacyArt();
  }

  setInteractionEnabled(enabled: boolean): void {
    this.interactionEnabled = enabled;
    this.canvas.classList.toggle('is-interactive', enabled);
  }

  setGameState(state: GameState, derived: DerivedGameState, syncPlayer = true): void {
    if (syncPlayer && !this.moving) this.placePlayer(state.playerCell);
    const cursorPosition = this.cellToWorld(state.playerCell);
    this.cursor.position.set(cursorPosition.x, 0.64, cursorPosition.z);
    const cursorMaterial = this.cursor.material as THREE.MeshBasicMaterial;
    const activeMask = state.activeRoute
      ? derived.preview.routes.get(state.activeRoute.id)?.masks.at(-1) ?? 0
      : 0;
    cursorMaterial.color.setHex(activeMask ? COLOR_HEX[activeMask] : 0xe7f6ff);
    this.rebuildRoutes(state, derived);

    for (const source of this.level.sources) {
      const used = state.usedSourceIds.includes(source.id);
      const label = this.markerLabels.get(source.id)?.element;
      if (label) label.style.opacity = used ? '0.38' : '1';
    }
    for (const sink of this.level.sinks) {
      const sinkState = derived.canonical.sinkStates.get(sink.id);
      const satisfied = Boolean(sinkState?.satisfied);
      const label = this.markerLabels.get(sink.id)?.element;
      const isTarget = Boolean(state.activeRoute && state.playerCell === sink.cell);
      let previewMask = sinkState?.arriving ?? 0;
      if (isTarget && state.activeRoute) {
        previewMask = derived.preview.routes.get(state.activeRoute.id)?.masks.at(-1) ?? 0;
        for (const routeId of sinkState?.routeIds ?? []) {
          previewMask = (previewMask | (derived.preview.routes.get(routeId)?.masks.at(-1) ?? 0)) as ColorMask;
        }
      }
      const wouldSatisfy = isTarget && (previewMask & sink.required) === sink.required;
      if (label) {
        const current = COLOR_SYMBOL[sinkState?.arriving ?? 0];
        const preview = COLOR_SYMBOL[previewMask];
        label.textContent = isTarget
          ? `洞 ${COLOR_SYMBOL[sink.required]} · ${current}→${preview}${wouldSatisfy ? ' ✓' : ''}`
          : `洞 ${COLOR_SYMBOL[sink.required]} · ${current}${satisfied ? ' ✓' : ''}`;
        label.classList.toggle('has-flow', Boolean(sinkState?.routeIds.length));
        label.classList.toggle('is-satisfied', satisfied);
        label.classList.toggle('is-target', isTarget);
        label.classList.toggle('will-satisfy', wouldSatisfy);
      }
      const poolIndex = this.sinkPoolIndex.get(sink.id);
      if (poolIndex !== undefined) {
        const shownMask = isTarget ? previewMask : sinkState?.arriving ?? 0;
        const position = this.cellToWorld(sink.cell);
        const scale = satisfied || wouldSatisfy ? 1.08 : shownMask ? 0.92 : 0.7;
        const matrix = new THREE.Matrix4().compose(
          new THREE.Vector3(position.x, 0.275, position.z),
          new THREE.Quaternion(),
          new THREE.Vector3(scale, scale, scale),
        );
        this.sinkPools.setMatrixAt(poolIndex, matrix);
        this.sinkPools.setColorAt(poolIndex, new THREE.Color(shownMask ? COLOR_HEX[shownMask] : 0x102535));
      }
    }
    this.sinkPools.instanceMatrix.needsUpdate = true;
    if (this.sinkPools.instanceColor) this.sinkPools.instanceColor.needsUpdate = true;
    this.setVictory(state.phase === 'victory');
  }

  async animatePlayerPath(cells: readonly CellId[]): Promise<void> {
    if (cells.length === 0 || this.disposed) return;
    this.moving = true;
    for (const cell of cells) {
      if (this.disposed) break;
      await this.animatePlayerTo(cell);
    }
    this.moving = false;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.motionFrame);
    window.removeEventListener('resize', this.resize);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Sprite)) return;
      if (object instanceof THREE.Mesh) geometries.add(object.geometry);
      const material = object.material;
      if (Array.isArray(material)) material.forEach((entry) => materials.add(entry));
      else materials.add(material);
    });
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
    this.renderer.dispose();
    this.labelLayer.remove();
    this.canvas.remove();
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.resize);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private readonly onVisibilityChange = (): void => {
    this.visibilityPaused = document.hidden;
    if (!document.hidden) this.clock.getDelta();
  };

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.callbacks.onContextLost?.(true);
  };

  private readonly onContextRestored = (): void => {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.isMobile() ? 1.5 : 2));
    this.resize();
    this.callbacks.onContextLost?.(false);
  };

  private readonly resize = (): void => {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    const aspect = width / height;
    const span = this.isMobile() ? 11.8 : 10.3;
    this.camera.left = -span * aspect;
    this.camera.right = span * aspect;
    this.camera.top = span;
    this.camera.bottom = -span;
    this.camera.zoom = this.zoom;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  };

  private readonly render = (now = performance.now()): void => {
    if (this.disposed) return;
    if (!this.visibilityPaused) {
      const elapsed = this.clock.getElapsedTime();
      this.playerVisual.position.y = 0.08 + Math.sin(elapsed * 2.4) * 0.045;
      this.cursor.rotation.z = elapsed * 0.32;
      this.markerHaloMaterial.opacity = 0.28 + Math.sin(elapsed * 2.2) * 0.045;
      this.updateCameraSnap(now);
      this.updateVictory(now);
      this.updateMarkerLabels();
      this.renderer.render(this.scene, this.camera);
      this.canvas.dataset.drawCalls = String(this.renderer.info.render.calls);
      this.canvas.dataset.triangles = String(this.renderer.info.render.triangles);
    }
    this.frame = requestAnimationFrame(this.render);
  };

  private updateCamera(): void {
    const yaw = THREE.MathUtils.degToRad(this.yaw);
    const pitch = THREE.MathUtils.degToRad(this.pitch);
    const radius = 30;
    this.camera.position.set(
      Math.sin(yaw) * Math.cos(pitch) * radius,
      Math.sin(pitch) * radius,
      Math.cos(yaw) * Math.cos(pitch) * radius,
    );
    this.camera.lookAt(this.cameraTarget);
  }

  private updateCameraSnap(now: number): void {
    if (!this.snapStartTime) return;
    const progress = Math.min(1, (now - this.snapStartTime) / 400);
    const eased = 1 - Math.pow(1 - progress, 3);
    this.yaw = THREE.MathUtils.lerp(this.snapFromYaw, this.snapToYaw, eased);
    this.updateCamera();
    if (progress >= 1) this.snapStartTime = 0;
  }

  private snapYaw(): void {
    this.snapFromYaw = this.yaw;
    this.snapToYaw = 45 + Math.round((this.yaw - 45) / 90) * 90;
    this.snapStartTime = performance.now();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.canvas.setPointerCapture(event.pointerId);
    this.pointerSamples.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointerSamples.size === 1) {
      this.gesturePointer = event.pointerId;
      this.gestureStart.set(event.clientX, event.clientY);
      this.gestureYaw = this.yaw;
      this.gesturePitch = this.pitch;
      this.gestureDragged = false;
      this.gestureAxis = null;
      this.pinchOccurred = false;
      this.snapStartTime = 0;
    } else if (this.pointerSamples.size === 2) {
      this.pinchDistance = this.currentPinchDistance();
      this.pinchZoom = this.zoom;
      this.pinchOccurred = true;
      this.gestureDragged = true;
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.pointerSamples.has(event.pointerId)) return;
    this.pointerSamples.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointerSamples.size >= 2) {
      const distance = this.currentPinchDistance();
      if (this.pinchDistance > 0) {
        this.zoom = THREE.MathUtils.clamp(this.pinchZoom * (distance / this.pinchDistance), 0.8, 1.25);
        this.camera.zoom = this.zoom;
        this.camera.updateProjectionMatrix();
      }
      return;
    }
    if (this.gesturePointer !== event.pointerId) return;
    const dx = event.clientX - this.gestureStart.x;
    const dy = event.clientY - this.gestureStart.y;
    const threshold = this.isMobile() ? 12 : 8;
    if (!this.gestureDragged && Math.hypot(dx, dy) >= threshold) {
      this.gestureDragged = true;
      this.gestureAxis = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
    }
    if (this.gestureAxis === 'horizontal') {
      this.yaw = this.gestureYaw - dx * 0.32;
      this.updateCamera();
    } else if (this.gestureAxis === 'vertical') {
      this.pitch = THREE.MathUtils.clamp(this.gesturePitch + dy * 0.16, 25, 55);
      this.updateCamera();
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const sample = this.pointerSamples.get(event.pointerId);
    this.pointerSamples.delete(event.pointerId);
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    if (this.pointerSamples.size === 1) {
      const [remainingId, remaining] = [...this.pointerSamples][0];
      this.gesturePointer = remainingId;
      this.gestureStart.set(remaining.x, remaining.y);
      this.gestureYaw = this.yaw;
      this.gesturePitch = this.pitch;
      this.gestureDragged = true;
      this.gestureAxis = null;
      return;
    }
    if (this.pointerSamples.size > 0 || this.gesturePointer !== event.pointerId) return;
    if (this.gestureAxis === 'horizontal') this.snapYaw();
    if (!this.gestureDragged && !this.pinchOccurred && sample && this.interactionEnabled && !this.moving) {
      this.pickCell(event.clientX, event.clientY);
    }
    this.gesturePointer = null;
    this.gestureAxis = null;
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(-event.deltaY * 0.001), 0.8, 1.25);
    this.camera.zoom = this.zoom;
    this.camera.updateProjectionMatrix();
  };

  private currentPinchDistance(): number {
    const samples = [...this.pointerSamples.values()];
    if (samples.length < 2) return 0;
    return Math.hypot(samples[0].x - samples[1].x, samples[0].y - samples[1].y);
  }

  private pickCell(clientX: number, clientY: number): void {
    const bounds = this.canvas.getBoundingClientRect();
    this.pointerNdc.set(
      ((clientX - bounds.left) / bounds.width) * 2 - 1,
      -((clientY - bounds.top) / bounds.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.intersectObjects(this.pickMeshes, false)[0];
    const cell = hit?.object.userData.cell as CellId | undefined;
    if (cell) this.callbacks.onCellClick(cell);
  }

  private buildBoardAndFallback(): void {
    const platform = new THREE.Mesh(
      new THREE.BoxGeometry(18.8, 0.7, 18.8),
      new THREE.MeshLambertMaterial({ color: 0x101d2d }),
    );
    platform.position.y = -0.42;
    this.fallbackArt.add(platform);
    const routeTileGeometry = new THREE.BoxGeometry(1.62, 0.16, 1.62);
    const routeMaterial = new THREE.MeshLambertMaterial({ color: 0x26384a, transparent: true, opacity: 0.68 });
    const stagingMaterial = new THREE.MeshLambertMaterial({ color: 0x172b3c, transparent: true, opacity: 0.82 });
    const routeMatrices: THREE.Matrix4[] = [];
    const pickGeometry = new THREE.PlaneGeometry(1.92, 1.92);
    const pickMaterial = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    for (const cell of this.level.adjacency.keys()) {
      const position = this.cellToWorld(cell);
      const isStaging = cell === this.level.stagingCell;
      if (isStaging) {
        const tile = new THREE.Mesh(routeTileGeometry, stagingMaterial);
        tile.position.set(position.x, 0.05, position.z);
        tile.renderOrder = 2;
        this.scene.add(tile);
      } else {
        routeMatrices.push(new THREE.Matrix4().makeTranslation(position.x, 0.11, position.z));
      }
      const pick = new THREE.Mesh(pickGeometry, pickMaterial);
      pick.rotation.x = -Math.PI / 2;
      pick.position.set(position.x, 0.82, position.z);
      pick.userData.cell = cell;
      this.pickMeshes.push(pick);
      this.scene.add(pick);
    }
    const routeTiles = new THREE.InstancedMesh(routeTileGeometry, routeMaterial, routeMatrices.length);
    routeMatrices.forEach((matrix, index) => routeTiles.setMatrixAt(index, matrix));
    routeTiles.instanceMatrix.needsUpdate = true;
    routeTiles.renderOrder = 2;
    this.scene.add(routeTiles);
    for (let row = 0; row < this.level.rows; row += 1) {
      for (let col = 0; col < this.level.cols; col += 1) {
        const cell = `${row},${col}` as CellId;
        if (this.level.routeCells.has(cell) || cell === this.level.stagingCell) continue;
        if ((row + col) % 2 === 0 && row < 7) this.addFallbackBuilding(cell, row, col);
      }
    }
  }

  private addFallbackBuilding(cell: CellId, row: number, col: number): void {
    const height = 1.1 + ((row * 5 + col * 3) % 5) * 0.38;
    const group = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(1.28, height, 1.28),
      new THREE.MeshLambertMaterial({ color: (row + col) % 3 === 0 ? 0x253f55 : 0x1a2d42 }),
    );
    base.position.y = height / 2;
    group.add(base);
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(0.92, 0.12, 0.08),
      new THREE.MeshBasicMaterial({ color: (row + col) % 2 ? 0x5bd6ff : 0xff5f91 }),
    );
    sign.position.set(0, height * 0.66, 0.68);
    group.add(sign);
    const position = this.cellToWorld(cell);
    group.position.set(position.x, 0.02, position.z);
    this.fallbackArt.add(group);
  }

  private buildMarkers(): void {
    const base = new THREE.RingGeometry(0.65, 0.77, 32);
    base.rotateX(-Math.PI / 2);
    const markerGeometries: THREE.BufferGeometry[] = [];
    const addHalo = (cell: CellId, mask: ColorMask): void => {
      const geometry = base.clone();
      const color = new THREE.Color(COLOR_HEX[mask]);
      const colorData = new Float32Array(geometry.getAttribute('position').count * 3);
      for (let index = 0; index < colorData.length; index += 3) {
        colorData[index] = color.r;
        colorData[index + 1] = color.g;
        colorData[index + 2] = color.b;
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colorData, 3));
      const position = this.cellToWorld(cell);
      geometry.translate(position.x, 0.25, position.z);
      markerGeometries.push(geometry);
    };
    for (const source of this.level.sources) {
      addHalo(source.cell, source.color);
      this.createMarkerLabel(source.id, source.cell, source.color, true);
    }
    for (const sink of this.level.sinks) {
      addHalo(sink.cell, sink.required);
      this.createMarkerLabel(sink.id, sink.cell, sink.required, false);
    }
    base.dispose();
    const merged = mergeGeometries(markerGeometries, false);
    markerGeometries.forEach((geometry) => geometry.dispose());
    if (!merged) throw new Error('Unable to merge marker halos.');
    const halos = new THREE.Mesh(merged, this.markerHaloMaterial);
    halos.renderOrder = 3;
    this.markerLayer.add(halos);

    const poolGeometry = new THREE.CircleGeometry(0.5, 32);
    poolGeometry.rotateX(-Math.PI / 2);
    this.sinkPools = new THREE.InstancedMesh(poolGeometry, this.sinkPoolMaterial, this.level.sinks.length);
    this.sinkPools.name = 'sink-accumulated-color-pools';
    this.sinkPools.renderOrder = 4;
    this.sinkPools.frustumCulled = false;
    this.level.sinks.forEach((sink, index) => {
      this.sinkPoolIndex.set(sink.id, index);
      const position = this.cellToWorld(sink.cell);
      const matrix = new THREE.Matrix4().compose(
        new THREE.Vector3(position.x, 0.275, position.z),
        new THREE.Quaternion(),
        new THREE.Vector3(0.7, 0.7, 0.7),
      );
      this.sinkPools.setMatrixAt(index, matrix);
      this.sinkPools.setColorAt(index, new THREE.Color(0x102535));
    });
    this.sinkPools.instanceMatrix.needsUpdate = true;
    if (this.sinkPools.instanceColor) this.sinkPools.instanceColor.needsUpdate = true;
    this.markerLayer.add(this.sinkPools);
  }

  private createMarkerLabel(id: string, cell: CellId, mask: ColorMask, source: boolean): void {
    const element = document.createElement('div');
    element.className = `scene-marker-label ${source ? 'is-source' : 'is-sink'}`;
    element.style.setProperty('--marker-color', `#${new THREE.Color(COLOR_HEX[mask]).getHexString()}`);
    element.textContent = `${source ? '泉' : '洞'} ${COLOR_SYMBOL[mask]}`;
    this.labelLayer.append(element);
    const position = this.cellToWorld(cell);
    position.y = 1.42;
    this.markerLabels.set(id, { element, position });
  }

  private updateMarkerLabels(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    for (const { element, position } of this.markerLabels.values()) {
      const projected = position.clone().project(this.camera);
      const visible = projected.z > -1 && projected.z < 1 && Math.abs(projected.x) < 1.15 && Math.abs(projected.y) < 1.15;
      element.hidden = !visible;
      if (!visible) continue;
      const x = (projected.x * 0.5 + 0.5) * width;
      const y = (-projected.y * 0.5 + 0.5) * height;
      element.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -100%)`;
    }
  }

  private buildFallbackPlayer(): void {
    const coat = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.74, 0.42),
      new THREE.MeshLambertMaterial({ color: 0x31465d }),
    );
    coat.position.y = 0.42;
    this.playerVisual.add(coat);
    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.48, 0.44, 0.45),
      new THREE.MeshLambertMaterial({ color: 0xd8d2c8 }),
    );
    head.position.y = 1;
    this.playerVisual.add(head);
    const scarf = new THREE.Mesh(
      new THREE.BoxGeometry(0.64, 0.14, 0.5),
      new THREE.MeshBasicMaterial({ color: 0xe45161 }),
    );
    scarf.position.y = 0.76;
    this.playerVisual.add(scarf);
    this.placePlayer(this.level.stagingCell);
  }

  private rebuildRoutes(state: GameState, derived: DerivedGameState): void {
    this.clearRouteLayer();
    const routeSource = state.activeRoute ? [...state.committedRoutes, state.activeRoute] : state.committedRoutes;
    const nodesByMask = new Map<ColorMask, THREE.Vector3[]>();
    const segmentsByMask = new Map<ColorMask, { from: THREE.Vector3; to: THREE.Vector3 }[]>();
    const segmentKeys = new Set<string>();
    for (const [cell, mask] of derived.preview.cellMasks) {
      const nodes = nodesByMask.get(mask) ?? [];
      const position = this.cellToWorld(cell);
      nodes.push(new THREE.Vector3(position.x, 0.69, position.z));
      nodesByMask.set(mask, nodes);
    }
    for (const route of routeSource) {
      const routeState = derived.preview.routes.get(route.id);
      for (let index = 1; index < route.cells.length; index += 1) {
        const fromCell = route.cells[index - 1];
        const toCell = route.cells[index];
        const mask = routeState?.masks[index] ?? routeState?.masks[index - 1] ?? 0;
        const edgeId = [fromCell, toCell].sort().join('|');
        const key = `${edgeId}:${mask}`;
        if (segmentKeys.has(key)) continue;
        segmentKeys.add(key);
        const segments = segmentsByMask.get(mask) ?? [];
        segments.push({ from: this.cellToWorld(fromCell), to: this.cellToWorld(toCell) });
        segmentsByMask.set(mask, segments);
      }
    }
    const nodeGeometry = new THREE.CylinderGeometry(0.28, 0.28, 0.12, 10);
    const segmentGeometry = new THREE.BoxGeometry(0.34, 0.095, 1);
    for (const [mask, positions] of nodesByMask) {
      const material = new THREE.MeshBasicMaterial({ color: COLOR_HEX[mask], transparent: true, opacity: 0.96 });
      const mesh = new THREE.InstancedMesh(nodeGeometry, material, positions.length);
      positions.forEach((position, index) => mesh.setMatrixAt(index, new THREE.Matrix4().makeTranslation(position.x, position.y, position.z)));
      mesh.renderOrder = 5;
      this.routeLayer.add(mesh);
    }
    for (const [mask, segments] of segmentsByMask) {
      const material = new THREE.MeshBasicMaterial({ color: COLOR_HEX[mask], transparent: true, opacity: 0.9 });
      const mesh = new THREE.InstancedMesh(segmentGeometry, material, segments.length);
      segments.forEach(({ from, to }, index) => {
        const midpoint = from.clone().add(to).multiplyScalar(0.5);
        const distance = from.distanceTo(to);
        const angle = Math.atan2(to.x - from.x, to.z - from.z);
        mesh.setMatrixAt(index, new THREE.Matrix4().compose(
          new THREE.Vector3(midpoint.x, 0.66, midpoint.z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle),
          new THREE.Vector3(1, 1, distance),
        ));
      });
      mesh.renderOrder = 4;
      this.routeLayer.add(mesh);
    }
  }

  private clearRouteLayer(): void {
    for (const child of [...this.routeLayer.children]) {
      this.routeLayer.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        materials.forEach((material) => material.dispose());
      }
    }
  }

  private setVictory(active: boolean): void {
    if (active && this.victoryStartedAt === null) this.victoryStartedAt = performance.now();
    if (!active) {
      this.victoryStartedAt = null;
      this.winWater.position.y = -0.45;
      (this.winWater.material as THREE.MeshBasicMaterial).opacity = 0;
      (this.scene.background as THREE.Color).setHex(0x06111e);
    }
  }

  private updateVictory(now: number): void {
    if (this.victoryStartedAt === null) return;
    const progress = Math.min(1, (now - this.victoryStartedAt) / 1800);
    const eased = 1 - Math.pow(1 - progress, 3);
    this.winWater.position.y = THREE.MathUtils.lerp(-0.45, 0.23, eased);
    (this.winWater.material as THREE.MeshBasicMaterial).opacity = 0.14 * eased;
    (this.scene.background as THREE.Color).lerpColors(new THREE.Color(0x06111e), new THREE.Color(0x0c2332), eased);
  }

  private placePlayer(cell: CellId): void {
    const position = this.cellToWorld(cell);
    this.playerAnchor.position.set(position.x, 0.62, position.z);
  }

  private animatePlayerTo(cell: CellId): Promise<void> {
    const from = this.playerAnchor.position.clone();
    const targetCell = this.cellToWorld(cell);
    const to = new THREE.Vector3(targetCell.x, 0.62, targetCell.z);
    const direction = to.clone().sub(from);
    if (direction.lengthSq() > 0.001) this.playerAnchor.rotation.y = Math.atan2(direction.x, direction.z);
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 35 : 150;
    const started = performance.now();
    return new Promise((resolve) => {
      const step = (now: number): void => {
        if (this.disposed) {
          resolve();
          return;
        }
        const progress = Math.min(1, (now - started) / duration);
        const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
        this.playerAnchor.position.lerpVectors(from, to, eased);
        if (progress >= 1) resolve();
        else this.motionFrame = requestAnimationFrame(step);
      };
      this.motionFrame = requestAnimationFrame(step);
    });
  }

  private async loadLegacyArt(): Promise<void> {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}assets/vox/manifest.json`);
      if (!response.ok) throw new Error(`Asset manifest ${response.status}`);
      const manifest = await response.json() as VoxManifest;
      const bySource = new Map(manifest.assets.map((asset) => [asset.source, asset]));
      const rawPlacements = (legacyLayout.placements as unknown as LegacyPlacement[]).filter((placement) =>
        placement.voxelSource && placement.active !== false && placement.activeInHierarchy !== false &&
        placement.voxelSource !== 'Assets/NEWcharacter/character_v1.vox' &&
        bySource.has(placement.voxelSource),
      );
      const placementKeys = new Set<string>();
      const placements = rawPlacements.filter((placement) => {
        const rounded = [...placement.position, ...placement.rotation, ...placement.scale]
          .map((value) => Math.round(value * 10_000) / 10_000)
          .join(',');
        const key = `${placement.voxelSource}:${rounded}`;
        if (placementKeys.has(key)) return false;
        placementKeys.add(key);
        return true;
      });
      const sources = [...new Set(placements.map((placement) => placement.voxelSource!))];
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const prototypes = new Map<string, THREE.Object3D>();
      let loaded = 0;
      this.callbacks.onAssetProgress?.({ loaded, total: sources.length + 1, label: '读取原体素场景', complete: false });
      for (const source of sources) {
        const entry = bySource.get(source)!;
        try {
          const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}${entry.output}`);
          prototypes.set(source, gltf.scene);
        } catch (error) {
          console.warn(`Unable to load ${source}`, error);
        }
        loaded += 1;
        this.callbacks.onAssetProgress?.({ loaded, total: sources.length + 1, label: '装配原体素场景', complete: false });
      }
      this.legacyArt.scale.setScalar(LEGACY_SCALE);
      this.legacyArt.position.set(0, 0, 0);
      type BatchCategory = 'opaque' | 'emissive' | 'glass';
      interface BatchItem {
        geometry: THREE.BufferGeometry;
        relative: THREE.Matrix4;
        placements: LegacyPlacement[];
      }
      const batchItems: Record<BatchCategory, BatchItem[]> = { opaque: [], emissive: [], glass: [] };
      const mirroredInstances: { prototype: THREE.Object3D; placement: LegacyPlacement; source: string }[] = [];
      for (const source of sources) {
        const prototype = prototypes.get(source);
        if (!prototype) continue;
        const sourcePlacements = placements.filter((placement) => placement.voxelSource === source);
        const positive = sourcePlacements.filter((placement) => placement.scale[0] * placement.scale[1] * placement.scale[2] >= 0);
        const mirrored = sourcePlacements.filter((placement) => placement.scale[0] * placement.scale[1] * placement.scale[2] < 0);
        prototype.updateMatrixWorld(true);
        const rootInverse = prototype.matrixWorld.clone().invert();
        const meshes: THREE.Mesh[] = [];
        prototype.traverse((object) => {
          if (object instanceof THREE.Mesh && !(object instanceof THREE.SkinnedMesh)) meshes.push(object);
        });
        for (const sourceMesh of meshes) {
          const relative = rootInverse.clone().multiply(sourceMesh.matrixWorld);
          const material = Array.isArray(sourceMesh.material) ? sourceMesh.material[0] : sourceMesh.material;
          const category: BatchCategory = material.name.includes('glass')
            ? 'glass'
            : material.name.includes('emissive')
              ? 'emissive'
              : 'opaque';
          batchItems[category].push({ geometry: sourceMesh.geometry, relative, placements: positive });
        }
        mirrored.forEach((placement) => mirroredInstances.push({ prototype, placement, source }));
      }
      const sharedMaterials: Record<BatchCategory, THREE.Material> = {
        opaque: new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true }),
        emissive: new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }),
        glass: new THREE.MeshBasicMaterial({
          color: 0xffffff,
          vertexColors: true,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      };
      for (const category of Object.keys(batchItems) as BatchCategory[]) {
        const items = batchItems[category];
        if (items.length === 0) continue;
        const transformed: THREE.BufferGeometry[] = [];
        for (const item of items) {
          for (const placement of item.placements) {
            const geometry = item.geometry.index ? item.geometry.toNonIndexed() : item.geometry.clone();
            const quantizedPosition = geometry.getAttribute('position');
            if (!(quantizedPosition.array instanceof Float32Array)) {
              const positions = new Float32Array(quantizedPosition.count * 3);
              for (let index = 0; index < quantizedPosition.count; index += 1) {
                positions[index * 3] = quantizedPosition.getX(index);
                positions[index * 3 + 1] = quantizedPosition.getY(index);
                positions[index * 3 + 2] = quantizedPosition.getZ(index);
              }
              geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            }
            geometry.applyMatrix4(this.placementMatrix(placement).multiply(item.relative));
            transformed.push(geometry);
          }
        }
        const merged = mergeGeometries(transformed, false);
        transformed.forEach((geometry) => geometry.dispose());
        if (!merged) throw new Error(`Unable to merge legacy ${category} geometry.`);
        merged.computeBoundingSphere();
        const mesh = new THREE.Mesh(merged, sharedMaterials[category]);
        mesh.name = `legacy-${category}-merged`;
        mesh.frustumCulled = true;
        this.legacyArt.add(mesh);
      }
      for (const { prototype, placement, source } of mirroredInstances) {
        const instance = prototype.clone(true);
        instance.name = placement.name ?? source;
        instance.position.set(-placement.position[0], placement.position[1], placement.position[2]);
        instance.quaternion.set(placement.rotation[0], -placement.rotation[1], -placement.rotation[2], placement.rotation[3]);
        instance.scale.set(...placement.scale);
        instance.traverse((object) => {
          if (object instanceof THREE.Mesh) this.configureLegacyMesh(object);
        });
        this.legacyArt.add(instance);
      }
      await this.loadCharacter(loader, bySource);
      this.fallbackArt.visible = prototypes.size === 0;
      this.callbacks.onAssetProgress?.({
        loaded: sources.length + 1,
        total: sources.length + 1,
        label: prototypes.size ? `已复用 ${placements.length} 个原场景摆件` : '原场景载入失败，已使用轻量替代场景',
        complete: true,
        failed: prototypes.size === 0,
      });
    } catch (error) {
      console.warn('Legacy asset scene unavailable; keeping fallback art.', error);
      this.callbacks.onAssetProgress?.({ loaded: 0, total: 1, label: '原场景载入失败，已使用轻量替代场景', complete: true, failed: true });
    }
  }

  private async loadCharacter(loader: GLTFLoader, bySource: ReadonlyMap<string, VoxManifestEntry>): Promise<void> {
    const source = 'Assets/NEWcharacter/character_v1.vox';
    const entry = bySource.get(source);
    if (!entry) return;
    try {
      const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}${entry.output}`);
      this.playerVisual.clear();
      const character = gltf.scene;
      character.scale.setScalar(LEGACY_SCALE);
      const bounds = new THREE.Box3().setFromObject(character);
      const center = bounds.getCenter(new THREE.Vector3());
      character.position.x -= center.x;
      character.position.z -= center.z;
      character.position.y -= bounds.min.y;
      character.rotation.y = Math.PI;
      this.playerVisual.add(character);
    } catch (error) {
      console.warn('Unable to load the static character; keeping fallback.', error);
    }
  }

  private placementMatrix(placement: LegacyPlacement): THREE.Matrix4 {
    return new THREE.Matrix4().compose(
      new THREE.Vector3(-placement.position[0], placement.position[1], placement.position[2]),
      new THREE.Quaternion(placement.rotation[0], -placement.rotation[1], -placement.rotation[2], placement.rotation[3]),
      new THREE.Vector3(...placement.scale),
    );
  }

  private configureLegacyMesh(mesh: THREE.Mesh): void {
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    materials.forEach((material) => {
      if ('flatShading' in material) {
        (material as THREE.MeshStandardMaterial).flatShading = true;
        material.needsUpdate = true;
      }
    });
  }

  private cellToWorld(cell: CellId): THREE.Vector3;
  private cellToWorld(row: number, col: number): THREE.Vector3;
  private cellToWorld(cellOrRow: CellId | number, maybeCol?: number): THREE.Vector3 {
    const [row, col] = typeof cellOrRow === 'string' ? parseCellId(cellOrRow) : [cellOrRow, maybeCol ?? 0];
    return new THREE.Vector3((3.5 - row) * CELL_SIZE, 0, (col - 3.5) * CELL_SIZE);
  }

  private isMobile(): boolean {
    return window.matchMedia('(pointer: coarse)').matches;
  }
}
