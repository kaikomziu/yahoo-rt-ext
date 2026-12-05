// 小窓の処理（共通処理は common.js）
const $ = id => document.getElementById(id);
const $list = $("list");
const $status = $("status");
const $q = $("q");
const $refresh = $("refresh");
const $tabs = $("tabs");
const $toast = $("toast");

const ORIGINS = { origins: ["https://*.yahoo.co.jp/*"] };
let setting = { ...DEFAULT_SETTING, tabs: [DEFAULT_SETTING.query], activeTab: 0 };
let copied = {};        // コピーした部屋 { ルーム番号: コピーした時刻 }
let lastSeen = 0;       // このタブで最後に見た投稿の時刻
let highlightAfter = 0; // 今の一覧で「新着」にする基準
let lastEntries = [];
let lastUpdated = 0;
let loadingId = 0;      // タブを素早く切り替えた時に古い結果で上書きしないため
let history = new Map(); // ルーム番号 → 「あと◯人」の移り変わり
let refreshTimer = 0;
const IS_WIN = new URLSearchParams(location.search).has("win"); // 別ウィンドウで開いているか
const withAi = (e, info) => mergeAi(info, ai.get(e));

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $toast.classList.remove("show"), 1400);
}

function ago(sec) {
  const d = Math.floor(Date.now() / 1000) - sec;
  if (d < 60) return "たった今";
  if (d < 3600) return `${Math.floor(d / 60)}分前`;
  if (d < 86400) return `${Math.floor(d / 3600)}時間前`;
  const t = new Date(sec * 1000);
  return `${t.getMonth() + 1}/${t.getDate()}`;
}

// \tSTART\t〜\tEND\t をハイライトにする
function renderText(box, text) {
  text.split(/\tSTART\t|\tEND\t/).forEach((p, i) => {
    box.appendChild(i % 2 ? el("mark", null, p) : document.createTextNode(p));
  });
}

// ---------- 保存まわり ----------

async function saveOverride(patch) {
  const { overrides = {} } = await chrome.storage.local.get("overrides");
  await chrome.storage.local.set({ overrides: { ...overrides, ...patch } });
}

async function saveTabs() {
  await chrome.storage.local.set({ tabs: setting.tabs, activeTab: setting.activeTab });
}

// 「見た所」はタブ（検索語）ごとに覚える
async function loadSeen(query) {
  const { seen = {} } = await chrome.storage.local.get("seen");
  return seen[query] || Math.floor(Date.now() / 1000); // 初めての検索語は全部を新着にしない
}
async function saveSeen(query, ts) {
  const { seen = {} } = await chrome.storage.local.get("seen");
  seen[query] = ts;
  await chrome.storage.local.set({ seen });
}

// ---------- タブ ----------

function tabLabel(q) {
  return q ? splitQuery(q).join(" ") : "新しい検索";
}

function renderTabs() {
  const only = setting.tabs.length === 1;
  const nodes = setting.tabs.map((q, i) => {
    const t = el("div", "tab" + (i === setting.activeTab ? " active" : "") + (only ? " only" : ""));
    t.title = q || "検索語を入れてください";
    t.appendChild(el("span", "label", tabLabel(q)));
    if (!only) {
      const x = el("span", "x", "×");
      x.title = "このタブを消す";
      x.addEventListener("click", ev => { ev.stopPropagation(); removeTab(i); });
      t.appendChild(x);
    }
    t.addEventListener("click", () => switchTab(i));
    return t;
  });
  const add = el("button", "addTab", "+");
  add.title = "検索語のタブを足す";
  add.addEventListener("click", addTab);
  $tabs.replaceChildren(...nodes, add);
  $tabs.querySelector(".tab.active")?.scrollIntoView({ inline: "nearest" });
}

async function switchTab(i) {
  if (i === setting.activeTab) return;
  setting.activeTab = i;
  setting.query = setting.tabs[i];
  await saveTabs();
  $q.value = setting.query;
  renderTabs();
  lastEntries = [];
  $list.replaceChildren();
  await openQuery();
}

