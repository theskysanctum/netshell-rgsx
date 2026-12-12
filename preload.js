'use strict'

// The renderer never touches Node or the network: it asks the main process for the catalogue, the
// artwork and the downloads, and renders whatever comes back.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('netshellRgsx', {
  accent: () => ipcRenderer.invoke('theme:accent'),
  state: () => ipcRenderer.invoke('catalog:state'),
  saveCatalogSource: (source) => ipcRenderer.invoke('catalog:save-source', source),
  pickCatalogue: () => ipcRenderer.invoke('settings:pick-catalogue'),
  sync: () => ipcRenderer.invoke('catalog:sync'),
  games: (platformId) => ipcRenderer.invoke('catalog:games', platformId),
  download: (platformId, game) => ipcRenderer.invoke('downloads:start', platformId, game),
  cancel: (id) => ipcRenderer.invoke('downloads:cancel', id),
  downloads: () => ipcRenderer.invoke('downloads:list'),
  engineState: () => ipcRenderer.invoke('engine:state'),
  debridState: () => ipcRenderer.invoke('debrid:state'),
  saveDebrid: (token) => ipcRenderer.invoke('debrid:save', token),
  clearDebrid: () => ipcRenderer.invoke('debrid:clear'),
  archiveState: () => ipcRenderer.invoke('archive:state'),
  archiveSignIn: (email, password) => ipcRenderer.invoke('archive:signin', email, password),
  archiveSignOut: () => ipcRenderer.invoke('archive:signout'),
  pickRoot: () => ipcRenderer.invoke('settings:pick-root'),
  openFolder: (kind, platformId) => ipcRenderer.invoke('shell:open-folder', kind, platformId),
  onArtwork: (handler) => ipcRenderer.on('catalog:artwork', (_event, payload) => handler(payload)),
  onDownloads: (handler) => ipcRenderer.on('downloads:update', (_event, payload) => handler(payload)),
  onEngine: (handler) => ipcRenderer.on('engine:state', (_event, payload) => handler(payload)),
  onGamesProgress: (handler) => ipcRenderer.on('catalog:games-progress', (_event, payload) => handler(payload)),
})
