// ローカルAIで募集の本文を読み取る
// PCに Ollama が動いていればそれを、なければ Chrome 内蔵AI（Gemini Nano / Prompt API）を使う
// どちらも使えない環境では何もしない（正規表現の読み取りだけで動く）

const AI_LANG = {
  expectedInputs: [{ type: "text", languages: ["ja"] }],
  expectedOutputs: [{ type: "text", languages: ["ja"] }]
};

const AI_CACHE_MAX = 400;

const AI_SYSTEM = `あなたはプロセカ（プロジェクトセカイ）の協力ライブ募集の投稿を読み取る係です。
投稿から次の項目を読み取り、JSONだけを返します。書かれていない項目は null にします。
- room: ルーム番号（5桁の数字の文字列）。🗝 や 🔑 の近くにあることが多い。全角数字は半角にする
- left: あと何人募集しているか（1〜4）。「あと1人」「@1」「@/1」「@ 2」「@4名」など。@の後の数字が2桁以上（例 @11, @/22）のときは最初の1桁
- times: 何回遊ぶか（「5回」「火消し3回」）。「周回」だけなら null
- host: 主（部屋を立てた人）の倍率。「主:214」「主 250」「主→224%」の数字。後ろの「31.1」のような小数や「40万」は総合力なので無視
- want: 求める倍率（募集する人に求める最低の倍率）。「募:200↑」「求２００↑」「募）240％」の数字
- closed: 締め切っていれば true（〆、締め、埋まりました、満員、募集終了 など）。それ以外は false
ハッシュタグ「#プロセカ募集」の「募」は求める倍率ではありません。`;

const AI_EXAMPLES = [
  ["ベテラン　ロスエン5回@/1 あと1人！ 🔑37909  主:214  31.1 募:200↑  途中抜け❌ #プロセカ募集　#プロセカ協力",
    { room: "37909", left: 1, times: 5, host: 214, want: 200, closed: false }],
  ["ロスエン 周回 あと2人です 🗝【 13914  】 主  250 43.7 募  230% 途中抜け○ #プロセカ募集",
    { room: "13914", left: 2, times: null, host: 250, want: 230, closed: false }],
  ["ロスエン火消し5回 @4名 主264% 40万 募240%⬆️  🗝️44545 〆ました #プロセカ募集",
    { room: "44545", left: 4, times: 5, host: 264, want: 240, closed: true }]
];

const AI_SCHEMA = {
  type: "object",
  properties: {
    room: { type: ["string", "null"] },
    left: { type: ["integer", "null"] },
    times: { type: ["integer", "null"] },
    host: { type: ["integer", "null"] },
    want: { type: ["integer", "null"] },
    closed: { type: "boolean" }
  },
  required: ["room", "left", "times", "host", "want", "closed"]
};

const OLLAMA_URL = "http://127.0.0.1:11434";

