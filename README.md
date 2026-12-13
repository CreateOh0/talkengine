# NPC 대화 웹앱 (WebGPU 소형 LLM)

텍스트 MUD의 NPC 설정과 현재 장면을 받아, 브라우저 안에서 도는 작은 LLM(WebLLM 0.2.89)이 그 NPC로서 플레이어와 대화합니다. 서버 비용 없이 폰 GPU에서 돌아갑니다.

## 실행

WebGPU는 보안 컨텍스트(HTTPS 또는 localhost)에서만 켜집니다.

```bash
cd npc-chat
python3 -m http.server 8000     # 또는 npx serve
# PC: http://localhost:8000
```

폰에서 시험하려면 HTTPS로 올려야 합니다(GitHub Pages, Cloudflare Pages, Netlify 등에 폴더째 올리면 끝). 같은 와이파이의 `http://192.168.x.x`로 열면 WebGPU가 꺼져 있습니다.

- 지원 브라우저: Chrome/Edge 113+(PC), Android Chrome 121+, iOS 26 이상 Safari
- 페이지를 열면 바로 기본 모델을 불러옵니다. 처음 한 번 모델을 내려받고(0.7~3.4GB) IndexedDB에 캐시합니다. 다음부터는 바로 뜹니다.
- `?mock=1`을 붙이면 모델 없이 가짜 응답으로 UI만 확인할 수 있습니다.

## 모델

한국어 대화 품질 때문에 Gemma 계열만 씁니다. 다른 MLC 모델을 직접 빌드했다면 `npc.load(id, { model, model_lib })`로 넣을 수 있습니다.

| 모델 | VRAM | 용도 |
|---|---|---|
| Gemma 3 1B (기본) | 0.7GB | 대부분의 폰 |
| Gemma 2 2B | 1.9GB | 중간 품질, 최근 폰 |
| Gemma 4 E2B | 3.4GB | 한국어 품질 최고, 고사양 폰·태블릿·PC |

기기가 `shader-f16`을 지원하지 않으면 자동으로 q4f32 모델로 받습니다.

## 파일

- `npc-engine.js` — 핵심 엔진. DOM과 무관해서 게임 코드에서 바로 import 가능
- `worker.js` — 모델을 웹 워커에서 돌려 화면이 멈추지 않게 함
- `presets.js` — 예시 NPC 2명, 장면 2개 (데이터 형식 참고용)
- `index.html` / `app.js` / `style.css` — 설정 + 대화 UI
- `embed-example.html` — 게임에서 iframe으로 붙이는 예시

## 데이터 형식

```json
{
  "npc": {
    "id": "bram", "name": "브람", "role": "여관 주인",
    "appearance": "...", "personality": "...", "speechStyle": "반말, 투박하게",
    "background": "...", "goals": "...", "attitude": "...",
    "knowledge": ["방 하나 은화 3닢"], "secrets": ["..."],
    "examples": ["안녕하시오 => *고개를 든다* 어서 오게. 방이 필요한가?"],
    "sampleLines": ["방? 은화 세 닢이네."],
    "actions": [{ "id": "give_room_key", "desc": "돈을 받고 방 열쇠를 건넨다" }],
    "rules": [], "maxSentences": 3
  },
  "scene": {
    "location": "...", "time": "...", "weather": "...", "description": "...",
    "present": ["..."], "items": ["..."], "recentEvents": ["..."],
    "playerName": "모험가", "playerDescription": "..."
  }
}
```

`examples`(예시 대화)는 실제 대화 앞에 깔리는 몇 턴짜리 시범이라 말투를 맞추는 데 가장 효과가 큽니다. NPC마다 2~3개 넣는 걸 권합니다.

1B 모델은 행동 태그를 아무 때나 붙이는 경향이 있어 자동으로 끕니다(2B 이상에서만 켜짐). 강제로 켜려면 `npc.useActions = true`.

`actions`를 주면 NPC가 그 행동을 할 때 대답 끝에 `[[give_room_key]]` 태그를 붙이고, 엔진이 이를 떼어 `actions` 배열로 돌려줍니다. 작은 모델이라 태그를 가끔 빠뜨리거나 잘못 붙일 수 있으니 게임 쪽에서 조건(돈을 냈는지 등)을 한 번 더 확인하세요.

## 게임에 붙이기

### 1) 모듈로 직접

```js
import { NpcEngine } from "./npc-engine.js";
const npc = new NpcEngine({ onProgress: (p) => console.log(p.text) });
await npc.load("gemma3-1b-it-q4f16_1-MLC");
npc.setContext(npcData, sceneData);          // 다른 NPC(id/name)로 바뀌면 대화 기록 초기화
npc.narrate("창밖에서 천둥이 친다.");          // 게임 서술 끼워 넣기
const r = await npc.say("방 있소?", { onToken: (t) => render(t) });
// r.text = "*잔을 내려놓는다* 은화 세 닢이네.", r.actions = ["give_room_key"]
```

장면이 바뀌면 `setContext`를 다시 부르세요. 대화 기록은 4096 토큰 창에 맞게 오래된 것부터 잘립니다.

### 2) iframe + postMessage

`index.html?embed=1`을 iframe으로 띄우면 대화창만 보이고, 열자마자 모델을 불러옵니다.

| 보내는 메시지 | 내용 |
|---|---|
| `{type:"npc:context", npc, scene, reset}` | NPC·장면 설정 |
| `{type:"npc:say", text, id}` | 플레이어 대사 |
| `{type:"npc:narrate", text}` | 상황 서술 |
| `{type:"npc:reset"}` | 대화 초기화 |
| `{type:"npc:load", model}` | 모델 불러오기·변경 |

받는 메시지: `npc:boot`, `npc:progress`, `npc:ready`, `npc:token {id,text}`, `npc:reply {id,text,actions}`, `npc:error {id,message}`.

## 배포할 때

GitHub Pages는 JS 파일을 최대 10분까지 캐시합니다. 파일을 고친 뒤에는 `./bump-version.sh`를 실행해 주소의 `?v=` 값을 바꾼 다음 올리세요. 화면 제목 옆에 지금 쓰고 있는 버전이 표시됩니다.
