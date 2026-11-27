(function (global) {
  'use strict';

  const MathLib = global.PrismMath;
  const { PrismMediaStore, PrismAudioEngine, SHADER_PRESETS } = global.PrismMedia;
  const { PrismStateManager } = global.PrismState;

  const ASPECT_MAP = {
    '16:9': 16 / 9,
    '16:10': 16 / 10,
    '4:3': 4 / 3,
    '9:16': 9 / 16,
    '1:1': 1,
    'auto': null
  };

  function toast(msg) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast-item glass-pill';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  document.addEventListener('DOMContentLoaded', () => {
    const urlParams = new URLSearchParams(location.search);
    const initialRoom = urlParams.get('room') || 'studio';

    const stateMgr = new PrismStateManager();
    if (urlParams.get('room')) {
      stateMgr.state.room = initialRoom;
    }

    const mediaStore = new PrismMediaStore();
    const audioEngine = new PrismAudioEngine();
    const sync = new global.PrismSync({ room: stateMgr.state.room, role: 'studio' });

    const stageViewport = document.getElementById('stage-viewport');
    const stageFrame = document.getElementById('stage-frame');
    const glCanvas = document.getElementById('gl-canvas');
    const overlayCanvas = document.getElementById('overlay-canvas');
    const overlayCtx = overlayCanvas.getContext('2d');
    const renderer = new global.PrismRenderer(glCanvas);

    // Editor view & interaction state
    let zoom = 1.0;
    let panX = 0;
    let panY = 0;
    let showGuides = true;
    let activeCornerIdx = 0;
    let dragState = null; // { mode: 'point'|'move'|'pan', surfaceId, pointIdx, startStage, origPoints, isTouch }
    let activePointers = new Map();
    let pinchStart = null;
    let snapGuides = []; // { axis: 'x'|'y', value }
    let wakeLock = null;
    let soloHintTimer = null;
    let lastTapTime = 0;
    let rightTab = 'geom';
    let leftTab = 'surfaces';

    // Service Worker registration (only on http/https)
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    mediaStore.ensureMediaListLoaded(stateMgr.state.mediaItems);

    // --- Sync Handlers ---
    sync.onMessage((msg) => {
      if (msg.type === 'peer:requestState') {
        sync.sendFullState(stateMgr.state);
        return;
      }
      if (msg.type === 'state:sync' && msg.state) {
        stateMgr.replaceFromRemote(msg.state);
        mediaStore.ensureMediaListLoaded(stateMgr.state.mediaItems);
        refreshAllUI();
        return;
      }
      if (msg.type === 'state:patch' && msg.patch) {
        stateMgr.applyPatch(msg.patch);
        return;
      }
      if (msg.type === 'room:peers' || msg.type === 'sync:status') {
        updateSyncIndicator();
      }
    });

    stateMgr.onChange((state, reason) => {
      if (reason !== 'remote-sync') {
        sync.sendFullState(state);
      }
      if (reason !== 'select') {
        renderLeftPanel();
      } else {
        renderLayerList();
      }
      renderRightInspector();
      renderCueStrip();
      updateTopControls();
      layoutStage();
    });

    function updateSyncIndicator() {
      const dot = document.getElementById('sync-dot');
      const badge = document.getElementById('peer-badge');
      if (dot) dot.classList.toggle('online', sync.wsConnected);
      if (badge) {
        const otherPeers = (sync.peers || []).length;
        if (sync.wsConnected && otherPeers > 1) {
          badge.textContent = `(${otherPeers})`;
          badge.classList.remove('hidden');
        } else {
          badge.classList.add('hidden');
        }
      }
    }

    // --- Stage Sizing & Aspect Fit ---
    function layoutStage() {
      const vw = stageViewport.clientWidth;
      const vh = stageViewport.clientHeight;
      if (vw < 10 || vh < 10) return;

      const isSolo = document.body.classList.contains('projector-solo-mode');
      const isCompact = vw < 540 || vh < 520;
      const sidePad = isSolo ? 0 : (isCompact ? 8 : 22);
      const topPad = isSolo ? 0 : (isCompact ? 42 : 48);
      const botPad = isSolo ? 0 : (isCompact ? 8 : 16);
      const availW = Math.max(40, vw - sidePad * 2);
      const availH = Math.max(40, vh - topPad - botPad);

      const preset = stateMgr.state.output.aspectPreset || '16:9';
      let targetAspect = ASPECT_MAP[preset];
      if (!targetAspect) {
        targetAspect = availW / availH;
      }

      let frameW, frameH;
      if (availW / availH > targetAspect) {
        frameH = availH;
        frameW = frameH * targetAspect;
      } else {
        frameW = availW;
        frameH = frameW / targetAspect;
      }

      stageFrame.style.width = `${Math.round(frameW)}px`;
      stageFrame.style.height = `${Math.round(frameH)}px`;
      stageFrame.style.marginTop = isSolo ? '0px' : `${Math.round((topPad - botPad) * 0.5)}px`;
      if (isSolo) {
        stageFrame.style.transform = 'none';
      } else {
        stageFrame.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(2, Math.round(frameW * dpr));
      const ch = Math.max(2, Math.round(frameH * dpr));
      if (glCanvas.width !== cw || glCanvas.height !== ch) {
        glCanvas.width = cw;
        glCanvas.height = ch;
        overlayCanvas.width = cw;
        overlayCanvas.height = ch;
      }

      const aspectLabel = document.getElementById('stage-aspect-label');
      const zoomLabel = document.getElementById('stage-zoom-label');
      if (aspectLabel) {
        if (preset === 'auto') aspectLabel.textContent = 'Fill';
        else aspectLabel.textContent = vw < 540 ? preset : `${preset} Projector`;
      }
      if (zoomLabel) zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }

    window.addEventListener('resize', layoutStage);
    window.addEventListener('orientationchange', () => setTimeout(layoutStage, 120));
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', layoutStage);
    }
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(layoutStage).observe(stageViewport);
    }

    // --- Coordinate Conversion & Snapping ---
    function clientToStage(clientX, clientY) {
      const rect = stageFrame.getBoundingClientRect();
      return {
        x: (clientX - rect.left) / Math.max(1, rect.width),
        y: (clientY - rect.top) / Math.max(1, rect.height)
      };
    }

    function computeSnap(x, y, excludeSurfaceId, excludePointIdx) {
      snapGuides = [];
      const snapCfg = stateMgr.state.snap || {};
      if (!snapCfg.enabled) return { x, y };

      const thresh = (snapCfg.threshold || 0.016) / Math.max(0.5, zoom);
      let bestX = x, bestY = y;
      let minDx = thresh, minDy = thresh;

      const xTargets = [0, 0.5, 1];
      const yTargets = [0, 0.5, 1];

      if (snapCfg.gridSnap) {
        const g = snapCfg.gridSize || 0.05;
        xTargets.push(Math.round(x / g) * g);
        yTargets.push(Math.round(y / g) * g);
      }

      for (const s of stateMgr.state.surfaces) {
        for (let i = 0; i < s.points.length; i++) {
          if (s.id === excludeSurfaceId && i === excludePointIdx) continue;
          xTargets.push(s.points[i].x);
          yTargets.push(s.points[i].y);
        }
      }

      for (const tx of xTargets) {
        const d = Math.abs(x - tx);
        if (d < minDx) {
          minDx = d;
          bestX = tx;
        }
      }
      for (const ty of yTargets) {
        const d = Math.abs(y - ty);
        if (d < minDy) {
          minDy = d;
          bestY = ty;
        }
      }

      if (bestX !== x) snapGuides.push({ axis: 'x', value: bestX });
      if (bestY !== y) snapGuides.push({ axis: 'y', value: bestY });
      return { x: bestX, y: bestY };
    }

    function getSurfaceCenter(s) {
      let sx = 0, sy = 0;
      for (const p of s.points) { sx += p.x; sy += p.y; }
      const n = Math.max(1, s.points.length);
      return { x: sx / n, y: sy / n };
    }

    function hitTestOverlay(stagePt, isTouch) {
      const rect = stageFrame.getBoundingClientRect();
      const hitPx = isTouch ? 28 : 15;
      const tolX = hitPx / Math.max(1, rect.width);
      const tolY = hitPx / Math.max(1, rect.height);

      const sel = stateMgr.getSelectedSurface();
      if (sel && !sel.locked) {
        // 1. Selected surface corner/mesh handles
        for (let i = 0; i < sel.points.length; i++) {
          const p = sel.points[i];
          if (Math.abs(stagePt.x - p.x) <= tolX && Math.abs(stagePt.y - p.y) <= tolY) {
            return { kind: 'point', surface: sel, pointIdx: i };
          }
        }
        // 2. Selected surface center move handle
        const c = getSurfaceCenter(sel);
        if (Math.abs(stagePt.x - c.x) <= tolX && Math.abs(stagePt.y - c.y) <= tolY) {
          return { kind: 'move', surface: sel };
        }
      }

      // 3. Any surface body (top-most first)
      for (let i = stateMgr.state.surfaces.length - 1; i >= 0; i--) {
        const s = stateMgr.state.surfaces[i];
        if (s.visible === false) continue;
        let inside = false;
        if (s.type === 'circle') {
          inside = MathLib.pointInCircleSurface(stagePt.x, stagePt.y, s.points);
        } else {
          inside = MathLib.pointInPolygon(stagePt.x, stagePt.y, MathLib.getSurfaceBoundary(s));
        }
        if (inside) {
          return { kind: 'move', surface: s };
        }
      }
      return null;
    }

    // --- Pointer & Multi-Touch Handling ---
    overlayCanvas.addEventListener('pointerdown', (e) => {
      if (document.body.classList.contains('projector-solo-mode')) return;
      overlayCanvas.setPointerCapture(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 2) {
        // Begin 2-finger pinch zoom & pan
        dragState = null;
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        pinchStart = { dist, midX, midY, zoom, panX, panY };
        return;
      }

      const isTouch = e.pointerType === 'touch';
      const stPt = clientToStage(e.clientX, e.clientY);

      if (e.button === 1 || e.altKey) {
        dragState = { mode: 'pan', startX: e.clientX, startY: e.clientY, origPanX: panX, origPanY: panY };
        return;
      }

      const hit = hitTestOverlay(stPt, isTouch);
      if (hit) {
        if (hit.surface.id !== stateMgr.state.selectedSurfaceId) {
          stateMgr.selectSurface(hit.surface.id);
        }
        if (hit.surface.locked) {
          toast('Surface is locked');
          return;
        }
        stateMgr.beginTransaction();
        if (hit.kind === 'point') {
          activeCornerIdx = hit.pointIdx;
          dragState = {
            mode: 'point',
            surfaceId: hit.surface.id,
            pointIdx: hit.pointIdx,
            isTouch,
            currentStage: stPt
          };
        } else {
          dragState = {
            mode: 'move',
            surfaceId: hit.surface.id,
            startStage: stPt,
            origPoints: hit.surface.points.map((p) => ({ x: p.x, y: p.y })),
            isTouch
          };
        }
      } else if (isTouch || e.button === 0) {
        // Drag empty area pans when zoomed in
        if (zoom > 1.02) {
          dragState = { mode: 'pan', startX: e.clientX, startY: e.clientY, origPanX: panX, origPanY: panY };
        }
      }
    });

    overlayCanvas.addEventListener('pointermove', (e) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (activePointers.size === 2 && pinchStart) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        zoom = MathLib.clamp(pinchStart.zoom * (dist / Math.max(10, pinchStart.dist)), 0.4, 4.0);
        panX = pinchStart.panX + (midX - pinchStart.midX);
        panY = pinchStart.panY + (midY - pinchStart.midY);
        layoutStage();
        return;
      }

      if (!dragState) return;
      if (dragState.mode === 'pan') {
        panX = dragState.origPanX + (e.clientX - dragState.startX);
        panY = dragState.origPanY + (e.clientY - dragState.startY);
        layoutStage();
        return;
      }

      const stPt = clientToStage(e.clientX, e.clientY);
      const surf = stateMgr.state.surfaces.find((s) => s.id === dragState.surfaceId);
      if (!surf) return;

      if (dragState.mode === 'point') {
        const snapped = computeSnap(stPt.x, stPt.y, surf.id, dragState.pointIdx);
        surf.points[dragState.pointIdx] = {
          x: MathLib.clamp(snapped.x, -0.5, 1.5),
          y: MathLib.clamp(snapped.y, -0.5, 1.5)
        };
        dragState.currentStage = surf.points[dragState.pointIdx];
        sync.sendPatch({ kind: 'surface-points', surfaceId: surf.id, points: surf.points });
      } else if (dragState.mode === 'move') {
        const dx = stPt.x - dragState.startStage.x;
        const dy = stPt.y - dragState.startStage.y;
        surf.points = dragState.origPoints.map((p) => ({
          x: MathLib.clamp(p.x + dx, -0.5, 1.5),
          y: MathLib.clamp(p.y + dy, -0.5, 1.5)
        }));
        sync.sendPatch({ kind: 'surface-points', surfaceId: surf.id, points: surf.points });
      }
    });

    function finishPointer(e) {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinchStart = null;
      if (dragState) {
        if (dragState.mode === 'point' || dragState.mode === 'move') {
          stateMgr.endTransaction();
          stateMgr.notify('geometry');
        }
        dragState = null;
        snapGuides = [];
      }
    }
    overlayCanvas.addEventListener('pointerup', finishPointer);
    overlayCanvas.addEventListener('pointercancel', finishPointer);

    // Mouse wheel zoom
    stageViewport.addEventListener('wheel', (e) => {
      if (document.body.classList.contains('projector-solo-mode')) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      zoom = MathLib.clamp(zoom * factor, 0.4, 4.0);
      layoutStage();
    }, { passive: false });

    // Double-tap / Esc to exit Pure Projector Solo Mode
    stageViewport.addEventListener('touchend', () => {
      if (!document.body.classList.contains('projector-solo-mode')) return;
      const now = Date.now();
      if (now - lastTapTime < 340) exitSoloProjector();
      lastTapTime = now;
    });
    stageViewport.addEventListener('dblclick', () => {
      if (document.body.classList.contains('projector-solo-mode')) exitSoloProjector();
    });

    // --- Overlay Guide & Precision Magnifier Drawing ---
    function drawOverlay() {
      const w = overlayCanvas.width;
      const h = overlayCanvas.height;
      overlayCtx.clearRect(0, 0, w, h);

      const isSolo = document.body.classList.contains('projector-solo-mode');
      const showOnProj = stateMgr.state.output.showLabelsOnProjector;
      if (isSolo && !showOnProj) return;
      if (!isSolo && !showGuides) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const selectedId = stateMgr.state.selectedSurfaceId;

      // Draw snap guides
      if (!isSolo && snapGuides.length) {
        overlayCtx.save();
        overlayCtx.strokeStyle = 'rgba(78, 242, 255, 0.75)';
        overlayCtx.lineWidth = 1.2 * dpr;
        overlayCtx.setLineDash([5 * dpr, 5 * dpr]);
        for (const g of snapGuides) {
          overlayCtx.beginPath();
          if (g.axis === 'x') {
            overlayCtx.moveTo(g.value * w, 0);
            overlayCtx.lineTo(g.value * w, h);
          } else {
            overlayCtx.moveTo(0, g.value * h);
            overlayCtx.lineTo(w, g.value * h);
          }
          overlayCtx.stroke();
        }
        overlayCtx.restore();
      }

      for (const s of stateMgr.state.surfaces) {
        if (s.visible === false) continue;
        const isSel = s.id === selectedId;
        const isMask = s.type === 'mask';

        overlayCtx.save();
        overlayCtx.lineWidth = (isSel ? 2.1 : 1.1) * dpr;
        overlayCtx.strokeStyle = isMask
          ? (isSel ? '#fb7185' : 'rgba(251, 113, 133, 0.45)')
          : (isSel ? '#4ef2ff' : 'rgba(255, 255, 255, 0.35)');
        if (isMask) overlayCtx.setLineDash([6 * dpr, 4 * dpr]);

        if (s.type === 'mesh') {
          const cols = s.meshCols || 3;
          const rows = s.meshRows || 3;
          // Draw curved mesh grid lines
          for (let r = 0; r < rows; r++) {
            overlayCtx.beginPath();
            const v = rows > 1 ? r / (rows - 1) : 0;
            for (let step = 0; step <= 24; step++) {
              const p = MathLib.evaluateMeshPoint(s.points, cols, rows, step / 24, v);
              if (step === 0) overlayCtx.moveTo(p.x * w, p.y * h);
              else overlayCtx.lineTo(p.x * w, p.y * h);
            }
            overlayCtx.stroke();
          }
          for (let c = 0; c < cols; c++) {
            overlayCtx.beginPath();
            const u = cols > 1 ? c / (cols - 1) : 0;
            for (let step = 0; step <= 24; step++) {
              const p = MathLib.evaluateMeshPoint(s.points, cols, rows, u, step / 24);
              if (step === 0) overlayCtx.moveTo(p.x * w, p.y * h);
              else overlayCtx.lineTo(p.x * w, p.y * h);
            }
            overlayCtx.stroke();
          }
        } else {
          const poly = s.points;
          if (poly.length >= 2) {
            overlayCtx.beginPath();
            overlayCtx.moveTo(poly[0].x * w, poly[0].y * h);
            for (let i = 1; i < poly.length; i++) {
              overlayCtx.lineTo(poly[i].x * w, poly[i].y * h);
            }
            overlayCtx.closePath();
            overlayCtx.stroke();
          }
        }

        // Surface name pill at center
        const center = getSurfaceCenter(s);
        overlayCtx.setLineDash([]);
        overlayCtx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
        const label = s.name;
        const tw = overlayCtx.measureText(label).width;
        overlayCtx.fillStyle = 'rgba(6, 10, 22, 0.72)';
        overlayCtx.fillRect(center.x * w - tw * 0.5 - 6 * dpr, center.y * h - 10 * dpr, tw + 12 * dpr, 20 * dpr);
        overlayCtx.fillStyle = isSel ? '#4ef2ff' : 'rgba(255,255,255,0.82)';
        overlayCtx.textAlign = 'center';
        overlayCtx.textBaseline = 'middle';
        overlayCtx.fillText(label, center.x * w, center.y * h);

        // Draw corner / control handles for selected surface (or all when projector labels active)
        if (isSel || showOnProj) {
          const cornerNames = s.type === 'quad' || s.type === 'circle' ? ['TL', 'TR', 'BR', 'BL'] : null;
          s.points.forEach((pt, idx) => {
            const px = pt.x * w;
            const py = pt.y * h;
            const active = isSel && idx === activeCornerIdx;
            const rad = (active ? 7.5 : 5.5) * dpr;

            overlayCtx.beginPath();
            overlayCtx.arc(px, py, rad, 0, Math.PI * 2);
            overlayCtx.fillStyle = active ? '#4ef2ff' : '#ffffff';
            overlayCtx.fill();
            overlayCtx.lineWidth = 2 * dpr;
            overlayCtx.strokeStyle = '#070b16';
            overlayCtx.stroke();

            const tag = cornerNames ? cornerNames[idx] : String(idx + 1);
            overlayCtx.font = `700 ${9.5 * dpr}px ui-monospace, monospace`;
            overlayCtx.fillStyle = '#ffffff';
            overlayCtx.fillText(tag, px, py - 13 * dpr);
          });
        }
        overlayCtx.restore();
      }

      // Precision Loupe while dragging a corner (super helpful on iPhone/Android & fine desktop alignment)
      if (!isSolo && dragState && dragState.mode === 'point' && dragState.currentStage) {
        const pt = dragState.currentStage;
        const px = pt.x * w;
        const py = pt.y * h;
        const loupeR = 44 * dpr;
        const lx = MathLib.clamp(px, loupeR + 10 * dpr, w - loupeR - 10 * dpr);
        const ly = py > loupeR * 2.4 ? py - loupeR * 1.9 : py + loupeR * 1.9;

        overlayCtx.save();
        overlayCtx.beginPath();
        overlayCtx.arc(lx, ly, loupeR, 0, Math.PI * 2);
        overlayCtx.fillStyle = 'rgba(8, 12, 26, 0.86)';
        overlayCtx.fill();
        overlayCtx.lineWidth = 2 * dpr;
        overlayCtx.strokeStyle = '#4ef2ff';
        overlayCtx.stroke();
        overlayCtx.clip();

        // Draw zoomed output snapshot + crosshair inside loupe
        try {
          const srcW = (loupeR * 2) / 2.2;
          const srcH = (loupeR * 2) / 2.2;
          overlayCtx.drawImage(
            glCanvas,
            px - srcW * 0.5, py - srcH * 0.5, srcW, srcH,
            lx - loupeR, ly - loupeR, loupeR * 2, loupeR * 2
          );
        } catch (_) {}

        overlayCtx.strokeStyle = 'rgba(78, 242, 255, 0.9)';
        overlayCtx.lineWidth = 1.2 * dpr;
        overlayCtx.beginPath();
        overlayCtx.moveTo(lx - loupeR, ly);
        overlayCtx.lineTo(lx + loupeR, ly);
        overlayCtx.moveTo(lx, ly - loupeR);
        overlayCtx.lineTo(lx, ly + loupeR);
        overlayCtx.stroke();

        overlayCtx.fillStyle = 'rgba(0,0,0,0.68)';
        overlayCtx.fillRect(lx - loupeR, ly + loupeR - 17 * dpr, loupeR * 2, 17 * dpr);
        overlayCtx.fillStyle = '#4ef2ff';
        overlayCtx.font = `600 ${9.5 * dpr}px ui-monospace, monospace`;
        overlayCtx.textAlign = 'center';
        overlayCtx.fillText(`${(pt.x * 100).toFixed(1)}%, ${(pt.y * 100).toFixed(1)}%`, lx, ly + loupeR - 5 * dpr);
        overlayCtx.restore();
      }
    }

    // --- Main Render Loop ---
    function tick() {
      const audioData = audioEngine.sample();
      const isSolo = document.body.classList.contains('projector-solo-mode');
      renderer.render(stateMgr.state, mediaStore, audioData, { isStudioPreview: !isSolo });
      drawOverlay();
      requestAnimationFrame(tick);
    }

    // --- Left Panel Rendering (Surfaces & Media) ---
    function renderLayerList() {
      const list = document.getElementById('layer-list');
      if (!list) return;
      const selId = stateMgr.state.selectedSurfaceId;
      const surfaces = stateMgr.state.surfaces;
      const badgeMap = { quad: '▱', mesh: '⊞', triangle: '△', circle: '◯', mask: '■' };

      if (!surfaces.length) {
        list.innerHTML = '<div style="color:var(--text-muted);font-size:11px;padding:8px;">Add a surface above to start mapping.</div>';
        return;
      }

      // Render top-most layer at top of list
      list.innerHTML = surfaces
        .slice()
        .reverse()
        .map((s) => {
          const isSel = s.id === selId;
          const srcName = s.type === 'mask'
            ? 'Blackout Cutout'
            : s.source.kind === 'shader'
              ? (SHADER_PRESETS.find((p) => p.id === s.source.shader)?.name || s.source.shader)
              : s.source.kind.toUpperCase();
          return `
            <div class="layer-card ${isSel ? 'selected' : ''}" data-layer-id="${s.id}">
              <div class="layer-badge">${badgeMap[s.type] || '▱'}</div>
              <div class="layer-meta">
                <div class="layer-name">${escapeHtml(s.name)}</div>
                <div class="layer-sub">${escapeHtml(s.type.toUpperCase())} • ${escapeHtml(srcName)}</div>
              </div>
              <div class="layer-actions">
                <button class="micro-btn ${s.solo ? 'is-on' : ''}" data-layer-solo="${s.id}" title="Solo">S</button>
                <button class="micro-btn ${s.locked ? 'is-on' : ''}" data-layer-lock="${s.id}" title="Lock">🔒</button>
                <button class="micro-btn ${s.visible !== false ? 'is-on' : ''}" data-layer-vis="${s.id}" title="Show/Hide">👁</button>
              </div>
            </div>
          `;
        })
        .join('');

      list.querySelectorAll('.layer-card').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          stateMgr.selectSurface(card.dataset.layerId);
        });
      });
      list.querySelectorAll('[data-layer-vis]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = stateMgr.state.surfaces.find((x) => x.id === btn.dataset.layerVis);
          if (s) {
            stateMgr.pushUndo();
            s.visible = s.visible === false;
            stateMgr.notify('layer');
          }
        });
      });
      list.querySelectorAll('[data-layer-lock]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = stateMgr.state.surfaces.find((x) => x.id === btn.dataset.layerLock);
          if (s) {
            s.locked = !s.locked;
            stateMgr.notify('layer');
          }
        });
      });
      list.querySelectorAll('[data-layer-solo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = stateMgr.state.surfaces.find((x) => x.id === btn.dataset.layerSolo);
          if (s) {
            s.solo = !s.solo;
            stateMgr.notify('layer');
          }
        });
      });
    }

    function renderMediaLibrary() {
      const grid = document.getElementById('shader-preset-grid');
      const sel = stateMgr.getSelectedSurface();
      if (grid) {
        grid.innerHTML = SHADER_PRESETS.map((p) => {
          const active = sel && sel.source.kind === 'shader' && sel.source.shader === p.id;
          return `
            <button class="preset-card ${active ? 'active' : ''}" data-shader-id="${p.id}">
              <div class="preset-swatch" style="background:linear-gradient(135deg, ${p.colors[0]}, ${p.colors[1]}, ${p.colors[2]});"></div>
              <div class="preset-title">${escapeHtml(p.name)}</div>
              <div class="preset-desc">${escapeHtml(p.desc)}</div>
            </button>
          `;
        }).join('');

        grid.querySelectorAll('[data-shader-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = stateMgr.getSelectedSurface();
            const preset = SHADER_PRESETS.find((x) => x.id === btn.dataset.shaderId);
            if (!target || !preset) return;
            stateMgr.pushUndo();
            target.source.kind = 'shader';
            target.source.shader = preset.id;
            target.source.colors = preset.colors.slice();
            stateMgr.notify('source');
          });
        });
      }

      const uploadedList = document.getElementById('uploaded-media-list');
      if (uploadedList) {
        const items = stateMgr.state.mediaItems || [];
        if (!items.length) {
          uploadedList.innerHTML = '<div style="color:var(--text-muted); font-size:11px; padding:4px;">No local images or videos added yet.</div>';
        } else {
          uploadedList.innerHTML = items.map((item) => {
            const active = sel && sel.source.kind === 'media' && sel.source.mediaId === item.id;
            return `
              <div class="layer-card ${active ? 'selected' : ''}" data-media-item="${item.id}">
                <div class="layer-badge">${item.kind === 'video' ? '▶' : '🖼'}</div>
                <div class="layer-meta">
                  <div class="layer-name">${escapeHtml(item.name)}</div>
                  <div class="layer-sub">${item.kind.toUpperCase()}${item.remoteUrl ? ' • LAN Synced' : ''}</div>
                </div>
                <button class="micro-btn" data-del-media="${item.id}" title="Remove">✕</button>
              </div>
            `;
          }).join('');

          uploadedList.querySelectorAll('[data-media-item]').forEach((card) => {
            card.addEventListener('click', (e) => {
              if (e.target.closest('button')) return;
              const target = stateMgr.getSelectedSurface();
              if (!target) return;
              stateMgr.pushUndo();
              target.source.kind = 'media';
              target.source.mediaId = card.dataset.mediaItem;
              stateMgr.notify('source');
            });
          });
          uploadedList.querySelectorAll('[data-del-media]').forEach((btn) => {
            btn.addEventListener('click', () => {
              stateMgr.state.mediaItems = stateMgr.state.mediaItems.filter((x) => x.id !== btn.dataset.delMedia);
              stateMgr.notify('media');
            });
          });
        }
      }
    }

    function renderLeftPanel() {
      renderLayerList();
      renderMediaLibrary();
    }

    // --- Right Inspector Tabs ---
    function bindSlider(container, id, getter, setter, opts = {}) {
      const el = container.querySelector(`#${id}`);
      const valEl = container.querySelector(`#${id}-val`);
      if (!el) return;
      el.addEventListener('pointerdown', () => stateMgr.beginTransaction());
      el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        setter(v);
        if (valEl) valEl.textContent = opts.fmt ? opts.fmt(v) : v.toFixed(2);
        sync.sendFullState(stateMgr.state);
      });
      el.addEventListener('change', () => {
        stateMgr.endTransaction();
        stateMgr.saveToStorage();
      });
    }

    function renderRightInspector() {
      const geomEl = document.getElementById('right-tab-geom');
      const srcEl = document.getElementById('right-tab-source');
      const fxEl = document.getElementById('right-tab-fx');
      const projEl = document.getElementById('right-tab-proj');
      const s = stateMgr.getSelectedSurface();

      // 1. Geometry Tab
      if (geomEl) {
        if (!s) {
          geomEl.innerHTML = '<div class="section-card">Select or add a surface.</div>';
        } else {
          const isQuadOrMesh = s.type === 'quad' || s.type === 'mesh';
          geomEl.innerHTML = `
            <div class="section-card">
              <div class="section-title">Surface Properties</div>
              <input class="glass-input" id="inp-surf-name" value="${escapeHtml(s.name)}" placeholder="Surface Name">
              <div class="field-row">
                <span class="field-label">Blend Mode</span>
                <select class="glass-select" id="sel-blend" style="width:140px;">
                  <option value="normal" ${s.blendMode === 'normal' ? 'selected' : ''}>Normal</option>
                  <option value="additive" ${s.blendMode === 'additive' ? 'selected' : ''}>Additive (Glow)</option>
                  <option value="screen" ${s.blendMode === 'screen' ? 'selected' : ''}>Screen</option>
                  <option value="multiply" ${s.blendMode === 'multiply' ? 'selected' : ''}>Multiply</option>
                </select>
              </div>
              <div class="slider-wrap">
                <div class="field-row">
                  <span class="field-label">Opacity</span>
                  <span class="field-value" id="sl-opacity-val">${Math.round(s.opacity * 100)}%</span>
                </div>
                <input type="range" id="sl-opacity" min="0" max="1" step="0.01" value="${s.opacity}">
              </div>
              <div class="field-row">
                <span class="field-label">Audio Beat Pulse</span>
                <button class="toggle-switch ${s.audioReactive ? 'on' : ''}" id="tog-audio-react"></button>
              </div>
            </div>

            ${isQuadOrMesh ? `
            <div class="section-card">
              <div class="section-title">Warp Topology (Flat vs Curved)</div>
              <div class="seg-row">
                <button class="btn btn-sm ${s.type === 'quad' ? 'btn-active' : ''}" data-warp-mode="quad">Quad 2×2</button>
                <button class="btn btn-sm ${s.type === 'mesh' && s.meshCols === 3 ? 'btn-active' : ''}" data-warp-mode="mesh3">Mesh 3×3</button>
                <button class="btn btn-sm ${s.type === 'mesh' && s.meshCols === 4 ? 'btn-active' : ''}" data-warp-mode="mesh4">Mesh 4×4</button>
                <button class="btn btn-sm ${s.type === 'mesh' && s.meshCols === 5 ? 'btn-active' : ''}" data-warp-mode="mesh5">Mesh 5×5</button>
              </div>
              <div style="font-size:10.5px; color:var(--text-muted); line-height:1.35;">
                Use <strong>Quad</strong> for flat walls &amp; facades (exact perspective homography), or <strong>Mesh</strong> for cylinders, domes &amp; arches.
              </div>
            </div>` : ''}

            <div class="section-card">
              <div class="section-title">Corner Alignment Quick Actions</div>
              <div class="seg-row">
                <button class="btn btn-sm" id="btn-fit-full">Fill Stage</button>
                <button class="btn btn-sm" id="btn-reset-rect">Center Box</button>
                <button class="btn btn-sm" id="btn-flip-pts-x">Flip H</button>
                <button class="btn btn-sm" id="btn-flip-pts-y">Flip V</button>
              </div>
            </div>
          `;

          const nameInp = geomEl.querySelector('#inp-surf-name');
          nameInp.addEventListener('input', () => {
            s.name = nameInp.value;
            renderLayerList();
            sync.sendFullState(stateMgr.state);
          });
          nameInp.addEventListener('change', () => stateMgr.saveToStorage());

          geomEl.querySelector('#sel-blend').addEventListener('change', (e) => {
            stateMgr.pushUndo();
            s.blendMode = e.target.value;
            stateMgr.notify('geom');
          });

          bindSlider(geomEl, 'sl-opacity', () => s.opacity, (v) => { s.opacity = v; }, {
            fmt: (v) => `${Math.round(v * 100)}%`
          });

          geomEl.querySelector('#tog-audio-react').addEventListener('click', () => {
            stateMgr.pushUndo();
            s.audioReactive = !s.audioReactive;
            stateMgr.notify('geom');
          });

          geomEl.querySelectorAll('[data-warp-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const mode = btn.dataset.warpMode;
              stateMgr.pushUndo();
              const oldType = s.type;
              const oldCols = s.meshCols || 2;
              const oldRows = s.meshRows || 2;
              if (mode === 'quad') {
                const pts = MathLib.resampleSurfacePoints(s.points, oldType, oldCols, oldRows, 2, 2);
                // Reorder 2x2 grid [TL, TR, BL, BR] -> quad [TL, TR, BR, BL]
                s.type = 'quad';
                s.meshCols = 2;
                s.meshRows = 2;
                s.points = [pts[0], pts[1], pts[3], pts[2]];
              } else {
                const n = mode === 'mesh5' ? 5 : mode === 'mesh4' ? 4 : 3;
                const srcPts = oldType === 'quad' ? s.points : s.points;
                s.points = MathLib.resampleSurfacePoints(srcPts, oldType, oldCols, oldRows, n, n);
                s.type = 'mesh';
                s.meshCols = n;
                s.meshRows = n;
              }
              activeCornerIdx = 0;
              stateMgr.notify('geom');
            });
          });

          geomEl.querySelector('#btn-fit-full').addEventListener('click', () => {
            stateMgr.pushUndo();
            if (s.type === 'triangle') {
              s.points = [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
            } else if (s.type === 'mesh') {
              const cols = s.meshCols || 3, rows = s.meshRows || 3;
              s.points = [];
              for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                  s.points.push({ x: c / (cols - 1), y: r / (rows - 1) });
                }
              }
            } else {
              s.points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
            }
            stateMgr.notify('geom');
          });

          geomEl.querySelector('#btn-reset-rect').addEventListener('click', () => {
            stateMgr.pushUndo();
            if (s.type === 'triangle') {
              s.points = [{ x: 0.5, y: 0.2 }, { x: 0.74, y: 0.75 }, { x: 0.26, y: 0.75 }];
            } else if (s.type === 'mesh') {
              const cols = s.meshCols || 3, rows = s.meshRows || 3;
              s.points = [];
              for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                  s.points.push({ x: 0.25 + (c / (cols - 1)) * 0.5, y: 0.2 + (r / (rows - 1)) * 0.6 });
                }
              }
            } else {
              s.points = [{ x: 0.25, y: 0.2 }, { x: 0.75, y: 0.2 }, { x: 0.75, y: 0.8 }, { x: 0.25, y: 0.8 }];
            }
            stateMgr.notify('geom');
          });

          geomEl.querySelector('#btn-flip-pts-x').addEventListener('click', () => {
            stateMgr.pushUndo();
            s.points = s.points.map((p) => ({ x: 1 - p.x, y: p.y }));
            stateMgr.notify('geom');
          });
          geomEl.querySelector('#btn-flip-pts-y').addEventListener('click', () => {
            stateMgr.pushUndo();
            s.points = s.points.map((p) => ({ x: p.x, y: 1 - p.y }));
            stateMgr.notify('geom');
          });
        }
      }

      // 2. Source Tab
      if (srcEl) {
        if (!s || s.type === 'mask') {
          srcEl.innerHTML = '<div class="section-card"><div style="color:var(--text-muted);font-size:11.5px;">Mask layers project pure black occlusion to block light around real-world cutouts.</div></div>';
        } else {
          const src = s.source;
          const uvTx = s.uvTransform;
          const colors = src.colors || ['#38bdf8', '#818cf8', '#f472b6'];
          const videoEl = src.kind === 'media' ? mediaStore.getVideoElement(src.mediaId) : null;

          srcEl.innerHTML = `
            ${src.kind === 'shader' || src.kind === 'solid' ? `
              <div class="section-card">
                <div class="section-title">Generator Colors &amp; Motion</div>
                <div class="color-row">
                  <label class="color-chip"><input type="color" id="col-a" value="${colors[0]}"><span>A</span></label>
                  <label class="color-chip"><input type="color" id="col-b" value="${colors[1]}"><span>B</span></label>
                  <label class="color-chip"><input type="color" id="col-c" value="${colors[2]}"><span>C</span></label>
                </div>
                ${src.kind === 'shader' ? `
                  <div class="slider-wrap">
                    <div class="field-row"><span class="field-label">Speed</span><span class="field-value" id="sl-speed-val">${(src.speed ?? 1).toFixed(2)}×</span></div>
                    <input type="range" id="sl-speed" min="0" max="3" step="0.05" value="${src.speed ?? 1}">
                  </div>
                  <div class="slider-wrap">
                    <div class="field-row"><span class="field-label">Intensity / Detail</span><span class="field-value" id="sl-int-val">${Math.round((src.intensity ?? 0.85) * 100)}%</span></div>
                    <input type="range" id="sl-int" min="0.1" max="1.6" step="0.02" value="${src.intensity ?? 0.85}">
                  </div>
                ` : ''}
              </div>
            ` : ''}

            ${src.kind === 'text' ? `
              <div class="section-card">
                <div class="section-title">Signage / Clock Generator</div>
                <textarea class="glass-textarea" id="txt-content" rows="3" placeholder="Use {TIME} or {DATE}">${escapeHtml(src.textContent || '')}</textarea>
                <div style="font-size:10.5px; color:var(--text-muted);">Tip: Use <code>{TIME}</code> or <code>{DATE}</code> for live real-time clock projection.</div>
                <div class="color-row">
                  <label class="color-chip"><input type="color" id="col-a" value="${colors[0]}"><span>Text</span></label>
                  <label class="color-chip"><input type="color" id="col-b" value="${colors[1]}"><span>Glow</span></label>
                  <label class="color-chip"><input type="color" id="col-c" value="${colors[2]}"><span>BG</span></label>
                </div>
                <div class="slider-wrap">
                  <div class="field-row"><span class="field-label">Font Size</span><span class="field-value" id="sl-txtsize-val">${src.textSize || 108}px</span></div>
                  <input type="range" id="sl-txtsize" min="36" max="200" step="2" value="${src.textSize || 108}">
                </div>
                <div class="slider-wrap">
                  <div class="field-row"><span class="field-label">Background Opacity</span><span class="field-value" id="sl-txtbg-val">${Math.round((src.textBgAlpha ?? 0.75) * 100)}%</span></div>
                  <input type="range" id="sl-txtbg" min="0" max="1" step="0.02" value="${src.textBgAlpha ?? 0.75}">
                </div>
              </div>
            ` : ''}

            ${videoEl ? `
              <div class="section-card">
                <div class="section-title">Video Playback</div>
                <div class="seg-row">
                  <button class="btn btn-sm btn-primary" id="btn-vid-play">${videoEl.paused ? '▶ Play' : '⏸ Pause'}</button>
                  <button class="btn btn-sm" id="btn-vid-restart">⏮ Restart</button>
                  <button class="btn btn-sm" id="btn-vid-mute">${videoEl.muted ? '🔇 Muted' : '🔊 Audio'}</button>
                </div>
              </div>
            ` : ''}

            <div class="section-card">
              <div class="section-title">Content Mapping &amp; Crop</div>
              <div class="field-row">
                <span class="field-label">Fit Mode</span>
                <select class="glass-select" id="sel-fit" style="width:140px;">
                  <option value="stretch" ${uvTx.fit === 'stretch' ? 'selected' : ''}>Stretch to Corners</option>
                  <option value="cover" ${uvTx.fit === 'cover' ? 'selected' : ''}>Cover (Fill Aspect)</option>
                  <option value="contain" ${uvTx.fit === 'contain' ? 'selected' : ''}>Contain (Fit Inside)</option>
                </select>
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Zoom</span><span class="field-value" id="sl-uvzoom-val">${uvTx.zoom.toFixed(2)}×</span></div>
                <input type="range" id="sl-uvzoom" min="0.3" max="3.0" step="0.02" value="${uvTx.zoom}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Rotate Content</span><span class="field-value" id="sl-uvrot-val">${Math.round(uvTx.rotation)}°</span></div>
                <input type="range" id="sl-uvrot" min="-180" max="180" step="1" value="${uvTx.rotation}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Pan X</span><span class="field-value" id="sl-panx-val">${uvTx.panX.toFixed(2)}</span></div>
                <input type="range" id="sl-panx" min="-0.8" max="0.8" step="0.01" value="${uvTx.panX}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Pan Y</span><span class="field-value" id="sl-pany-val">${uvTx.panY.toFixed(2)}</span></div>
                <input type="range" id="sl-pany" min="-0.8" max="0.8" step="0.01" value="${uvTx.panY}">
              </div>
              <div class="seg-row">
                <button class="btn btn-sm ${uvTx.flipX ? 'btn-active' : ''}" id="btn-uv-flipx">Flip H</button>
                <button class="btn btn-sm ${uvTx.flipY ? 'btn-active' : ''}" id="btn-uv-flipy">Flip V</button>
                <button class="btn btn-sm" id="btn-uv-reset">Reset UV</button>
              </div>
            </div>
          `;

          ['a', 'b', 'c'].forEach((ch, idx) => {
            const cEl = srcEl.querySelector(`#col-${ch}`);
            if (cEl) {
              cEl.addEventListener('input', () => {
                if (!src.colors) src.colors = ['#38bdf8', '#818cf8', '#f472b6'];
                src.colors[idx] = cEl.value;
                sync.sendFullState(stateMgr.state);
              });
              cEl.addEventListener('change', () => stateMgr.saveToStorage());
            }
          });
          bindSlider(srcEl, 'sl-speed', () => src.speed, (v) => { src.speed = v; }, { fmt: (v) => `${v.toFixed(2)}×` });
          bindSlider(srcEl, 'sl-int', () => src.intensity, (v) => { src.intensity = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });

          const txtArea = srcEl.querySelector('#txt-content');
          if (txtArea) {
            txtArea.addEventListener('input', () => {
              src.textContent = txtArea.value;
              sync.sendFullState(stateMgr.state);
            });
            txtArea.addEventListener('change', () => stateMgr.saveToStorage());
          }
          bindSlider(srcEl, 'sl-txtsize', () => src.textSize, (v) => { src.textSize = v; }, { fmt: (v) => `${Math.round(v)}px` });
          bindSlider(srcEl, 'sl-txtbg', () => src.textBgAlpha, (v) => { src.textBgAlpha = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });

          if (videoEl) {
            srcEl.querySelector('#btn-vid-play').addEventListener('click', () => {
              if (videoEl.paused) {
                videoEl.play().catch(() => {});
                sync.sendTransportAction('video:play', { mediaId: src.mediaId });
              } else {
                videoEl.pause();
                sync.sendTransportAction('video:pause', { mediaId: src.mediaId });
              }
              renderRightInspector();
            });
            srcEl.querySelector('#btn-vid-restart').addEventListener('click', () => {
              videoEl.currentTime = 0;
              videoEl.play().catch(() => {});
              sync.sendTransportAction('video:restart', { mediaId: src.mediaId });
            });
            srcEl.querySelector('#btn-vid-mute').addEventListener('click', () => {
              videoEl.muted = !videoEl.muted;
              renderRightInspector();
            });
          }

          srcEl.querySelector('#sel-fit').addEventListener('change', (e) => {
            stateMgr.pushUndo();
            uvTx.fit = e.target.value;
            stateMgr.notify('source');
          });
          bindSlider(srcEl, 'sl-uvzoom', () => uvTx.zoom, (v) => { uvTx.zoom = v; }, { fmt: (v) => `${v.toFixed(2)}×` });
          bindSlider(srcEl, 'sl-uvrot', () => uvTx.rotation, (v) => { uvTx.rotation = v; }, { fmt: (v) => `${Math.round(v)}°` });
          bindSlider(srcEl, 'sl-panx', () => uvTx.panX, (v) => { uvTx.panX = v; });
          bindSlider(srcEl, 'sl-pany', () => uvTx.panY, (v) => { uvTx.panY = v; });

          srcEl.querySelector('#btn-uv-flipx').addEventListener('click', () => {
            uvTx.flipX = !uvTx.flipX;
            stateMgr.notify('source');
          });
          srcEl.querySelector('#btn-uv-flipy').addEventListener('click', () => {
            uvTx.flipY = !uvTx.flipY;
            stateMgr.notify('source');
          });
          srcEl.querySelector('#btn-uv-reset').addEventListener('click', () => {
            s.uvTransform = { panX: 0, panY: 0, zoom: 1, rotation: 0, flipX: false, flipY: false, fit: 'stretch' };
            stateMgr.notify('source');
          });
        }
      }

      // 3. Edge & FX Tab
      if (fxEl) {
        if (!s) {
          fxEl.innerHTML = '<div class="section-card">Select a surface.</div>';
        } else {
          const f = s.feather;
          const fx = s.fx;
          fxEl.innerHTML = `
            <div class="section-card">
              <div class="section-title">Soft Edge Blending &amp; Feather</div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Left Feather</span><span class="field-value" id="sl-fl-val">${Math.round(f.left * 100)}%</span></div>
                <input type="range" id="sl-fl" min="0" max="0.48" step="0.01" value="${f.left}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Right Feather</span><span class="field-value" id="sl-fr-val">${Math.round(f.right * 100)}%</span></div>
                <input type="range" id="sl-fr" min="0" max="0.48" step="0.01" value="${f.right}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Top Feather</span><span class="field-value" id="sl-ft-val">${Math.round(f.top * 100)}%</span></div>
                <input type="range" id="sl-ft" min="0" max="0.48" step="0.01" value="${f.top}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Bottom Feather</span><span class="field-value" id="sl-fb-val">${Math.round(f.bottom * 100)}%</span></div>
                <input type="range" id="sl-fb" min="0" max="0.48" step="0.01" value="${f.bottom}">
              </div>
              ${s.type === 'quad' || s.type === 'mesh' || s.type === 'mask' ? `
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Corner Radius</span><span class="field-value" id="sl-cr-val">${Math.round((s.cornerRadius || 0) * 100)}%</span></div>
                <input type="range" id="sl-cr" min="0" max="0.48" step="0.01" value="${s.cornerRadius || 0}">
              </div>` : ''}
            </div>

            ${s.type !== 'mask' ? `
            <div class="section-card">
              <div class="section-title">Surface Color Correction</div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Brightness</span><span class="field-value" id="sl-br-val">${fx.brightness.toFixed(2)}</span></div>
                <input type="range" id="sl-br" min="-0.6" max="0.6" step="0.02" value="${fx.brightness}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Contrast</span><span class="field-value" id="sl-co-val">${fx.contrast.toFixed(2)}</span></div>
                <input type="range" id="sl-co" min="0.2" max="2.2" step="0.02" value="${fx.contrast}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Saturation</span><span class="field-value" id="sl-sa-val">${fx.saturation.toFixed(2)}</span></div>
                <input type="range" id="sl-sa" min="0" max="2.2" step="0.02" value="${fx.saturation}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Hue Shift</span><span class="field-value" id="sl-hu-val">${Math.round(fx.hue)}°</span></div>
                <input type="range" id="sl-hu" min="-180" max="180" step="1" value="${fx.hue}">
              </div>
              <div class="slider-wrap">
                <div class="field-row"><span class="field-label">Gamma</span><span class="field-value" id="sl-ga-val">${fx.gamma.toFixed(2)}</span></div>
                <input type="range" id="sl-ga" min="0.4" max="2.2" step="0.02" value="${fx.gamma}">
              </div>
              <div class="field-row">
                <span class="field-label">Invert Colors</span>
                <button class="toggle-switch ${fx.invert ? 'on' : ''}" id="tog-invert"></button>
              </div>
              <button class="btn btn-sm" id="btn-fx-reset">Reset Color &amp; Feather</button>
            </div>` : ''}
          `;

          bindSlider(fxEl, 'sl-fl', () => f.left, (v) => { f.left = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });
          bindSlider(fxEl, 'sl-fr', () => f.right, (v) => { f.right = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });
          bindSlider(fxEl, 'sl-ft', () => f.top, (v) => { f.top = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });
          bindSlider(fxEl, 'sl-fb', () => f.bottom, (v) => { f.bottom = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });
          bindSlider(fxEl, 'sl-cr', () => s.cornerRadius, (v) => { s.cornerRadius = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });

          if (s.type !== 'mask') {
            bindSlider(fxEl, 'sl-br', () => fx.brightness, (v) => { fx.brightness = v; });
            bindSlider(fxEl, 'sl-co', () => fx.contrast, (v) => { fx.contrast = v; });
            bindSlider(fxEl, 'sl-sa', () => fx.saturation, (v) => { fx.saturation = v; });
            bindSlider(fxEl, 'sl-hu', () => fx.hue, (v) => { fx.hue = v; }, { fmt: (v) => `${Math.round(v)}°` });
            bindSlider(fxEl, 'sl-ga', () => fx.gamma, (v) => { fx.gamma = v; });

            fxEl.querySelector('#tog-invert').addEventListener('click', () => {
              fx.invert = !fx.invert;
              stateMgr.notify('fx');
            });
            fxEl.querySelector('#btn-fx-reset').addEventListener('click', () => {
              stateMgr.pushUndo();
              s.feather = { left: 0, right: 0, top: 0, bottom: 0 };
              s.cornerRadius = 0;
              s.fx = { brightness: 0, contrast: 1, saturation: 1, hue: 0, gamma: 1, invert: false };
              stateMgr.notify('fx');
            });
          }
        }
      }

      // 4. Global Projector Calibration & Project Tab
      if (projEl) {
        const out = stateMgr.state.output;
        const cal = stateMgr.state.calibration;
        projEl.innerHTML = `
          <div class="section-card">
            <div class="section-title">Projector Aspect Ratio</div>
            <div class="seg-row">
              ${['16:9', '16:10', '4:3', '9:16', 'auto'].map((p) =>
                `<button class="btn btn-sm ${out.aspectPreset === p ? 'btn-active' : ''}" data-aspect="${p}">${p === 'auto' ? 'Fill' : p}</button>`
              ).join('')}
            </div>
            <div class="field-row">
              <span class="field-label">Test Pattern</span>
              <select class="glass-select" id="sel-calib-pattern" style="width:145px;">
                <option value="off" ${cal.testPattern === 'off' ? 'selected' : ''}>Off (Show Visuals)</option>
                <option value="grid" ${cal.testPattern === 'grid' ? 'selected' : ''}>Alignment Grid</option>
                <option value="focus" ${cal.testPattern === 'focus' ? 'selected' : ''}>Lens Focus Checker</option>
                <option value="white" ${cal.testPattern === 'white' ? 'selected' : ''}>Full White</option>
                <option value="red" ${cal.testPattern === 'red' ? 'selected' : ''}>Red Alignment</option>
                <option value="green" ${cal.testPattern === 'green' ? 'selected' : ''}>Green Alignment</option>
                <option value="blue" ${cal.testPattern === 'blue' ? 'selected' : ''}>Blue Alignment</option>
              </select>
            </div>
            <div class="field-row">
              <span class="field-label">Project Corner Labels</span>
              <button class="toggle-switch ${out.showLabelsOnProjector ? 'on' : ''}" id="tog-proj-labels"></button>
            </div>
          </div>

          <div class="section-card">
            <div class="section-title">Projector Mount &amp; Optics</div>
            <div class="field-row">
              <span class="field-label">Ceiling Mount (Flip Vertical)</span>
              <button class="toggle-switch ${cal.flipY ? 'on' : ''}" id="tog-flip-y"></button>
            </div>
            <div class="field-row">
              <span class="field-label">Rear Projection (Flip Horizontal)</span>
              <button class="toggle-switch ${cal.flipX ? 'on' : ''}" id="tog-flip-x"></button>
            </div>
            <div class="slider-wrap">
              <div class="field-row"><span class="field-label">Overscan Margin</span><span class="field-value" id="sl-overscan-val">${Math.round(cal.overscan * 100)}%</span></div>
              <input type="range" id="sl-overscan" min="0.80" max="1.05" step="0.01" value="${cal.overscan}">
            </div>
            <div class="slider-wrap">
              <div class="field-row"><span class="field-label">Master Brightness</span><span class="field-value" id="sl-mbr-val">${cal.brightness.toFixed(2)}</span></div>
              <input type="range" id="sl-mbr" min="-0.5" max="0.5" step="0.02" value="${cal.brightness}">
            </div>
            <div class="slider-wrap">
              <div class="field-row"><span class="field-label">Master Gamma</span><span class="field-value" id="sl-mga-val">${cal.gamma.toFixed(2)}</span></div>
              <input type="range" id="sl-mga" min="0.4" max="2.2" step="0.02" value="${cal.gamma}">
            </div>
            <div class="slider-wrap">
              <div class="field-row"><span class="field-label">Red / Green / Blue Gain</span><span class="field-value">${cal.gainR.toFixed(2)} / ${cal.gainG.toFixed(2)} / ${cal.gainB.toFixed(2)}</span></div>
              <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px;">
                <input type="range" id="sl-gr" min="0.3" max="1.4" step="0.02" value="${cal.gainR}" title="Red Gain">
                <input type="range" id="sl-gg" min="0.3" max="1.4" step="0.02" value="${cal.gainG}" title="Green Gain">
                <input type="range" id="sl-gb" min="0.3" max="1.4" step="0.02" value="${cal.gainB}" title="Blue Gain">
              </div>
            </div>
          </div>

          <div class="section-card">
            <div class="section-title">Output Window &amp; Backup</div>
            <div class="seg-row">
              <button class="btn btn-sm btn-magenta" id="btn-proj-open-win">⧉ Projector Window</button>
              <button class="btn btn-sm" id="btn-export-proj">⬇ Export JSON</button>
              <label class="btn btn-sm" style="cursor:pointer;">
                ⬆ Import JSON
                <input type="file" id="file-import-proj" accept=".json,.prismproj" hidden>
              </label>
              <button class="btn btn-sm btn-danger" id="btn-reset-proj">Reset Demo</button>
            </div>
          </div>
        `;

        projEl.querySelector('#btn-proj-open-win').addEventListener('click', () => {
          document.getElementById('btn-launch-projector').click();
        });

        projEl.querySelectorAll('[data-aspect]').forEach((btn) => {
          btn.addEventListener('click', () => {
            out.aspectPreset = btn.dataset.aspect;
            stateMgr.notify('output');
          });
        });

        projEl.querySelector('#sel-calib-pattern').addEventListener('change', (e) => {
          cal.testPattern = e.target.value;
          stateMgr.notify('calib');
        });
        projEl.querySelector('#tog-proj-labels').addEventListener('click', () => {
          out.showLabelsOnProjector = !out.showLabelsOnProjector;
          stateMgr.notify('output');
        });
        projEl.querySelector('#tog-flip-y').addEventListener('click', () => {
          cal.flipY = !cal.flipY;
          stateMgr.notify('calib');
        });
        projEl.querySelector('#tog-flip-x').addEventListener('click', () => {
          cal.flipX = !cal.flipX;
          stateMgr.notify('calib');
        });

        bindSlider(projEl, 'sl-overscan', () => cal.overscan, (v) => { cal.overscan = v; }, { fmt: (v) => `${Math.round(v * 100)}%` });
        bindSlider(projEl, 'sl-mbr', () => cal.brightness, (v) => { cal.brightness = v; });
        bindSlider(projEl, 'sl-mga', () => cal.gamma, (v) => { cal.gamma = v; });
        bindSlider(projEl, 'sl-gr', () => cal.gainR, (v) => { cal.gainR = v; });
        bindSlider(projEl, 'sl-gg', () => cal.gainG, (v) => { cal.gainG = v; });
        bindSlider(projEl, 'sl-gb', () => cal.gainB, (v) => { cal.gainB = v; });

        projEl.querySelector('#btn-export-proj').addEventListener('click', () => {
          const blob = new Blob([stateMgr.exportJSON()], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `lumaprism-${Date.now()}.prismproj.json`;
          a.click();
          toast('Exported project file');
        });

        projEl.querySelector('#file-import-proj').addEventListener('change', async (e) => {
          const file = e.target.files[0];
          if (!file) return;
          try {
            const text = await file.text();
            stateMgr.importJSON(text);
            toast('Project imported');
          } catch (err) {
            toast(err.message);
          }
          e.target.value = '';
        });

        projEl.querySelector('#btn-reset-proj').addEventListener('click', () => {
          stateMgr.resetProject();
          toast('Restored demo stage');
        });
      }
    }

    function renderCueStrip() {
      const strip = document.getElementById('cue-strip');
      if (!strip) return;
      const cues = stateMgr.state.cues || [];
      strip.innerHTML = cues.map((c) => `
        <button class="cue-pill ${c.id === stateMgr.state.activeCueId ? 'active' : ''}" data-cue-id="${c.id}">
          ${escapeHtml(c.name)}
        </button>
      `).join('');

      strip.querySelectorAll('[data-cue-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          stateMgr.activateCue(btn.dataset.cueId);
        });
      });
    }

    function updateTopControls() {
      const snapBtn = document.getElementById('btn-snap');
      const calibBtn = document.getElementById('btn-calib-toggle');
      if (snapBtn) snapBtn.classList.toggle('btn-active', Boolean(stateMgr.state.snap?.enabled));
      if (calibBtn) calibBtn.classList.toggle('btn-active', (stateMgr.state.calibration?.testPattern || 'off') !== 'off');
    }

    function refreshAllUI() {
      renderLeftPanel();
      renderRightInspector();
      renderCueStrip();
      updateTopControls();
      layoutStage();
    }

    // --- Tab Switching ---
    function switchLeftTab(tab) {
      leftTab = tab;
      document.querySelectorAll('[data-left-tab]').forEach((b) => b.classList.toggle('active', b.dataset.leftTab === tab));
      document.getElementById('left-tab-surfaces').classList.toggle('hidden', tab !== 'surfaces');
      document.getElementById('left-tab-media').classList.toggle('hidden', tab !== 'media');
    }

    function switchRightTab(tab) {
      rightTab = tab;
      document.querySelectorAll('[data-right-tab]').forEach((b) => b.classList.toggle('active', b.dataset.rightTab === tab));
      document.getElementById('right-tab-geom').classList.toggle('hidden', tab !== 'geom');
      document.getElementById('right-tab-source').classList.toggle('hidden', tab !== 'source');
      document.getElementById('right-tab-fx').classList.toggle('hidden', tab !== 'fx');
      document.getElementById('right-tab-proj').classList.toggle('hidden', tab !== 'proj');
    }

    document.querySelectorAll('[data-left-tab]').forEach((b) => {
      b.addEventListener('click', () => switchLeftTab(b.dataset.leftTab));
    });
    document.querySelectorAll('[data-right-tab]').forEach((b) => {
      b.addEventListener('click', () => switchRightTab(b.dataset.rightTab));
    });

    // Mobile bottom sheet tabs
    const panelLeft = document.getElementById('panel-left');
    const panelRight = document.getElementById('panel-right');
    function closeMobileSheets() {
      panelLeft.classList.remove('mobile-open');
      panelRight.classList.remove('mobile-open');
      document.querySelectorAll('[data-mobile-pane]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mobilePane === 'stage');
      });
    }

    document.querySelectorAll('[data-close-sheets]').forEach((btn) => {
      btn.addEventListener('click', closeMobileSheets);
    });

    stageViewport.addEventListener('pointerdown', () => {
      if (panelLeft.classList.contains('mobile-open') || panelRight.classList.contains('mobile-open')) {
        closeMobileSheets();
      }
    });

    document.querySelectorAll('[data-mobile-pane]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pane = btn.dataset.mobilePane;
        const wasActive = btn.classList.contains('active') && pane !== 'stage';
        if (wasActive || pane === 'stage') {
          closeMobileSheets();
          return;
        }
        document.querySelectorAll('[data-mobile-pane]').forEach((b) => b.classList.toggle('active', b === btn));
        panelLeft.classList.remove('mobile-open');
        panelRight.classList.remove('mobile-open');
        if (pane === 'surfaces') {
          switchLeftTab('surfaces');
          panelLeft.classList.add('mobile-open');
        } else if (pane === 'media') {
          switchLeftTab('media');
          panelLeft.classList.add('mobile-open');
        } else if (pane === 'inspect') {
          if (rightTab === 'proj') switchRightTab('geom');
          panelRight.classList.add('mobile-open');
        } else if (pane === 'proj') {
          switchRightTab('proj');
          panelRight.classList.add('mobile-open');
        }
      });
    });

    // --- Toolbar & Action Wiring ---
    document.getElementById('btn-undo').addEventListener('click', () => stateMgr.undo());
    document.getElementById('btn-redo').addEventListener('click', () => stateMgr.redo());
    document.getElementById('btn-snap').addEventListener('click', () => {
      stateMgr.state.snap.enabled = !stateMgr.state.snap.enabled;
      stateMgr.notify('snap');
    });
    document.getElementById('btn-calib-toggle').addEventListener('click', () => {
      const cal = stateMgr.state.calibration;
      cal.testPattern = cal.testPattern === 'off' ? 'grid' : 'off';
      stateMgr.notify('calib');
    });

    // Audio mode cycle: Pulse -> Mic -> Off
    document.getElementById('btn-audio-mode').addEventListener('click', async () => {
      const lbl = document.getElementById('audio-mode-label');
      if (audioEngine.mode === 'pulse') {
        try {
          await audioEngine.enableMic();
          lbl.textContent = 'Mic Live';
          toast('Live microphone audio reactivity enabled');
        } catch (err) {
          audioEngine.mode = 'off';
          lbl.textContent = 'Off';
          toast(err.message);
        }
      } else if (audioEngine.mode === 'mic') {
        audioEngine.disableMic();
        audioEngine.mode = 'off';
        lbl.textContent = 'Off';
      } else {
        audioEngine.mode = 'pulse';
        lbl.textContent = 'Pulse';
      }
    });

    // Shape add & layer toolbar
    document.querySelectorAll('[data-add-shape]').forEach((btn) => {
      btn.addEventListener('click', () => stateMgr.addSurface(btn.dataset.addShape));
    });
    document.getElementById('btn-layer-up').addEventListener('click', () => {
      const s = stateMgr.getSelectedSurface();
      if (s) stateMgr.moveSurfaceOrder(s.id, 1);
    });
    document.getElementById('btn-layer-down').addEventListener('click', () => {
      const s = stateMgr.getSelectedSurface();
      if (s) stateMgr.moveSurfaceOrder(s.id, -1);
    });
    document.getElementById('btn-layer-dup').addEventListener('click', () => stateMgr.duplicateSelected());
    document.getElementById('btn-layer-del').addEventListener('click', () => {
      const s = stateMgr.getSelectedSurface();
      if (s) stateMgr.deleteSurface(s.id);
    });

    // Media upload & sources
    document.getElementById('file-media-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const target = stateMgr.getSelectedSurface();
      for (const file of files) {
        const meta = await mediaStore.addLocalFile(file);
        stateMgr.state.mediaItems.push(meta);
        if (target) {
          target.source.kind = 'media';
          target.source.mediaId = meta.id;
        }
      }
      stateMgr.notify('media');
      toast(`Loaded ${files.length} media file(s)`);
      e.target.value = '';
    });

    document.getElementById('btn-source-text').addEventListener('click', () => {
      const target = stateMgr.getSelectedSurface();
      if (!target) return;
      stateMgr.pushUndo();
      target.source.kind = 'text';
      if (!target.source.textContent) target.source.textContent = 'LUMAPRISM\n{TIME}';
      stateMgr.notify('source');
      switchRightTab('source');
    });

    document.getElementById('btn-source-solid').addEventListener('click', () => {
      const target = stateMgr.getSelectedSurface();
      if (!target) return;
      stateMgr.pushUndo();
      target.source.kind = 'solid';
      stateMgr.notify('source');
      switchRightTab('source');
    });

    document.getElementById('btn-source-camera').addEventListener('click', async () => {
      const target = stateMgr.getSelectedSurface();
      if (!target) return;
      try {
        await mediaStore.startCamera();
        stateMgr.pushUndo();
        target.source.kind = 'camera';
        target.source.mediaId = 'camera';
        stateMgr.notify('source');
        toast('Live camera mapped to surface');
      } catch (err) {
        toast(err.message);
      }
    });

    document.getElementById('btn-flip-cam').addEventListener('click', async () => {
      const next = mediaStore.cameraFacing === 'environment' ? 'user' : 'environment';
      try {
        await mediaStore.startCamera(next);
        toast(`Switched to ${next === 'user' ? 'front' : 'rear'} camera`);
      } catch (err) {
        toast(err.message);
      }
    });

    document.getElementById('btn-source-screen').addEventListener('click', async () => {
      const target = stateMgr.getSelectedSurface();
      if (!target) return;
      try {
        await mediaStore.startScreenCapture();
        stateMgr.pushUndo();
        target.source.kind = 'screen';
        target.source.mediaId = 'screen';
        stateMgr.notify('source');
        toast('Screen capture mapped to surface');
      } catch (err) {
        toast(err.message || 'Screen capture canceled');
      }
    });

    // Zoom & guides
    document.getElementById('btn-toggle-wireframes').addEventListener('click', () => {
      showGuides = !showGuides;
      document.getElementById('btn-toggle-wireframes').classList.toggle('btn-active', showGuides);
    });
    document.getElementById('btn-zoom-fit').addEventListener('click', () => {
      zoom = 1.0; panX = 0; panY = 0;
      layoutStage();
    });
    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      zoom = MathLib.clamp(zoom * 1.2, 0.4, 4.0);
      layoutStage();
    });
    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      zoom = MathLib.clamp(zoom / 1.2, 0.4, 4.0);
      layoutStage();
    });

    // Cues & Nudge
    document.getElementById('btn-cue-save').addEventListener('click', () => {
      const name = `Cue ${stateMgr.state.cues.length + 1}`;
      stateMgr.saveCurrentAsCue(name);
      toast(`Saved ${name}`);
    });
    document.getElementById('btn-cue-update').addEventListener('click', () => {
      stateMgr.updateActiveCueSnapshot();
      toast('Updated active cue');
    });

    function nudgeActive(dx, dy) {
      const s = stateMgr.getSelectedSurface();
      if (!s || s.locked) return;
      stateMgr.pushUndo();
      const idx = MathLib.clamp(activeCornerIdx, 0, s.points.length - 1);
      s.points[idx] = {
        x: MathLib.clamp(s.points[idx].x + dx, -0.5, 1.5),
        y: MathLib.clamp(s.points[idx].y + dy, -0.5, 1.5)
      };
      stateMgr.notify('nudge');
    }
    document.querySelectorAll('[data-nudge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [nx, ny] = btn.dataset.nudge.split(',').map(Number);
        nudgeActive(nx * 0.004, ny * 0.004);
      });
    });

    // --- Output Modes: Dual Window & Solo Pure Projector ---
    document.getElementById('btn-launch-projector').addEventListener('click', async () => {
      const room = encodeURIComponent(stateMgr.state.room || 'studio');
      const targetUrl = `./projector.html?room=${room}`;
      let features = 'width=1280,height=720,menubar=no,toolbar=no,location=no,status=no';

      // Attempt Window Management API on Chromium to position onto external projector display automatically
      if (typeof window.getScreenDetails === 'function') {
        try {
          const details = await window.getScreenDetails();
          const ext = details.screens.find((sc) => sc !== details.currentScreen) || details.screens[0];
          if (ext) {
            features = `left=${ext.availLeft},top=${ext.availTop},width=${ext.availWidth},height=${ext.availHeight},menubar=no,toolbar=no`;
          }
        } catch (_) {}
      }

      const win = window.open(targetUrl, 'LumaPrismProjector', features);
      if (!win) {
        toast('Allow popups or open projector.html manually');
        return;
      }
      setTimeout(() => sync.sendFullState(stateMgr.state), 400);
      toast('Projector window launched! Drag to projector & press Fullscreen.');
    });

    async function enterSoloProjector() {
      document.body.classList.add('projector-solo-mode');
      layoutStage();
      const hint = document.getElementById('solo-exit-hint');
      hint.classList.add('visible');
      clearTimeout(soloHintTimer);
      soloHintTimer = setTimeout(() => hint.classList.remove('visible'), 2800);

      try {
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        }
      } catch (_) {}
      try {
        if (navigator.wakeLock && navigator.wakeLock.request) {
          wakeLock = await navigator.wakeLock.request('screen');
        }
      } catch (_) {}
    }

    async function exitSoloProjector() {
      document.body.classList.remove('projector-solo-mode');
      layoutStage();
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch (_) {}
      try {
        if (wakeLock) {
          await wakeLock.release();
          wakeLock = null;
        }
      } catch (_) {}
    }

    document.getElementById('btn-solo-output').addEventListener('click', enterSoloProjector);
    document.getElementById('solo-exit-hint').addEventListener('click', exitSoloProjector);

    // --- Remote Phone / QR Modal ---
    const remoteModal = document.getElementById('remote-modal');
    async function populateRemoteModal() {
      const container = document.getElementById('qr-container');
      const room = encodeURIComponent(stateMgr.state.room || 'studio');
      document.getElementById('room-id-input').value = stateMgr.state.room || 'studio';

      if (!location.protocol.startsWith('http')) {
        container.innerHTML = `
          <div class="qr-card" style="grid-column:1/-1;">
            <div style="font-weight:700;">LAN Server Not Running</div>
            <div style="font-size:11.5px; color:var(--text-secondary);">
              You opened <code>index.html</code> directly from disk. Single-device projection works right away!
              To pair an iPhone or Android phone wirelessly over Wi-Fi, double-click <code>Launch Studio.bat</code> (or run <code>node server.js</code>).
            </div>
          </div>
        `;
        return;
      }

      try {
        const res = await fetch(`/api/network-info?room=${room}`);
        if (!res.ok) throw new Error('Static server');
        const info = await res.json();
        const urls = info.urls && info.urls.length ? info.urls : [{ interface: 'Local', url: info.localUrl }];
        container.innerHTML = urls.map((item) => {
          const fullUrl = `${item.url}/?room=${room}`;
          const svg = global.PrismQR ? global.PrismQR.toSvg(fullUrl, 168) : '';
          return `
            <div class="qr-card">
              <div style="font-size:11px; color:var(--text-muted);">${escapeHtml(item.interface)}</div>
              <div class="qr-box">${svg}</div>
              <div class="qr-url">${escapeHtml(fullUrl)}</div>
              <div style="font-size:10.5px; color:var(--text-secondary);">Scan with iPhone or Android Camera</div>
            </div>
          `;
        }).join('');
      } catch (_) {
        const basePageUrl = location.href.split('?')[0].replace(/index\.html$/i, '');
        const sep = basePageUrl.endsWith('/') ? '' : '/';
        const fallbackUrl = `${basePageUrl}${sep}?room=${room}`;
        const svg = global.PrismQR ? global.PrismQR.toSvg(fallbackUrl, 168) : '';
        container.innerHTML = `
          <div class="qr-card" style="grid-column:1/-1;">
            <div class="qr-box">${svg}</div>
            <div class="qr-url">${escapeHtml(fallbackUrl)}</div>
            <div style="font-size:11px; color:var(--text-secondary);">Static hosting works directly on this device. For cross-device Wi-Fi sync, run <code>node server.js</code> on a PC/Laptop.</div>
          </div>
        `;
      }
    }

    document.getElementById('btn-remote-modal').addEventListener('click', () => {
      remoteModal.classList.add('open');
      populateRemoteModal();
    });
    document.getElementById('btn-close-remote').addEventListener('click', () => remoteModal.classList.remove('open'));
    remoteModal.addEventListener('click', (e) => {
      if (e.target === remoteModal) remoteModal.classList.remove('open');
    });
    document.getElementById('btn-apply-room').addEventListener('click', () => {
      const nextRoom = document.getElementById('room-id-input').value.trim() || 'studio';
      stateMgr.state.room = nextRoom;
      stateMgr.saveToStorage();
      sync.changeRoom(nextRoom);
      populateRemoteModal();
      toast(`Joined sync room "${nextRoom}"`);
    });

    // --- Keyboard Shortcuts ---
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape') {
        if (document.body.classList.contains('projector-solo-mode')) {
          exitSoloProjector();
          return;
        }
        remoteModal.classList.remove('open');
        return;
      }
      if (isEditing) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) stateMgr.redo();
        else stateMgr.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        stateMgr.redo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        const s = stateMgr.getSelectedSurface();
        if (s) stateMgr.deleteSurface(s.id);
      } else if (e.key.toLowerCase() === 'g') {
        const cal = stateMgr.state.calibration;
        cal.testPattern = cal.testPattern === 'off' ? 'grid' : 'off';
        stateMgr.notify('calib');
      } else if (e.key.toLowerCase() === 'h') {
        showGuides = !showGuides;
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 0.012 : 0.002;
        if (e.key === 'ArrowLeft') nudgeActive(-step, 0);
        if (e.key === 'ArrowRight') nudgeActive(step, 0);
        if (e.key === 'ArrowUp') nudgeActive(0, -step);
        if (e.key === 'ArrowDown') nudgeActive(0, step);
      }
    });

    // Initial render
    refreshAllUI();
    requestAnimationFrame(tick);
  });
})(window);
