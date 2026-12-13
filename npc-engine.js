// npc-engine.js
// 텍스트 MUD용 NPC 대화 엔진. DOM에 의존하지 않으므로 게임 코드에서 그대로 import 해 쓸 수 있다.
//
//   import { NpcEngine } from "./npc-engine.js";
//   const npc = new NpcEngine({ onProgress: p => console.log(p.text) });
//   await npc.load("Qwen3.5-0.8B-q4f16_1-MLC");
//   npc.setContext(npcConfig, sceneConfig);
//   const r = await npc.say("안녕하세요", { onToken: t => ... });
//   r.text, r.actions

export const WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm";

// 폰에서도 돌아갈 만한 모델 (q4f16 기준 VRAM). f16 미지원 기기는 q4f32로 자동 전환.
// 한국어 품질 때문에 Gemma 계열만 쓴다.
export const MODELS = [
  { id: "gemma3-1b-it-q4f16_1-MLC", label: "Gemma 3 1B · 기본, 폰용 (0.7GB)" },
  { id: "gemma-2-2b-it-q4f16_1-MLC", label: "Gemma 2 2B · 중간 (1.9GB)" },
  { id: "gemma-4-E2B-it-q4f16_1-MLC", label: "Gemma 4 E2B · 한국어 최고, 고사양 (3.4GB)" },
];

const list = (v) => (Array.isArray(v) ? v : v ? String(v).split("\n") : []).map((s) => String(s).trim()).filter(Boolean);
const line = (label, v) => (v && String(v).trim() ? `- ${label}: ${String(v).trim()}` : "");
const block = (title, rows) => {
  const body = rows.filter(Boolean);
  return body.length ? `[${title}]\n${body.join("\n")}` : "";
};

// 한국어 조사: 받침 유무에 따라 고른다. josa("브람", "으로", "로") → "브람으로"
function josa(word, withFinal, without) {
  const c = String(word).trim().slice(-1).charCodeAt(0);
  if (c < 0xac00 || c > 0xd7a3) return word + without;
  const fin = (c - 0xac00) % 28;
  // ㄹ 받침은 '로'를 쓴다
  if (withFinal === "으로" && fin === 8) return word + "로";
  return word + (fin ? withFinal : without);
}

// 작은 모델은 긴 지시를 잘 못 따르므로 짧고 구체적으로 만든다.
export function buildSystemPrompt(npc = {}, scene = {}) {
  const name = npc.name || "NPC";
  const player = scene.playerName || "모험가";
  const actions = Array.isArray(npc.actions) ? npc.actions.filter((a) => a && a.id) : [];

  const parts = [
    `너는 텍스트 머드 게임 속 인물 "${name}"이다. 지금부터 오직 ${josa(name, "으로", "로")}서 ${player}에게 말한다.`,
    block("인물", [
      line("역할", npc.role),
      line("나이/외모", npc.appearance),
      line("성격", npc.personality),
      line("말투", npc.speechStyle),
      line("배경", npc.background),
      line("목표", npc.goals),
      line(`${josa(player, "을", "를")} 대하는 태도`, npc.attitude),
    ]),
    block("알고 있는 것", list(npc.knowledge).map((s) => `- ${s}`)),
    block("비밀 (함부로 말하지 않는다)", list(npc.secrets).map((s) => `- ${s}`)),
    block("현재 장면", [
      line("장소", scene.location),
      line("시간", scene.time),
      line("날씨", scene.weather),
      line("묘사", scene.description),
      line("함께 있는 인물", list(scene.present).join(", ")),
      line("주변 물건", list(scene.items).join(", ")),
      line(`${player}`, scene.playerDescription),
      ...list(scene.recentEvents).map((s) => `- 방금 일어난 일: ${s}`),
    ]),
    block("말투 예시", list(npc.sampleLines).map((s) => `${name}: ${s}`)),
    block("규칙", [
      `1. 한국어로, ${npc.maxSentences || 3}문장 이내로 짧게 말한다.`,
      `2. ${name}의 대사와 짧은 몸짓만 쓴다. 몸짓은 *별표* 안에 쓴다.`,
      `3. ${player}의 행동이나 대사를 대신 쓰지 않는다.`,
      `4. 위에 없는 사실은 지어내지 말고, ${name}답게 모른다고 하거나 얼버무린다.`,
      `5. AI, 모델, 게임 시스템에 대해서는 말하지 않는다. 늘 ${josa(name, "으로", "로")} 남는다.`,
      `6. 같은 단어나 감탄사를 문장 끝마다 붙이는 말버릇을 만들지 않는다. 말투 예시를 그대로 베끼지 않는다.`,
      list(npc.rules).length ? list(npc.rules).map((r, i) => `${i + 7}. ${r}`).join("\n") : "",
    ]),
    actions.length
      ? block("행동", [
          `아래 행동을 실제로 할 때만 대답 맨 끝에 [[행동ID]]를 붙인다. 하지 않으면 붙이지 않는다.`,
          ...actions.map((a) => `- [[${a.id}]] ${a.desc || ""}`.trim()),
        ])
      : "",
  ];
  return parts.filter(Boolean).join("\n\n");
}