async function addTab() {
  if (setting.tabs.length >= 8) { toast("タブは8個までです"); return; }
  setting.tabs.push("");
  setting.activeTab = setting.tabs.length - 1;
  setting.query = "";
  await saveTabs();
  $q.value = "";
  renderTabs();
  lastEntries = [];
  $list.replaceChildren(el("div", "empty", "上の欄に検索語を入れて Enter"));
  $status.textContent = "";
  $q.focus();
}

async function removeTab(i) {
  if (setting.tabs.length <= 1) return;
  setting.tabs.splice(i, 1);
  if (setting.activeTab >= setting.tabs.length) setting.activeTab = setting.tabs.length - 1;
  else if (i < setting.activeTab) setting.activeTab--;
  const changed = setting.query !== setting.tabs[setting.activeTab];
  setting.query = setting.tabs[setting.activeTab];
  await saveTabs();
  $q.value = setting.query;
  renderTabs();
  if (changed) { lastEntries = []; await openQuery(); }
}

// 今のタブの検索語で開き直す
async function openQuery() {
  if (!setting.query) {
    $list.replaceChildren(el("div", "empty", "上の欄に検索語を入れて Enter"));
    $status.textContent = "";
    return;
  }
  lastSeen = await loadSeen(setting.query);
  await refresh();
}

// ---------- 取得 ----------

async function ensurePermission() {
  if (await chrome.permissions.contains(ORIGINS)) return true;
  $status.textContent = "yahoo.co.jp へのアクセス許可が必要です。";
  $status.classList.add("error");
  const btn = el("button", null, "アクセスを許可する");
  btn.id = "grant";
  btn.addEventListener("click", async () => {
    if (await chrome.permissions.request(ORIGINS)) refresh();
  });
  $list.replaceChildren(btn);
  return false;
}

// 小窓からの直接取得は通らない環境があるので、裏側（background.js）に取りに行ってもらう
async function search(query) {
  const q = splitQuery(query).join(" ");
  const url = `${API}?p=${encodeURIComponent(q)}&results=${setting.results || 40}`;
  const r = await chrome.runtime.sendMessage({ type: "fetchJson", url });
  if (!r) throw new Error("裏側から応答がありません");
  if (!r.ok) throw new Error(r.error || `HTTP ${r.status}`);
  return JSON.parse(r.text).timeline || { head: {}, entry: [] };
}

async function refresh() {
  if (!setting.query) return;
  const myId = ++loadingId;
  const query = setting.query;
  $status.classList.remove("error");
  $refresh.classList.add("spin");
  try {
    if (!(await ensurePermission())) return;
    const tl = await search(query);
    if (myId !== loadingId) return; // 途中でタブが変わった
    lastEntries = tl.entry || [];
    lastUpdated = Date.now();
    highlightAfter = lastSeen;
    copied = await loadCopied();
    render();
    requestAi();
    // 見た所までを記録して、アイコンの新着数を消す
    lastSeen = Math.max(lastSeen, ...lastEntries.map(e => e.createdAt));
    await saveSeen(query, lastSeen);
    chrome.runtime.sendMessage({ type: "clearBadge" }).catch(() => {});
  } catch (err) {
    if (myId !== loadingId) return;
    const ver = chrome.runtime.getManifest().version;
    $status.textContent = `取得に失敗しました（v${ver}）: ${err.message}`;
    $status.classList.add("error");
  } finally {
    if (myId === loadingId) $refresh.classList.remove("spin");
  }
}

// ---------- 表示 ----------

async function copyRoom(card, room) {
  try {
    await navigator.clipboard.writeText(room);
    copied[room] = Math.floor(Date.now() / 1000);
    await chrome.storage.local.set({ copied });
    toast(`ルーム番号 ${room} をコピーしました`);
    render();
  } catch {
    toast("コピーできませんでした");
  }
}

