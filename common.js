// 小窓と裏側（background.js）で共通の処理
const API = "https://search.yahoo.co.jp/realtime/api/v1/pagination";

const DEFAULT_SETTING = {
  query: "プロセカ募集/ロスエン",
  results: 40,
  autoRefreshSec: 30,
  badgeCheckMin: 1,
  hideClosed: true,
  onePerUser: true,
  // 絞り込み（0 や空は「指定なし」）
  myRate: 0,        // 自分の倍率。これより高い「求」の部屋は隠す
  leftFilter: "all", // all / one（あと1人だけ）/ two（2人以上空き）
  minTimes: 0,
  maxTimes: 0,
  roomOnly: false,  // ルーム番号がある投稿だけ
  useAi: false,     // AIで本文を読み取る
  aiEngine: "auto", // auto / ollama / openai / chrome
  aiUrl: "",        // OpenAI互換の接続先（例 http://127.0.0.1:1234/v1）
  aiModel: "",
  aiKey: "",
  notify: true,     // 条件に合う新しい部屋が出たら通知する
  notifyIdle: false, // 離席中（5分さわっていない・画面ロック・スリープ）も通知する
  quietHours: "",   // おやすみ時間（例 "0-7" は0時〜7時は通知しない。空で使わない）
  oldMin: 30,       // これより前の投稿は薄く表示する（分、0 で薄くしない）
  copiedKeepHours: 3, // コピーした部屋を薄くしておく時間
  hiddenUsers: [],  // 隠した人（screenName）
  favUsers: []      // お気に入りの主（screenName）
};

// 更新の確認先（GitHub の Releases）
const REPO = "kaikomziu/yahoo-rt-ext";
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;

// "0.4.10" と "0.4.9" のような版を比べる（a が新しければ正）
function compareVersion(a, b) {
  const pa = String(a).replace(/^v/, "").split(".").map(Number);
  const pb = String(b).replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// GitHub の最新リリースを見て、新しい版があれば storage に記録する
async function checkUpdate() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rel = await res.json();
  const latest = String(rel.tag_name || "").replace(/^v/, "");
  const zip = (rel.assets || []).find(a => /\.zip$/i.test(a.name) && !/-v\d/.test(a.name)) || (rel.assets || []).find(a => /\.zip$/i.test(a.name));
  const info = {
    checkedAt: Date.now(),
    latest,
    hasUpdate: !!latest && compareVersion(latest, chrome.runtime.getManifest().version) > 0,
    pageUrl: rel.html_url || RELEASES_URL,
    zipUrl: zip ? zip.browser_download_url : null,
    notes: String(rel.body || "").slice(0, 300)
  };
  await chrome.storage.local.set({ updateInfo: info });
  return info;
}

// コピーした部屋を「入った」扱いにしておく時間
const COPIED_KEEP_SEC = 3 * 60 * 60;

async function readSettingFile() {
  try {
    const res = await fetch(chrome.runtime.getURL("setting.json"), { cache: "no-store" });
    return await res.json();
  } catch (e) {
    console.warn("setting.json が読めないので初期値を使う", e);
    return {};
  }
}

// setting.json と、小窓で変えた内容（storage）を合わせた設定を返す
// 検索語はタブごとに持つ（tabs / activeTab）
async function loadSetting() {
  const file = await readSettingFile();
  const baseTabs = Array.isArray(file.tabs) && file.tabs.length ? file.tabs : [file.query || DEFAULT_SETTING.query];
  const st = await chrome.storage.local.get(["overrides", "tabs", "activeTab", "baseTabs"]);
  const overrides = st.overrides || {};
  delete overrides.query; // 旧版の保存内容は使わない
  let tabs = st.tabs;
  // まだタブがない、または setting.json が書き換えられていたら setting.json を優先
  if (!Array.isArray(tabs) || !tabs.length || JSON.stringify(st.baseTabs) !== JSON.stringify(baseTabs)) {
    tabs = baseTabs.slice();
    await chrome.storage.local.set({ tabs, activeTab: 0, baseTabs });
  }
  const activeTab = Math.min(Number(st.activeTab) || 0, tabs.length - 1);
  return { ...DEFAULT_SETTING, ...file, ...overrides, tabs, activeTab, baseTabs, query: tabs[activeTab] };
}

// 小窓で変えた設定（overrides）に書き足す。続けて呼ばれても取りこぼさないよう順番に保存する
let overrideQueue = Promise.resolve();
function patchOverrides(patch) {
  overrideQueue = overrideQueue.then(async () => {
    const { overrides = {} } = await chrome.storage.local.get("overrides");
    await chrome.storage.local.set({ overrides: { ...overrides, ...patch } });
  }).catch(e => console.warn("設定の保存に失敗", e));
  return overrideQueue;
}

// コピーした部屋（古いものは消す）
async function loadCopied(hours) {
  const { copied = {} } = await chrome.storage.local.get("copied");
  const now = Math.floor(Date.now() / 1000);
  const keep = Number(hours) > 0 ? Number(hours) * 3600 : COPIED_KEEP_SEC;
  for (const k of Object.keys(copied)) if (now - copied[k] > keep) delete copied[k];
  return copied;
}

// "/" 区切りを AND 検索の語に
function splitQuery(query) {
  return String(query).split("/").map(s => s.trim()).filter(Boolean);
}

