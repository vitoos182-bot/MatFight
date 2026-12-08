'use strict';

(function () {
  let ws = null;
  const listeners = new Set();

  function emit(event, data) {
    for (const fn of listeners) {
      try { fn(event, data); } catch (e) { console.error(e); }
    }
    if (event === 'created' || event === 'joined') {
      window.net = window.net || {};
      window.net.roomId = data.roomId;
      window.net.role = data.role;
      window.net.mode = data.mode;
      window.net.connected = true;
    }
    if (event === 'opponent_joined') {
      window.net = window.net || {};
      window.net.connected = true;
    }
    if (event === 'room_closed' || event === 'opponent_left' || event === 'error') {
      if (event === 'error') alert(data.message || 'Ошибка сети');
      if (event === 'opponent_left') alert('Оппонент отключился');
      if (event === 'room_closed') alert('Комната закрыта');
    }
  }

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return proto + location.host + '/ws';
  }

  function connectWS() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return Promise.resolve(ws);
    return new Promise((resolve, reject) => {
      ws = new WebSocket(wsUrl());
      ws.onopen = () => {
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
          if (msg.type === 'created' || msg.type === 'joined' || msg.type === 'opponent_joined' || msg.type === 'action' || msg.type === 'error' || msg.type === 'room_closed' || msg.type === 'opponent_left') {
            emit(msg.type, msg);
          }
        };
        resolve(ws);
      };
      ws.onerror = () => reject(new Error('WebSocket error'));
      ws.onclose = () => { if (window.net) window.net.connected = false; };
    });
  }

  async function createRoom(mode) {
    await connectWS();
    ws.send(JSON.stringify({ type: 'create', mode }));
  }

  async function joinRoom(roomId) {
    await connectWS();
    ws.send(JSON.stringify({ type: 'join', roomId: String(roomId || '').trim() }));
  }

  async function sendAction(action) {
    await connectWS();
    ws.send(JSON.stringify({ type: 'action', action }));
  }

  function onNetEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  window.netApi = { connectWS, createRoom, joinRoom, sendAction, onNetEvent };
  window.connectWS = connectWS;
  window.createRoom = createRoom;
  window.joinRoom = joinRoom;
  window.sendAction = sendAction;
})();