function renderCard({ e, info, dup, fav }) {
  const now = Math.floor(Date.now() / 1000);
  const age = now - e.createdAt;
  const joined = info.room && copied[info.room];
  const card = el("div", "card");
  if (fav) card.classList.add("fav");
  if (joined) card.classList.add("joined");
  else if (e.createdAt > highlightAfter) card.classList.add("new");
  else if (age > 30 * 60) card.classList.add("old"); // 30分以上前は薄く

  // 1行目：ルーム番号・残り人数・時間
  const top = el("div", "top");
  if (info.room) {
    const btn = el("button", "roomBtn" + (joined ? " copied" : ""));
    btn.append(document.createTextNode(info.room), el("small", null, joined ? "コピー済" : "コピー"));
    btn.title = "クリックでルーム番号をコピー";
    btn.addEventListener("click", () => copyRoom(card, info.room));
    top.appendChild(btn);
  } else {
    top.appendChild(el("span", "noRoom", "ルーム番号なし"));
  }
  if (info.left) top.appendChild(el("span", "left" + (info.left === 1 ? " one" : ""), `あと${info.left}人`));
  if (joined) top.appendChild(el("span", "joinedMark", `${ago(copied[info.room])}にコピー`));
  const time = el("span", "time" + (age < 180 ? " fresh" : ""), ago(e.createdAt));
  time.title = new Date(e.createdAt * 1000).toLocaleString("ja-JP");
  top.appendChild(time);
  card.appendChild(top);

  // 読み取れた条件をタグに
  const tags = [];
  if (info.times) tags.push(`${info.times}回`);
  if (info.host) tags.push(`主 ${info.host}%`);
  if (info.want) tags.push(`求 ${info.want}%`);
  if (info.closed) tags.push("〆");
  const notes = info.notes || [];
  if (tags.length || notes.length || info.ai) {
    const box = el("div", "tags");
    if (info.ai) { const a = el("span", "tag ai", "AI"); a.title = "AIで読み取りました"; box.appendChild(a); }
    tags.forEach(t => box.appendChild(el("span", "tag", t)));
    notes.forEach(t => box.appendChild(el("span", "tag note", t)));
    card.appendChild(box);
  }

  // 「あと◯人」の移り変わり（例 @4 → @2 → @1）
  const hist = info.room && history.get(info.room);
  if (hist && hist.length > 1) {
    const line = el("div", "history");
    const last = hist.slice(-5);
    line.append(document.createTextNode("人数 "));
    last.forEach((h, i) => {
      if (i) line.append(document.createTextNode(" → "));
      line.append(i === last.length - 1 ? el("b", null, `@${h.left}`) : document.createTextNode(`@${h.left}`));
    });
    line.title = last.map(h => `${new Date(h.t * 1000).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} あと${h.left}人`).join("\n");
    card.appendChild(line);
  }

  const text = el("div", "text");
  renderText(text, e.displayText || "");
  card.appendChild(text);

  const thumbs = (e.media || []).map(m => m.item && m.item.thumbnailImageUrl).filter(Boolean);
  if (thumbs.length) {
    const box = el("div", "thumbs");
    thumbs.slice(0, 4).forEach(src => { const i = el("img"); i.src = src; i.alt = ""; box.appendChild(i); });
    card.appendChild(box);
  }

  // 下段：投稿者・Xで開く
  const foot = el("div", "foot");
  const av = el("img", "avatar"); av.src = e.profileImage || ""; av.alt = "";
  if (fav) foot.appendChild(el("span", "favMark", "★"));
  foot.append(av, el("span", "who", `${e.name} @${e.screenName}`));
  if (dup > 1) foot.appendChild(el("span", "dup", `（ほか${dup - 1}件）`));
  const star = el("button", "footBtn" + (fav ? " on" : ""), fav ? "★" : "☆");
  star.title = fav ? "お気に入りから外す" : "お気に入りの主にする（上に表示）";
  star.addEventListener("click", () => toggleFav(e.screenName));
  const hide = el("button", "footBtn", "🚫");
  hide.title = "この人の投稿を隠す";
  hide.addEventListener("click", () => hideUser(e.screenName));
  foot.append(star, hide);
  const open = el("button", "open", "Xで開く");
  open.addEventListener("click", () => chrome.tabs.create({ url: `https://x.com/${e.screenName}/status/${e.id}` }));
  foot.appendChild(open);
  card.appendChild(foot);

  return card;
}

