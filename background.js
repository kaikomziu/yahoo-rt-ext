// 裏側：定期的に検索して、アイコンに新着数を出す
importScripts("common.js", "ai.js");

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
    const copied = await loadCopied(setting.copiedKeepHours);
    // AIで読み取り済みの結果があれば使う（ここでは新しくAIに読ませない）
    await ai.init(setting.useAi, setting, false).catch(() => {});
    const enhance = (e, info) => mergeAi(info, ai.get(e));
    // 絞り込みに合う部屋だけ。コピー済みの部屋は数えない
    const items = filterEntries(tl.entry || [], setting, enhance);
    const fresh = items.filter(it => it.e.createdAt > lastSeen && !(it.info.room && copied[it.info.room]));
    const n = fresh.length;
    await maybeNotify(items, setting);
    const { updateInfo } = await chrome.storage.local.get("updateInfo");
    const idle = updateInfo && updateInfo.hasUpdate ? "↑" : "";
    chrome.action.setBadgeText({ text: n ? (n > 99 ? "99+" : String(n)) : idle });
  } catch (e) {
    console.warn("新着チェックに失敗", e);
  }
}

// 通知してよい時間か（おやすみ時間 "0-7" など）
function inQuietHours(spec, date = new Date()) {
  const m = String(spec || "").match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return false;
  const from = Number(m[1]) % 24, to = Number(m[2]) % 24, h = date.getHours();
  if (from === to) return false;
  return from < to ? h >= from && h < to : h >= from || h < to;
}

// 前回の確認より後に出た部屋だけを通知する
// 古い投稿・寝ている間に溜まった投稿はまとめて出さない
const NOTIFY_MAX_AGE = 15 * 60; // これより前の投稿は通知しない（秒）
async function maybeNotify(items, setting) {
  const now = Math.floor(Date.now() / 1000);
  const { notifyMark = 0 } = await chrome.storage.local.get("notifyMark");
  // 次の確認では、今回見た投稿より新しいものだけを対象にする（通知しなかったときも進める）
  const newest = items.reduce((m, it) => Math.max(m, it.e.createdAt || 0), notifyMark);
  await chrome.storage.local.set({ notifyMark: Math.max(newest, notifyMark) });
  if (!setting.notify || !notifyMark) return; // 初回は基準を作るだけ
  if (inQuietHours(setting.quietHours)) return;
  if (!setting.notifyIdle) {
    const state = await chrome.idle.queryState(300).catch(() => "active");
    if (state !== "active") return;
  }
  const since = Math.max(notifyMark, now - NOTIFY_MAX_AGE);
  const list = items.filter(it => it.e.createdAt > since);
  if (list.length) await notifyRooms(list);
}

// 新しい部屋を通知する（同じ部屋は一度だけ。通知は1つを上書きして溜めない）
async function notifyRooms(items) {
  const { notified = {} } = await chrome.storage.local.get("notified");
  const now = Math.floor(Date.now() / 1000);
  for (const k of Object.keys(notified)) if (now - notified[k] > 3 * 60 * 60) delete notified[k];
  const list = items.filter(it => it.info.room && !notified[it.info.room]);
  if (!list.length) return;
  list.forEach(it => { notified[it.info.room] = now; });
  await chrome.storage.local.set({ notified });

  const line = it => {
    const i = it.info;
    return [it.fav ? "★" : "", i.room, i.left ? `あと${i.left}人` : "", i.times ? `${i.times}回` : "", i.want ? `求${i.want}%` : ""].filter(Boolean).join(" ");
  };
  const title = list.length === 1 ? `新しい部屋 ${list[0].info.room}` : `新しい部屋が${list.length}件`;
  const message = list.length === 1
    ? `${line(list[0])}\n${(list[0].e.displayText || "").replace(/\tSTART\t|\tEND\t/g, "").slice(0, 80)}`
    : list.slice(0, 4).map(line).join("\n");
  // 前の通知は消して、いつも1つだけにする
  await clearRoomNotices();
  chrome.notifications.create("rooms", {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message,
    priority: 1,
    silent: false
  });
}

// この拡張が出した部屋の通知を全部消す（前の版で溜まった分も）
async function clearRoomNotices() {
  const all = await chrome.notifications.getAll().catch(() => ({}));
  await Promise.all(Object.keys(all).filter(id => id.startsWith("rooms")).map(id => chrome.notifications.clear(id)));
}

// 小窓を別ウィンドウで開く（もう開いていれば前に出す）
async function openWindow() {
  const { winId } = await chrome.storage.session.get("winId");
  if (winId) {
    try { await chrome.windows.update(winId, { focused: true }); return { ok: true }; } catch { /* 閉じられていた */ }
  }
  const w = await chrome.windows.create({ url: chrome.runtime.getURL("popup.html?win=1"), type: "popup", width: 460, height: 760 });
  await chrome.storage.session.set({ winId: w.id });
  return { ok: true };
}

// 設定ページで確認の間隔が変わったら、アラームを作り直す
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.overrides) return;
  const a = changes.overrides.oldValue || {}, b = changes.overrides.newValue || {};
  if (a.badgeCheckMin !== b.badgeCheckMin) setupAlarm();
  if (b.badgeCheckMin === 0) chrome.action.setBadgeText({ text: "" });
});

chrome.notifications.onClicked.addListener(id => {
  chrome.notifications.clear(id);
  if (id.startsWith("test-")) return;
  openWindow();
});

chrome.runtime.onInstalled.addListener(details => {
  setupAlarm();
  // 初めて入れたときは使い方のページを開く
  if (details.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("help.html") });
});
chrome.runtime.onStartup.addListener(setupAlarm);
// 更新したときも、前の版で溜まった通知を片付ける
chrome.runtime.onInstalled.addListener(() => clearRoomNotices());
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === "check") checkNew();
  if (a.name === "update") runUpdateCheck();
});

// Ollama などは拡張からの送り元（Origin）を断るので、PCの中のサーバーあての通信だけ Origin を外す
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

// ローカルAI・クラウドのAIに問い合わせる（body があれば POST）
async function callAi(msg) {
  await ensureOllamaRule();
  // 返事が来ないときは打ち切る（探すときは短く、読み取りは長めに待つ）
  const signal = AbortSignal.timeout(msg.body ? 120000 : 4000);
  const res = await fetch(msg.url, msg.body
    ? { method: "POST", headers: { "Content-Type": "application/json", ...(msg.headers || {}) }, body: JSON.stringify(msg.body), signal }
    : { cache: "no-store", headers: msg.headers || {}, signal });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "clearBadge") {
    chrome.action.setBadgeText({ text: "" });
    // 小窓で見たら、出ている通知も片付ける
    clearRoomNotices();
    return;
  }
  // 小窓から「更新を確認して」と頼まれた時
  if (msg.type === "checkUpdate") {
    checkUpdate().then(info => sendResponse(info)).catch(err => sendResponse({ error: String(err) }));
    return true;
  }
  if (msg.type === "testNotify") {
    chrome.notifications.create("test-" + Date.now(), {
      type: "basic", iconUrl: "icons/icon128.png",
      title: "新しい部屋 12345（テスト）", message: "あと1人 5回 求220%\nこれはテスト通知です", priority: 1, silent: false
    }).then(() => sendResponse({ ok: true })).catch(err => sendResponse({ error: String(err) }));
    return true;
  }
  if (msg.type === "openWindow") {
    openWindow().then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  // AIに問い合わせる
  if (msg.type === "aiFetch" || msg.type === "ollama") {
    callAi(msg).then(sendResponse).catch(err => sendResponse({ ok: false, status: 0, error: String(err) }));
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
