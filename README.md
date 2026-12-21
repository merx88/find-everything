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

구조화 출력을 지원하지 않는 모델에는 형식 지정 없이 한 번 더 요청하므로 대부분의 모델로 시험해 볼 수 있습니다. 다만 이미지를 볼 수 없는 모델은 쓸 수 없습니다.

## 이미지 검색

| 값 | 필요한 것 | 비고 |
|---|---|---|
| `none` | 없음 | 캡션의 브랜드 단서와 키워드 검색만 씁니다 |
| `vision` | `GOOGLE_VISION_API_KEY` | 구글 공식 서비스 |
| `lens` | `SERPAPI_KEY`, `PUBLIC_BASE_URL` | 비공식 서비스. 이미지 파일이 아니라 **공개 주소**를 받습니다 |

`lens`를 쓰려면 이 서버가 인터넷에서 보여야 합니다. 터널 도구(예: cloudflared, ngrok)로 3000번 포트를 외부에 열고, 그 주소를 `PUBLIC_BASE_URL`에 넣습니다. 잘라 낸 옷 이미지만 `/media/public-crops/` 아래에 공개됩니다.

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