// 게임 쪽이 쓸 수 있게 응답을 정리한다: 생각 블록, 이름 접두어, 다음 턴 흉내 제거 + 행동 태그 추출
export function cleanReply(raw, npc = {}, scene = {}) {
  let t = String(raw || "");
  t = t.replace(/<think>[\s\S]*?(<\/think>|$)/g, "");
  const name = (npc.name || "").trim();
  const player = (scene.playerName || "모험가").trim();
  // 모델이 플레이어 대사까지 이어 쓰면 그 지점에서 자른다
  const cut = [`\n${player}:`, `\n${player} :`, "\n플레이어:", "\n[상황]", "\nUser:", "\nuser:"];
  for (const c of cut) {
    const i = t.indexOf(c);
    if (i > 0) t = t.slice(0, i);
  }
  if (name) t = t.replace(new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:：]\\s*`), "");
  const actions = [];
  t = t.replace(/\[\[\s*([\w가-힣:.-]+)\s*\]\]/g, (_, id) => {
    actions.push(id);
    return "";
  });
  const known = new Set((npc.actions || []).map((a) => a.id));
  return {
    text: t.replace(/\n{3,}/g, "\n\n").trim(),
    actions: known.size ? actions.filter((a) => known.has(a)) : actions,
  };
}

// 작은 모델이 문장마다 같은 단어("닻!" 같은)를 붙이는 말버릇을 걸러낸다.
// 한 대답 안에서 2개 이상의 문장이 같은 짧은 끝말로 끝나면 말버릇으로 보고 지운다.
// 한 번 걸린 말버릇은 tics에 기억해 두고 이후 대답에서도 지운다.
const TIC_RE = /([\s,]+)([가-힣a-zA-Z]{1,3})([!?~.…]+)(?=\s|$)/g;
export function stripTics(text, tics = new Set()) {
  const found = new Map();
  for (const m of text.matchAll(TIC_RE)) found.set(m[2], (found.get(m[2]) || 0) + 1);
  // 서술어(좋아, 그렇군, 알았다 …)처럼 문장 끝에 오는 게 자연스러운 말은 말버릇으로 보지 않는다
  const PRED = /[다요네지아어군게나까야죠라자니고해래데걸가오]$/;
  for (const [w, n] of found) if (n >= 2 && !PRED.test(w)) tics.add(w);
  if (!tics.size) return text;
  const out = text.replace(TIC_RE, (all, sp, w, p) => (tics.has(w) ? p.replace(/[~…]/g, "") : all));
  return out.replace(/\s+([!?.])/g, "$1").replace(/([!?.])[!?.]+/g, "$1").trim();
}

// 테스트·UI 개발용 가짜 엔진 (?mock=1)
function createMockEngine() {
  return {
    async reload() {},
    async interruptGenerate() { this._stop = true; },
    async resetChat() {},
    chat: {
      completions: {
        create: async (req) => {
          const last = req.messages[req.messages.length - 1].content;
          const reply = `*잠시 생각한다* "${last.slice(0, 20)}"라... 그건 나도 잘 모르겠군. [[give_room_key]]`;
          return (async function* () {
            for (const ch of reply) {
              await new Promise((r) => setTimeout(r, 12));
              yield { choices: [{ delta: { content: ch } }] };
            }
          })();
        },
      },
    },
  };
}

export class NpcEngine {
  constructor({ onProgress, mock = false, contextWindow = 4096 } = {}) {
    this.onProgress = onProgress || (() => {});
    this.mock = mock;
    this.contextWindow = contextWindow;
    this.engine = null;
    this.modelId = null;
    this.npc = {};
    this.scene = {};
    this.history = []; // {role:'user'|'assistant', content}
    this.tics = new Set(); // 걸러낸 말버릇
    this.gen = { temperature: 0.7, top_p: 0.9, max_tokens: 180, repetition_penalty: 1.1 };
  }

  static async checkSupport() {
    if (!("gpu" in navigator)) return { ok: false, reason: "이 브라우저는 WebGPU를 지원하지 않습니다." };
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return { ok: false, reason: "WebGPU 어댑터를 찾지 못했습니다." };
      return { ok: true, f16: adapter.features.has("shader-f16") };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }

  // custom: { model: "https://huggingface.co/<계정>/<MLC 가중치>", model_lib: "https://.../xxx-webgpu.wasm" }
  // mlc_llm으로 직접 컴파일한 모델(예: Kanana nano)을 쓸 때 넘긴다.
  // 브라우저 캐시(IndexedDB)에 모델이 이미 있는지. 있으면 페이지를 열 때 바로 불러와도 된다.
  static async isCached(modelId) {
    try {
      const support = await NpcEngine.checkSupport();
      if (!support.ok) return false;
      const id = support.f16 ? modelId : modelId.replace("q4f16_1", "q4f32_1");
      const webllm = await import(WEBLLM_URL);
      return await webllm.hasModelInCache(id, { ...webllm.prebuiltAppConfig, cacheBackend: "indexeddb" });
    } catch {
      return false;
    }
  }

  // 불러오기는 한 번에 하나만. 동시에 두 번 부르면(자동 불러오기 + 버튼 등) 엔진이 둘 생겨
  // 폰 GPU 메모리가 터지고 mapAsync AbortError가 난다. 같은 모델이 이미 불러오는 중이면 그걸 기다린다.
  load(modelId, custom) {
    if (this._loading && this._loadingId === modelId) return this._loading;
    const prev = this._loading || Promise.resolve();
    const run = prev.catch(() => {}).then(() => this._load(modelId, custom));
    this._loading = run;
    this._loadingId = modelId;
    const done = () => { if (this._loading === run) { this._loading = null; this._loadingId = null; } };
    run.then(done, done);
    return run;
  }

  async _load(modelId, custom) {
    if (this.lastLoad?.modelId === modelId && this.engine && !this._broken) return this.modelId;
    if (this.mock) {
      this.engine = createMockEngine();
      this.modelId = modelId + " (mock)";
      this.onProgress({ progress: 1, text: "모의 엔진 준비 완료" });
      return this.modelId;
    }
    const support = await NpcEngine.checkSupport();
    if (!support.ok) throw new Error(support.reason);
    let id = modelId;
    if (!support.f16 && !custom) id = id.replace("q4f16_1", "q4f32_1");
    const webllm = await import(WEBLLM_URL);
    const appConfig = { ...webllm.prebuiltAppConfig, cacheBackend: "indexeddb" };
    if (custom) {
      appConfig.model_list = [
        ...appConfig.model_list.filter((m) => m.model_id !== id),
        { model_id: id, model: custom.model, model_lib: custom.model_lib, overrides: { context_window_size: this.contextWindow } },
      ];
    }
    const progress = (p) => this.onProgress({ progress: p.progress, text: p.text });
    if (!this.engine) {
      const worker = new Worker(new URL("./worker.js?v=20261213-0804", import.meta.url), { type: "module" });
      this.worker = worker;
      this.engine = await webllm.CreateWebWorkerMLCEngine(worker, id, {
        initProgressCallback: progress,
        appConfig,
      });
    } else {
      this.engine.setInitProgressCallback?.(progress);
      this.engine.setAppConfig?.(appConfig);
      await this.engine.reload(id);
    }
    // 워밍업: 첫 생성 때 GPU 셰이더 컴파일이 몰려 첫 대답이 수십 초 걸리는 것을
    // 불러오기 단계에서 미리 치른다. 한 토큰만 만들고 대화 상태는 비운다.
    this.onProgress({ progress: 1, text: "GPU 준비 중… (첫 대답을 빠르게 하려고 한 번 미리 돌립니다)" });
    try {
      await this.engine.chat.completions.create({
        messages: [{ role: "system", content: "짧게 답한다." }, { role: "user", content: "안녕" }],
        max_tokens: 2,
        stream: false,
      });
    } catch (e) {
      console.warn("warm-up failed", e);
    }
    this.modelId = id;
    this._broken = false;
    this.lastLoad = { modelId, custom }; // 성공한 것만 기억해 복구에 쓴다
    return id;
  }

  setContext(npc, scene, { reset = false } = {}) {
    // 다른 NPC로 바뀌었을 때만 대화 기록을 비운다 (설정 문구 수정은 기록 유지)
    const key = (n) => (n && (n.id || n.name)) || "";
    const changedNpc = key(npc) !== key(this.npc);
    this.npc = npc || {};
    this.scene = scene || {};
    if (reset || changedNpc) this.reset();
  }

  reset() {
    this.history = [];
    this.tics = new Set();
  }

  // 게임 측 서술(예: "경비병이 문을 두드린다")을 대화에 끼워 넣는다
  narrate(text) {
    this.history.push({ role: "user", content: `[상황] ${text}` });
  }

  systemPrompt() {
    return buildSystemPrompt(this.npc, this.scene);
  }

  // 컨텍스트 창(기본 4096 토큰)에 맞게 오래된 대화를 버린다. 한국어는 대략 1글자 ≈ 1토큰으로 보수적으로 잡는다.
  buildMessages() {
    const sys = this.systemPrompt();
    let budget = this.contextWindow - this.gen.max_tokens - sys.length - 200;
    const kept = [];
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (!m.content.trim()) continue;
      budget -= m.content.length + 8;
      if (budget < 0) break;
      kept.unshift(m);
    }
    while (kept.length && kept[0].role !== "user") kept.shift();
    // 연속된 user 메시지(서술 + 대사)는 하나로 합쳐야 채팅 템플릿이 깨지지 않는다
    const merged = [];
    for (const m of kept) {
      const prev = merged[merged.length - 1];
      if (prev && prev.role === m.role) prev.content += "\n" + m.content;
      else merged.push({ ...m });
    }
    return [{ role: "system", content: sys }, ...merged];
  }

  // 폰에서는 앱 전환·메모리 부족으로 GPU 연결이 끊기면 WebLLM이 모델을 내려 버린다.
  // 그러면 "Model not loaded" 오류가 나므로, 캐시에서 모델을 다시 불러와 한 번 더 시도한다.
  async recover() {
    if (!this.lastLoad || this.mock) throw new Error("모델이 아직 로드되지 않았습니다.");
    this.onProgress({ progress: 0, text: "GPU 연결이 끊겨 모델을 다시 불러오는 중… (캐시에서 읽음)" });
    try { this.worker?.terminate(); } catch {}
    this.engine = null;
    this.worker = null;
    this._broken = true;
    await this.load(this.lastLoad.modelId, this.lastLoad.custom);
    this.onProgress({ progress: 1, text: `${this.modelId} 다시 준비 완료` });
  }

  async say(text, { onToken } = {}) {
    if (this._loading) await this._loading.catch(() => {});
    if (!this.engine) throw new Error("모델이 아직 로드되지 않았습니다.");
    if (text && text.trim()) this.history.push({ role: "user", content: text.trim() });
    try {
      return await this.generate(onToken);
    } catch (e) {
      if (!/not loaded|device (was )?lost|DeviceLost|mapAsync|unmapped|Instance\.dispose/i.test(String(e?.message || e) + (e?.name || ""))) throw e;
      await this.recover();
      return await this.generate(onToken);
    }
  }

  async generate(onToken, retry = false) {
    const messages = this.buildMessages();
    const player = this.scene.playerName || "모험가";
    const req = {
      messages,
      stream: true,
      ...this.gen,
      stop: [`\n${player}:`, "\n플레이어:"],
    };
    // 다시 시도할 때는 조금 더 과감하게 뽑고 끊는 조건을 푼다
    if (retry) { req.temperature = 0.9; delete req.stop; }
    if (/qwen3/i.test(this.modelId || "")) req.extra_body = { enable_thinking: false };

    let raw = "";
    let finish = "";
    const chunks = await this.engine.chat.completions.create(req);
    for await (const c of chunks) {
      finish = c.choices?.[0]?.finish_reason || finish;
      const d = c.choices?.[0]?.delta?.content || "";
      if (!d) continue;
      raw += d;
      onToken?.(stripTics(cleanReply(raw, this.npc, this.scene).text, new Set(this.tics)));
    }
    const out = cleanReply(raw, this.npc, this.scene);
    out.text = stripTics(out.text, this.tics);
    console.debug("[npc] raw:", JSON.stringify(raw), "finish:", finish, "→", out);

    // 빈 대답은 대화 기록에 넣지 않는다. 빈 대답이 기록에 쌓이면 모델이 계속 빈 대답만 따라 한다.
    if (!out.text && !out.actions.length) {
      if (!retry) return this.generate(onToken, true);
      const last = this.history[this.history.length - 1];
      if (last?.role === "user") this.history.pop();
      return { ...out, raw, finish, empty: true };
    }
    this.history.push({ role: "assistant", content: out.text + (out.actions.length ? " " + out.actions.map((a) => `[[${a}]]`).join(" ") : "") });
    return { ...out, raw, finish };
  }

  async stop() {
    await this.engine?.interruptGenerate?.();
  }
}
