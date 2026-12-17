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
  transcribeServer: (bytes, mime) => ipcRenderer.invoke('voice:stt', bytes, mime),
  ttsServer: (text, lang) => ipcRenderer.invoke('voice:tts', text, lang),
  voiceState: (v) => ipcRenderer.send('voice:state', v),
  voiceLevel: (l) => ipcRenderer.send('voice:level', l),
  // сфера
  orbClick: () => ipcRenderer.send('orb:click'),
  orbMenu: () => ipcRenderer.send('orb:menu'),
  orbDrag: (dx, dy) => ipcRenderer.send('orb:drag', { dx, dy }),
  orbDragEnd: () => ipcRenderer.send('orb:dragend'),
  orbIgnore: (v) => ipcRenderer.send('orb:ignore', v),
  orbResize: (f) => ipcRenderer.send('orb:resize', f),
  orbSetSize: (s) => ipcRenderer.send('orb:size', s),
  // события из главного процесса
  onState: on('state'),
  onChatEvent: on('chat:event'),
  onFocus: on('chat:focus'),
  onPrefill: on('chat:prefill'),
  onSkin: on('orb:skin'),
  // варианты аномалии
  listSkins: () => ipcRenderer.invoke('skins:list'),
  selectSkin: (id) => ipcRenderer.invoke('skins:select', id),
  previewSkin: (id) => ipcRenderer.invoke('skins:preview', id),
  addSkin: (raw) => ipcRenderer.invoke('skins:add', raw),
  openSkinsDir: () => ipcRenderer.invoke('skins:openDir'),
  onVoiceToggle: on('voice:toggle'),
  onVoiceProgress: on('voice:progress'),
  onVoiceLevel: on('voice:level'),
});
