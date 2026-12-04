# PROJECT_SPEC — 패스트푸드 행사

운영 중인 앱입니다. 구조를 바꾸기 전에 이 문서를 먼저 읽어주세요.

## 1. 개요

| 항목 | 값 |
| --- | --- |
| 앱 이름 | 패스트푸드 행사 |
| 앱 ID | `fastfood-event-navi` |
| 플랫폼 | 토스 미니앱 (Apps in Toss) |
| SDK | `@apps-in-toss/web-framework` — master 2.x / `migrate/ait-sdk-v3` 브랜치 3.0.4 |
| 프레임워크 | 없음. 번들러 없는 정적 웹앱 (HTML + JS + Tailwind CDN) |
| 언어 | JavaScript (TypeScript 미사용) |
| 저장소 | https://github.com/logichub24/fastfood-event-navi |

## 2. 핵심 목적

패스트푸드 브랜드의 **진행 중인 행사**를 한눈에 보여주고, **내 주변 매장**으로 연결한다.
유입의 약 90%가 토스 검색이고 대부분 브랜드 의도를 갖고 들어온다.

## 3. 화면 구성

탭은 2개이고 설정은 시트로 연다.

- **행사 탭** — 목록, 브랜드/카테고리 필터, 검색(초성 지원), 찜, 상세 시트
- **매장찾기 탭** — Leaflet 지도, 반경 300m~5km, 브랜드 필터, 드라이브스루 필터, 위성뷰, 지역 검색, 길찾기
- **설정** — 안내, 찜 초기화, 알림 동의

오버레이는 바텀시트 5개(상세·검색·찜·지역검색·매장)와 모달 4개(설정·시작안내·브랜드·카테고리)입니다.
전부 닫기 버튼과 배경 탭으로 닫힙니다.

## 4. 데이터 파이프라인 ⚠️ 중요

앱은 데이터를 **번들에 넣지 않고 런타임에 받아옵니다.**

```
크롤 → git push → GitHub Pages 배포 → 앱이 실행 시 fetch
```

`DATA_BASE_URL = https://logichub24.github.io/fastfood-event-navi/public/`

**따라서 데이터만 바뀔 때는 앱 재배포(`ait deploy`)가 필요 없습니다.**
푸시 후 Pages 배포(~1분) + CDN 캐시(max-age=600)로 **최대 10분 내 전 사용자 반영**됩니다.
앱 코드(`public/*`)를 고칠 때만 재빌드·재배포가 필요합니다.

### 수집 경로 (GitHub Actions 단일 운영)

| 경로 | 시각 | 특징 |
| --- | --- | --- |
| GitHub Actions (`crawl.yml`) | 매일 03시 KST | 행사·매장 데이터 수집 및 GitHub Pages 반영 |

> 아래 로컬 크롤 설명은 과거 구조 기록이며, 현재는 비활성 상태입니다.

로컬 PC 예약 작업은 사용하지 않습니다. 데이터 수집은 GitHub Actions 단일 경로로 운영합니다.
실행이 겹치면 `daily-data-refresh-main` concurrency 그룹이 순차 처리해 `main`의 데이터 커밋 경합을 막습니다.

일부 브랜드 공식 사이트가 GitHub Actions IP를 일시적으로 차단하면 `runAll.js`는 마지막 정상 데이터를
유지해 앱 전체 데이터가 비는 것을 막습니다. 현재 맘스터치가 이 경우에 해당하므로, 해당 사이트의
접근 경로를 별도로 확보하기 전까지는 최신 수집 실패가 Actions 로그에 남습니다.

## 5. 외부 의존

| 대상 | 용도 | 방식 | CORS |
| --- | --- | --- | --- |
| GitHub Pages | deals/stores.json | fetch | 대상 |
| Open-Meteo | 날씨 추천 칩 | fetch | 대상 |
| esm.sh | 토스 SDK | ESM import | 대상 |
| Tailwind / Font Awesome / Leaflet | CDN 자산 | script·link | 비대상 |
| OpenStreetMap / VWorld / CartoDB | 지도 타일 | img | 비대상 |
| VWorld 검색 | 지역 검색 | JSONP | 비대상 |
| 카카오맵 | 길찾기 | 링크 이동 | 비대상 |

SDK 3.x부터 origin이 `https://fastfood-event-navi.web.tossmini.com` / `...private-web...`으로 바뀝니다.
CORS 대상 4곳은 모두 `ACAO: *`로 확인했습니다.

> ⚠️ `VWORLD_KEY`가 `public/app.js`에 하드코딩돼 있습니다(지침 §12 위반).
> 서버가 없어 `Mini App → 서버 → 외부 API` 구조를 못 만든 상태입니다.

## 6. 광고

- 배너: 진입 시 상시 (하단 탭바 위)
- 전면광고: 길찾기 매번 / 지도 진입 2번째부터 / 행사 상세 2·4·6번째
- 시작 유예·쿨다운·세션 상한 없음. 광고 재로딩 시간이 자연 간격 역할

평균 체류가 34초라 유예를 걸면 광고가 사실상 꺼집니다(45초로 뒀다가 겪음).

## 7. 계측

`window.tossLog(type, params)` — SDK 3.x의 `Analytics` 사용.
2.x에서는 `web-analytics`가 `web-bridge`를 peer로 가져 esm.sh에서 브릿지가 **두 번 로드돼
광고가 전부 죽는** 문제가 있어 제거했었고, 3.x에서 한 패키지로 합쳐지며 복원했습니다.

## 8. 빌드·배포

```bash
npm run build                  # dist/ + fastfood-event-navi.ait
node_modules/.bin/ait deploy   # 토스 콘솔 업로드 (API 키 필요)
```

`dist/`와 `*.ait`는 `.gitignore` 대상이며, **git push는 앱 배포가 아닙니다.**

## 9. 알려진 미해결 항목

- 로컬 PC 의존 (§4 참고)
- `VWORLD_KEY` 클라이언트 노출 (§5 참고)
- CI 없음 — `.github/workflows`에 `crawl.yml`(데이터)만 있고 빌드 검증 워크플로우가 없음
- `NOTIFICATION_TEMPLATE_CODE`가 `PLACEHOLDER` — 토스 콘솔 스마트발송 등록 대기
- 찜 누를 때 알림 동의창이 뜨는 동작 (CTA 예측 가능성 이슈, 위 코드 등록 시 활성화됨)
