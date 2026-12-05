// ローカルAIで募集の本文を読み取る
// Ollama・OpenAI互換のAPI（LM Studio やクラウドのAIなど）・Chrome 内蔵AI（Gemini Nano）に対応
// どちらも使えない環境では何もしない（正規表現の読み取りだけで動く）

const AI_LANG = {
  expectedInputs: [{ type: "text", languages: ["ja"] }],
  expectedOutputs: [{ type: "text", languages: ["ja"] }]
};

const AI_CACHE_MAX = 400;
// 読み取る項目を変えたら上げる（古い結果は捨てて読み直す）
const AI_CACHE_VER = 2;

const AI_SYSTEM = `あなたはプロセカ（プロジェクトセカイ）の協力ライブ募集の投稿を読み取る係です。
投稿から次の項目を読み取り、JSONだけを返します。書かれていない項目は null にします。
- room: ルーム番号（5桁の数字の文字列）。🗝 や 🔑 の近くにあることが多い。全角数字は半角にする
- left: あと何人募集しているか（1〜4）。「あと1人」「@1」「@/1」「@ 2」「@4名」など。@の後の数字が2桁以上（例 @11, @/22）のときは最初の1桁
- times: 何回遊ぶか（「5回」「火消し3回」）。「周回」だけなら null
- host: 主（部屋を立てた人）の倍率。「主:214」「主 250」「主→224%」の数字。後ろの「31.1」のような小数や「40万」は総合力なので無視
- want: 求める倍率（募集する人に求める最低の倍率）。「募:200↑」「求２００↑」「募）240％」の数字
- closed: 締め切っていれば true（〆、締め、埋まりました、満員、募集終了 など）。それ以外は false
- notes: 参加の条件を短いタグにした配列（最大4つ、1つ8文字まで）。例 "途中抜けNG" "途中抜けOK" "SFゆる" "SFあり" "待てる方" "スタンプ同じ" "ベテラン" "火消し" "周回"。なければ空の配列
ハッシュタグ「#プロセカ募集」の「募」は求める倍率ではありません。`;

const AI_EXAMPLES = [
  ["ベテラン　ロスエン5回@/1 あと1人！ 🔑37909  主:214  31.1 募:200↑  途中抜け❌ #プロセカ募集　#プロセカ協力",
    { room: "37909", left: 1, times: 5, host: 214, want: 200, closed: false, notes: ["ベテラン", "途中抜けNG"] }],
  ["ロスエン 周回 あと2人です 🗝【 13914  】 主  250 43.7 募  230% 途中抜け○ #プロセカ募集",
    { room: "13914", left: 2, times: null, host: 250, want: 230, closed: false, notes: ["周回", "途中抜けOK"] }],
  ["ロスエン火消し5回 @4名 主264% 40万 募240%⬆️  🗝️44545 〆ました #プロセカ募集",
    { room: "44545", left: 4, times: 5, host: 264, want: 240, closed: true, notes: ["火消し"] }]
];

const AI_SCHEMA = {
  type: "object",
  properties: {
    room: { type: ["string", "null"] },
    left: { type: ["integer", "null"] },
    times: { type: ["integer", "null"] },
    host: { type: ["integer", "null"] },
    want: { type: ["integer", "null"] },
    closed: { type: "boolean" },
    notes: { type: "array", items: { type: "string" }, maxItems: 4 }
  },
  required: ["room", "left", "times", "host", "want", "closed", "notes"]
};

const OLLAMA_URL = "http://127.0.0.1:11434";

// 「自動」で探す、OpenAI 互換の API を持つローカルAIアプリ
const LOCAL_OPENAI = [
  { name: "LM Studio", url: "http://127.0.0.1:1234/v1" },
  { name: "Jan", url: "http://127.0.0.1:1337/v1" },
  { name: "llama.cpp", url: "http://127.0.0.1:8080/v1" },
  { name: "KoboldCpp", url: "http://127.0.0.1:5001/v1" },
  { name: "text-generation-webui", url: "http://127.0.0.1:5000/v1" }
];

const ENGINE_NAME = { ollama: "Ollama", openai: "OpenAI互換", chrome: "Chrome内蔵AI" };

