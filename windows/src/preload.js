'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const handler = (e, ...args) => fn(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('puls', {
  // настройки и связь
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getState: () => ipcRenderer.invoke('state:get'),
  checkConnection: () => ipcRenderer.invoke('conn:check'),
  accessLogin: () => ipcRenderer.invoke('access:login'),
  // чат
  send: (message) => ipcRenderer.invoke('chat:send', message),
  stop: () => ipcRenderer.invoke('chat:stop'),
  newChat: () => ipcRenderer.invoke('chat:new'),
  hide: () => ipcRenderer.send('chat:hide'),
  minimize: () => ipcRenderer.send('chat:minimize'),
  // голос
  transcribe: (audio, model, lang) => ipcRenderer.invoke('voice:transcribe', audio, model, lang),
  voiceState: (v) => ipcRenderer.send('voice:state', v),
  voiceLevel: (l) => ipcRenderer.send('voice:level', l),
  // сфера
  orbClick: () => ipcRenderer.send('orb:click'),
  orbMenu: () => ipcRenderer.send('orb:menu'),
  orbDrag: (dx, dy) => ipcRenderer.send('orb:drag', { dx, dy }),
  orbDragEnd: () => ipcRenderer.send('orb:dragend'),
  orbIgnore: (v) => ipcRenderer.send('orb:ignore', v),
  // события из главного процесса
  onState: on('state'),
  onChatEvent: on('chat:event'),
  onFocus: on('chat:focus'),
  onVoiceToggle: on('voice:toggle'),
  onVoiceProgress: on('voice:progress'),
  onVoiceLevel: on('voice:level'),
});