function render() {
  if (!setting.query) return;
  history = roomHistory(lastEntries, withAi);
  const items = filterEntries(lastEntries, setting, withAi);
  if (!items.length) {
    $list.replaceChildren(el("div", "empty", lastEntries.length ? "条件に合う部屋がありません" : "見つかりませんでした"));
  } else {
    const keep = $list.scrollTop;
    $list.replaceChildren(...items.map(renderCard));
    $list.scrollTop = keep;
  }
  let s = `${items.length}件`;
  if (items.filtered) s += `（絞り込みで${items.filtered}件非表示）`;
  $status.textContent = s + `・${statusTime()}`;
}

function statusTime() {
  if (!lastUpdated) return "";
  const s = Math.floor((Date.now() - lastUpdated) / 1000);
  return s < 5 ? "今更新" : `${s}秒前に更新`;
}

// ---------- 絞り込み ----------

const FILTER_INPUTS = {
  myRate: { el: $("myRate"), type: "num" },
  leftFilter: { el: $("leftFilter"), type: "val" },
  minTimes: { el: $("minTimes"), type: "num" },
  maxTimes: { el: $("maxTimes"), type: "num" },
  roomOnly: { el: $("roomOnly"), type: "check" },
  hideClosed: { el: $("hideClosed"), type: "check" },
  onePerUser: { el: $("onePerUser"), type: "check" }
};

function fillFilterInputs() {
  for (const [key, { el: input, type }] of Object.entries(FILTER_INPUTS)) {
    if (type === "check") input.checked = !!setting[key];
    else if (type === "num") input.value = Number(setting[key]) > 0 ? setting[key] : "";
    else input.value = setting[key];
  }
  updateFilterCount();
}

function updateFilterCount() {
  const n = activeFilterCount(setting);
  $("filterCount").textContent = n ? String(n) : "";
}

for (const [key, { el: input, type }] of Object.entries(FILTER_INPUTS)) {
  input.addEventListener(type === "num" ? "input" : "change", async () => {
    setting[key] = type === "check" ? input.checked : type === "num" ? (Number(input.value) || 0) : input.value;
    updateFilterCount();
    render();
    await saveOverride({ [key]: setting[key] });
  });
}

$("filterToggle").addEventListener("click", async () => {
  const panel = $("filterPanel");
  panel.hidden = !panel.hidden;
  $("filterToggle").classList.toggle("open", !panel.hidden);
  await chrome.storage.local.set({ filterOpen: !panel.hidden });
});

$("clearFilter").addEventListener("click", async () => {
  const patch = { myRate: 0, leftFilter: "all", minTimes: 0, maxTimes: 0, roomOnly: false };
  Object.assign(setting, patch);
  fillFilterInputs();
  render();
  await saveOverride(patch);
  toast("絞り込みを解除しました");
});

$("reset").addEventListener("click", async () => {
  setting.tabs = setting.baseTabs.slice();
  setting.activeTab = 0;
  setting.query = setting.tabs[0];
  await saveTabs();
  $q.value = setting.query;
  renderTabs();
  toast("タブを setting.json の検索語に戻しました");
  await openQuery();
});

// ---------- 隠す・お気に入り ----------

async function toggleFav(name) {
  const list = new Set(setting.favUsers || []);
  if (list.has(name)) { list.delete(name); toast(`@${name} をお気に入りから外しました`); }
  else { list.add(name); toast(`@${name} をお気に入りにしました`); }
  setting.favUsers = [...list];
  await saveOverride({ favUsers: setting.favUsers });
  renderPeople();
  render();
}

