'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onPowerResume(callback) {
    if (typeof callback !== 'function') return () => {};

    const listener = () => callback();
    ipcRenderer.on('power-resume', listener);

    return () => {
      ipcRenderer.removeListener('power-resume', listener);
    };
  },
});
