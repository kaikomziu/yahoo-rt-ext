// 設定ページ：変えたらすぐ保存する（小窓や裏側は storage の変化を見て反映する）
const $ = id => document.getElementById(id);
let setting = {};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function toast(msg) {
  $("toast").textContent = msg;
  $("toast").classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $("toast").classList.remove("show"), 1600);
}

function showSaved() {
  $("saved").classList.add("show");
  clearTimeout(showSaved.t);
  showSaved.t = setTimeout(() => $("saved").classList.remove("show"), 1200);
}

async function saveOverride(patch) {
  Object.assign(setting, patch);
  await patchOverrides(patch);
  showSaved();
}

// ---------- 普通の項目（data-key を持つ入力） ----------

function fillInputs() {
  document.querySelectorAll("[data-key]").forEach(input => {
    const v = setting[input.dataset.key];
    if (input.dataset.type === "check") input.checked = !!v;
    else input.value = v == null ? "" : String(v);
    // 選択肢にない値（setting.json で書いたものなど）は選択肢を足す
    if (input.tagName === "SELECT" && input.value !== String(v) && v != null) {
      input.appendChild(new Option(String(v), String(v)));
      input.value = String(v);
    }
  });
  updateAiVisibility();
}

document.querySelectorAll("[data-key]").forEach(input => {
  const type = input.dataset.type;
  input.addEventListener("change", async () => {
    const v = type === "check" ? input.checked : type === "num" ? Number(input.value) : input.value.trim();
    await saveOverride({ [input.dataset.key]: v });
    if (input.dataset.key === "aiEngine") updateAiVisibility();
  });
});

// ---------- タブ ----------

function renderTabList() {
  const tabs = setting.tabs || [];
  const rows = tabs.map((q, i) => {
    const row = el("div", "tabRow");
    row.appendChild(el("span", "num", String(i + 1)));
    const input = el("input");
    input.type = "text";
    input.value = q;
    input.placeholder = "例 プロセカ募集/ロスエン";
    input.addEventListener("change", () => { tabs[i] = input.value.trim(); saveTabs(tabs); });
    const up = el("button", null, "↑"); up.title = "上へ"; up.disabled = i === 0;
    up.addEventListener("click", () => { [tabs[i - 1], tabs[i]] = [tabs[i], tabs[i - 1]]; saveTabs(tabs, true); });
    const down = el("button", null, "↓"); down.title = "下へ"; down.disabled = i === tabs.length - 1;
    down.addEventListener("click", () => { [tabs[i + 1], tabs[i]] = [tabs[i], tabs[i + 1]]; saveTabs(tabs, true); });
    const del = el("button", null, "×"); del.title = "消す"; del.disabled = tabs.length <= 1;
    del.addEventListener("click", () => { tabs.splice(i, 1); saveTabs(tabs, true); });
    row.append(input, up, down, del);
    return row;
  });
  $("tabList").replaceChildren(...rows);
  $("addTab").disabled = tabs.length >= 8;
}

async function saveTabs(tabs, rerender) {
  const list = tabs.length ? tabs : [DEFAULT_SETTING.query];
  const activeTab = Math.min(Number(setting.activeTab) || 0, list.length - 1);
  setting.tabs = list;
  setting.activeTab = activeTab;
  await chrome.storage.local.set({ tabs: list, activeTab });
  showSaved();
  if (rerender) renderTabList();
}

$("addTab").addEventListener("click", async () => {
  if (setting.tabs.length >= 8) return;
  setting.tabs.push("");
  renderTabList();
  const inputs = $("tabList").querySelectorAll("input");
  inputs[inputs.length - 1].focus();
});

$("resetTabs").addEventListener("click", async () => {
  await saveTabs(setting.baseTabs.slice(), true);
  await chrome.storage.local.set({ activeTab: 0 });
  toast("タブを setting.json の検索語に戻しました");
});

// ---------- 通知 ----------

$("testNotify").addEventListener("click", async () => {
  const r = await chrome.runtime.sendMessage({ type: "testNotify" }).catch(e => ({ error: String(e) }));
  toast(r && r.error ? `通知を出せませんでした: ${r.error}` : "テスト通知を出しました");
});

// ---------- AI ----------

