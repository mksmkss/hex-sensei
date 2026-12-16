const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, d) => fn(d));

contextBridge.exposeInMainWorld('sensei', {
  summary: call('summary'),
  report: call('report'),
  importFolder: call('import'),
  setSide: call('setSide'),
  gameNav: call('gameNav'),
  settings: call('settings'),
  saveSettings: call('saveSettings'),
  openData: call('openData'),
  installUpdate: call('installUpdate'),
  onUpdate: on('update'),
  onStatus: on('status'),
  onAnalyzed: on('analyzed'),
  onRolls: on('rolls'),
  onSide: on('side'),
  onNav: on('nav'),
});
