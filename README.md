# find-everything

인스타에서 본 옷을 봇 계정에 DM으로 공유하면, 같은 상품이나 비슷한 상품을 가격대별 구매 링크로 답장해 주는 서비스입니다.

- 기획서: [docs/superpowers/specs/2026-12-20-insta-outfit-finder-design.md](docs/superpowers/specs/2026-12-20-insta-outfit-finder-design.md)
- 1단계 구현 계획: [docs/superpowers/plans/2026-12-21-stage1-core-engine.md](docs/superpowers/plans/2026-12-21-stage1-core-engine.md)

지금 저장소에 있는 것은 **1단계(핵심 엔진)** 입니다. 인스타 연결 없이, 테스트 화면에 이미지나 영상을 올리면 봇의 답장을 미리 볼 수 있습니다.

## 필요한 것

- Node.js 22.13 이상
- ffmpeg (영상에서 장면을 뽑는 데 씁니다)
- API 키
  - OpenRouter: AI 호출 전부가 OpenRouter를 거칩니다
  - 네이버 개발자센터의 검색 API: 쇼핑 검색
  - (선택) 이미지 검색: 구글 Cloud Vision 또는 SerpApi(구글 렌즈)

## 시작하기

```bash
npm install
```

```bash
cp .env.example .env
```

`.env`를 열어 다음을 채웁니다.

| 변수 | 설명 |
|---|---|
| `OPENROUTER_API_KEY` | OpenRouter 키 (필수) |
| `FE_MODEL` | 기본으로 쓸 OpenRouter 모델 ID. 이미지를 볼 수 있는 모델이어야 합니다 |
| `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET` | 네이버 검색 API 키. 없으면 상품 후보가 나오지 않습니다 |
| `FE_IMAGE_SEARCH` | `none`(기본), `vision`, `lens` 중 하나 |

```bash
npm run dev
```

브라우저에서 http://localhost:3000 을 엽니다.

## 테스트 화면 쓰는 법

1. 이미지나 영상 파일을 고르고, 필요하면 캡션과 함께 보낸 말을 적습니다.
2. **보내기**를 누르면 오른쪽에 봇의 답장(말풍선, 상품 카드, 버튼)이 보입니다.
3. 아래 **내부 과정**에서 인식된 품목, 후보별 판정, 단계별 시간, 비용 추정, 쓴 모델을 확인합니다.
4. 답장 아래 입력칸에 "더 싼 거 없어?"처럼 후속 요청을 보낼 수 있습니다.

## 모델 바꾸기

모델은 세 군데에서 바꿀 수 있습니다. 아래로 갈수록 우선합니다.

1. `.env`의 `FE_MODEL`: 기본 모델
2. `.env`의 `FE_MODEL_RECOGNIZE`, `FE_MODEL_VERIFY`, `FE_MODEL_FOLLOWUP`: 단계별 모델 (옷 인식, 후보 검증, 후속 요청 이해)
3. 테스트 화면의 **모델 ID** 칸, 또는 평가 실행의 `--model`: 그 요청이나 그 실행에만 쓰는 모델

`FE_EFFORT`(`low`, `medium`, `high`)를 넣으면 추론 강도를 함께 보냅니다. 비워 두면 보내지 않습니다.

"AI 응답이 길이 제한에 걸려 잘렸습니다"라는 오류가 나오면 `FE_MAX_TOKENS`(기본 8000)를 늘립니다. 추론을 많이 하는 모델에서 생길 수 있습니다.

구조화 출력을 지원하지 않는 모델에는 형식 지정 없이 한 번 더 요청하므로 대부분의 모델로 시험해 볼 수 있습니다. 다만 이미지를 볼 수 없는 모델은 쓸 수 없습니다.

## 이미지 검색

| 값 | 필요한 것 | 비고 |
|---|---|---|
| `none` | 없음 | 캡션의 브랜드 단서와 키워드 검색만 씁니다 |
| `vision` | `GOOGLE_VISION_API_KEY` | 구글 공식 서비스 |
| `lens` | `SERPAPI_KEY`, `PUBLIC_BASE_URL` | 비공식 서비스. 이미지 파일이 아니라 **공개 주소**를 받습니다 |