const ai = {
  enabled: false,
  engine: null,       // "ollama"（PCに入れた Ollama）/ "chrome"（Chrome 内蔵）
  model: "",          // Ollama のモデル名
  think: false,       // モデルが考える機能を持つか（持つなら切る）
  state: "none",      // none / unavailable / downloadable / downloading / available / error
  progress: 0,
  error: "",
  base: null,         // Chrome 内蔵AI の、例を覚えさせたセッション
  cache: {},          // 本文 → 読み取り結果
  queue: [],
  running: false,
  onChange: () => {}, // 状態や結果が変わったら呼ぶ（小窓の再表示）

  async init(enabled, opt = {}) {
    this.enabled = !!enabled;
    this.url = (opt.ollamaUrl || OLLAMA_URL).replace(/\/$/, "");
    this.wantModel = opt.ollamaModel || "";
    const { aiCache = {} } = await chrome.storage.local.get("aiCache");
    this.cache = aiCache;
    if (this.enabled) await this.checkState();
  },

  // Ollama が動いていればそれを、なければ Chrome 内蔵AI を使う
  async checkState() {
    this.error = "";
    if (await this.findOllama()) { this.engine = "ollama"; this.state = "available"; return this.state; }
    this.engine = "chrome";
    if (typeof LanguageModel === "undefined") { this.state = "unavailable"; return this.state; }
    try {
      this.state = await LanguageModel.availability(AI_LANG);
    } catch (e) {
      console.warn("AIの確認に失敗", e);
      this.state = "unavailable";
    }
    return this.state;
  },

  async ollama(path, body) {
    const r = await chrome.runtime.sendMessage({ type: "ollama", url: this.url + path, body });
    if (!r || !r.ok) throw new Error(r ? r.error || `Ollama HTTP ${r.status} ${String(r.text || "").slice(0, 100)}` : "裏側から応答がありません");
    return JSON.parse(r.text);
  },

  // 文章を作れるモデルを探す（setting.json の ollamaModel があればそれ）
  async findOllama() {
    try {
      const { models = [] } = await this.ollama("/api/tags");
      const usable = models.filter(m => !m.capabilities || m.capabilities.includes("completion"))
        .filter(m => !/embed/i.test(m.name));
      const m = usable.find(x => x.name === this.wantModel || x.name === this.wantModel + ":latest") || usable[0];
      if (!m) { this.error = "Ollama に文章を作れるモデルが入っていません（例: ollama pull qwen3:8b）"; return false; }
      this.model = m.name;
      this.think = !!(m.capabilities && m.capabilities.includes("thinking"));
      return true;
    } catch (e) {
      return false;
    }
  },

  // Chrome 内蔵AI のセッションを作る。初回はモデルのダウンロードが始まる（ボタンを押したときに呼ぶ）
  async prepare() {
    if (this.engine === "ollama") return null;
    if (this.base) return this.base;
    if (typeof LanguageModel === "undefined") throw new Error("このブラウザでは内蔵AIが使えません");
    const self = this;
    this.base = await LanguageModel.create({
      ...AI_LANG,
      temperature: 0.2,
      topK: 1,
      initialPrompts: [
        { role: "system", content: AI_SYSTEM },
        ...exampleMessages()
      ],
      monitor(m) {
        m.addEventListener("downloadprogress", ev => {
          self.state = "downloading";
          self.progress = ev.loaded;
          self.onChange();
        });
      }
    });
    this.state = "available";
    this.onChange();
    return this.base;
  },

  // 1件読む。JSON の文字列を返す
  async ask(text) {
    if (this.engine === "ollama") {
      const body = {
        model: this.model,
        messages: [{ role: "system", content: AI_SYSTEM }, ...exampleMessages(), { role: "user", content: text }],
        stream: false,
        format: AI_SCHEMA,
        keep_alive: "15m",
        options: { temperature: 0 }
      };
      if (this.think) body.think = false;
      const r = await this.ollama("/api/chat", body);
      return r.message && r.message.content;
    }
    const base = await this.prepare();
    const s = await base.clone();
    try { return await s.prompt(text, { responseConstraint: AI_SCHEMA }); }
    finally { s.destroy(); }
  },

  key(e) {
    return toHalf((e.displayText || "").replace(/\tSTART\t|\tEND\t/g, "")).replace(/\s+/g, " ").trim();
  },

  get(e) {
    return this.enabled ? this.cache[this.key(e)] || null : null;
  },

  // まだ読んでいない投稿を順番待ちに入れる（先に渡したものから読む）
  request(entries) {
    if (!this.enabled || this.state !== "available") return;
    for (const e of entries) {
      const k = this.key(e);
      if (k && !this.cache[k] && !this.queue.includes(k)) this.queue.push(k);
    }
    this.onChange();
    this.run();
  },

  async run() {
    if (this.running) return;
    this.running = true;
    let fails = 0;
    try {
      let dirty = 0;
      while (this.queue.length && this.enabled) {
        const k = this.queue[0];
        if (!this.cache[k]) {
          try {
            this.cache[k] = cleanAi(JSON.parse(await this.ask(k)));
            fails = 0;
          } catch (e) {
            console.warn("AIの読み取りに失敗", e);
            // 続けて失敗するならAI自体が動いていない
            if (++fails >= 3) throw e;
            this.cache[k] = { failed: true };
          }
        }
        this.queue.shift();
        this.onChange();
        if (++dirty >= 3) { await this.save(); dirty = 0; }
      }
      await this.save();
    } catch (e) {
      console.warn("AIが使えません", e);
      this.state = "error";
      this.error = String(e.message || e).slice(0, 120);
      this.queue = [];
      this.onChange();
    } finally {
      this.running = false;
    }
  },

  async save() {
    const keys = Object.keys(this.cache);
    if (keys.length > AI_CACHE_MAX) for (const k of keys.slice(0, keys.length - AI_CACHE_MAX)) delete this.cache[k];
    await chrome.storage.local.set({ aiCache: this.cache });
  }
};

function exampleMessages() {
  return AI_EXAMPLES.flatMap(([text, out]) => [
    { role: "user", content: text },
    { role: "assistant", content: JSON.stringify(out) }
  ]);
}

// AIの答えのおかしな値は捨てる（捨てた項目は正規表現の結果を使う）
function cleanAi(r) {
  const num = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  const room = r && r.room != null ? toHalf(String(r.room)).replace(/\D/g, "") : "";
  return {
    room: /^\d{5}$/.test(room) ? room : null,
    left: num(r && r.left, 1, 4),
    times: num(r && r.times, 1, 99),
    host: num(r && r.host, 100, 999),
    want: num(r && r.want, 100, 999),
    closed: !!(r && r.closed)
  };
}

// 正規表現の結果に、AIが読めた項目を上書きする
function mergeAi(info, r) {
  if (!r || r.failed) return info;
  const out = { ...info, ai: true };
  for (const k of ["room", "left", "times", "host", "want"]) {
    if (r[k] != null) out[k] = k === "left" ? r[k] : String(r[k]);
  }
  out.closed = info.closed || r.closed;
  return out;
}
