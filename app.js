import { NpcEngine, MODELS, buildSystemPrompt } from "./npc-engine.js?v=20261213-0813";
import { NPC_PRESETS, SCENE_PRESETS } from "./presets.js?v=20261213-0813";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const EMBED = params.has("embed");
const MOCK = params.has("mock");
const DEBUG = params.has("debug");
const KEY = "npc-chat:v2"; // v2: 예시 NPC가 바뀌어 예전 저장본은 쓰지 않음
if (EMBED) document.body.classList.add("embed");
// 배포 버전 표시: 폰 브라우저가 예전 파일을 쓰고 있는지 바로 알 수 있게
const VERSION = new URL(import.meta.url).searchParams.get("v") || "dev";
document.querySelector("h1 small").textContent += ` · ${VERSION}`;

// ---------- 폼 정의 ----------
// type: text | area | list(줄마다 하나) | actions("id: 설명" 줄마다)
const NPC_FIELDS = [
  ["name", "이름", "text"], ["role", "역할", "text"],
  ["appearance", "나이·외모", "text"], ["attitude", "플레이어를 대하는 태도", "text"],
  ["personality", "성격", "area"], ["speechStyle", "말투", "area"],
  ["background", "배경", "area", 1], ["goals", "목표", "area", 1],
  ["knowledge", "알고 있는 것 (줄마다 하나)", "list", 1],
  ["secrets", "비밀 (줄마다 하나)", "list", 1],
  ["examples", "예시 대화 (줄마다 '플레이어 대사 => NPC 대답')", "list", 1],
  ["sampleLines", "말투 예시 대사 (예시 대화가 없을 때만 씀)", "list", 1],
  ["actions", "게임 행동 (줄마다 'id: 설명')", "actions", 1],
  ["rules", "추가 규칙 (선택)", "list", 1],
];
const SCENE_FIELDS = [
  ["location", "장소", "text", 1], ["time", "시간", "text"], ["weather", "날씨", "text"],
  ["description", "장면 묘사", "area", 1],
  ["present", "함께 있는 인물 (줄마다)", "list"], ["items", "주변 물건 (줄마다)", "list"],
  ["recentEvents", "방금 일어난 일 (줄마다)", "list", 1],
  ["playerName", "플레이어 호칭", "text"], ["playerDescription", "플레이어 모습", "text"],
];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function renderFields(box, fields, prefix) {
  box.innerHTML = fields.map(([k, label, type, wide]) => {
    const id = `${prefix}_${k}`;
    const input = type === "text"
      ? `<input id="${id}" data-k="${k}">`
      : `<textarea id="${id}" data-k="${k}" rows="${type === "area" ? 2 : 3}"></textarea>`;
    return `<label class="${wide ? "wide" : ""}" for="${id}">${esc(label)}${input}</label>`;
  }).join("");
}
function fillFields(box, fields, data) {
  for (const [k, , type] of fields) {
    const el = box.querySelector(`[data-k="${k}"]`);
    const v = data?.[k];
    el.value = type === "list" ? (v || []).join("\n")
      : type === "actions" ? (v || []).map((a) => `${a.id}: ${a.desc || ""}`).join("\n")
      : v ?? "";
  }
}
function readFields(box, fields) {
  const out = {};
  for (const [k, , type] of fields) {
    const v = box.querySelector(`[data-k="${k}"]`).value;
    if (type === "list") out[k] = v.split("\n").map((s) => s.trim()).filter(Boolean);
    else if (type === "actions") out[k] = v.split("\n").map((s) => s.trim()).filter(Boolean).map((s) => {
      const i = s.indexOf(":");
      return i < 0 ? { id: s } : { id: s.slice(0, i).trim(), desc: s.slice(i + 1).trim() };
    });
    else out[k] = v.trim();
  }
  return out;
}