async function hideUser(name) {
  setting.hiddenUsers = [...new Set([...(setting.hiddenUsers || []), name])];
  setting.favUsers = (setting.favUsers || []).filter(x => x !== name);
  await saveOverride({ hiddenUsers: setting.hiddenUsers, favUsers: setting.favUsers });
  toast(`@${name} の投稿を隠しました（絞り込みから戻せます）`);
  renderPeople();
  render();
}

function renderPeople() {
  const h = (setting.hiddenUsers || []).length, f = (setting.favUsers || []).length;
  $("peopleRow").hidden = !h && !f;
  const parts = [];
  if (f) parts.push(`お気に入り${f}人`);
  if (h) parts.push(`隠した人${h}人`);
  $("peopleText").textContent = parts.join("・");
  $("clearHidden").hidden = !h;
  $("clearFav").hidden = !f;
}

$("clearHidden").addEventListener("click", async () => {
  setting.hiddenUsers = [];
  await saveOverride({ hiddenUsers: [] });
  renderPeople(); render();
  toast("隠した人を戻しました");
});
$("clearFav").addEventListener("click", async () => {
  setting.favUsers = [];
  await saveOverride({ favUsers: [] });
  renderPeople(); render();
  toast("お気に入りを解除しました");
});

// ---------- 自動更新・通知 ----------

function startTimer() {
  clearInterval(refreshTimer);
  const sec = Number(setting.autoRefreshSec);
  if (sec > 0) refreshTimer = setInterval(refresh, Math.max(sec, 10) * 1000);
}

$("autoRefreshSec").addEventListener("change", async () => {
  setting.autoRefreshSec = Number($("autoRefreshSec").value);
  await saveOverride({ autoRefreshSec: setting.autoRefreshSec });
  startTimer();
  toast(setting.autoRefreshSec ? "自動更新の間隔を変えました" : "自動更新を止めました");
});

$("notify").addEventListener("change", async () => {
  setting.notify = $("notify").checked;
  await saveOverride({ notify: setting.notify });
});

// ---------- 別ウィンドウ ----------

$("popout").addEventListener("click", async () => {
  if (IS_WIN) return;
  const r = await chrome.runtime.sendMessage({ type: "openWindow" }).catch(() => null);
  if (r && r.ok) window.close();
});

// ---------- 使い方 ----------
// （チュートリアルの中身は tutorial.js）
$("help").addEventListener("click", () => tutorial.start());
$("helpPage").addEventListener("click", () => openHelp());

// ---------- 募集文を作る ----------

const C_FIELDS = ["cSong", "cRoom", "cTimes", "cLeft", "cHost", "cWant", "cNote", "cTags"];
const C_TAGS = "#プロセカ募集 #プロセカ協力";

function composeText() {
  const v = id => $(id).value.trim();
  const head = [v("cSong"), v("cTimes") && (/^\d+$/.test(v("cTimes")) ? `${v("cTimes")}回` : v("cTimes")), `@${v("cLeft")}`].filter(Boolean).join(" ");
  const lines = [head];
  if (v("cRoom")) lines.push(`🔑${toHalf(v("cRoom"))}`);
  const rate = [v("cHost") && `主:${v("cHost")}%`, v("cWant") && `求:${v("cWant")}%↑`].filter(Boolean).join(" ");
  if (rate) lines.push(rate);
  if (v("cNote")) lines.push(v("cNote"));
  lines.push("", v("cTags") || C_TAGS);
  return lines.join("\n");
}

function updateCompose() {
  $("cText").value = composeText();
  $("cCount").textContent = `${$("cText").value.length}文字`;
}

async function saveCompose() {
  const data = {};
  C_FIELDS.forEach(id => { data[id] = $(id).value; });
  await chrome.storage.local.set({ composeData: data });
}

