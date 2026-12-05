// 裏側：定期的に検索して、アイコンに新着数を出す
importScripts("common.js");

chrome.action.setBadgeBackgroundColor({ color: "#e0245e" });

// 新しい版があればアイコンに「↑」を出す（新着数があればそちらを優先）
async function runUpdateCheck() {
  try {
    const info = await checkUpdate();
    if (info.hasUpdate) {
      const text = await chrome.action.getBadgeText({});
      if (!text) chrome.action.setBadgeText({ text: "↑" });
    }
  } catch (e) {
    console.warn("更新の確認に失敗", e);
  }
}

async function setupAlarm() {
  chrome.alarms.create("update", { delayInMinutes: 1, periodInMinutes: 360 });
  const setting = await loadSetting();
  const min = Math.max(Number(setting.badgeCheckMin) || 1, 0.5);
  await chrome.alarms.clear("check");
  if (Number(setting.badgeCheckMin) > 0) chrome.alarms.create("check", { periodInMinutes: min });
}

// 前回小窓で見た時より新しい募集を数える
async function checkNew() {
  try {
    // 小窓で今選んでいるタブの検索語だけを見る
    const setting = await loadSetting();
    if (!setting.query) return;
    const { seen = {} } = await chrome.storage.local.get("seen");
    const lastSeen = seen[setting.query];
    if (!lastSeen) {
      // まだ一度も見ていなければ今を基準にする
      seen[setting.query] = Math.floor(Date.now() / 1000);
      await chrome.storage.local.set({ seen });
      return;
    }
    const tl = await searchRaw(setting.query, setting.results);
    const copied = await loadCopied();
    // 絞り込みに合う部屋だけ。コピー済みの部屋は数えない
    const items = filterEntries(tl.entry || [], setting);
    const n = items.filter(it => it.e.createdAt > lastSeen && !(it.info.room && copied[it.info.room])).length;
    const { updateInfo } = await chrome.storage.local.get("updateInfo");
    const idle = updateInfo && updateInfo.hasUpdate ? "↑" : "";
    chrome.action.setBadgeText({ text: n ? (n > 99 ? "99+" : String(n)) : idle });
  } catch (e) {
    console.warn("新着チェックに失敗", e);
  }
}

chrome.runtime.onInstalled.addListener(setupAlarm);
chrome.runtime.onStartup.addListener(setupAlarm);
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === "check") checkNew();
  if (a.name === "update") runUpdateCheck();
});

// Ollama は拡張からの送り元（Origin）を断るので、Ollama あての通信だけ Origin を外す
async function ensureOllamaRule() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: { type: "modifyHeaders", requestHeaders: [{ header: "origin", operation: "remove" }] },
      condition: {
        regexFilter: "^http://(127\\.0\\.0\\.1|localhost):\\d+/",
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ["xmlhttprequest", "other"]
      }
    }]
  });
}

async function callOllama(msg) {
  await ensureOllamaRule();
  const res = await fetch(msg.url, msg.body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(msg.body) }
    : { cache: "no-store" });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "clearBadge") {
    chrome.action.setBadgeText({ text: "" });
    return;
  }
  // 小窓から「更新を確認して」と頼まれた時
  if (msg.type === "checkUpdate") {
    checkUpdate().then(info => sendResponse(info)).catch(err => sendResponse({ error: String(err) }));
    return true;
  }
  // ローカルAI（Ollama）に問い合わせる
  if (msg.type === "ollama") {
    callOllama(msg).then(sendResponse).catch(err => sendResponse({ ok: false, status: 0, error: String(err) }));
    return true;
  }
  // 小窓のfetchが通らない環境向けに、代わりに取りにいく
  if (msg.type === "fetchJson") {
    fetch(msg.url, { credentials: "omit", cache: "no-store" })
      .then(async res => sendResponse({ ok: res.ok, status: res.status, finalUrl: res.url, text: await res.text() }))
      .catch(err => sendResponse({ ok: false, status: 0, error: String(err) }));
    return true;
  }
});
