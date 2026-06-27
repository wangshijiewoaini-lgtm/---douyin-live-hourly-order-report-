const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const APP_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(APP_DIR, "public");
const CONFIG_DIR = process.env.HOUR_ORDER_CONFIG_DIR || APP_DIR;
const LOCAL_CONFIG = path.join(CONFIG_DIR, "config.local.json");
const LEGACY_CONFIG = path.join(process.env.APPDATA || "", "live-inventory-monitor", "config.local.json");
const PORT = Number(process.env.PORT || 18791);
const DEFAULT_PRODUCT_NAME_RULES = [
  { match: "冰雷", name: "冰雷" },
  { match: "四代轻锋短裤", name: "四代轻锋短裤" },
  { match: "秘战", name: "秘战" },
  { match: "战凌", name: "战凌" },
  { match: "二代龙牙隐跃", name: "二代龙牙隐跃" },
  { match: "二代暗之冰绫", name: "二代暗之冰绫" },
  { match: "四代烈刃", name: "四代烈刃" },
  { match: "隐腾", name: "隐腾" },
  { match: "龙翼", name: "龙翼" },
];
const STARTUP_CMD = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "直播订单小时报表.cmd");

let logs = [];
let running = null;
let scheduler = { enabled: false, timer: null, nextRun: null };