$("compose").addEventListener("click", async () => {
  const { composeData } = await chrome.storage.local.get("composeData");
  if (composeData) C_FIELDS.forEach(id => { if (composeData[id] != null) $(id).value = composeData[id]; });
  else {
    // 初めては今の検索語から曲名を入れる
    $("cSong").value = splitQuery(setting.query || "").filter(w => !/募集|協力/.test(w)).join(" ");
    $("cTags").value = C_TAGS;
    if (Number(setting.myRate) > 0) $("cHost").value = setting.myRate;
  }
  updateCompose();
  $("composer").hidden = false;
  $("cRoom").focus();
});
$("composeClose").addEventListener("click", () => { $("composer").hidden = true; });
$("composer").addEventListener("click", ev => { if (ev.target.id === "composer") $("composer").hidden = true; });
C_FIELDS.forEach(id => $(id).addEventListener("input", () => { updateCompose(); saveCompose(); }));
$("cText").addEventListener("input", () => { $("cCount").textContent = `${$("cText").value.length}文字`; });
$("cCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("cText").value); toast("募集文をコピーしました"); }
  catch { toast("コピーできませんでした"); }
});
$("cPost").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://x.com/intent/post?text=" + encodeURIComponent($("cText").value) });
});

// ---------- ローカルAI ----------

const AI_STATE_TEXT = {
  unavailable: "AIが見つかりません。Ollama（ollama.com）か LM Studio などを入れて起動するか、「OpenAI互換」でクラウドのAIを設定してください",
  downloadable: "初回はAIモデルのダウンロード（数GB）が必要です",
  downloading: "AIモデルをダウンロード中…",
  available: "",
  error: "AIが動きませんでした",
  none: ""
};

function renderAiState() {
  $("useAi").checked = ai.enabled;
  $("aiEngine").value = ai.mode;
  $("aiEngine").hidden = !ai.enabled;
  $("aiCustom").hidden = !(ai.enabled && ai.mode === "openai");
  let text = ai.enabled ? AI_STATE_TEXT[ai.state] || "" : "";
  if (ai.enabled && ai.state === "unavailable" && ai.error) text = ai.error;
  if (ai.enabled && ai.state === "downloading" && ai.progress) text = `AIモデルをダウンロード中… ${Math.floor(ai.progress * 100)}%`;
  if (ai.enabled && ai.state === "error" && ai.error) text = `AIが動きませんでした: ${ai.error}`;
  if (ai.enabled && ai.state === "available") {
    const who = ai.engine === "chrome" ? "Chrome内蔵AI" : `${ai.label}（${ai.model}）`;
    text = ai.queue.length ? `${who}で読み取り中…（残り${ai.queue.length}件）` : `${who}を使用中。AIが読み取った投稿には「AI」と出ます`;
  }
  $("aiState").textContent = text;
  // 他で始まったダウンロードの続きも、ボタンを押さないと再開できない
  const needClick = ai.state === "downloadable" || ai.state === "unavailable" || ai.state === "error" || (ai.state === "downloading" && !ai.progress);
  $("aiPrepare").hidden = !(ai.enabled && needClick && ai.mode !== "openai");
  $("aiPrepare").textContent = ai.state === "downloadable" || ai.state === "downloading" ? "AIを準備する" : "もう一度探す";
}

function fillAiInputs() {
  $("aiUrl").value = setting.aiUrl || "";
  $("aiModel").value = setting.aiModel || "";
  $("aiKey").value = setting.aiKey || "";
}

// 種類や接続先を変えたら探し直す
async function reconnectAi() {
  ai.configure(setting);
  ai.queue = [];
  $("aiState").textContent = "AIを探しています…";
  await ai.checkState();
  render();
  await startAi();
}

ai.onChange = () => {
  renderAiState();
  if (lastEntries.length) render();
};

// 表示している投稿を先に、残りを後に読ませる
function requestAi() {
  const shown = filterEntries(lastEntries, { ...setting, myRate: 0, leftFilter: "all", minTimes: 0, maxTimes: 0, roomOnly: false }).map(it => it.e);
  ai.request([...shown, ...lastEntries]);
}

async function startAi() {
  renderAiState();
  if (ai.state === "available") requestAi();
}