// ---------- 상태 ----------
const engine = new NpcEngine({ mock: MOCK, onProgress });
let busy = false;
let loaded = false;

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY)) || {};
    // 예전 예시 NPC의 말투 문구("~ 같은 말끝을 쓴다")가 '닻!' 말버릇을 부르던 문제: 저장본도 고쳐 준다
    const old = NPC_PRESETS.find((p) => p.id === d.npc?.id || p.name === d.npc?.name);
    if (old && /말끝을 쓴다|'~입니다', '~하십시오'/.test(d.npc.speechStyle || "")) {
      d.npc.speechStyle = old.speechStyle;
      d.npc.sampleLines = old.sampleLines;
    }
    return d;
  } catch { return {}; }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ npc: currentNpc(), scene: currentScene(), model: $("model").value, custom: { model: $("customModel").value, model_lib: $("customLib").value } })); } catch {}
}
const currentNpc = () => readFields($("npcFields"), NPC_FIELDS);
const currentScene = () => readFields($("sceneFields"), SCENE_FIELDS);

function setContext(npc, scene, opts) {
  if (npc) fillFields($("npcFields"), NPC_FIELDS, npc);
  if (scene) fillFields($("sceneFields"), SCENE_FIELDS, scene);
  syncContext(opts);
}
function syncContext(opts) {
  const npc = currentNpc(), scene = currentScene();
  const before = engine.history.length;
  engine.setContext(npc, scene, opts);
  if (before && !engine.history.length) clearLog("NPC가 바뀌어 대화를 새로 시작합니다.");
  $("who").innerHTML = `<b>${esc(npc.name || "이름 없음")}</b> · ${esc(npc.role || "")}<br>${esc(scene.location || "")}${scene.time ? " · " + esc(scene.time) : ""}`;
  $("jsonText").value = JSON.stringify({ npc, scene }, null, 2);
  $("prompt").textContent = engine.buildMessages().map((m) => `[${m.role}]\n${m.content}`).join("\n\n");
  save();
}

// ---------- 로그 ----------
function addMsg(kind, name, text) {
  const p = document.createElement("p");
  p.className = `msg ${kind}`;
  if (name) {
    const n = document.createElement("span");
    n.className = "n"; n.textContent = name;
    p.append(n);
  }
  const t = document.createElement("span");
  t.className = "t";
  setRich(t, text);
  p.append(t);
  $("log").append(p);
  $("log").scrollTop = $("log").scrollHeight;
  return p;
}
// *몸짓* 은 흐리게
function setRich(el, text) {
  el.innerHTML = esc(text).replace(/\*([^*\n]+)\*/g, "<em>*$1*</em>");
}
function clearLog(note) {
  $("log").innerHTML = "";
  if (note) addMsg("sys", "", note);
}

// ---------- 모델 ----------
function onProgress({ progress, text }) {
  $("bar").style.width = `${Math.round((progress || 0) * 100)}%`;
  $("statusText").textContent = text;
  post({ type: "npc:progress", progress, text });
}
function setStatus(text, err) {
  $("statusText").textContent = text;
  $("status").classList.toggle("err", !!err);
}

async function loadModel(id = $("model").value) {
  let custom;
  if (id === "__custom__") {
    custom = { model: $("customModel").value.trim(), model_lib: $("customLib").value.trim() };
    if (!custom.model || !custom.model_lib) return setStatus("직접 빌드한 모델의 가중치 주소와 wasm 주소를 모두 넣으세요.", true);
    id = custom.model.split("/").filter(Boolean).pop();
  }
  $("load").disabled = true;
  setStatus("준비 중…");
  try {
    const used = await engine.load(id, custom);
    loaded = true;
    $("bar").style.width = "100%";
    setStatus(`${used} 준비 완료`);
    $("load").textContent = "모델 바꾸기";
    post({ type: "npc:ready", model: used });
  } catch (e) {
    setStatus(`불러오기 실패: ${e.message || e}`, true);
    post({ type: "npc:error", message: String(e.message || e) });
  } finally {
    $("load").disabled = false;
    updateButtons();
  }
}

function updateButtons() {
  $("send").disabled = busy || !loaded;
  $("stop").hidden = !busy;
  $("send").hidden = busy;
}

