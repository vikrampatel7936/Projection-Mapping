(function (global) {
  'use strict';

  const MathLib = global.PrismMath;
  const { PrismMediaStore, PrismAudioEngine } = global.PrismMedia;
  const { PrismStateManager } = global.PrismState;

  const ASPECT_MAP = {
    '16:9': 16 / 9,
    '16:10': 16 / 10,
    '4:3': 4 / 3,
    '9:16': 9 / 16,
    '1:1': 1,
    'auto': null
  };

  document.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(location.search);
    const stateMgr = new PrismStateManager();
    const room = params.get('room') || stateMgr.state.room || 'studio';
    stateMgr.state.room = room;

    const mediaStore = new PrismMediaStore();
    const audioEngine = new PrismAudioEngine();
    const sync = new global.PrismSync({ room, role: 'projector' });

    const stage = document.getElementById('proj-stage');
    const frame = document.getElementById('proj-frame');
    const glCanvas = document.getElementById('proj-gl-canvas');
    const labelCanvas = document.getElementById('proj-label-canvas');
    const labelCtx = labelCanvas.getContext('2d');
    const hud = document.getElementById('proj-hud');
    const statusEl = document.getElementById('proj-status');

    const renderer = new global.PrismRenderer(glCanvas);
    mediaStore.ensureMediaListLoaded(stateMgr.state.mediaItems);

    let idleTimer = null;

    function layout() {
      const vw = stage.clientWidth || window.innerWidth;
      const vh = stage.clientHeight || window.innerHeight;
      const preset = stateMgr.state.output?.aspectPreset || '16:9';
      const targetAspect = ASPECT_MAP[preset] || (vw / Math.max(1, vh));

      let fw, fh;
      if (vw / vh > targetAspect) {
        fh = vh;
        fw = fh * targetAspect;
      } else {
        fw = vw;
        fh = fw / targetAspect;
      }

      frame.style.width = `${Math.round(fw)}px`;
      frame.style.height = `${Math.round(fh)}px`;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(2, Math.round(fw * dpr));
      const ch = Math.max(2, Math.round(fh * dpr));
      if (glCanvas.width !== cw || glCanvas.height !== ch) {
        glCanvas.width = cw;
        glCanvas.height = ch;
        labelCanvas.width = cw;
        labelCanvas.height = ch;
      }
    }

    window.addEventListener('resize', layout);
    layout();

    sync.onMessage((msg) => {
      if (msg.type === 'state:sync' && msg.state) {
        stateMgr.replaceFromRemote(msg.state);
        mediaStore.ensureMediaListLoaded(stateMgr.state.mediaItems);
        layout();
      } else if (msg.type === 'state:patch' && msg.patch) {
        stateMgr.applyPatch(msg.patch);
      } else if (msg.type === 'transport:action' && msg.mediaId) {
        const vid = mediaStore.getVideoElement(msg.mediaId);
        if (vid) {
          if (msg.action === 'video:play') vid.play().catch(() => {});
          else if (msg.action === 'video:pause') vid.pause();
          else if (msg.action === 'video:restart') {
            vid.currentTime = 0;
            vid.play().catch(() => {});
          }
        }
      } else if (msg.type === 'sync:status' || msg.type === 'room:peers') {
        statusEl.textContent = sync.wsConnected
          ? `LAN Room "${room}" (${(sync.peers || []).length} peers)`
          : `Local Sync "${room}"`;
      }
    });

    // Request initial state immediately from Studio tab
    setTimeout(() => sync.requestStateFromPeers(), 120);

    function drawProjectorLabels() {
      const w = labelCanvas.width;
      const h = labelCanvas.height;
      labelCtx.clearRect(0, 0, w, h);
      if (!stateMgr.state.output?.showLabelsOnProjector) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const s of stateMgr.state.surfaces) {
        if (s.visible === false) continue;
        labelCtx.save();
        labelCtx.strokeStyle = s.id === stateMgr.state.selectedSurfaceId ? '#4ef2ff' : 'rgba(255,255,255,0.6)';
        labelCtx.lineWidth = 2 * dpr;

        const poly = MathLib.getSurfaceBoundary(s);
        if (poly.length >= 2) {
          labelCtx.beginPath();
          labelCtx.moveTo(poly[0].x * w, poly[0].y * h);
          for (let i = 1; i < poly.length; i++) labelCtx.lineTo(poly[i].x * w, poly[i].y * h);
          labelCtx.closePath();
          labelCtx.stroke();
        }

        const tags = s.type === 'quad' || s.type === 'circle' ? ['TL', 'TR', 'BR', 'BL'] : null;
        s.points.forEach((p, idx) => {
          const px = p.x * w, py = p.y * h;
          labelCtx.beginPath();
          labelCtx.arc(px, py, 6 * dpr, 0, Math.PI * 2);
          labelCtx.fillStyle = '#4ef2ff';
          labelCtx.fill();
          labelCtx.font = `700 ${12 * dpr}px ui-monospace, monospace`;
          labelCtx.fillStyle = '#ffffff';
          labelCtx.textAlign = 'center';
          labelCtx.fillText(tags ? `${s.name}:${tags[idx]}` : `${s.name}:${idx + 1}`, px, py - 12 * dpr);
        });
        labelCtx.restore();
      }
    }

    function tick() {
      const audio = audioEngine.sample();
      renderer.render(stateMgr.state, mediaStore, audio, { isStudioPreview: false });
      drawProjectorLabels();
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);

    function showHudTemporarily() {
      hud.classList.remove('idle');
      document.body.classList.remove('hide-cursor');
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        hud.classList.add('idle');
        if (document.fullscreenElement) {
          document.body.classList.add('hide-cursor');
        }
      }, 3200);
    }

    window.addEventListener('mousemove', showHudTemporarily);
    window.addEventListener('touchstart', showHudTemporarily);
    showHudTemporarily();

    async function toggleFullscreen() {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
          if (navigator.wakeLock && navigator.wakeLock.request) {
            navigator.wakeLock.request('screen').catch(() => {});
          }
        } else {
          await document.exitFullscreen();
        }
      } catch (_) {}
    }

    document.getElementById('btn-proj-fullscreen').addEventListener('click', toggleFullscreen);
    stage.addEventListener('dblclick', toggleFullscreen);

    document.getElementById('btn-proj-grid').addEventListener('click', () => {
      const cal = stateMgr.state.calibration;
      cal.testPattern = cal.testPattern === 'off' ? 'grid' : 'off';
      sync.sendPatch({ kind: 'calibration', calibration: cal });
    });

    if (navigator.wakeLock && navigator.wakeLock.request) {
      navigator.wakeLock.request('screen').catch(() => {});
    }
  });
})(window);
