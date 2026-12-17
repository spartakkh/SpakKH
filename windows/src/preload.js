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
  // техника дома (через NAS)
  devices: {
    list: () => ipcRenderer.invoke('devices:list'),
    scan: () => ipcRenderer.invoke('devices:scan'),
    save: (id, data) => ipcRenderer.invoke('devices:save', id, data),
    remove: (id) => ipcRenderer.invoke('devices:remove', id),
    pair: (id, data) => ipcRenderer.invoke('devices:pair', id, data),
    command: (id, command, value) => ipcRenderer.invoke('devices:command', id, command, value),
  },
  // приложения на ПК
  pc: {
    view: () => ipcRenderer.invoke('pc:view'),
    open: (args) => ipcRenderer.invoke('pc:open', args),
    media: (key) => ipcRenderer.invoke('pc:media', key),
    enable: (id, on) => ipcRenderer.invoke('pc:enable', id, on),
    settings: (patch) => ipcRenderer.invoke('pc:settings', patch),
    add: (data) => ipcRenderer.invoke('pc:add', data),
    remove: (id) => ipcRenderer.invoke('pc:remove', id),
    pickExe: () => ipcRenderer.invoke('pc:pickExe'),
  },
  // аккаунты медиасервисов и плеер Пульса
  media: {
    list: () => ipcRenderer.invoke('media:list'),
    login: (id) => ipcRenderer.invoke('media:login', id),
    logout: (id) => ipcRenderer.invoke('media:logout', id),
    where: (id, where) => ipcRenderer.invoke('media:where', id, where),
    search: (id, query) => ipcRenderer.invoke('media:search', id, query),
  },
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
