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
  // 일부 Android GPU(Adreno 등)에서 f16 계산 중 GPU가 끊기는 경우를 위한 f32 빌드
  { id: "gemma-2-2b-it-q4f32_1-MLC", label: "Gemma 2 2B · 폰 호환 f32 (2.5GB)" },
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

// 작은 모델은 길고 구조가 복잡한 지시를 잘 못 따른다. 짧은 문장 몇 줄로 만들고,
// 말투는 지시 대신 예시 대화(examples)로 보여 준다. 행동 태그는 쓸 때만 넣는다.
export function buildSystemPrompt(npc = {}, scene = {}, { actions: useActions = true } = {}) {
  const name = npc.name || "NPC";
  const player = scene.playerName || "모험가";
  const actions = useActions && Array.isArray(npc.actions) ? npc.actions.filter((a) => a && a.id) : [];
  const join = (v) => list(v).join(", ");
  const sent = (label, v) => (v && String(v).trim() ? `${label}: ${String(v).trim()}` : "");

  const lines = [
    `너는 ${josa(name, "이다", "다")}.${npc.role ? ` ${npc.role}.` : ""}${npc.appearance ? ` ${npc.appearance}.` : ""}`,
    sent("성격", npc.personality),
    sent("말투", npc.speechStyle),
    sent("배경", npc.background),
    sent("목표", npc.goals),
    sent(`${josa(player, "을", "를")} 대하는 태도`, npc.attitude),
    list(npc.knowledge).length ? `알고 있는 것: ${list(npc.knowledge).join(". ")}.` : "",
    list(npc.secrets).length ? `비밀(쉽게 말하지 않는다): ${list(npc.secrets).join(". ")}.` : "",
    "",
    // 장소·시간·날씨는 따로 이름표를 달아야 작은 모델이 "몇 시야?"에 시간 줄을 찾아 쓴다
    sent("지금 있는 곳", scene.location),
    sent("지금 시각", scene.time),
    sent("날씨", scene.weather),
    scene.description ? scene.description : "",
    list(scene.present).length ? `함께 있는 사람: ${join(scene.present)}.` : "",
    list(scene.items).length ? `주변 물건: ${join(scene.items)}.` : "",
    list(scene.recentEvents).length ? `방금 일어난 일: ${list(scene.recentEvents).join(". ")}.` : "",
    scene.playerDescription ? `${player}: ${scene.playerDescription}.` : "",
    "",
    `${player}의 말에 ${josa(name, "으로", "로")}서 한국어로 ${npc.maxSentences || 2}문장 이내로 짧게 대답한다. 따옴표는 쓰지 않는다. 몸짓은 *별표* 안에 짧게 쓴다. 모르는 것은 모른다고 한다.`,
    ...list(npc.rules),
    actions.length
      ? `행동을 실제로 할 때만 대답 끝에 태그를 붙인다: ${actions.map((a) => `[[${a.id}]]=${a.desc || a.id}`).join(", ")}. 그냥 대화할 때는 태그를 붙이지 않는다.`
      : "",
  ];
  // 예시 대화가 없을 때만 예시 대사를 프롬프트에 넣는다
  if (!examplePairs(npc).length && list(npc.sampleLines).length) lines.push(`말투 예시: ${list(npc.sampleLines).join(" / ")}`);
  return lines.filter((l, i, arr) => l !== "" || (arr[i - 1] !== "" && i > 0)).join("\n").trim();
}