$("useAi").addEventListener("change", async () => {
  ai.enabled = $("useAi").checked;
  await saveOverride({ useAi: ai.enabled });
  if (ai.enabled) await ai.checkState();
  render();
  await startAi();
});

$("aiEngine").addEventListener("change", async () => {
  setting.aiEngine = $("aiEngine").value;
  await saveOverride({ aiEngine: setting.aiEngine });
  await reconnectAi();
});

$("aiConnect").addEventListener("click", async () => {
  const url = $("aiUrl").value.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(url)) { toast("URLは http:// か https:// で始めてください"); return; }
  // PCの外のサービスは、そのサイトへのアクセス許可が要る（クリック直後にしか聞けない）
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url);
  if (!local) {
    const origin = new URL(url).origin + "/*";
    const ok = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
    if (!ok) { toast("アクセスが許可されませんでした"); return; }
  }
  Object.assign(setting, { aiUrl: url, aiModel: $("aiModel").value.trim(), aiKey: $("aiKey").value.trim() });
  await saveOverride({ aiUrl: setting.aiUrl, aiModel: setting.aiModel, aiKey: setting.aiKey });
  await reconnectAi();
  if (ai.state === "available") toast(`${ai.label} につながりました`);
});

// モデルのダウンロードはボタンを押したとき（クリックの直後）にしか始められない
$("aiPrepare").addEventListener("click", async () => {
  try {
    $("aiState").textContent = "AIを探しています…";
    await ai.checkState();
    if (ai.state === "unavailable") { renderAiState(); return; }
    if (ai.engine === "chrome" && ai.state !== "available") { ai.state = "downloading"; renderAiState(); }
    await ai.prepare();
    toast("AIの準備ができました");
    await startAi();
  } catch (e) {
    console.warn(e);
    ai.state = "error";
    renderAiState();
  }
});

// ---------- 検索欄 ----------

$("searchForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const q = $q.value.trim();
  if (q && q !== setting.query) {
    setting.query = q;
    setting.tabs[setting.activeTab] = q;
    await saveTabs();
    renderTabs();
    lastEntries = [];
    await openQuery();
  } else {
    refresh();
  }
});

// ---------- 新しい版のお知らせ ----------

function showUpdate(info) {
  if (!info || !info.hasUpdate) return;
  $("updateText").textContent = `新しい版 v${info.latest} があります（今は v${chrome.runtime.getManifest().version}）`;
  $("updateDl").href = info.zipUrl || info.pageUrl;
  $("updateHow").href = `https://github.com/${REPO}#新しい版に入れ替えるとき`;
  $("updateBar").hidden = false;
}

async function initUpdate() {
  const { updateInfo } = await chrome.storage.local.get("updateInfo");
  showUpdate(updateInfo);
  // 1時間以上確認していなければ、裏側に確認してもらう
  if (!updateInfo || Date.now() - updateInfo.checkedAt > 60 * 60 * 1000) {
    const info = await chrome.runtime.sendMessage({ type: "checkUpdate" }).catch(() => null);
    if (info && !info.error) showUpdate(info);
  }
}

// ---------- 起動 ----------

(async () => {
  setting = await loadSetting();
  const { filterOpen } = await chrome.storage.local.get("filterOpen");
  if (filterOpen) { $("filterPanel").hidden = false; $("filterToggle").classList.add("open"); }
  $q.value = setting.query;
  renderTabs();
  fillFilterInputs();
  $("autoRefreshSec").value = String(Number(setting.autoRefreshSec) || 0);
  if (!$("autoRefreshSec").value) $("autoRefreshSec").value = "30";
  $("notify").checked = !!setting.notify;
  renderPeople();
  if (IS_WIN) { document.body.classList.add("win"); $("popout").hidden = true; document.title = "リアルタイム検索ウォッチャー"; }
  initUpdate();
  fillAiInputs();
  await ai.init(setting.useAi, setting);
  renderAiState();
  await openQuery();
  startTimer();
  tutorial.maybeStart();
  // 経過時間の表示を進める
  setInterval(() => { if (lastEntries.length) render(); }, 15000);
})();