function pushLog(message) {
  const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
  const line = `[${stamp}] ${message}`;
  logs.push(line);
  if (logs.length > 600) logs = logs.slice(-600);
  console.log(line);
}

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function regexValue(text, key) {
  const match = text.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`, "m"));
  return match ? match[1] : "";
}

function readLocalConfig() {
  if (!fs.existsSync(LOCAL_CONFIG)) return {};
  return JSON.parse(fs.readFileSync(LOCAL_CONFIG, "utf8"));
}

function writeLocalConfig(config) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(LOCAL_CONFIG, JSON.stringify(config, null, 2), "utf8");
}

function getElectronApp() {
  if (process.env.HOUR_ORDER_DESKTOP !== "1") return null;
  try {
    return require("electron").app;
  } catch {
    return null;
  }
}

function getStartupEnabled() {
  const electronApp = getElectronApp();
  if (electronApp && electronApp.getLoginItemSettings) {
    return Boolean(electronApp.getLoginItemSettings().openAtLogin);
  }
  return fs.existsSync(STARTUP_CMD);
}

function legacyDingTalkStatus() {
  const text = readText(LEGACY_CONFIG);
  return { webhookConfigured: Boolean(regexValue(text, "webhook")), secretConfigured: Boolean(regexValue(text, "secret")) };
}

function publicConfig() {
  const local = readLocalConfig();
  const legacyStatus = legacyDingTalkStatus();
  const liveControl = String(local.buyinLiveControlUrl || "");
  const liveControlIsLogin = liveControl.includes("/account/login");
  return {
    timezone: local.timezone || "Asia/Shanghai",
    runMinute: local.runMinute ?? 10,
    runTimesText: (local.runTimes || []).join("\n"),
    loginTimeoutMinutes: local.loginTimeoutMinutes ?? 10,
    browserProfile: local.browserProfile || "%USERPROFILE%\\.live-inventory-monitor\\profiles\\buyin-4962b783",
    buyinLoginUrl: local.buyinLoginUrl || (liveControlIsLogin ? liveControl : "https://buyin.jinritemai.com/mpa/account/login?log_out=1&type=24"),
    buyinLiveControlUrl: liveControlIsLogin ? "https://buyin.jinritemai.com/dashboard/live/control?" : (local.buyinLiveControlUrl || "https://buyin.jinritemai.com/dashboard/live/control?"),
    dingtalkEnabled: local.dingtalk?.enabled ?? true,
    dingtalkWebhookConfigured: Boolean(local.dingtalk?.webhook) || legacyStatus.webhookConfigured,
    dingtalkSecretConfigured: Boolean(local.dingtalk?.secret) || legacyStatus.secretConfigured,
    productNameRulesText: productRulesToText(local.productNameRules),
    startupEnabled: getStartupEnabled(),
  };
}

function parseTimes(text) {
  return [...new Set(String(text || "").split(/[\r\n,，;；\s]+/).map((item) => item.trim()).filter(Boolean))]
    .filter((item) => /^([01]\d|2[0-3]):[0-5]\d$/.test(item))
    .sort();
}

function productRulesToText(rules) {
  const list = Array.isArray(rules) && rules.length ? rules : DEFAULT_PRODUCT_NAME_RULES;
  return list
    .map((rule) => `${String(rule.match || "").trim()} => ${String(rule.name || "").trim()}`)
    .filter((line) => !line.startsWith(" => "))
    .join("\n");
}

function parseProductNameRules(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s*=>\s*/);
      const match = (parts[0] || "").trim();
      const name = (parts[1] || parts[0] || "").trim();
      return match && name ? { match, name } : null;
    })
    .filter(Boolean);
}

function saveConfig(body) {
  const current = readLocalConfig();
  const next = {
    ...current,
    timezone: "Asia/Shanghai",
    runMinute: Number(body.runMinute || 10),
    runTimes: parseTimes(body.runTimesText),
    loginTimeoutMinutes: Number(body.loginTimeoutMinutes || 10),
    browserProfile: body.browserProfile || "%USERPROFILE%\\.live-inventory-monitor\\profiles\\buyin-4962b783",
    buyinLoginUrl: body.buyinLoginUrl || "https://buyin.jinritemai.com/mpa/account/login?log_out=1&type=24",
    buyinLiveControlUrl: body.buyinLiveControlUrl || "https://buyin.jinritemai.com/dashboard/live/control?",
    dingtalk: { ...(current.dingtalk || {}), enabled: Boolean(body.dingtalkEnabled) },
    productNameRules: parseProductNameRules(body.productNameRulesText),
  };
  if (body.dingtalkWebhook) next.dingtalk.webhook = body.dingtalkWebhook;
  if (body.dingtalkSecret) next.dingtalk.secret = body.dingtalkSecret;
  writeLocalConfig(next);
}

function nextRunFromConfig() {
  const cfg = publicConfig();
  const now = new Date();
  const times = parseTimes(cfg.runTimesText);
  if (!times.length) times.push(`${String(now.getHours()).padStart(2, "0")}:${String(Number(cfg.runMinute || 10)).padStart(2, "0")}`);
  const candidates = times.map((time) => {
    const [h, m] = time.split(":").map(Number);
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d;
  }).sort((a, b) => a - b);
  const next = candidates[0];
  return { next, ms: next.getTime() - now.getTime() };
}

function startRun({ dryRun = false, testDingTalk = false } = {}) {
  if (running) throw new Error("当前已有任务在运行。");
  const args = [path.join(APP_DIR, "src", "index.js")];
  if (dryRun) args.push("--dry-run");
  if (testDingTalk) args.push("--test-dingtalk");
  pushLog(testDingTalk ? "开始检查钉钉机器人连通性。" : (dryRun ? "开始只读测试，不发送钉钉。" : "开始正式运行。"));
  const env = process.env.HOUR_ORDER_DESKTOP === "1"
    ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" }
    : process.env;
  running = spawn(process.execPath, args, { cwd: APP_DIR, windowsHide: false, env });
  running.stdout.on("data", (chunk) => String(chunk).split(/\r?\n/).filter(Boolean).forEach(pushLog));
  running.stderr.on("data", (chunk) => String(chunk).split(/\r?\n/).filter(Boolean).forEach((line) => pushLog(`错误：${line}`)));
  running.on("exit", (code) => {
    pushLog(`任务结束，退出码 ${code}。`);
    running = null;
  });
}

function stopRun() {
  if (!running) return false;
  running.kill("SIGTERM");
  pushLog("已请求停止当前任务。");
  return true;
}

function scheduleNext() {
  if (!scheduler.enabled) return;
  const next = nextRunFromConfig();
  scheduler.nextRun = next.next;
  scheduler.timer = setTimeout(() => {
    try { startRun({ dryRun: false }); } catch (error) { pushLog(`定时任务未启动：${error.message}`); }
    scheduleNext();
  }, next.ms);
  pushLog(`定时已启用，下次运行：${next.next.toLocaleString("zh-CN", { hour12: false })}`);
}

function setSchedule(enabled) {
  const current = readLocalConfig();
  writeLocalConfig({ ...current, scheduleEnabled: Boolean(enabled) });
  scheduler.enabled = enabled;
  if (scheduler.timer) clearTimeout(scheduler.timer);
  scheduler.timer = null;
  scheduler.nextRun = null;
  if (enabled) scheduleNext();
  else pushLog("定时已停止。");
}

function setStartup(enabled) {
  const electronApp = getElectronApp();
  if (electronApp && electronApp.setLoginItemSettings) {
    electronApp.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args: []
    });
    pushLog(enabled ? "寮€鏈哄惎鍔ㄥ凡鍚敤銆?" : "寮€鏈哄惎鍔ㄥ凡鍏抽棴銆?");
    return;
  }

  fs.mkdirSync(path.dirname(STARTUP_CMD), { recursive: true });
  if (enabled) {
    const exePath = process.env.HOUR_ORDER_EXE_PATH || path.join(APP_DIR, "小时订单报1.0.exe");
    const nodePath = path.join(APP_DIR, "runtime", "node.exe");
    const command = fs.existsSync(exePath)
      ? `@echo off\r\nstart "" "${exePath}"\r\n`
      : `@echo off\r\ncd /d "${APP_DIR}"\r\n"${nodePath}" src\\server.js\r\n`;
    fs.writeFileSync(STARTUP_CMD, command, "utf8");
    pushLog("开机启动已启用。");
  } else {
    if (fs.existsSync(STARTUP_CMD)) fs.unlinkSync(STARTUP_CMD);
    pushLog("开机启动已关闭。");
  }
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => { data += chunk; if (data.length > 1024 * 1024) reject(new Error("请求内容过大。")); });
    req.on("end", () => resolve(data ? JSON.parse(data) : {}));
    req.on("error", reject);
  });
}

function contentType(file) {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".js")) return "application/javascript; charset=utf-8";
  return "application/octet-stream";
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    if (parsedUrl.pathname === "/api/status") return sendJson(res, {
      running: Boolean(running),
      schedulerEnabled: scheduler.enabled,
      nextRun: scheduler.nextRun ? scheduler.nextRun.toLocaleString("zh-CN", { hour12: false }) : "",
      logs,
    });
    if (parsedUrl.pathname === "/api/config" && req.method === "GET") return sendJson(res, publicConfig());
    if (parsedUrl.pathname === "/api/config" && req.method === "POST") {
      saveConfig(await readBody(req));
      pushLog("配置已保存。");
      if (scheduler.enabled) setSchedule(true);
      return sendJson(res, { ok: true });
    }
    if (parsedUrl.pathname === "/api/run" && req.method === "POST") {
      const body = await readBody(req);
      startRun({ dryRun: Boolean(body.dryRun), testDingTalk: Boolean(body.testDingTalk) });
      return sendJson(res, { ok: true });
    }
    if (parsedUrl.pathname === "/api/stop" && req.method === "POST") return sendJson(res, { ok: true, stopped: stopRun() });
    if (parsedUrl.pathname === "/api/schedule" && req.method === "POST") {
      const body = await readBody(req);
      setSchedule(Boolean(body.enabled));
      return sendJson(res, { ok: true });
    }
    if (parsedUrl.pathname === "/api/startup" && req.method === "POST") {
      const body = await readBody(req);
      setStartup(Boolean(body.enabled));
      return sendJson(res, { ok: true });
    }
    if (parsedUrl.pathname === "/api/logs/clear" && req.method === "POST") {
      logs = [];
      return sendJson(res, { ok: true });
    }

    const requested = parsedUrl.pathname === "/" ? "/index.html" : parsedUrl.pathname;
    const file = path.normalize(path.join(PUBLIC_DIR, requested));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file)) {
      res.writeHead(404);
      return res.end("Not found");
    }
    res.writeHead(200, { "content-type": contentType(file) });
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    sendJson(res, { ok: false, error: error.message }, 500);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  const appUrl = `http://127.0.0.1:${PORT}`;
  pushLog(`应用已启动：${appUrl}`);
  if (readLocalConfig().scheduleEnabled) {
    setSchedule(true);
  }
  spawn("cmd", ["/c", "start", "", appUrl], { windowsHide: true, detached: true });
});
