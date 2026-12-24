const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

if (process.platform === 'linux') {
  app.setName('Carteira Systekna SSI');
}
app.setAsDefaultProtocolClient('systekna');

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1120,
    height: 800,
    minWidth: 420,
    minHeight: 640,
    title: 'Carteira de Identidade Systekna',
    icon: path.join(__dirname, '../icons/carteira-512.png'),
    backgroundColor: '#0E1210',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '../carteira-systekna.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

ipcMain.handle('get-opened-file', async () => {
  const fileArg = process.argv.slice(1).find((a) => a.endsWith('.envc') || a.endsWith('.json'));
  if (!fileArg || !fs.existsSync(fileArg)) return null;
  try {
    return {
      path: fileArg,
      name: path.basename(fileArg),
      content: fs.readFileSync(fileArg, 'utf8')
    };
  } catch (erro) {
    return { path: fileArg, name: path.basename(fileArg), error: erro.message };
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