// "플레이어 대사 => NPC 대답" 형식의 예시 대화
export function examplePairs(npc = {}) {
  return list(npc.examples)
    .map((l) => l.split("=>").map((x) => x.trim()))
    .filter((p) => p.length === 2 && p[0] && p[1]);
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
  // 작은 모델이 대사 전체를 따옴표로 감싸는 버릇을 지운다
  t = t.replace(/[“”"「」『』]/g, "");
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

// 폰 GPU가 끊기거나(메모리 부족, 앱 전환) WebLLM이 모델을 내렸을 때 나는 오류들
export function isGpuError(e) {
  const m = `${e?.name || ""} ${e?.message || e}`;
  return /not loaded|device (was )?lost|DeviceLost|mapAsync|unmapped|dispose|AbortError|GPU/i.test(m);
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
    // 반복 패널티는 쓰지 않는다. 한국어는 '다', '이', '.' 같은 토큰을 한 문장에도 여러 번 쓰는데,
    // 패널티를 걸면 이 토큰들이 깎여 '맄다', '닳' 같은 엉뚱한 글자가 나온다.
    this.gen = { temperature: 0.5, top_p: 0.9, max_tokens: 120, repetition_penalty: 1.0, frequency_penalty: 0, presence_penalty: 0 };
  }

  static async checkSupport() {
    if (!("gpu" in navigator)) return { ok: false, reason: "이 브라우저는 WebGPU를 지원하지 않습니다." };
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return { ok: false, reason: "WebGPU 어댑터를 찾지 못했습니다." };
      const i = adapter.info || {};
      const gpu = [i.vendor, i.architecture, i.description].filter(Boolean).join(" ") || "알 수 없는 GPU";
      const mb = Math.round((adapter.limits?.maxBufferSize || 0) / 1048576);
      const f16 = adapter.features.has("shader-f16");
      return { ok: true, f16, info: `${gpu} · f16 ${f16 ? "지원" : "미지원"} · 최대 버퍼 ${mb}MB` };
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

  // 엔진에 대한 모든 작업(불러오기, 대답 생성)은 이 줄에 세워 한 번에 하나씩만 돈다.
  // 불러오기와 생성이 겹치거나 두 번 불러오면 폰 GPU가 터져
  // mapAsync AbortError, "already been disposed" 같은 오류가 난다.
  _enqueue(fn) {
    const run = (this._q || Promise.resolve()).catch(() => {}).then(fn);
    this._q = run;
    return run;
  }

  load(modelId, custom) {
    return this._enqueue(() => this._loadWithRetry(modelId, custom));
  }

  async _loadWithRetry(modelId, custom) {
    if (this.engine && this.lastLoad?.modelId === modelId) return this.modelId;
    try {
      return await this._loadFresh(modelId, custom);
    } catch (e) {
      if (!isGpuError(e)) throw e;
      // f16 빌드에서 GPU가 끊겼고 같은 모델의 f32 빌드가 있으면 그걸로 한 번 더
      const f32 = modelId.replace("q4f16_1", "q4f32_1");
      const hasF32 = f32 !== modelId && (await this._hasPrebuilt(f32));
      this.onProgress({ progress: 0, text: hasF32 ? "f16 계산 중 GPU가 끊겨 f32 버전으로 다시 불러오는 중…" : "GPU 연결이 끊겨 처음부터 다시 불러오는 중…" });
      try {
        return await this._loadFresh(hasF32 ? f32 : modelId, custom, { keepId: modelId });
      } catch (e2) {
        const tip = /1b/i.test(modelId) ? " 모델 목록의 'Gemma 2 2B · 폰 호환 f32'를 골라 보세요." : " 다른 앱·탭을 닫고 다시 열어 보세요.";
        throw new Error(`이 기기 GPU에서 모델을 유지하지 못했습니다 (${this._stage || "불러오기"} 단계).${tip} [${e2.message || e2}]`);
      }
    }
  }

  async _hasPrebuilt(id) {
    try {
      const webllm = await import(WEBLLM_URL);
      return webllm.prebuiltAppConfig.model_list.some((m) => m.model_id === id);
    } catch {
      return false;
    }
  }

  _kill() {
    try { this.worker?.terminate(); } catch {}
    this.worker = null;
    this.engine = null;
  }

  // 늘 새 워커·새 엔진으로 불러온다. 끊긴 엔진을 reload로 되살리면 이미 해제된 GPU 객체를 다시 쓰게 된다.
  async _loadFresh(modelId, custom, { keepId } = {}) {
    this._kill();
    this._stage = "준비";
    if (this.mock) {
      this.engine = createMockEngine();
      this.modelId = modelId + " (mock)";
      this.lastLoad = { modelId, custom };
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
    // 폰에서는 컨텍스트 창을 2048로 줄여 KV 캐시 메모리를 아낀다
    const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || "");
    if (mobile) this.contextWindow = Math.min(this.contextWindow, 2048);
    const chatOpts = mobile && !/MLC-1k$/.test(id) ? { context_window_size: this.contextWindow } : undefined;
    this._stage = "모델 내려받기·GPU 올리기";
    const worker = new Worker(new URL("./worker.js?v=20261213-0833", import.meta.url), { type: "module" });
    this.worker = worker;
    const engine = await webllm.CreateWebWorkerMLCEngine(worker, id, {
      initProgressCallback: (p) => this.onProgress({ progress: p.progress, text: p.text }),
      appConfig,
    }, chatOpts);
    this._stage = "첫 계산(워밍업)";
    // 워밍업: 첫 생성 때 몰리는 GPU 셰이더 컴파일을 미리 끝낸다.
    // 여기서 실패하면 엔진이 이미 망가진 것이므로 오류를 그대로 올려 새로 불러오게 한다.
    this.onProgress({ progress: 1, text: "GPU 준비 중… (첫 대답을 빠르게 하려고 한 번 미리 돌립니다)" });
    await engine.chat.completions.create({
      messages: [{ role: "system", content: "짧게 답한다." }, { role: "user", content: "안녕" }],
      max_tokens: 2,
      stream: false,
    });
    this._stage = "";
    this.engine = engine;
    this.modelId = id;
    this.lastLoad = { modelId: keepId || modelId, custom };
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

  // 1B 모델은 행동 태그를 아무 때나 붙여서(인사에 열쇠 건네기 등) 끈다. 게임이 강제로 켜려면 useActions = true.
  get actionsOn() {
    if (typeof this.useActions === "boolean") return this.useActions;
    return !/(^|[^0-9.])1b|0\.\d+b/i.test(this.modelId || this.lastLoad?.modelId || "");
  }

  systemPrompt() {
    return buildSystemPrompt(this.npc, this.scene, { actions: this.actionsOn });
  }

  // 컨텍스트 창(기본 4096 토큰)에 맞게 오래된 대화를 버린다. 한국어는 대략 1글자 ≈ 1토큰으로 보수적으로 잡는다.
  buildMessages() {
    const sys = this.systemPrompt();
    const shotLen = examplePairs(this.npc).reduce((n, [u, a]) => n + u.length + a.length + 16, 0);
    let budget = this.contextWindow - this.gen.max_tokens - sys.length - shotLen - 200;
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
    // 예시 대화를 실제 대화 앞에 깐다: 작은 모델은 지시보다 예시를 훨씬 잘 따른다
    const shots = examplePairs(this.npc).flatMap(([u, a]) => [{ role: "user", content: u }, { role: "assistant", content: a }]);
    const msgs = [...shots, ...merged];
    // Gemma는 system 역할이 없다. 공식 템플릿처럼 첫 user 턴 앞에 붙인다.
    if (/gemma/i.test(this.modelId || "") && msgs.length && msgs[0].role === "user") {
      msgs[0] = { role: "user", content: `${sys}\n\n${msgs[0].content}` };
      return msgs;
    }
    return [{ role: "system", content: sys }, ...msgs];
  }

  // 대답 생성. GPU가 끊긴 오류면 새로 불러와 딱 한 번 다시 시도한다.
  say(text, { onToken } = {}) {
    const said = text && text.trim();
    // 같은 질문을 다시 하면 앞선 대답이 마음에 안 든 것이다. 예전 문답을 기록에서 빼야
    // 모델이 자기 예전 대답을 그대로 베끼지 않는다.
    if (said) {
      for (let i = this.history.length - 2; i >= 0; i--) {
        const h = this.history[i];
        if (h.role === "user" && h.content === said && this.history[i + 1]?.role === "assistant") this.history.splice(i, 2);
      }
      this.history.push({ role: "user", content: said });
    }
    const dropTurn = (e) => {
      // 실패한 대사는 기록에서 뺀다 (다음 대사와 엉겨 붙지 않게)
      const last = this.history[this.history.length - 1];
      if (said && last?.role === "user" && last.content === said) this.history.pop();
      throw e;
    };
    return this._enqueue(async () => {
      if (!this.engine) {
        if (!this.lastLoad) throw new Error("모델이 아직 로드되지 않았습니다.");
        await this._loadWithRetry(this.lastLoad.modelId, this.lastLoad.custom);
      }
      try {
        return await this.generate(onToken);
      } catch (e) {
        if (!isGpuError(e) || !this.lastLoad) throw e;
        this.onProgress({ progress: 0, text: "GPU 연결이 끊겨 모델을 다시 불러오는 중… (캐시에서 읽음)" });
        this._kill();
        await this._loadWithRetry(this.lastLoad.modelId, this.lastLoad.custom);
        this.onProgress({ progress: 1, text: `${this.modelId} 다시 준비 완료` });
        return await this.generate(onToken);
      }
    }).catch(dropTurn);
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
    if (!this.actionsOn) out.actions = [];
    console.debug("[npc] raw:", JSON.stringify(raw), "finish:", finish, "→", out);

    // 빈 대답은 대화 기록에 넣지 않는다. 빈 대답이 기록에 쌓이면 모델이 계속 빈 대답만 따라 한다.
    if (!out.text) {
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
