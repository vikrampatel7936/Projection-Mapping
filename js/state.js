(function (global) {
  'use strict';

  const STORAGE_KEY = 'lumaprism_project_v1';

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function makeSurfaceDefaults(overrides = {}) {
    return Object.assign({
      id: 'surf-' + Math.random().toString(36).slice(2, 8),
      name: 'Surface',
      type: 'quad', // 'quad' | 'mesh' | 'triangle' | 'circle' | 'mask'
      meshCols: 3,
      meshRows: 3,
      points: [
        { x: 0.28, y: 0.22 },
        { x: 0.72, y: 0.22 },
        { x: 0.72, y: 0.78 },
        { x: 0.28, y: 0.78 }
      ],
      visible: true,
      locked: false,
      solo: false,
      blendMode: 'normal',
      opacity: 1.0,
      cornerRadius: 0.0,
      audioReactive: false,
      feather: { left: 0.0, right: 0.0, top: 0.0, bottom: 0.0 },
      uvTransform: { panX: 0.0, panY: 0.0, zoom: 1.0, rotation: 0, flipX: false, flipY: false, fit: 'stretch' },
      fx: { brightness: 0.0, contrast: 1.0, saturation: 1.0, hue: 0, gamma: 1.0, invert: false },
      source: {
        kind: 'shader',
        shader: 'aurora',
        mediaId: null,
        colors: ['#38bdf8', '#818cf8', '#f472b6'],
        speed: 1.0,
        intensity: 0.85,
        textContent: 'LUMAPRISM\n{TIME}',
        textSize: 108,
        textBgAlpha: 0.75
      }
    }, overrides);
  }

  function createStarterProject() {
    const s1 = makeSurfaceDefaults({
      id: 'surf-center',
      name: 'Center Prism',
      type: 'quad',
      points: [
        { x: 0.31, y: 0.16 },
        { x: 0.69, y: 0.14 },
        { x: 0.72, y: 0.84 },
        { x: 0.28, y: 0.86 }
      ],
      feather: { left: 0.02, right: 0.02, top: 0.02, bottom: 0.02 },
      source: {
        kind: 'shader',
        shader: 'aurora',
        colors: ['#38bdf8', '#6366f1', '#ec4899'],
        speed: 1.0,
        intensity: 0.9,
        textContent: 'LUMAPRISM\n{TIME}',
        textSize: 108,
        textBgAlpha: 0.75
      }
    });

    const s2 = makeSurfaceDefaults({
      id: 'surf-left-wing',
      name: 'Left Facet',
      type: 'quad',
      points: [
        { x: 0.08, y: 0.24 },
        { x: 0.27, y: 0.18 },
        { x: 0.25, y: 0.84 },
        { x: 0.09, y: 0.76 }
      ],
      blendMode: 'additive',
      source: {
        kind: 'shader',
        shader: 'trace',
        colors: ['#041322', '#22d3ee', '#f472b6'],
        speed: 1.15,
        intensity: 0.9,
        textContent: 'STAGE LEFT',
        textSize: 100,
        textBgAlpha: 0.7
      }
    });

    const s3 = makeSurfaceDefaults({
      id: 'surf-halo',
      name: 'Portal Halo',
      type: 'circle',
      points: [
        { x: 0.73, y: 0.22 },
        { x: 0.94, y: 0.26 },
        { x: 0.93, y: 0.74 },
        { x: 0.74, y: 0.78 }
      ],
      blendMode: 'additive',
      audioReactive: true,
      feather: { left: 0.08, right: 0.08, top: 0.08, bottom: 0.08 },
      source: {
        kind: 'shader',
        shader: 'spectrum',
        colors: ['#080c1c', '#2dd4bf', '#f43f5e'],
        speed: 1.0,
        intensity: 0.85,
        textContent: 'LIVE',
        textSize: 108,
        textBgAlpha: 0.75
      }
    });

    const initialSurfaces = [s1, s2, s3];
    return {
      version: 1,
      room: 'studio',
      projectName: 'Architectural Prism Stage',
      output: {
        aspectPreset: '16:9',
        customWidth: 1920,
        customHeight: 1080,
        showLabelsOnProjector: false
      },
      calibration: {
        testPattern: 'off',
        brightness: 0.0,
        contrast: 1.0,
        gamma: 1.0,
        gainR: 1.0,
        gainG: 1.0,
        gainB: 1.0,
        flipX: false,
        flipY: false,
        overscan: 1.0
      },
      snap: {
        enabled: true,
        gridSnap: false,
        gridSize: 0.05,
        threshold: 0.016
      },
      mediaItems: [],
      selectedSurfaceId: s1.id,
      activeCueId: 'cue-1',
      cues: [
        { id: 'cue-1', name: 'Aurora Architecture', surfaces: clone(initialSurfaces) },
        {
          id: 'cue-2',
          name: 'Laser Trace Show',
          surfaces: clone(initialSurfaces).map((s, idx) => {
            s.source.shader = idx === 0 ? 'voronoi' : idx === 1 ? 'grid' : 'particles';
            return s;
          })
        }
      ],
      surfaces: initialSurfaces
    };
  }

  class PrismStateManager {
    constructor() {
      this.state = this._loadFromStorage() || createStarterProject();
      this.undoStack = [];
      this.redoStack = [];
      this._inTransaction = false;
      this.listeners = new Set();
    }

    _loadFromStorage() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.surfaces)) {
          return parsed;
        }
      } catch (_) {}
      return null;
    }

    saveToStorage() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch (_) {}
    }

    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    notify(reason = 'update') {
      this.saveToStorage();
      for (const fn of this.listeners) {
        try { fn(this.state, reason); } catch (e) { console.error(e); }
      }
    }

    pushUndo() {
      this.undoStack.push(clone(this.state));
      if (this.undoStack.length > 40) this.undoStack.shift();
      this.redoStack = [];
    }

    beginTransaction() {
      if (!this._inTransaction) {
        this.pushUndo();
        this._inTransaction = true;
      }
    }

    endTransaction() {
      this._inTransaction = false;
    }

    undo() {
      if (!this.undoStack.length) return false;
      this.redoStack.push(clone(this.state));
      this.state = this.undoStack.pop();
      this.notify('undo');
      return true;
    }

    redo() {
      if (!this.redoStack.length) return false;
      this.undoStack.push(clone(this.state));
      this.state = this.redoStack.pop();
      this.notify('redo');
      return true;
    }

    getSelectedSurface() {
      return this.state.surfaces.find((s) => s.id === this.state.selectedSurfaceId) || this.state.surfaces[0] || null;
    }

    selectSurface(id) {
      this.state.selectedSurfaceId = id;
      this.notify('select');
    }

    addSurface(shapeType) {
      this.pushUndo();
      const count = this.state.surfaces.length + 1;
      const offset = ((count - 1) % 5) * 0.025;
      let points;
      let type = shapeType;
      let meshCols = 3, meshRows = 3;

      if (shapeType === 'triangle') {
        points = [
          { x: 0.5 + offset, y: 0.2 + offset },
          { x: 0.72 + offset, y: 0.72 + offset },
          { x: 0.28 + offset, y: 0.72 + offset }
        ];
      } else if (shapeType === 'mesh') {
        points = [];
        for (let r = 0; r < meshRows; r++) {
          for (let c = 0; c < meshCols; c++) {
            points.push({
              x: 0.26 + offset + (c / (meshCols - 1)) * 0.44,
              y: 0.24 + offset + (r / (meshRows - 1)) * 0.48
            });
          }
        }
      } else if (shapeType === 'mask') {
        points = [
          { x: 0.35 + offset, y: 0.3 + offset },
          { x: 0.65 + offset, y: 0.3 + offset },
          { x: 0.65 + offset, y: 0.65 + offset },
          { x: 0.35 + offset, y: 0.65 + offset }
        ];
      } else {
        points = [
          { x: 0.28 + offset, y: 0.24 + offset },
          { x: 0.68 + offset, y: 0.24 + offset },
          { x: 0.68 + offset, y: 0.74 + offset },
          { x: 0.28 + offset, y: 0.74 + offset }
        ];
      }

      const nameMap = {
        quad: `Quad ${count}`,
        mesh: `Curved Mesh ${count}`,
        triangle: `Triangle ${count}`,
        circle: `Circle ${count}`,
        mask: `Mask ${count}`
      };

      const surf = makeSurfaceDefaults({
        name: nameMap[shapeType] || `Surface ${count}`,
        type,
        meshCols,
        meshRows,
        points
      });
      this.state.surfaces.push(surf);
      this.state.selectedSurfaceId = surf.id;
      this.notify('structure');
      return surf;
    }

    duplicateSelected() {
      const s = this.getSelectedSurface();
      if (!s) return null;
      this.pushUndo();
      const copy = clone(s);
      copy.id = 'surf-' + Math.random().toString(36).slice(2, 8);
      copy.name = s.name + ' Copy';
      copy.points = copy.points.map((p) => ({
        x: Math.min(0.98, p.x + 0.03),
        y: Math.min(0.98, p.y + 0.03)
      }));
      this.state.surfaces.push(copy);
      this.state.selectedSurfaceId = copy.id;
      this.notify('structure');
      return copy;
    }

    deleteSurface(id) {
      const idx = this.state.surfaces.findIndex((s) => s.id === id);
      if (idx === -1) return;
      this.pushUndo();
      this.state.surfaces.splice(idx, 1);
      if (this.state.selectedSurfaceId === id) {
        const next = this.state.surfaces[Math.min(idx, this.state.surfaces.length - 1)];
        this.state.selectedSurfaceId = next ? next.id : null;
      }
      this.notify('structure');
    }

    moveSurfaceOrder(id, delta) {
      const idx = this.state.surfaces.findIndex((s) => s.id === id);
      const target = idx + delta;
      if (idx === -1 || target < 0 || target >= this.state.surfaces.length) return;
      this.pushUndo();
      const [item] = this.state.surfaces.splice(idx, 1);
      this.state.surfaces.splice(target, 0, item);
      this.notify('structure');
    }

    saveCurrentAsCue(name) {
      this.pushUndo();
      const cue = {
        id: 'cue-' + Math.random().toString(36).slice(2, 7),
        name: name || `Cue ${this.state.cues.length + 1}`,
        surfaces: clone(this.state.surfaces)
      };
      this.state.cues.push(cue);
      this.state.activeCueId = cue.id;
      this.notify('cues');
      return cue;
    }

    activateCue(cueId) {
      const cue = this.state.cues.find((c) => c.id === cueId);
      if (!cue) return;
      this.pushUndo();
      this.state.surfaces = clone(cue.surfaces);
      this.state.activeCueId = cue.id;
      if (!this.state.surfaces.some((s) => s.id === this.state.selectedSurfaceId)) {
        this.state.selectedSurfaceId = this.state.surfaces[0] ? this.state.surfaces[0].id : null;
      }
      this.notify('cues');
    }

    updateActiveCueSnapshot() {
      const cue = this.state.cues.find((c) => c.id === this.state.activeCueId);
      if (cue) {
        cue.surfaces = clone(this.state.surfaces);
        this.notify('cues');
      }
    }

    deleteCue(cueId) {
      if (this.state.cues.length <= 1) return;
      const idx = this.state.cues.findIndex((c) => c.id === cueId);
      if (idx === -1) return;
      this.pushUndo();
      this.state.cues.splice(idx, 1);
      if (this.state.activeCueId === cueId) {
        this.state.activeCueId = this.state.cues[0].id;
      }
      this.notify('cues');
    }

    replaceFromRemote(remoteState) {
      if (!remoteState || !Array.isArray(remoteState.surfaces)) return;
      this.state = remoteState;
      this.notify('remote-sync');
    }

    applyPatch(patch) {
      if (!patch) return;
      if (patch.kind === 'surface-points') {
        const s = this.state.surfaces.find((x) => x.id === patch.surfaceId);
        if (s && Array.isArray(patch.points)) {
          s.points = patch.points;
          this.saveToStorage();
        }
      } else if (patch.kind === 'calibration' && patch.calibration) {
        Object.assign(this.state.calibration, patch.calibration);
        this.notify('remote-sync');
      } else if (patch.kind === 'output-options' && patch.output) {
        Object.assign(this.state.output, patch.output);
        this.notify('remote-sync');
      }
    }

    resetProject() {
      this.pushUndo();
      this.state = createStarterProject();
      this.notify('reset');
    }

    exportJSON() {
      return JSON.stringify(this.state, null, 2);
    }

    importJSON(text) {
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.surfaces)) {
        throw new Error('Invalid LumaPrism project file.');
      }
      this.pushUndo();
      this.state = parsed;
      this.notify('import');
    }
  }

  global.PrismState = {
    PrismStateManager,
    makeSurfaceDefaults,
    createStarterProject,
    clone
  };
})(window);