// ---------- 대화 ----------
async function say(text, id) {
  if (busy) throw new Error("응답 생성 중입니다.");
  if (!loaded) throw new Error("모델을 먼저 불러오세요.");
  busy = true; updateButtons();
  const npc = engine.npc;
  if (text) addMsg("user", engine.scene.playerName || "모험가", text);
  const p = addMsg("npc cursor", npc.name || "NPC", "");
  const t = p.querySelector(".t");
  const t0 = performance.now();
  let n = 0;
  // 첫 토큰이 나올 때까지 기다린 시간을 보여 줘서 멈춘 게 아니란 걸 알린다
  const tick = setInterval(() => {
    if (!n) setRich(t, `*생각하는 중… ${Math.round((performance.now() - t0) / 1000)}초*`);
  }, 1000);
  let tFirst = 0;
  try {
    const r = await engine.say(text, {
      onToken: (s) => {
        if (!n) tFirst = performance.now();
        n++;
        setRich(t, s);
        $("log").scrollTop = $("log").scrollHeight;
        post({ type: "npc:token", id, text: s });
      },
    });
    if (r.empty) {
      // 원인을 알 수 있게 모델이 실제로 낸 글자를 보여 준다
      setRich(t, `*대답을 만들지 못했습니다. 다시 말을 걸어 보세요.*`);
      const d = document.createElement("small");
      d.className = "raw";
      d.textContent = `모델 원문: ${JSON.stringify(r.raw)} · 종료 이유: ${r.finish || "알 수 없음"}`;
      p.append(document.createElement("br"), d);
    } else setRich(t, r.text);
    if (DEBUG && !r.empty) {
      const d = document.createElement("small");
      d.className = "raw";
      d.textContent = `원문: ${JSON.stringify(r.raw)} · ${r.finish}`;
      p.append(document.createElement("br"), d);
    }
    for (const a of r.actions) {
      const b = document.createElement("span");
      b.className = "act"; b.textContent = `행동: ${a}`;
      p.append(document.createElement("br"), b);
    }
    const wait = ((tFirst || performance.now()) - t0) / 1000;
    const gen = (performance.now() - (tFirst || t0)) / 1000 || 1;
    $("speed").textContent = `첫 글자까지 ${wait.toFixed(1)}초 · ${(n / gen).toFixed(1)} 토큰/초`;
    post({ type: "npc:reply", id, text: r.text, actions: r.actions });
    return r;
  } catch (e) {
    const msg = /not loaded/i.test(String(e.message || e)) ? "모델이 메모리에서 내려갔습니다. 위의 '모델 바꾸기'를 눌러 다시 불러와 주세요." : (e.message || e);
    setRich(t, `(오류: ${msg})`);
    post({ type: "npc:error", id, message: String(e.message || e) });
    throw e;
  } finally {
    clearInterval(tick);
    p.classList.remove("cursor");
    busy = false; updateButtons();
  }
}

function narrate(text) {
  engine.narrate(text);
  addMsg("narr", "", text);
}

// ---------- 게임 연동 (iframe postMessage) ----------
// 들어오는 메시지: npc:context {npc, scene, reset}, npc:say {text, id}, npc:narrate {text}, npc:reset, npc:load {model}
// 나가는 메시지: npc:ready, npc:progress, npc:token, npc:reply {text, actions}, npc:error
function post(msg) {
  if (window.parent !== window) window.parent.postMessage(msg, "*");
}
window.addEventListener("message", async (e) => {
  const m = e.data;
  if (!m || typeof m.type !== "string" || !m.type.startsWith("npc:")) return;
  try {
    if (m.type === "npc:context") setContext(m.npc, m.scene, { reset: !!m.reset });
    else if (m.type === "npc:say") await say(String(m.text || ""), m.id);
    else if (m.type === "npc:narrate") narrate(String(m.text || ""));
    else if (m.type === "npc:reset") { engine.reset(); clearLog(); }
    else if (m.type === "npc:load") await loadModel(m.model || $("model").value);
  } catch (err) {
    post({ type: "npc:error", id: m.id, message: String(err.message || err) });
  }
});