`lens`를 쓰려면 잘라 낸 옷 이미지가 인터넷에서 보여야 합니다. 이를 위해 서버가 **공개 전용 포트(기본 3001)** 를 따로 엽니다. 이 포트는 잘라 낸 이미지(`/media/public-crops/`)만 내보내고, 테스트 화면, 요청 기록, 원본 장면은 내보내지 않습니다.

1. `FE_IMAGE_SEARCH=lens`로 서버를 켭니다.
2. 터널 도구(예: cloudflared, ngrok)로 **3001번 포트**를 외부에 엽니다.
3. 터널이 준 주소를 `PUBLIC_BASE_URL`에 넣고 서버를 다시 켭니다.

테스트 화면(3000번 포트)은 이 컴퓨터에서만 접속되도록 묶여 있습니다. 3000번 포트를 터널로 열지 마세요. 누구나 요청을 보내 API 비용을 쓰게 하거나 기록과 원본 이미지를 볼 수 있게 됩니다.

품목의 위치를 AI가 제대로 잡지 못한 경우에는 장면 전체가 나가지 않도록 그 요청의 이미지 검색을 건너뜁니다.

## 평가 (품질 확인)

실제 릴스와 게시물로 "잘 찾는지"를 확인하고, 모델이나 이미지 검색 서비스를 바꿔 가며 비교합니다.

### 1. 평가 세트 준비

`eval/samples/` 아래에 샘플마다 폴더를 하나씩 만듭니다. 폴더 이름은 영문, 숫자, `-`, `_`만 씁니다. 20~30개를 권합니다.

```
eval/samples/
  coat-01/
    media.jpg      (또는 media.png, media.mp4)
    meta.json
```

- `media.*`: 인스타 화면을 캡처하거나 화면 녹화한 파일. 인스타 주소로 자동 내려받기는 하지 않습니다.
- `meta.json`:

```json
{
  "kind": "post",
  "caption": "게시물에 적힌 글을 그대로 복사",
  "text": "함께 보낼 말 (없으면 이 줄을 지움)",
  "note": "정답 메모: 무슨 옷인지, 알면 실제 상품 이름",
  "hasBrandClue": true
}
```

`kind`는 `reel`, `post`, `screenshot` 중 하나입니다. `hasBrandClue`는 캡션이나 로고에 브랜드 단서가 있으면 `true`입니다. 브랜드 단서가 있는 것과 없는 것, 릴스와 게시물, 한 벌과 여러 벌을 고루 섞고, 옷 위주로 하되 신발, 가방, 액세서리도 몇 개씩 넣습니다.

### 2. 실행

```bash
npm run eval -- --label 이름
```

모델을 바꿔 비교하려면 `--model`을 붙입니다.

```bash
npm run eval -- --label 이름 --model 모델ID
```

결과는 `eval/runs/<시각>-<이름>/`에 쌓입니다. 이미지 검색 서비스를 비교하려면 `.env`의 `FE_IMAGE_SEARCH`를 `vision`과 `lens`로 바꿔 가며 각각 실행합니다.

### 3. 채점

`npm run dev`를 켠 채로 http://localhost:3000/eval.html 을 엽니다. 실행을 고르면 샘플마다 원본, 정답 메모, 봇의 답장이 보입니다.

- **쓸 만한 답인가요?**: 비슷함 이상인 상품이 하나라도 있으면 "쓸 만함"
- **같은 상품 표기가 맞나요?**: 봇이 "같은 상품"이라고 한 경우에만 나옵니다

실행 B를 고르면 두 실행을 나란히 비교할 수 있습니다. 위쪽 요약에 통과 기준(쓸 만한 답 80% 이상, 같은 상품 표기 정밀도 90% 이상)과 응답 시간, 건당 비용이 나옵니다.

## 테스트

```bash
npm test
```

```bash
npm run typecheck
```

## 데이터

- `data/`: 대화 기억과 요청 기록(`fe.db`), 공유된 이미지에서 뽑은 장면. 장면과 업로드 파일은 30일 뒤 자동으로 지웁니다.
- `data/`, `eval/samples/`, `eval/runs/`에는 타인의 콘텐츠가 들어가므로 git에 올리지 않습니다.
