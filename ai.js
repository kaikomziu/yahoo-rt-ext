// Chrome 内蔵のローカルAI（Gemini Nano / Prompt API）で募集の本文を読み取る
// 使えない環境では何もしない（正規表現の読み取りだけで動く）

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

const ai = {
  enabled: false,
  state: "none",      // none / unavailable / downloadable / downloading / available / error
  progress: 0,
  base: null,         // 例を覚えさせたセッション（投稿ごとに複製して使う）
  cache: {},          // 本文 → 読み取り結果
  queue: [],
  running: false,
  onChange: () => {}, // 状態や結果が変わったら呼ぶ（小窓の再表示）

  supported() {
    return typeof LanguageModel !== "undefined";
  },

  async init(enabled) {
    this.enabled = !!enabled;
    const { aiCache = {} } = await chrome.storage.local.get("aiCache");
    this.cache = aiCache;
    await this.checkState();
  },

  async checkState() {
    if (!this.supported()) { this.state = "unavailable"; return this.state; }
    try {
      this.state = await LanguageModel.availability(AI_LANG);
    } catch (e) {
      console.warn("AIの確認に失敗", e);
      this.state = "unavailable";
    }
    return this.state;
  },

  // セッションを作る。初回はモデルのダウンロードが始まる（ボタンを押したときに呼ぶ）
  async prepare() {
    if (this.base) return this.base;
    if (!this.supported()) throw new Error("このChromeではローカルAIが使えません");
    const self = this;
    this.base = await LanguageModel.create({
      ...AI_LANG,
      temperature: 0.2,
      topK: 1,
      initialPrompts: [
        { role: "system", content: AI_SYSTEM },
        ...AI_EXAMPLES.flatMap(([text, out]) => [
          { role: "user", content: text },
          { role: "assistant", content: JSON.stringify(out) }
        ])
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

  key(e) {
    return toHalf((e.displayText || "").replace(/\tSTART\t|\tEND\t/g, "")).replace(/\s+/g, " ").trim();
  },

  get(e) {
    return this.enabled ? this.cache[this.key(e)] || null : null;
  },

  // まだ読んでいない投稿を順番待ちに入れる
  request(entries) {
    if (!this.enabled || this.state !== "available") return;
    for (const e of entries) {
      const k = this.key(e);
      if (k && !this.cache[k] && !this.queue.includes(k)) this.queue.push(k);
    }
    this.run();
  },

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      const base = await this.prepare();
      let dirty = 0;
      while (this.queue.length && this.enabled) {
        const k = this.queue.shift();
        if (this.cache[k]) continue;
        try {
          const s = await base.clone();
          const out = await s.prompt(k, { responseConstraint: AI_SCHEMA });
          s.destroy();
          this.cache[k] = cleanAi(JSON.parse(out));
        } catch (e) {
          console.warn("AIの読み取りに失敗", e);
          this.cache[k] = { failed: true };
        }
        this.onChange();
        if (++dirty >= 3) { await this.save(); dirty = 0; }
      }
      await this.save();
    } catch (e) {
      console.warn("AIが使えません", e);
      this.state = "error";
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