function updateAiVisibility() {
  const mode = $("aiEngine").value;
  document.querySelectorAll(".sub[data-show]").forEach(box => {
    box.hidden = !box.dataset.show.split(" ").includes(mode);
  });
}

function showAiResult(text, ok) {
  const box = $("aiResult");
  box.hidden = false;
  box.className = "result" + (ok === true ? " ok" : ok === false ? " ng" : "");
  box.textContent = text;
}

const AI_SAMPLE = "ベテラン ロスエン 火消し5回 @1 🔑12345 主:232% 求:220%↑ 途中抜け❌ 集まるまで待てる方 #プロセカ募集 #プロセカ協力";

$("aiTest").addEventListener("click", async () => {
  // PCの外のサービスは、そのサイトへのアクセス許可が要る（クリック直後にしか聞けない）
  const url = String(setting.aiUrl || "").trim();
  if (setting.aiEngine === "openai" && /^https?:\/\//.test(url) && !isLocalUrl(url)) {
    const ok = await chrome.permissions.request({ origins: [new URL(url).origin + "/*"] }).catch(() => false);
    if (!ok) { showAiResult("このサイトへのアクセスが許可されませんでした", false); return; }
  }
  showAiResult("AIを探しています…");
  $("aiPrepare").hidden = true;
  ai.enabled = true;
  ai.configure(setting);
  await ai.checkState();
  if (ai.state === "downloadable" || ai.state === "downloading") {
    $("aiPrepare").hidden = false;
    showAiResult("Chrome内蔵AIが使えます。初回は「Chrome内蔵AIを準備する」でモデル（数GB）をダウンロードしてください");
    return;
  }
  if (ai.state !== "available") {
    showAiResult(ai.error || "AIが見つかりませんでした。Ollama や LM Studio が起動しているか確かめてください", false);
    return;
  }
  const who = ai.engine === "chrome" ? "Chrome内蔵AI" : `${ai.label}（${ai.model}）`;
  showAiResult(`${who} が見つかりました。ためしに1件読ませています…（初回は1分ほどかかることがあります）`);
  const t0 = Date.now();
  try {
    const r = cleanAi(JSON.parse(await ai.ask(AI_SAMPLE)));
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    showAiResult(`${who} で読めました（${sec}秒）\n` +
      `ルーム ${r.room ?? "-"} / あと${r.left ?? "-"}人 / ${r.times ?? "-"}回 / 主 ${r.host ?? "-"}% / 求 ${r.want ?? "-"}%\n` +
      `条件 ${r.notes.join("・") || "-"}`, true);
  } catch (e) {
    showAiResult(`${who} は見つかりましたが、読み取りに失敗しました: ${String(e.message || e).slice(0, 150)}`, false);
  }
});

$("aiPrepare").addEventListener("click", async () => {
  try {
    ai.engine = "chrome";
    ai.onChange = () => { if (ai.state === "downloading") showAiResult(`ダウンロード中… ${Math.floor(ai.progress * 100)}%`); };
    showAiResult("ダウンロードを始めます…");
    await ai.prepare();
    $("aiPrepare").hidden = true;
    showAiResult("Chrome内蔵AIの準備ができました。「接続テスト」で確かめられます", true);
  } catch (e) {
    showAiResult(`準備に失敗しました: ${String(e.message || e)}`, false);
  }
});

$("aiClear").addEventListener("click", async () => {
  await chrome.storage.local.remove(["aiCache"]);
  toast("AIが覚えた結果を消しました（次に小窓を開くと読み直します）");
});

// Ollama に入っているモデルを候補に出す
async function listOllamaModels() {
  try {
    const url = (setting.ollamaUrl || OLLAMA_URL).replace(/\/+$/, "");
    const r = await chrome.runtime.sendMessage({ type: "aiFetch", url: url + "/api/tags" });
    if (!r || !r.ok) return;
    const { models = [] } = JSON.parse(r.text);
    $("ollamaModels").replaceChildren(...models.filter(m => !/embed/i.test(m.name)).map(m => new Option(m.name, m.name)));
  } catch { /* Ollama がなければ何もしない */ }
}

// ---------- お気に入り・隠した人 ----------

