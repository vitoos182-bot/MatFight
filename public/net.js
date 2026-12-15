'use strict';

(function () {
  let ws = null;
  const listeners = new Set();
  let reconnectAttempts = 0;
  const MAX_RECONNECT = 5;
  let reconnectTimer = null;
  window.net = window.net || { roomId: null, role: null, mode: null, connected: false };

  function emit(event, data) {
    for (const fn of listeners) {
      try { fn(event, data); } catch (e) { console.error(e); }
    }
    if (event === 'created' || event === 'joined' || event === 'rejoined' || event === 'quickMatched') {
      window.net = window.net || {};
      window.net.roomId = data.roomId;
      window.net.role = data.role;
      window.net.mode = data.mode;
      window.net.connected = true;
    }
    if (event === 'opponent_joined' || event === 'opponent_reconnected') {
      window.net = window.net || {};
      window.net.connected = true;
    }
    if (event === 'error') console.warn('net error:', data && data.message);
    if (event === 'opponent_left') console.warn('net: opponent_left');
    if (event === 'opponent_disconnected') console.warn('net: opponent_disconnected');
    if (event === 'room_closed') console.warn('net: room_closed', data && data.reason);
  }

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return proto + location.host + '/ws';
  }

  function scheduleReconnect() {
    if (!window.net.roomId || !window.net.role) return;
    if (reconnectAttempts >= MAX_RECONNECT) {
      emit('error', { message: 'Не удалось переподключиться к комнате' });
      return;
    }
    if (reconnectTimer) return;
    const delay = Math.min(1000 * 2 ** reconnectAttempts, 10000);
    reconnectAttempts++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectWS().catch(() => scheduleReconnect());
    }, delay);
  }

  function connectWS() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return Promise.resolve(ws);
    return new Promise((resolve, reject) => {
      ws = new WebSocket(wsUrl());
      ws.onopen = () => {
        reconnectAttempts = 0;
        window.net.connected = true;
        ws.onmessage = (ev) => {
          let msg;
          try { msg = JSON.parse(ev.data); } catch (_) { return; }
          if (!msg || !msg.type) return;
          if (msg.type === 'state') {
            window.netState = msg.state;
            if (typeof window.renderNetGame === 'function') window.renderNetGame();
            emit('state', msg);
            return;
          }
          emit(msg.type, msg);
        };
        if (window.net.roomId && window.net.role) {
          try { ws.send(JSON.stringify({ type: 'rejoin', roomId: window.net.roomId, role: window.net.role })); } catch (_) {}
        }
        resolve(ws);
      };
      ws.onerror = () => reject(new Error('WebSocket error'));
      ws.onclose = () => {
        if (window.net) window.net.connected = false;
        scheduleReconnect();
      };
    });
  }

  async function createRoom(mode) {
    window.net.roomId = null;
    window.net.role = null;
    await connectWS();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'create', mode }));
  }

  async function joinRoom(roomId) {
    window.net.roomId = null;
    window.net.role = null;
    await connectWS();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'join', roomId: String(roomId || '').trim() }));
  }

  async function sendAction(action) {
    await connectWS();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'action', action }));
  }

  async function quickMatch(mode) {
    window.net.roomId = null;
    window.net.role = null;
    await connectWS();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'quickMatch', mode }));
  }

  function onNetEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  window.netApi = { connectWS, createRoom, joinRoom, sendAction, quickMatch, onNetEvent };
  window.connectWS = connectWS;
  window.createRoom = createRoom;
  window.joinRoom = joinRoom;
  window.sendAction = sendAction;
  window.quickMatch = quickMatch;
})();