async function fetchJson(url) {
  const res = await fetch(url, { credentials: "omit", cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function searchRaw(query, results) {
  const q = splitQuery(query).join(" ");
  const url = `${API}?p=${encodeURIComponent(q)}&results=${results || 40}`;
  const data = await fetchJson(url);
  return data.timeline || { head: {}, entry: [] };
}

// 全角数字を半角に
function toHalf(s) {
  return s.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

// 本文から募集の情報を読み取る
function parsePost(e) {
  const raw = (e.displayText || "").replace(/\tSTART\t|\tEND\t/g, "");
  const t = toHalf(raw);

  // ルーム番号：🗝/🔑/部屋/ルーム/ID の近くの5桁を優先、なければ単独の5桁
  let room = null;
  const near = t.match(/(?:🗝|🔑|部屋|ルーム|room|ID)[^\d\n]{0,6}(\d{5})(?!\d)/i);
  if (near) room = near[1];
  else {
    const any = t.match(/(?<![\d.%])(\d{5})(?![\d%])/);
    if (any) room = any[1];
  }

  // 残り人数：「あと1人」「@1」「@/2」「@ 3」
  let left = null;
  const ato = t.match(/あと\s*(\d)\s*人/);
  if (ato) left = Number(ato[1]);
  else {
    const at = t.match(/@\s*\/?\s*(\d)/);
    if (at) left = Number(at[1]);
  }
  if (left !== null && (left < 1 || left > 4)) left = null;

  // 回数
  const times = (t.match(/(\d{1,2})\s*回/) || [])[1] || null;
  // 主・募（求）の倍率
  const host = (t.match(/主[^\d\n]{0,4}(\d{3})/) || [])[1] || null;
  // 「#プロセカ募集」の「募」は拾わない
  const want = (t.match(/(?:求|募(?!集))[^\d\n]{0,4}(\d{3})/) || [])[1] || null;

  // 〆・締め切り
  const closed = /〆|締め|募集終了|埋まりました|しめました|満員/.test(t);

  // 条件のタグ（AIを使わないときの簡単な読み取り）
  const notes = [];
  if (/途中抜け\s*(?:❌|×|✖|✕|NG|ng|禁止|なし|無し)/.test(t)) notes.push("途中抜けNG");
  else if (/途中抜け\s*(?:○|⭕|〇|OK|ok|おk|可|あり)/.test(t)) notes.push("途中抜けOK");
  if (/SF\s*(?:気にしません|気にしない|自由|ゆる|なし|ないです|無し)/i.test(t)) notes.push("SFゆる");
  if (/集まるまで待て/.test(t)) notes.push("待てる方");

  return { room, left, times, host, want, closed, notes };
}

// ルーム番号ごとの「あと◯人」の移り変わり（古い順）。表示用
function roomHistory(entries, enhance) {
  const map = new Map();
  for (const e of entries) {
    const info = enhance ? enhance(e, parsePost(e)) : parsePost(e);
    if (!info.room || !info.left) continue;
    if (!map.has(info.room)) map.set(info.room, []);
    map.get(info.room).push({ t: e.createdAt, left: info.left });
  }
  for (const [room, list] of map) {
    list.sort((a, b) => a.t - b.t);
    // 同じ人数が続くところはまとめる
    map.set(room, list.filter((x, i) => i === 0 || x.left !== list[i - 1].left));
  }
  return map;
}

// 絞り込みの条件に合うか（わからない項目は基本的に通す）
function matchFilter(info, st) {
  if (st.roomOnly && !info.room) return false;
  const rate = Number(st.myRate) || 0;
  if (rate > 0 && info.want && Number(info.want) > rate) return false;
  if (st.leftFilter === "one" && info.left !== 1) return false;
  if (st.leftFilter === "two" && !(info.left >= 2)) return false;
  const t = info.times ? Number(info.times) : null;
  if (t !== null) {
    if (Number(st.minTimes) > 0 && t < Number(st.minTimes)) return false;
    if (Number(st.maxTimes) > 0 && t > Number(st.maxTimes)) return false;
  }
  return true;
}

// 表示用に絞り込む。返り値の filtered は条件で隠した件数
// enhance(e, info) を渡すと、読み取り結果を差し替えられる（ローカルAI用）
function filterEntries(entries, st, enhance) {
  const out = [];
  const byKey = new Map();
  let filtered = 0;
  const hidden = new Set(st.hiddenUsers || []);
  const fav = new Set(st.favUsers || []);
  for (const e of entries) {
    if (hidden.has(e.screenName)) continue;
    const info = enhance ? enhance(e, parsePost(e)) : parsePost(e);
    const item = { e, info, dup: 1, fav: fav.has(e.screenName) };
    if (st.onePerUser) {
      // 新しい順なので最初が最新。最新が〆なら、その人の前の募集もまとめて消える
      const key = e.screenName;
      if (byKey.has(key)) { byKey.get(key).dup++; continue; }
      byKey.set(key, item);
    }
    if (st.hideClosed && info.closed) continue;
    if (!matchFilter(info, st)) { filtered++; continue; }
    out.push(item);
  }
  // お気に入りの主の部屋を上に（それぞれの中は新しい順のまま）
  const sorted = [...out.filter(it => it.fav), ...out.filter(it => !it.fav)];
  sorted.filtered = filtered;
  return sorted;
}

// 絞り込みが何個効いているか
function activeFilterCount(st) {
  let n = 0;
  if (Number(st.myRate) > 0) n++;
  if (st.leftFilter && st.leftFilter !== "all") n++;
  if (Number(st.minTimes) > 0 || Number(st.maxTimes) > 0) n++;
  if (st.roomOnly) n++;
  return n;
}
