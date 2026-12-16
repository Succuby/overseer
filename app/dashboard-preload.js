const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  onConfig: (cb) => ipcRenderer.on('config', (_e, c) => cb(c)),
  onSamples: (cb) => ipcRenderer.on('samples', (_e, d) => cb(d)),

  // dashboards
  rename: (name) => ipcRenderer.invoke('dashboard:rename', name),
  exportDashboard: () => ipcRenderer.invoke('dashboard:export'),
  importDashboard: () => ipcRenderer.invoke('dashboard:import'),
  saveLauncher: (name) => ipcRenderer.invoke('dashboard:launcher', name),
  showDashboardFile: () => ipcRenderer.invoke('dashboard:show-file'),
  setTheme: (theme) => ipcRenderer.invoke('dashboard:set-theme', theme),
  saveMapView: (view) => ipcRenderer.invoke('map:save-view', view),
  radioStations: () => ipcRenderer.invoke('radio:stations'),
  radioClick: (uuid) => ipcRenderer.invoke('radio:click', uuid),

  // website sources
  addSource: (url) => ipcRenderer.invoke('source:add', url),
  openSource: (sourceId) => ipcRenderer.send('source:open', sourceId),

  // API sources
  probeApi: (url, headers) => ipcRenderer.invoke('api:probe', { url, headers }),
  getApi: (sourceId) => ipcRenderer.invoke('api:get', sourceId),
  saveApi: (payload) => ipcRenderer.invoke('api:save', payload),
  geoSearch: (q) => ipcRenderer.invoke('geo:search', q),

  // cards & inventory
  addBrowserCard: (url) => ipcRenderer.invoke('card:add-browser', url),
  createCard: (kind, opts) => ipcRenderer.invoke('card:create', kind, opts),
  setTicker: (patch) => ipcRenderer.invoke('ticker:set', patch),
  editCard: (id, patch) => ipcRenderer.invoke('card:edit', id, patch),
  updateCards: (list) => ipcRenderer.send('cards:update', list),
  removeCard: (cardId) => ipcRenderer.send('card:remove', cardId),
  getInventory: () => ipcRenderer.invoke('inventory:get'),
  place: (item, beforeCardId, parentId) => ipcRenderer.invoke('inventory:place', { item, beforeCardId, parentId }),
  deleteField: (fieldId) => ipcRenderer.send('field:delete', fieldId),
  getCatalog: () => ipcRenderer.invoke('catalog:get'),
  refreshCatalog: () => ipcRenderer.invoke('catalog:refresh'),
  checkCatalogApi: (entry) => ipcRenderer.invoke('catalog:check', entry),
  scanSite: (url) => ipcRenderer.invoke('sites:scan', url),
  onScanProgress: (cb) => ipcRenderer.on('scan:progress', (_e, d) => cb(d)),
  openExternal: (url) => ipcRenderer.send('open-external', url),

  // AI assistant
  aiSend: (text) => ipcRenderer.invoke('ai:send', text),
  aiReset: () => ipcRenderer.invoke('ai:reset'),
  aiSettings: () => ipcRenderer.invoke('ai:settings-get'),
  aiSaveSettings: (patch) => ipcRenderer.invoke('ai:settings-set', patch),
  aiModels: (provider) => ipcRenderer.invoke('ai:models', provider),
  aiLogin: (provider, opts) => ipcRenderer.invoke('ai:login', provider, opts || {}),
  aiLoginCancel: () => ipcRenderer.invoke('ai:login-cancel'),
  onAiLoginStatus: (cb) => ipcRenderer.on('ai:login-status', (_e, d) => cb(d)),
  aiLogout: (provider) => ipcRenderer.invoke('ai:logout', provider),
  onAiEvent: (cb) => ipcRenderer.on('ai:event', (_e, ev) => cb(ev)),

  // terminals & SSH
  termShells: () => ipcRenderer.invoke('term:shells'),
  termStart: (opts) => ipcRenderer.invoke('term:start', opts),
  termWrite: (id, data) => ipcRenderer.send('term:write', id, data),
  termResize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
  termKill: (id) => ipcRenderer.send('term:kill', id),
  onTermData: (cb) => ipcRenderer.on('term:data', (_e, d) => cb(d)),
  onTermExit: (cb) => ipcRenderer.on('term:exit', (_e, d) => cb(d)),
  clipRead: () => ipcRenderer.invoke('clip:read'),
  clipWrite: (text) => ipcRenderer.send('clip:write', text),
  pingDevice: (host, port) => ipcRenderer.invoke('device:ping', host, port),
  pickKeyFile: () => ipcRenderer.invoke('device:pick-key'),

  // browser card sign-in
  importCookies: () => ipcRenderer.invoke('browser:import-cookies'),
  clearLogin: () => ipcRenderer.invoke('browser:clear-login'),
});
