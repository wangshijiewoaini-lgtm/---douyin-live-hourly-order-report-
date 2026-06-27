const form = document.querySelector("#configForm");
const logsEl = document.querySelector("#logs");
const statusBadge = document.querySelector("#statusBadge");
const nextRunEl = document.querySelector("#nextRun");
const startupState = document.querySelector("#startupState");
const timeChips = document.querySelector("#timeChips");
const timeInput = document.querySelector("#timeInput");

let runTimes = [];

async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw new Error(data.error || "操作失败");
  return data;
}

async function loadConfig() {
  const cfg = await request("/api/config");
  form.buyinLoginUrl.value = cfg.buyinLoginUrl;
  form.buyinLiveControlUrl.value = cfg.buyinLiveControlUrl;
  form.runMinute.value = cfg.runMinute;
  runTimes = parseTimes(cfg.runTimesText);
  renderTimeChips();
  form.loginTimeoutMinutes.value = cfg.loginTimeoutMinutes;
  form.browserProfile.value = cfg.browserProfile;
  form.productNameRulesText.value = cfg.productNameRulesText || "";
  form.dingtalkEnabled.checked = cfg.dingtalkEnabled;
  document.querySelector("#webhookState").textContent = cfg.dingtalkWebhookConfigured ? "当前已配置" : "当前未配置";
  document.querySelector("#secretState").textContent = cfg.dingtalkSecretConfigured ? "当前已配置" : "当前未配置";
  startupState.textContent = `开机启动：${cfg.startupEnabled ? "已启用" : "未启用"}`;
}

function parseTimes(text) {
  return [...new Set(String(text || "").split(/[\r\n,，;；\s]+/).map((item) => item.trim()).filter(Boolean))]
    .filter((item) => /^([01]\d|2[0-3]):[0-5]\d$/.test(item))
    .sort();
}

function syncRunTimesField() {
  form.runTimesText.value = runTimes.join("\n");
}

function renderTimeChips() {
  syncRunTimesField();
  timeChips.innerHTML = "";
  if (!runTimes.length) {
    const empty = document.createElement("span");
    empty.className = "emptyTimes";
    empty.textContent = "未设置自定义时间，将使用“每小时第几分钟运行”";
    timeChips.appendChild(empty);
    return;
  }
  for (const time of runTimes) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "timeChip";
    chip.innerHTML = `<span>${time}</span><b>×</b>`;
    chip.addEventListener("click", () => {
      runTimes = runTimes.filter((item) => item !== time);
      renderTimeChips();
    });
    timeChips.appendChild(chip);
  }
}

async function refreshStatus() {
  const status = await request("/api/status");
  statusBadge.textContent = status.running ? "运行中" : (status.schedulerEnabled ? "定时中" : "空闲");
  statusBadge.classList.toggle("running", status.running || status.schedulerEnabled);
  nextRunEl.textContent = status.nextRun ? `下次运行 ${status.nextRun}` : "暂无定时";
  logsEl.textContent = status.logs.join("\n");
  logsEl.scrollTop = logsEl.scrollHeight;
}

async function saveConfig() {
  await request("/api/config", {
    method: "POST",
    body: JSON.stringify({
      buyinLoginUrl: form.buyinLoginUrl.value.trim(),
      buyinLiveControlUrl: form.buyinLiveControlUrl.value.trim(),
      runMinute: Number(form.runMinute.value),
      runTimesText: runTimes.join("\n"),
      loginTimeoutMinutes: Number(form.loginTimeoutMinutes.value),
      browserProfile: form.browserProfile.value.trim(),
      productNameRulesText: form.productNameRulesText.value.trim(),
      dingtalkEnabled: form.dingtalkEnabled.checked,
      dingtalkWebhook: form.dingtalkWebhook.value.trim(),
      dingtalkSecret: form.dingtalkSecret.value.trim(),
    }),
  });
  form.dingtalkWebhook.value = "";
  form.dingtalkSecret.value = "";
  await loadConfig();
  await refreshStatus();
}

async function postAction(path, body = {}) {
  await saveConfig();
  await request(path, { method: "POST", body: JSON.stringify(body) });
  await refreshStatus();
}

function bind(id, handler) {
  document.querySelector(id).addEventListener("click", async () => {
    try {
      await handler();
    } catch (error) {
      alert(error.message);
    }
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await saveConfig();
  } catch (error) {
    alert(error.message);
  }
});

document.querySelector("#addTime").addEventListener("click", () => {
  const value = timeInput.value;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    alert("请选择正确的时间。");
    return;
  }
  runTimes = [...new Set([...runTimes, value])].sort();
  renderTimeChips();
});

bind("#runNow", () => postAction("/api/run", { dryRun: false }));
bind("#dryRun", () => postAction("/api/run", { dryRun: true }));
bind("#testDingTalk", () => postAction("/api/run", { testDingTalk: true }));
bind("#stopRun", async () => {
  await request("/api/stop", { method: "POST", body: "{}" });
  await refreshStatus();
});
bind("#startSchedule", () => postAction("/api/schedule", { enabled: true }));
bind("#stopSchedule", async () => {
  await request("/api/schedule", { method: "POST", body: JSON.stringify({ enabled: false }) });
  await refreshStatus();
});
bind("#enableStartup", async () => {
  await request("/api/startup", { method: "POST", body: JSON.stringify({ enabled: true }) });
  await loadConfig();
  await refreshStatus();
});
bind("#disableStartup", async () => {
  await request("/api/startup", { method: "POST", body: JSON.stringify({ enabled: false }) });
  await loadConfig();
  await refreshStatus();
});
bind("#clearLogs", async () => {
  await request("/api/logs/clear", { method: "POST", body: "{}" });
  await refreshStatus();
});

loadConfig().then(refreshStatus);
setInterval(refreshStatus, 2000);