// ---------- 초기화 ----------
{
  const saved = load();
  $("model").innerHTML = MODELS.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join("");
  if (params.get("model")) $("model").value = params.get("model");
  else if (saved.model && (saved.model === "__custom__" || MODELS.some((m) => m.id === saved.model))) $("model").value = saved.model;
  if (saved.custom) { $("customModel").value = saved.custom.model || ""; $("customLib").value = saved.custom.model_lib || ""; }
  const showCustom = () => ($("custom").hidden = $("model").value !== "__custom__");
  showCustom();

  $("npcPreset").innerHTML = `<option value="">직접 입력</option>` + NPC_PRESETS.map((p, i) => `<option value="${i}">${esc(p.name)} · ${esc(p.role)}</option>`).join("");
  $("scenePreset").innerHTML = `<option value="">직접 입력</option>` + SCENE_PRESETS.map((p, i) => `<option value="${i}">${esc(p.location)}</option>`).join("");
  renderFields($("npcFields"), NPC_FIELDS, "npc");
  renderFields($("sceneFields"), SCENE_FIELDS, "scene");
  setContext(saved.npc || NPC_PRESETS[0], saved.scene || SCENE_PRESETS[0]);
  clearLog("예시 NPC와 장면이 들어 있습니다. 모델을 불러온 뒤 말을 걸어 보세요.");

  $("npcPreset").onchange = (e) => e.target.value && setContext(NPC_PRESETS[e.target.value], null);
  $("scenePreset").onchange = (e) => e.target.value && setContext(null, SCENE_PRESETS[e.target.value]);
  $("npcFields").addEventListener("change", () => syncContext());
  $("sceneFields").addEventListener("change", () => syncContext());

  $("tabs").onclick = (e) => {
    const tab = e.target.dataset?.tab;
    if (!tab) return;
    for (const b of $("tabs").children) b.classList.toggle("on", b.dataset.tab === tab);
    for (const s of document.querySelectorAll(".pane")) s.classList.toggle("on", s.id === tab);
  };
  // 넓은 화면에서는 오른쪽에 NPC 탭을 기본으로
  if (matchMedia("(min-width:900px)").matches) $("npc").classList.add("on"), $("tabs").children[1].classList.add("on");

  $("load").onclick = () => loadModel();
  $("model").onchange = () => { showCustom(); save(); };
  $("custom").addEventListener("change", save);
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const text = $("text").value.trim();
    if (!text) return;
    $("text").value = "";
    if ($("mode").value === "narrate") narrate(text);
    else say(text).catch(() => {});
  };
  $("stop").onclick = () => engine.stop();
  $("reset").onclick = () => { engine.reset(); clearLog("대화를 초기화했습니다."); };

  $("jsonApply").onclick = () => {
    try {
      const d = JSON.parse($("jsonText").value);
      setContext(d.npc, d.scene);
      $("jsonMsg").textContent = "적용했습니다.";
    } catch (e) {
      $("jsonMsg").textContent = `JSON 오류: ${e.message}`;
    }
  };
  $("jsonCopy").onclick = async () => {
    try { await navigator.clipboard.writeText($("jsonText").value); $("jsonMsg").textContent = "복사했습니다."; }
    catch { $("jsonText").select(); $("jsonMsg").textContent = "선택해 두었습니다. 직접 복사하세요."; }
  };

  updateButtons();
  NpcEngine.checkSupport().then(async (s) => {
    if (MOCK) return;
    if (!s.ok) return setStatus(`WebGPU 사용 불가: ${s.reason} (Chrome 113+, Android Chrome 121+, iOS 26 Safari 필요)`, true);
    $("speed").textContent = `기기: ${s.info}`;
    if (!s.f16) setStatus("이 기기는 f16 셰이더가 없어 q4f32 모델로 받습니다(용량이 조금 큼).");
    // 페이지에 들어오면 바로 불러온다 (처음이면 내려받고, 받아 둔 게 있으면 캐시에서 읽음)
    if (!loaded && !$("load").disabled) loadModel();
  });
  if (MOCK) loadModel();
  post({ type: "npc:boot" });
}
