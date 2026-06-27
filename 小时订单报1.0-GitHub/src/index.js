const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const APP_DIR = path.resolve(__dirname, "..");
const LEGACY_CONFIG = path.join(process.env.APPDATA || "", "live-inventory-monitor", "config.local.json");
const CONFIG_DIR = process.env.HOUR_ORDER_CONFIG_DIR || APP_DIR;
const LOCAL_CONFIG = path.join(CONFIG_DIR, "config.local.json");
const DEFAULT_BUYIN_CONTROL_URL = "https://buyin.jinritemai.com/dashboard/live/control?";
const DEFAULT_BUYIN_LOGIN_URL = "https://buyin.jinritemai.com/mpa/account/login?log_out=1&type=24";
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

function log(message) {
  const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
  console.log(`[${stamp}] ${message}`);
}

function readTextIfExists(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function regexValue(text, key) {
  const match = text.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`, "m"));
  return match ? match[1] : "";
}

function expandEnv(value) {
  if (!value) return value;
  return value
    .replace(/^~(?=\\|\/|$)/, process.env.USERPROFILE || "")
    .replace(/%([^%]+)%/g, (_, name) => process.env[name] || `%${name}%`);
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function loadConfig() {
  const legacy = readTextIfExists(LEGACY_CONFIG);
  const local = readJson(LOCAL_CONFIG);
  const defaults = {
    timezone: "Asia/Shanghai",
    runMinute: 10,
    runTimes: [],
    loginTimeoutMinutes: 10,
    browserProfile: path.join(process.env.USERPROFILE || "", ".live-inventory-monitor", "profiles", "buyin-4962b783"),
    buyinLoginUrl: DEFAULT_BUYIN_LOGIN_URL,
    buyinLiveControlUrl: DEFAULT_BUYIN_CONTROL_URL,
    dingtalk: {
      enabled: true,
      webhook: regexValue(legacy, "webhook"),
      secret: regexValue(legacy, "secret"),
    },
    productNameRules: DEFAULT_PRODUCT_NAME_RULES,
    maxPages: 90,
  };

  const liveControl = String(local.buyinLiveControlUrl || "");
  return {
    ...defaults,
    ...local,
    buyinLoginUrl: local.buyinLoginUrl || (liveControl.includes("/account/login") ? liveControl : defaults.buyinLoginUrl),
    buyinLiveControlUrl: liveControl.includes("/account/login") ? defaults.buyinLiveControlUrl : (liveControl || defaults.buyinLiveControlUrl),
    dingtalk: { ...defaults.dingtalk, ...(local.dingtalk || {}) },
    browserProfile: expandEnv(local.browserProfile || defaults.browserProfile),
  };
}

function findBrowserExecutable() {
  const candidates = [
    path.join(process.env.PROGRAMFILES || "", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.PROGRAMFILES || "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  const found = candidates.find((file) => file && fs.existsSync(file));
  if (!found) throw new Error("没有找到 Chrome 或 Edge，请先安装其中一个浏览器。");
  return found;
}

function previousHourRange() {
  const end = new Date();
  end.setSeconds(0, 0);
  const start = new Date(end.getTime() - 60 * 60 * 1000);
  return { start, end };
}

function formatDateTime(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseAmount(value) {
  if (!value) return 0;
  return Number(String(value).replace(/[^\d.]/g, "")) || 0;
}

function normalizeProductName(raw) {
  const text = String(raw || "").replace(/\s+/g, " ").trim();
  return text.replace(/\s*ID\s*$/, "") || "未识别商品";
}

function classifyProductName(raw, rules) {
  const normalized = normalizeProductName(raw);
  for (const rule of Array.isArray(rules) ? rules : []) {
    const match = String(rule.match || "").trim();
    const name = String(rule.name || "").trim();
    if (match && name && normalized.includes(match)) return name;
  }
  return normalized;
}

async function clickByText(page, texts, options = {}) {
  for (const text of texts) {
    const locator = page.getByText(text, { exact: options.exact ?? false }).first();
    try {
      await locator.waitFor({ state: "visible", timeout: options.timeout || 2500 });
      await locator.click({ timeout: 2500 });
      return true;
    } catch (_) {
      // Try the next label.
    }
  }
  return false;
}

async function clickFirstLiveScreenFromDetail(page) {
  return page.evaluate(() => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };
    const candidates = [...document.querySelectorAll("a,button,[role='button'],span,div")]
      .filter((el) => isVisible(el) && (el.innerText || el.textContent || "").trim() === "直播大屏");
    const target = candidates[0];
    if (!target) return false;
    target.click();
    return true;
  });
}

async function clickVisibleText(page, text) {
  return page.evaluate((targetText) => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };
    const candidates = [...document.querySelectorAll("button,a,[role='button'],span,div")]
      .filter((el) => isVisible(el) && (el.innerText || el.textContent || "").trim() === targetText);
    const target = candidates[0];
    if (!target) return false;
    const clickable = target.closest("button,a,[role='button']") || target;
    clickable.click();
    return true;
  }, text);
}

async function clickGoodsNav(page) {
  const clickedByText = await clickVisibleText(page, "商品");
  if (clickedByText) return true;
  const viewport = page.viewportSize() || { width: 1920, height: 1080 };
  await page.mouse.click(Math.max(50, Math.round(viewport.width * 0.027)), 285);
  await page.waitForTimeout(800);
  const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
  return /当前购物车商品|已下架商品|商品推荐|直播间订单/.test(body);
}

async function pageState(page) {
  const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
  const url = page.url();
  const combined = `${url}\n${body}`;
  return {
    body,
    url,
    loginLike: /account\/login|passport|扫码|登录|手机号|验证码|请登录|授权登录/.test(combined),
    appLike: /dashboard\/live\/control|直播中控台|直播互动|直播大屏|直播商品|直播间订单|直播中控/.test(combined),
  };
}

async function waitForLiveScreenReady(page, timeoutMinutes) {
  const deadline = Date.now() + timeoutMinutes * 60 * 1000;
  while (Date.now() < deadline) {
    const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
    const currentUrl = page.url();
    const onTransfer = /login\/transfer/.test(currentUrl);
    const hasScreenNav = /直播大屏/.test(body) && /商品/.test(body) && /(数据|人群|千川|实时评论)/.test(body);
    if (!onTransfer && hasScreenNav) return;
    log(`等待直播大屏加载完成，当前地址：${currentUrl}`);
    await page.waitForTimeout(3000);
  }
  throw new Error(`等待直播大屏加载超过 ${timeoutMinutes} 分钟。`);
}

async function waitForAppReady(page, timeoutMinutes) {
  const deadline = Date.now() + timeoutMinutes * 60 * 1000;
  while (Date.now() < deadline) {
    const state = await pageState(page);
    if (state.appLike && !state.loginLike) return;
    if (state.loginLike) log("检测到未登录，请在打开的百应窗口完成登录。");
    else log(`页面加载中，当前地址：${state.url}`);
    await page.waitForTimeout(5000);
  }
  throw new Error(`等待登录超过 ${timeoutMinutes} 分钟。`);
}

async function openLiveOrderScreen(page, config) {
  log("打开百应经营页。");
  await page.goto(config.buyinLiveControlUrl, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(4000);

  let state = await pageState(page);
  if (state.loginLike && !state.appLike) {
    log("当前未登录，打开百应登录入口。");
    await page.goto(config.buyinLoginUrl || DEFAULT_BUYIN_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    await waitForAppReady(page, config.loginTimeoutMinutes);
    log("登录完成，重新进入百应经营页。");
    await page.goto(config.buyinLiveControlUrl, { waitUntil: "domcontentloaded", timeout: 90000 });
  }
  await waitForAppReady(page, config.loginTimeoutMinutes);

  log("进入直播明细。");
  const detailClicked = await clickByText(page, ["直播明细"], { timeout: 8000, exact: true });
  if (!detailClicked) throw new Error("没有找到“直播明细”入口。");
  await page.waitForTimeout(2500);

  log("打开第一条直播的直播大屏。");
  const popupPromise = page.waitForEvent("popup", { timeout: 5000 }).catch(() => null);
  const clicked = await clickFirstLiveScreenFromDetail(page);
  if (!clicked) throw new Error("没有找到第一条直播的“直播大屏”按钮。");
  const popup = await popupPromise;
  if (popup) page = popup;
  await page.waitForLoadState("domcontentloaded", { timeout: 60000 }).catch(() => {});
  await waitForLiveScreenReady(page, config.loginTimeoutMinutes);

  log("进入商品页。");
  await page.waitForTimeout(1200);
  await clickByText(page, ["知道了"], { timeout: 1500 });
  const goodsClicked = await clickGoodsNav(page);
  if (!goodsClicked) throw new Error("没有找到大屏左侧“商品”入口。");
  await page.waitForTimeout(2500);

  log("切换到直播间订单。");
  const orderClicked = await clickVisibleText(page, "直播间订单") || await clickByText(page, ["直播间订单"], { timeout: 8000, exact: true });
  if (!orderClicked) throw new Error("没有找到“直播间订单”标签。");
  await page.waitForTimeout(2500);
  return page;
}

function parseOrderBlock(text) {
  const cleaned = String(text || "").replace(/\r/g, "").trim();
  const timeMatch = cleaned.match(/下单时间\s*(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})/);
  const amountMatch = cleaned.match(/金额\s*¥?\s*([\d,.]+)/) || cleaned.match(/¥\s*([\d,.]+)/);
  const qtyMatch = cleaned.match(/[xX]\s*(\d+)/);
  const idMatch = cleaned.match(/订单编号\s*([0-9]+)/);
  const lines = cleaned.split("\n").map((line) => line.trim()).filter(Boolean);
  let productLine = lines.find((line) => line.includes("【") && !line.includes("买家"));
  if (!productLine) {
    const idx = lines.findIndex((line) => line.includes("订单编号"));
    productLine = idx > 0 ? lines[idx - 1] : lines.find((line) => line.length > 8 && !/买家|金额|下单时间|订单编号|已支付/.test(line));
  }
  if (!timeMatch || !amountMatch || !productLine) return null;
  return {
    orderId: idMatch ? idMatch[1] : `${timeMatch[1]}-${amountMatch[1]}-${productLine}`,
    time: new Date(timeMatch[1].replace(/\//g, "-")),
    amount: parseAmount(amountMatch[1]),
    qty: qtyMatch ? Number(qtyMatch[1]) : 1,
    productRaw: productLine.replace(/\s+[xX]\s*\d+\s*$/, ""),
  };
}

function parseOrdersFromText(text) {
  const lines = String(text || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const orders = [];

  for (let i = 0; i < lines.length; i += 1) {
    if (!/订单编号\s*[0-9]+/.test(lines[i])) continue;
    const start = Math.max(0, i - 5);
    const end = Math.min(lines.length, i + 6);
    const chunkLines = lines.slice(start, end);
    const chunk = chunkLines.join("\n");
    const timeMatch = chunk.match(/下单时间\s*(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})/);
    const amountMatch = chunk.match(/金额\s*¥?\s*([\d,.]+)/) || chunk.match(/¥\s*([\d,.]+)/);
    const idMatch = chunk.match(/订单编号\s*([0-9]+)/);
    if (!timeMatch || !amountMatch || !idMatch) continue;

    let productLine = "";
    for (let j = i - 1; j >= start; j -= 1) {
      if (lines[j].includes("【")) {
        productLine = lines[j];
        break;
      }
    }
    if (!productLine) {
      productLine = chunkLines.find((line) => line.length > 8 && !/买家|下单时间|订单编号|金额|已支付|未支付|库存/.test(line)) || "";
    }
    if (!productLine) continue;

    const specAndQty = lines.slice(Math.max(start, i - 2), i + 1).join(" ");
    const qtyMatch = specAndQty.match(/[xX]\s*(\d+)/);
    orders.push({
      orderId: idMatch[1],
      time: new Date(timeMatch[1].replace(/\//g, "-")),
      amount: parseAmount(amountMatch[1]),
      qty: qtyMatch ? Number(qtyMatch[1]) : 1,
      productRaw: productLine.replace(/\s+[xX]\s*\d+\s*$/, ""),
    });
  }
  return orders;
}

async function extractVisibleOrders(page) {
  const blocks = await page.evaluate(() => {
    const hasOrder = (text) => /订单编号/.test(text) && /下单时间/.test(text) && /金额/.test(text);
    return [...document.querySelectorAll("div,li,section,article")]
      .filter((el) => {
        const text = el.innerText || "";
        if (!hasOrder(text) || text.length < 40 || text.length > 900) return false;
        return ![...el.children].some((child) => hasOrder(child.innerText || ""));
      })
      .map((el) => el.innerText);
  });
  const fromBlocks = blocks.map(parseOrderBlock).filter(Boolean);
  const bodyText = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  const fromBody = parseOrdersFromText(bodyText);
  const merged = new Map();
  for (const order of [...fromBlocks, ...fromBody]) {
    if (order?.orderId && !Number.isNaN(order.time.getTime())) merged.set(order.orderId, order);
  }
  return [...merged.values()];
}

function orderTimeRangeText(orders) {
  if (!orders.length) return "未识别到订单时间";
  const times = orders.map((order) => order.time).sort((a, b) => a - b);
  return `${formatDateTime(times[0])} 到 ${formatDateTime(times[times.length - 1])}`;
}

async function clickNextPage(page, currentPageNo) {
  const clickedNumber = await page.evaluate((targetPageText) => {
    const candidates = [...document.querySelectorAll("button,[role='button'],li,a,span")]
      .filter((el) => {
        const text = (el.innerText || el.textContent || "").trim().toLowerCase();
        const cls = (el.getAttribute("class") || "").toLowerCase();
        const disabled = el.disabled || el.getAttribute("aria-disabled") === "true" || cls.includes("disabled");
        return !disabled && text === targetPageText;
      });
    const target = candidates[0];
    if (!target) return false;
    target.click();
    return true;
  }, String(currentPageNo + 1));
  if (clickedNumber) return true;

  return page.evaluate(() => {
    const candidates = [...document.querySelectorAll("button,[role='button'],li,a")]
      .filter((el) => {
        const text = (el.innerText || el.textContent || "").trim().toLowerCase();
        const aria = (el.getAttribute("aria-label") || "").toLowerCase();
        const title = (el.getAttribute("title") || "").toLowerCase();
        const cls = (el.getAttribute("class") || "").toLowerCase();
        const disabled = el.disabled || el.getAttribute("aria-disabled") === "true" || cls.includes("disabled");
        if (disabled) return false;
        return text === ">" || text === "›" || text === "下一页" || aria.includes("next") || aria.includes("下一") || title.includes("next") || title.includes("下一") || cls.includes("next");
      });
    const target = candidates[candidates.length - 1];
    if (!target) return false;
    target.click();
    return true;
  });
}

async function collectPreviousHourOrders(page, config, range) {
  const seen = new Set();
  const orders = [];
  let reachedOldOrders = false;

  for (let pageNo = 1; pageNo <= config.maxPages && !reachedOldOrders; pageNo += 1) {
    log(`读取订单第 ${pageNo} 页。`);
    const visible = await extractVisibleOrders(page);
    const matchedOnPage = visible.filter((order) => order.time >= range.start && order.time < range.end);
    const newerOnPage = visible.filter((order) => order.time >= range.end);
    const olderOnPage = visible.filter((order) => order.time < range.start);
    log(`第 ${pageNo} 页识别 ${visible.length} 条，时间范围：${orderTimeRangeText(visible)}；命中目标时段 ${matchedOnPage.length} 条。`);

    for (const order of visible) {
      if (seen.has(order.orderId)) continue;
      seen.add(order.orderId);
      if (order.time >= range.start && order.time < range.end) orders.push(order);
      if (order.time < range.start) reachedOldOrders = true;
    }
    if (reachedOldOrders) {
      log(`第 ${pageNo} 页已经出现早于 ${formatDateTime(range.start)} 的订单，停止翻页。`);
      break;
    }
    if (!visible.length) {
      log("当前页没有识别到订单，停止翻页。");
      break;
    }
    if (!newerOnPage.length && !matchedOnPage.length && olderOnPage.length) {
      log("当前页订单都早于目标小时，停止翻页。");
      break;
    }
    const moved = await clickNextPage(page, pageNo);
    if (!moved) {
      log("没有找到下一页按钮或下一页页码，停止翻页。");
      break;
    }
    log(`继续翻到第 ${pageNo + 1} 页。`);
    await page.waitForTimeout(1800);
  }
  log(`本次共命中目标小时订单 ${orders.length} 条。`);
  return orders;
}

function summarizeOrders(orders, config) {
  const byProduct = new Map();
  for (const order of orders) {
    const name = classifyProductName(order.productRaw, config.productNameRules);
    const current = byProduct.get(name) || { name, qty: 0, amount: 0 };
    current.qty += order.qty;
    current.amount += order.amount;
    byProduct.set(name, current);
  }
  return [...byProduct.values()].sort((a, b) => b.amount - a.amount);
}

function money(value) {
  return `¥${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function buildMarkdown(range, rows) {
  const totalQty = rows.reduce((sum, row) => sum + row.qty, 0);
  const totalAmount = rows.reduce((sum, row) => sum + row.amount, 0);
  const sameDay = range.start.toDateString() === range.end.toDateString();
  const title = sameDay
    ? `直播间订单小时报表 ${formatDateTime(range.start)}-${String(range.end.getHours()).padStart(2, "0")}:${String(range.end.getMinutes()).padStart(2, "0")}`
    : `直播间订单小时报表 ${formatDateTime(range.start)}-${formatDateTime(range.end)}`;
  const lines = [
    `### ${title}`,
    "",
    `**总GMV：${money(totalAmount)}**`,
    "",
    `**总件数：${totalQty} 件**`,
    "",
  ];
  if (!rows.length) {
    lines.push("目标时间段未识别到已支付订单。");
  } else {
    lines.push("| 商品 | 件数 | 金额 |");
    lines.push("| --- | ---: | ---: |");
    for (const row of rows) lines.push(`| ${row.name.replace(/\|/g, "/")} | ${row.qty} | ${money(row.amount)} |`);
  }
  return { title, text: lines.join("\n") };
}

function logSummaryRows(rows) {
  const totalQty = rows.reduce((sum, row) => sum + row.qty, 0);
  const totalAmount = rows.reduce((sum, row) => sum + row.amount, 0);
  log(`汇总结果：总GMV ${money(totalAmount)}，总件数 ${totalQty} 件，商品 ${rows.length} 个。`);
  if (!rows.length) {
    log("汇总明细：目标小时没有识别到已支付订单。");
    return;
  }
  for (const row of rows) {
    log(`汇总明细：${row.name}，${row.qty} 件，${money(row.amount)}。`);
  }
}

async function sendDingTalk(config, markdown, dryRun) {
  if (dryRun || !config.dingtalk.enabled) {
    log("试运行或未启用钉钉，报表内容如下：");
    console.log(markdown.text);
    return;
  }
  if (!config.dingtalk.webhook) throw new Error("缺少钉钉机器人 Webhook。");
  let targetUrl = config.dingtalk.webhook;
  if (config.dingtalk.secret) {
    const timestamp = Date.now();
    const sign = crypto.createHmac("sha256", config.dingtalk.secret).update(`${timestamp}\n${config.dingtalk.secret}`).digest("base64");
    targetUrl += `${targetUrl.includes("?") ? "&" : "?"}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
  }
  const response = await fetch(targetUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ msgtype: "markdown", markdown: { title: markdown.title, text: markdown.text } }),
  });
  const body = await response.text();
  if (!response.ok || !/"errcode"\s*:\s*0/.test(body)) throw new Error(`钉钉发送失败：${body}`);
  log("钉钉报表已发送。");
}

async function testDingTalk() {
  const config = loadConfig();
  await sendDingTalk(config, { title: "直播订单小时报表连通性测试", text: "### 直播订单小时报表连通性测试\n\n这是一条机器人连通性测试消息。" }, false);
}

async function runOnce(options = {}) {
  const config = loadConfig();
  const range = previousHourRange();
  const browserPath = findBrowserExecutable();
  fs.mkdirSync(config.browserProfile, { recursive: true });
  log(`统计时间：${formatDateTime(range.start)} 到 ${formatDateTime(range.end)}`);
  const context = await chromium.launchPersistentContext(config.browserProfile, {
    executablePath: browserPath,
    headless: !!options.headless,
    viewport: { width: 1920, height: 1080 },
    args: ["--start-maximized"],
  });
  try {
    let page = context.pages()[0] || await context.newPage();
    page = await openLiveOrderScreen(page, config);
    const orders = await collectPreviousHourOrders(page, config, range);
    const rows = summarizeOrders(orders, config);
    logSummaryRows(rows);
    const markdown = buildMarkdown(range, rows);
    await sendDingTalk(config, markdown, options.dryRun);
  } finally {
    await context.close().catch(() => {});
  }
}

function parseArgs() {
  const args = new Set(process.argv.slice(2));
  return {
    dryRun: args.has("--dry-run"),
    headless: args.has("--headless"),
    testDingTalk: args.has("--test-dingtalk"),
  };
}

const options = parseArgs();
(options.testDingTalk ? testDingTalk() : runOnce(options)).catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
