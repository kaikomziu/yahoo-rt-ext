// はじめてのチュートリアル（画面の部品を順番に光らせて説明する）
// 初めて開いたときに自動で始まり、上の「？」でいつでも見直せる

const TUTORIAL_VER = 1; // 説明を大きく変えたら上げる（もう一度見てもらう）

const TUTORIAL_STEPS = [
  { sel: null, title: "ようこそ！", text: "Yahoo!リアルタイム検索の募集を、この小窓でサッと見られます。\n使い方を1分で案内します。" },
  { sel: "#tabs", title: "検索語のタブ", text: "「＋」で検索語を足して、タブで切り替えます。\nいろいろな曲を見張るときに便利です。" },
  { sel: "#q", title: "検索欄", text: "「/」で区切ると、全部の言葉を含む投稿だけ探します。\n例）プロセカ募集/ロスエン" },
  { sel: ".card .roomBtn", fallback: "#list", title: "ルーム番号をコピー", text: "黒いボタンを押すとルーム番号がコピーされます。\nコピーした部屋は薄くなり、二度押ししません。" },
  { sel: ".card .tags", fallback: "#list", title: "読み取った条件", text: "回数・主と求の倍率・途中抜けなどをタグにして出します。\n「人数 @4 → @1」は、あと何人かの移り変わりです。" },
  { sel: ".card .footBtn", fallback: "#list", title: "お気に入り・隠す", text: "☆ でお気に入りの主に（いつも一番上に出ます）。\n🚫 でその人の投稿を隠せます。" },
  { sel: "#filterToggle", title: "絞り込み", text: "自分の倍率・空き人数・回数などで部屋を絞れます。\n自動更新の間隔や通知もここで変えます。", open: true },
  { sel: "#myRate", title: "自分の倍率", text: "入れておくと、これより高い「求」の部屋を隠します。", open: true },
  { sel: "#notify", title: "新しい部屋の通知", text: "小窓を閉じていても、条件に合う新しい部屋が出たら通知します。", open: true },
  { sel: "#useAi", title: "AIで読み取る", text: "オンにすると、PCのAI（Ollama など）で倍率や条件をより正しく読みます。\nなくても普通に使えます。", open: true },
  { sel: "#compose", title: "募集文を作る", text: "自分で部屋を立てるときに。入れた内容から募集文を作って、コピーかXに投稿できます。" },
  { sel: "#popout", title: "別ウィンドウ", text: "別ウィンドウで開いて、画面の横に置いておけます。" },
  { sel: "#help", title: "これで終わり！", text: "この「？」でいつでも見直せます。\n詳しい説明は「使い方のページ」をどうぞ。" }
];

const tutorial = {
  i: 0,
  root: null,
  panelWasOpen: false,

  // まだ見ていなければ始める
  async maybeStart() {
    const { tutorialDone } = await chrome.storage.local.get("tutorialDone");
    if (tutorialDone !== TUTORIAL_VER) this.start();
  },

  start() {
    if (this.root) return;
    this.panelWasOpen = !$("filterPanel").hidden;
    this.root = el("div", "tut");
    this.hole = el("div", "tutHole");
    this.bubble = el("div", "tutBubble");
    this.root.append(this.hole, this.bubble);
    document.body.appendChild(this.root);
    this.onResize = () => this.place();
    window.addEventListener("resize", this.onResize);
    this.show(0);
  },

  async end() {
    if (!this.root) return;
    this.root.remove();
    this.root = null;
    window.removeEventListener("resize", this.onResize);
    this.setPanel(this.panelWasOpen);
    await chrome.storage.local.set({ tutorialDone: TUTORIAL_VER });
  },

  setPanel(open) {
    $("filterPanel").hidden = !open;
    $("filterToggle").classList.toggle("open", open);
  },

  target() {
    const st = TUTORIAL_STEPS[this.i];
    if (!st.sel) return null;
    return document.querySelector(st.sel) || (st.fallback && document.querySelector(st.fallback));
  },

  show(i) {
    this.i = i;
    const st = TUTORIAL_STEPS[i];
    this.setPanel(!!st.open || (this.panelWasOpen && !st.sel));
    const t = this.target();
    if (t) t.scrollIntoView({ block: "nearest" });

    const last = i === TUTORIAL_STEPS.length - 1;
    const b = this.bubble;
    b.replaceChildren();
    b.appendChild(el("div", "tutStep", `${i + 1} / ${TUTORIAL_STEPS.length}`));
    b.appendChild(el("div", "tutTitle", st.title));
    b.appendChild(el("div", "tutText", st.text));
    const foot = el("div", "tutFoot");
    const help = el("button", "link", "使い方のページ");
    help.addEventListener("click", openHelp);
    foot.appendChild(help);
    if (!last) {
      const skip = el("button", "link", "スキップ");
      skip.addEventListener("click", () => this.end());
      foot.appendChild(skip);
    }
    if (i > 0) {
      const back = el("button", "tutBtn", "戻る");
      back.addEventListener("click", () => this.show(i - 1));
      foot.appendChild(back);
    }
    const next = el("button", "tutBtn dark", last ? "はじめる" : "次へ");
    next.addEventListener("click", () => (last ? this.end() : this.show(i + 1)));
    foot.appendChild(next);
    b.appendChild(foot);
    // 吹き出しの大きさが決まってからもう一度置き直す
    this.place();
    this.place();
    next.focus();
  },

  // 光らせる枠と吹き出しの位置を決める
  place() {
    if (!this.root) return;
    const t = this.target();
    const W = document.body.clientWidth, H = document.body.clientHeight;
    const b = this.bubble;
    if (!t) {
      this.hole.style.cssText = `left:${W / 2}px;top:${H / 2}px;width:0;height:0;`;
      b.style.cssText = `left:16px;right:16px;top:${Math.max(40, H / 2 - 90)}px;`;
      return;
    }
    const r = t.getBoundingClientRect();
    const pad = 4;
    this.hole.style.cssText = `left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px;`;
    // 下に入るなら下、入らなければ上に出す
    const bh = b.offsetHeight || 150;
    const below = r.bottom + pad + 10;
    const top = below + bh < H - 8 ? below : Math.max(8, r.top - pad - 10 - bh);
    b.style.cssText = `left:12px;right:12px;top:${top}px;`;
  }
};

function openHelp() {
  chrome.tabs.create({ url: chrome.runtime.getURL("help.html") });
}
