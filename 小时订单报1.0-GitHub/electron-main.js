const { app, BrowserWindow, dialog } = require("electron");
const net = require("net");

const PORT = 18791;
const APP_URL = `http://127.0.0.1:${PORT}/`;

function isPortOpen() {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(350);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
    socket.connect(PORT, "127.0.0.1");
  });
}

async function startServer() {
  if (await isPortOpen()) return;
  process.env.HOUR_ORDER_DESKTOP = "1";
  process.env.HOUR_ORDER_CONFIG_DIR = app.getPath("userData");
  process.env.HOUR_ORDER_EXE_PATH = process.execPath;
  require("./electron-server.js");

  for (let i = 0; i < 40; i += 1) {
    if (await isPortOpen()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("应用服务启动超时。");
}

async function createWindow() {
  try {
    await startServer();
  } catch (error) {
    dialog.showErrorBox("小时订单报1.0", error.message);
    app.quit();
    return;
  }

  const win = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 1120,
    minHeight: 760,
    title: "小时订单报1.0",
    backgroundColor: "#f3f6fa",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  await win.loadURL(APP_URL);
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  app.quit();
});
