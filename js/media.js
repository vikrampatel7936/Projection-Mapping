(function (global) {
  'use strict';

  const SHADER_PRESETS = [
    {
      id: 'aurora',
      name: 'Prism Aurora',
      desc: 'Flowing glassmorphism iridescent ribbons',
      colors: ['#38bdf8', '#818cf8', '#f472b6']
    },
    {
      id: 'trace',
      name: 'Edge Scanner',
      desc: 'Architectural laser perimeter & wireframe sweep',
      colors: ['#041322', '#22d3ee', '#f472b6']
    },
    {
      id: 'grid',
      name: 'Neon Grid',
      desc: 'Perspective architectural pulse matrix',
      colors: ['#0f172a', '#38bdf8', '#c084fc']
    },
    {
      id: 'voronoi',
      name: 'Cyber Voronoi',
      desc: 'Organic glowing cellular caustics',
      colors: ['#0a192f', '#06b6d4', '#a855f7']
    },
    {
      id: 'plasma',
      name: 'Liquid Plasma',
      desc: 'Smooth prismatic harmonic interference',
      colors: ['#0ea5e9', '#6366f1', '#ec4899']
    },
    {
      id: 'particles',
      name: 'Starfield Sparks',
      desc: 'Drifting glass bokeh & constellation shimmer',
      colors: ['#020617', '#60a5fa', '#f0abfc']
    },
    {
      id: 'spectrum',
      name: 'Audio Rings',
      desc: 'Music-reactive concentric resonance waves',
      colors: ['#080c1c', '#2dd4bf', '#f43f5e']
    }
  ];

  // Lightweight IndexedDB wrapper for local video/image persistence
  const DB_NAME = 'lumaprism_media_db';
  const STORE_NAME = 'blobs';

  function openMediaDB() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }

  class PrismMediaStore {
    constructor() {
      this.sources = new Map(); // id -> { kind, element, url, version, ... }
      this.cameraStream = null;
      this.cameraFacing = 'environment';
      this.screenStream = null;
      this.textCanvases = new Map();
      this.dbPromise = openMediaDB();
      this._textTick = 0;
    }

    async saveBlobToDB(id, blob, meta) {
      try {
        const db = await this.dbPromise;
        if (!db) return;
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({ id, blob, meta });
      } catch (_) {}
    }

    async loadBlobFromDB(id) {
      try {
        const db = await this.dbPromise;
        if (!db) return null;
        return await new Promise((resolve) => {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).get(id);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        });
      } catch (_) {
        return null;
      }
    }

    async addLocalFile(file) {
      const id = 'media-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
      const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
      const kind = isVideo ? 'video' : 'image';
      const objectUrl = URL.createObjectURL(file);

      await this.saveBlobToDB(id, file, { name: file.name, type: file.type, kind });
      this._mountMediaElement(id, kind, objectUrl, file.name);

      const meta = {
        id,
        name: file.name,
        kind,
        mime: file.type,
        size: file.size,
        remoteUrl: null
      };

      // Optional LAN upload if running against Node LAN server
      if (typeof location !== 'undefined' && location.protocol.startsWith('http')) {
        try {
          const resp = await fetch(`/api/media?name=${encodeURIComponent(file.name)}`, {
            method: 'POST',
            headers: { 'x-media-type': file.type || 'application/octet-stream' },
            body: file
          });
          if (resp.ok) {
            const info = await resp.json();
            meta.remoteUrl = info.url;
          }
        } catch (_) {
          // Static server or offline; local objectUrl still works seamlessly!
        }
      }

      return meta;
    }

    async ensureMediaListLoaded(mediaItems) {
      if (!Array.isArray(mediaItems)) return;
      for (const item of mediaItems) {
        if (this.sources.has(item.id)) continue;
        const dbRec = await this.loadBlobFromDB(item.id);
        if (dbRec && dbRec.blob) {
          const url = URL.createObjectURL(dbRec.blob);
          this._mountMediaElement(item.id, item.kind, url, item.name);
        } else if (item.remoteUrl) {
          this._mountMediaElement(item.id, item.kind, item.remoteUrl, item.name);
        }
      }
    }

    _mountMediaElement(id, kind, url, name) {
      if (kind === 'video') {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.loop = true;
        video.muted = true;
        video.autoplay = true;
        video.preload = 'auto';
        video.src = url;
        const entry = { id, kind: 'video', element: video, url, name, version: 1 };
        video.addEventListener('canplay', () => {
          video.play().catch(() => {});
        });
        video.play().catch(() => {});
        this.sources.set(id, entry);
        return entry;
      }

      const img = new Image();
      img.crossOrigin = 'anonymous';
      const isAnimated = /\.gif$/i.test(name || '') || /\.webp$/i.test(name || '');
      const entry = { id, kind: 'image', element: img, url, name, version: 1, animated: isAnimated };
      img.onload = () => {
        entry.version++;
      };
      img.src = url;
      this.sources.set(id, entry);
      return entry;
    }

    getVideoElement(mediaId) {
      const src = this.sources.get(mediaId);
      return src && src.kind === 'video' ? src.element : null;
    }

    async startCamera(facing = this.cameraFacing) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera requires HTTPS or localhost in this browser.');
      }
      this.stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      this.cameraFacing = facing;
      this.cameraStream = stream;
      const video = document.createElement('video');
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.muted = true;
      video.autoplay = true;
      video.srcObject = stream;
      await video.play().catch(() => {});
      this.sources.set('camera', { id: 'camera', kind: 'camera', element: video, version: Date.now() });
      return true;
    }

    stopCamera() {
      if (this.cameraStream) {
        this.cameraStream.getTracks().forEach((t) => t.stop());
        this.cameraStream = null;
      }
      this.sources.delete('camera');
    }

    async startScreenCapture() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        throw new Error('Screen capture is only supported on desktop browsers.');
      }
      this.stopScreenCapture();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 60 },
        audio: false
      });
      this.screenStream = stream;
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = stream;
      await video.play().catch(() => {});
      const entry = { id: 'screen', kind: 'screen', element: video, version: Date.now() };
      this.sources.set('screen', entry);
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        this.stopScreenCapture();
      });
      return true;
    }

    stopScreenCapture() {
      if (this.screenStream) {
        this.screenStream.getTracks().forEach((t) => t.stop());
        this.screenStream = null;
      }
      this.sources.delete('screen');
    }

    _getOrRenderTextSource(key, surface) {
      const src = surface.source || {};
      const rawText = src.textContent || 'LUMAPRISM';
      const hasClock = /\{TIME\}|\{DATE\}/i.test(rawText);
      const nowSec = Math.floor(Date.now() / 1000);
      const colors = src.colors || ['#ffffff', '#38bdf8', '#090d1a'];
      const bgAlpha = src.textBgAlpha !== undefined ? src.textBgAlpha : 0.72;
      const fontSize = src.textSize || 110;

      const sig = `${rawText}|${colors.join(',')}|${bgAlpha}|${fontSize}|${hasClock ? nowSec : 0}`;
      let entry = this.textCanvases.get(key);
      if (!entry) {
        const canvas = document.createElement('canvas');
        canvas.width = 1024;
        canvas.height = 512;
        entry = { kind: 'text', element: canvas, sig: '', version: 1 };
        this.textCanvases.set(key, entry);
      }

      if (entry.sig !== sig) {
        entry.sig = sig;
        entry.version++;
        const canvas = entry.element;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        if (bgAlpha > 0.01) {
          const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
          grad.addColorStop(0, colors[2] || '#080c1c');
          grad.addColorStop(1, '#02040a');
          ctx.globalAlpha = bgAlpha;
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.globalAlpha = 1;
        }

        const now = new Date();
        const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const dateStr = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
        const resolved = rawText.replace(/\{TIME\}/gi, timeStr).replace(/\{DATE\}/gi, dateStr);
        const lines = resolved.split('\n');

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${fontSize}px "SF Pro Display", "Segoe UI", system-ui, sans-serif`;
        ctx.shadowColor = colors[1] || '#38bdf8';
        ctx.shadowBlur = 28;
        ctx.fillStyle = colors[0] || '#ffffff';

        const lineHeight = fontSize * 1.18;
        const startY = canvas.height * 0.5 - ((lines.length - 1) * lineHeight) * 0.5;
        lines.forEach((line, idx) => {
          ctx.fillText(line, canvas.width * 0.5, startY + idx * lineHeight, canvas.width * 0.9);
        });
        ctx.shadowBlur = 0;
      }

      return entry;
    }

    getSource(key, surface) {
      if (surface && surface.source && surface.source.kind === 'text') {
        return this._getOrRenderTextSource(key, surface);
      }
      return this.sources.get(key) || null;
    }
  }

  class PrismAudioEngine {
    constructor() {
      this.ctx = null;
      this.analyser = null;
      this.micStream = null;
      this.freqData = null;
      this.mode = 'pulse'; // 'off' | 'pulse' | 'mic'
      this.bpm = 120;
      this.state = { level: 0, bass: 0, treble: 0 };
      this._start = performance.now();
    }

    async enableMic() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone requires HTTPS or localhost.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = this.ctx || new AudioCtx();
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      const src = this.ctx.createMediaStreamSource(stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      src.connect(this.analyser);
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.micStream = stream;
      this.mode = 'mic';
    }

    disableMic() {
      if (this.micStream) {
        this.micStream.getTracks().forEach((t) => t.stop());
        this.micStream = null;
      }
      this.mode = 'pulse';
    }

    sample() {
      if (this.mode === 'mic' && this.analyser && this.freqData) {
        this.analyser.getByteFrequencyData(this.freqData);
        let bass = 0, mid = 0, treble = 0;
        const n = this.freqData.length;
        for (let i = 0; i < n; i++) {
          const v = this.freqData[i] / 255;
          if (i < n * 0.16) bass += v;
          else if (i < n * 0.55) mid += v;
          else treble += v;
        }
        bass /= Math.max(1, Math.floor(n * 0.16));
        mid /= Math.max(1, Math.floor(n * 0.39));
        treble /= Math.max(1, Math.floor(n * 0.45));
        this.state.bass = bass;
        this.state.treble = treble;
        this.state.level = Math.min(1, bass * 0.5 + mid * 0.35 + treble * 0.15);
        return this.state;
      }

      if (this.mode === 'pulse') {
        const t = (performance.now() - this._start) * 0.001;
        const beat = (t * (this.bpm / 60)) % 1;
        const kick = Math.pow(1 - beat, 3.2);
        const shimmer = 0.3 + 0.25 * Math.sin(t * 4.5);
        this.state.bass = kick * 0.85;
        this.state.treble = shimmer;
        this.state.level = kick * 0.65 + shimmer * 0.25;
        return this.state;
      }

      this.state.bass = 0;
      this.state.treble = 0;
      this.state.level = 0;
      return this.state;
    }
  }

  global.PrismMedia = {
    SHADER_PRESETS,
    PrismMediaStore,
    PrismAudioEngine
  };
})(window);
