(function (global) {
  'use strict';

  function detectDeviceName() {
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) return 'Android';
    if (/Windows/i.test(ua)) return 'Windows PC';
    if (/Macintosh|Mac OS/i.test(ua)) return 'Mac';
    if (/Linux/i.test(ua)) return 'Linux PC';
    return 'Browser';
  }

  class PrismSync {
    constructor(options = {}) {
      this.room = options.room || 'studio';
      this.role = options.role || 'studio';
      this.device = detectDeviceName();
      this.clientId = Math.random().toString(36).slice(2, 10);
      this.bc = null;
      this.ws = null;
      this.wsConnected = false;
      this._everOpened = false;
      this.peers = [];
      this.listeners = new Set();
      this._reconnectTimer = null;
      this._lastPatchSent = 0;
      this._pendingPatch = null;
      this._patchTimer = null;
      this._initBroadcastChannel();
      this._initWebSocket();
    }

    onMessage(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    _emit(msg) {
      for (const fn of this.listeners) {
        try { fn(msg); } catch (e) { console.error(e); }
      }
    }

    _initBroadcastChannel() {
      if (typeof BroadcastChannel === 'undefined') return;
      try {
        this.bc = new BroadcastChannel('lumaprism_room_' + this.room);
        this.bc.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg.senderId === this.clientId) return;
          if (msg.type === 'hello:request') {
            this._emit({ type: 'peer:requestState' });
            return;
          }
          this._emit(msg);
        };
      } catch (_) {}
    }

    _initWebSocket() {
      if (typeof location === 'undefined' || !location.protocol.startsWith('http')) return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${location.host}/ws?room=${encodeURIComponent(this.room)}&role=${encodeURIComponent(this.role)}&device=${encodeURIComponent(this.device)}`;

      try {
        const ws = new WebSocket(url);
        this.ws = ws;
        ws.onopen = () => {
          this.wsConnected = true;
          this._everOpened = true;
          this._sendWs({
            type: 'hello',
            role: this.role,
            device: this.device,
            hasState: this.role === 'studio'
          });
          this._emit({ type: 'sync:status', wsConnected: true });
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (!msg || msg.senderId === this.clientId) return;
            if (msg.type === 'room:peers') {
              this.peers = msg.peers || [];
            }
            this._emit(msg);
          } catch (_) {}
        };
        ws.onclose = () => {
          const wasConnected = this.wsConnected;
          this.wsConnected = false;
          if (wasConnected) {
            this._emit({ type: 'sync:status', wsConnected: false });
          }
          if (this._everOpened) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = setTimeout(() => this._initWebSocket(), 3500);
          }
        };
        ws.onerror = () => {
          // Quietly handled; static servers or file:// simply use BroadcastChannel
        };
      } catch (_) {}
    }

    _sendWs(payload) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify(payload));
        } catch (_) {}
      }
    }

    _post(payload) {
      const full = Object.assign({ senderId: this.clientId }, payload);
      if (this.bc) {
        try { this.bc.postMessage(full); } catch (_) {}
      }
      this._sendWs(full);
    }

    requestStateFromPeers() {
      this._post({ type: 'hello:request' });
    }

    sendFullState(state) {
      this._post({ type: 'state:sync', state });
    }

    sendPatch(patch) {
      const now = performance.now();
      if (now - this._lastPatchSent >= 16) {
        this._lastPatchSent = now;
        this._post({ type: 'state:patch', patch });
        return;
      }
      this._pendingPatch = patch;
      if (!this._patchTimer) {
        this._patchTimer = setTimeout(() => {
          this._patchTimer = null;
          if (this._pendingPatch) {
            this._lastPatchSent = performance.now();
            this._post({ type: 'state:patch', patch: this._pendingPatch });
            this._pendingPatch = null;
          }
        }, 18);
      }
    }

    sendTransportAction(action, payload = {}) {
      this._post(Object.assign({ type: 'transport:action', action }, payload));
    }

    changeRoom(newRoom) {
      const safe = (newRoom || 'studio').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'studio';
      if (safe === this.room) return;
      this.room = safe;
      if (this.bc) {
        try { this.bc.close(); } catch (_) {}
      }
      if (this.ws) {
        try { this.ws.close(); } catch (_) {}
      }
      clearTimeout(this._reconnectTimer);
      this._initBroadcastChannel();
      this._initWebSocket();
    }
  }

  global.PrismSync = PrismSync;
})(window);