function renderPeople() {
  const make = (box, key) => {
    const list = setting[key] || [];
    if (!list.length) { box.replaceChildren(el("span", "none", "まだいません")); return; }
    box.replaceChildren(...list.map(name => {
      const chip = el("span", "chip");
      const a = el("a", null, "@" + name);
      a.href = `https://x.com/${name}`;
      a.target = "_blank";
      const x = el("button", null, "×");
      x.title = "外す";
      x.addEventListener("click", async () => {
        await saveOverride({ [key]: (setting[key] || []).filter(n => n !== name) });
        renderPeople();
      });
      chip.append(a, x);
      return chip;
    }));
  };
  make($("favList"), "favUsers");
  make($("hiddenList"), "hiddenUsers");
}

// ---------- データ ----------

$("exportBtn").addEventListener("click", async () => {
  const st = await chrome.storage.local.get(["overrides", "tabs", "composeData"]);
  const overrides = { ...(st.overrides || {}) };
  delete overrides.aiKey; // APIキーはファイルに入れない
  const data = { app: "realtime-watcher", version: chrome.runtime.getManifest().version, exportedAt: new Date().toISOString(), overrides, tabs: st.tabs, composeData: st.composeData };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `realtime-watcher-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("importFile").addEventListener("change", async () => {
  const file = $("importFile").files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "realtime-watcher" || typeof data.overrides !== "object") throw new Error("この拡張の設定ファイルではありません");
    const { overrides = {} } = await chrome.storage.local.get("overrides");
    const next = { ...data.overrides, aiKey: overrides.aiKey || "" }; // 今のAPIキーは残す
    const patch = { overrides: next };
    if (Array.isArray(data.tabs) && data.tabs.length) { patch.tabs = data.tabs.slice(0, 8); patch.activeTab = 0; }
    if (data.composeData) patch.composeData = data.composeData;
    await chrome.storage.local.set(patch);
    await reload();
    toast("設定を読み込みました");
  } catch (e) {
    toast(`読み込めませんでした: ${e.message}`);
  }
  $("importFile").value = "";
});

$("resetAll").addEventListener("click", async () => {
  if (!confirm("設定・タブ・お気に入り・隠した人・コピーの記録・AIが覚えた結果を消して、初期に戻します。よろしいですか？")) return;
  await chrome.storage.local.remove(["overrides", "tabs", "activeTab", "baseTabs", "seen", "copied", "notified", "aiCache", "composeData", "filterOpen"]);
  await reload();
  toast("初期に戻しました");
});

// ---------- この拡張について ----------

function showUpdateInfo(info) {
  if (!info) return;
  $("updateText").textContent = info.hasUpdate
    ? `新しい版 v${info.latest} があります`
    : `最新です（${new Date(info.checkedAt).toLocaleString("ja-JP")} に確認）`;
}

$("checkUpdate").addEventListener("click", async () => {
  $("updateText").textContent = "確認しています…";
  const info = await chrome.runtime.sendMessage({ type: "checkUpdate" }).catch(() => null);
  if (!info || info.error) { $("updateText").textContent = "確認できませんでした"; return; }
  showUpdateInfo(info);
  if (info.hasUpdate) window.open(info.pageUrl, "_blank");
});

$("replayTutorial").addEventListener("click", async () => {
  await chrome.storage.local.remove("tutorialDone");
  toast("次に小窓を開くとチュートリアルが始まります");
});

// ---------- 起動 ----------

async function reload() {
  setting = await loadSetting();
  fillInputs();
  renderTabList();
  renderPeople();
}

(async () => {
  $("ver").textContent = "v" + chrome.runtime.getManifest().version;
  $("repoLink").href = `https://github.com/${REPO}`;
  const { updateInfo } = await chrome.storage.local.get("updateInfo");
  showUpdateInfo(updateInfo);
  await reload();
  listOllamaModels();
  // 小窓で ☆ や 🚫 を押したときなども、開いたまま反映する
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(changes.overrides || changes.tabs)) return;
    clearTimeout(reload.t);
    reload.t = setTimeout(async () => {
      setting = await loadSetting();
      renderPeople();
      if (changes.tabs && !document.activeElement?.closest("#tabList")) renderTabList();
    }, 200);
  });
})();