const ai = {
  enabled: false,
  mode: "auto",       // 選んだ種類：auto / ollama / openai / chrome
  engine: null,       // 実際に使っている種類：ollama / openai / chrome
  label: "",          // 表示用の名前（例: LM Studio）
  model: "",
  think: false,       // Ollama のモデルが考える機能を持つか（持つなら切る）
  noFormat: false,    // OpenAI互換で、JSON の形の指定を受け付けないAIか
  state: "none",      // none / unavailable / downloadable / downloading / available / error
  progress: 0,
  error: "",
  base: null,         // Chrome 内蔵AI の、例を覚えさせたセッション
  cache: {},          // 本文 → 読み取り結果
  queue: [],
  running: false,
  onChange: () => {}, // 状態や結果が変わったら呼ぶ（小窓の再表示）

  // probe=false なら保存済みの結果を読むだけで、AIは探さない（裏側の定期チェック用）
  async init(enabled, opt = {}, probe = true) {
    this.enabled = !!enabled;
    this.configure(opt);
    const { aiCache = {}, aiCacheVer } = await chrome.storage.local.get(["aiCache", "aiCacheVer"]);
    this.cache = aiCacheVer === AI_CACHE_VER ? aiCache : {};
    if (this.enabled && probe) await this.checkState();
  },

  // 設定（setting.json と小窓で変えた内容）を取り込む
  configure(opt) {
    this.mode = opt.aiEngine || "auto";
    this.ollamaUrl = (opt.ollamaUrl || OLLAMA_URL).replace(/\/+$/, "");
    this.ollamaModel = opt.ollamaModel || "";
    this.aiUrl = String(opt.aiUrl || "").trim().replace(/\/+$/, "");
    this.aiModel = String(opt.aiModel || "").trim();
    this.aiKey = String(opt.aiKey || "").trim();
    this.base = null;
    this.noFormat = false;
    this.noReason = false;
  },

  // 選んだ種類のAIを探す。「自動」は Ollama → ローカルのOpenAI互換アプリ → Chrome内蔵 の順
  async checkState() {
    this.error = "";
    this.state = "unavailable";
    const m = this.mode;
    if (m === "ollama" || m === "auto") {
      if (await this.findOllama()) return this.use("ollama", "Ollama");
      if (m === "ollama") { this.error = this.error || `Ollama（${this.ollamaUrl}）が見つかりません。起動しているか確認してください`; return this.state; }
    }
    if (m === "openai") {
      if (!this.aiUrl) { this.error = "接続先のURLを入れてください"; return this.state; }
      if (await this.findOpenAI(this.aiUrl, this.aiKey, true)) return this.use("openai", hostLabel(this.aiUrl));
      return this.state;
    }
    if (m === "auto") {
      for (const app of LOCAL_OPENAI) {
        if (await this.findOpenAI(app.url, "", false)) { this.aiUrl = app.url; this.aiKey = ""; return this.use("openai", app.name); }
      }
    }
    if (m === "chrome" || m === "auto") {
      this.engine = "chrome";
      this.label = "Chrome内蔵AI";
      if (typeof LanguageModel === "undefined") {
        if (m === "chrome") this.error = "このブラウザには内蔵AIがありません（Google Chrome 138以降が必要）";
        return this.state;
      }
      try {
        this.state = await LanguageModel.availability(AI_LANG);
      } catch (e) {
        console.warn("AIの確認に失敗", e);
      }
    }
    return this.state;
  },

  use(engine, label) {
    this.engine = engine;
    this.label = label;
    this.state = "available";
    return this.state;
  },

  // 裏側（background.js）に通信してもらう
  async call(url, body, headers) {
    const r = await chrome.runtime.sendMessage({ type: "aiFetch", url, body, headers });
    if (!r) throw new Error("裏側から応答がありません");
    if (!r.ok) {
      const err = new Error(r.error || `HTTP ${r.status} ${String(r.text || "").slice(0, 120)}`);
      err.status = r.status;
      throw err;
    }
    return JSON.parse(r.text);
  },

  // 文章を作れるモデルを探す（ollamaModel の指定があればそれ）
  async findOllama() {
    try {
      const { models = [] } = await this.call(this.ollamaUrl + "/api/tags");
      const usable = models.filter(m => !m.capabilities || m.capabilities.includes("completion"))
        .filter(m => !/embed/i.test(m.name));
      const m = usable.find(x => x.name === this.ollamaModel || x.name === this.ollamaModel + ":latest") || usable[0];
      if (!m) { this.error = "Ollama に文章を作れるモデルが入っていません（例: ollama pull qwen3:8b）"; return false; }
      this.model = m.name;
      this.think = !!(m.capabilities && m.capabilities.includes("thinking"));
      return true;
    } catch (e) {
      return false;
    }
  },

  // OpenAI 互換の API（/models があるか）を確かめて、モデルを決める
  async findOpenAI(url, key, report) {
    try {
      const r = await this.call(url + "/models", null, authHeader(key));
      const list = (Array.isArray(r.data) ? r.data : Array.isArray(r.models) ? r.models : null);
      if (!list) throw new Error("OpenAI互換のAPIではないようです");
      const ids = list.map(m => String(m.id || m.name || "").replace(/^models\//, "")).filter(Boolean)
        .filter(id => !/embed|whisper|tts|dall-e|image|audio|moderation|rerank/i.test(id));
      const want = this.mode === "openai" ? this.aiModel : "";
      if (want) this.model = want;
      else if (ids.length) this.model = ids[0];
      else { if (report) this.error = "モデル名を入れてください"; return false; }
      return true;
    } catch (e) {
      // /models がないサービスでも、モデル名が入っていれば使ってみる
      if (report && this.aiModel && (e.status === 404 || e.status === 405)) { this.model = this.aiModel; return true; }
      if (report) this.error = e.status === 401 || e.status === 403 ? "APIキーが違うか、足りません" : String(e.message || e).slice(0, 120);
      return false;
    }
  },

  // Chrome 内蔵AI のセッションを作る。初回はモデルのダウンロードが始まる（ボタンを押したときに呼ぶ）
  async prepare() {
    if (this.engine !== "chrome") return null;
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
    const messages = [{ role: "system", content: AI_SYSTEM }, ...exampleMessages(), { role: "user", content: text }];
    if (this.engine === "ollama") {
      const body = { model: this.model, messages, stream: false, format: AI_SCHEMA, keep_alive: "15m", options: { temperature: 0 } };
      if (this.think) body.think = false;
      const r = await this.call(this.ollamaUrl + "/api/chat", body);
      return r.message && r.message.content;
    }
    if (this.engine === "openai") {
      const body = { model: this.model, messages, temperature: 0, stream: false };
      if (!this.noFormat) body.response_format = { type: "json_schema", json_schema: { name: "post", schema: AI_SCHEMA } };
      // PCの中のAIでは、考える機能を切る（qwen3 などは切らないと1件に何分もかかる）
      if (!this.noReason && isLocalUrl(this.aiUrl)) body.reasoning_effort = "none";
      let r;
      for (;;) {
        try {
          r = await this.call(this.aiUrl + "/chat/completions", body, authHeader(this.aiKey));
          break;
        } catch (e) {
          // 対応していない指定があれば、外してやり直す
          if (e.status !== 400 && e.status !== 422) throw e;
          if (body.reasoning_effort) { this.noReason = true; delete body.reasoning_effort; continue; }
          if (body.response_format) { this.noFormat = true; delete body.response_format; continue; }
          throw e;
        }
      }
      const c = r.choices && r.choices[0] && r.choices[0].message;
      return pickJson(c && c.content);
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
    await chrome.storage.local.set({ aiCache: this.cache, aiCacheVer: AI_CACHE_VER });
  }
};

function authHeader(key) {
  return key ? { Authorization: `Bearer ${key}` } : {};
}

function isLocalUrl(url) {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url);
}

function hostLabel(url) {
  try { return new URL(url).host; } catch { return "OpenAI互換"; }
}

// 返事から JSON の部分だけ取り出す（考えている部分や前後の文は捨てる）
function pickJson(text) {
  const t = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AIの返事にJSONがありません");
  return m[0];
}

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
    closed: !!(r && r.closed),
    notes: Array.isArray(r && r.notes)
      ? [...new Set(r.notes.map(x => String(x).trim()).filter(x => x && x.length <= 10))].slice(0, 4)
      : []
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
  if (r.notes && r.notes.length) out.notes = r.notes;
  return out;
}
