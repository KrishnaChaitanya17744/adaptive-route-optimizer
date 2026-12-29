// The only bridge between the web UI and Electron. Exposes a fixed set of calls; no Node access.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aro", {
  connection: () => ipcRenderer.invoke("connection"),
  lagKey: () => ipcRenderer.invoke("lag-key"),
  restartElevated: () => ipcRenderer.invoke("restart-elevated"),
  restartNormal: () => ipcRenderer.invoke("restart-normal"),
  toggleMini: () => ipcRenderer.invoke("toggle-mini"),
  miniState: () => ipcRenderer.invoke("mini-state"),
  setMiniAuto: (on) => ipcRenderer.invoke("set-mini-auto", on),
  onMiniState: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on("mini-state", listener);
    return () => ipcRenderer.removeListener("mini-state", listener);
  },
  hasWireGuard: () => ipcRenderer.invoke("has-wireguard"),
  installWireGuard: () => ipcRenderer.invoke("install-wireguard"),
  setupRelay: (ip, user) => ipcRenderer.invoke("setup-relay", ip, user),
  appIcon: (exe) => ipcRenderer.invoke("app-icon", exe),
  openPath: (which) => ipcRenderer.invoke("open-path", which),
  getLoginItem: () => ipcRenderer.invoke("get-login-item"),
  setLoginItem: (enabled) => ipcRenderer.invoke("set-login-item", enabled),
  onBackendState: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on("backend-state", listener);
    ipcRenderer.invoke("backend-state").then((state) => state && cb(state)); // what was sent before this page was ready
    return () => ipcRenderer.removeListener("backend-state", listener);
  },
});
