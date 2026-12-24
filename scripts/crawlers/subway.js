const axios = require('axios');

// eventState:'Y' = 진행중 이벤트만 서버에서 걸러서 내려줌
const URL = 'https://www.subway.co.kr/ajaxEventList';
const SITE = 'https://www.subway.co.kr';

// 최소 UA로는 봇으로 판정돼 막히는 사이트가 있어 실제 브라우저 UA·헤더를 쓴다.
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BROWSER_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
  'X-Requested-With': 'XMLHttpRequest',
  Referer: `${SITE}/eventList`,
  Origin: SITE,
};

const REQUEST_TIMEOUT_MS = 60000;

// ⚠️ 2026-12-24 GitHub Actions 러너(20.168.119.82)에서 확인한 결과,
// 서브웨이는 헤더와 무관하게 러너 IP를 서버 단에서 막는다.
//   GET /, GET /eventList, POST /ajaxEventList 모두 Apache 기본 403 페이지(520바이트).
//   같은 요청이 해외 일반 호스트에서는 200으로 응답한다 → Azure 러너 IP 대역 차단.
// 헤더·타임아웃은 차단이 풀렸을 때 바로 동작하도록 최신 상태로 유지하고,
// 실패 시 runAll.js가 전날 데이터로 대체하며 Actions 요약에 경고를 남긴다.
async function crawlSubway() {
  const { data } = await axios.post(
    URL,
    { page: 1, eventState: 'Y' },
    {
      headers: { ...BROWSER_HEADERS, 'Content-Type': 'application/json' },
      timeout: REQUEST_TIMEOUT_MS,
    }
  );

  const list = Array.isArray(data) ? data : [];
  return list
    .filter((item) => item.subject)
    .map((item) => ({
      brand: 'SUBWAY',
      id: String(item.eventIdx),
      title: item.subject.trim(),
      image: item.pcThumbnail ? SITE + item.pcThumbnail : '',
      link: `${SITE}/eventList`,
      startDate: item.eventStartDt || null,
      endDate: item.eventEndDt || null, // 서브웨이는 종료일 없이 "소진 시" 형태가 많아 null이면 상시로 취급됨
    }));
}

module.exports = { crawlSubway };

if (require.main === module) {
  crawlSubway().then((items) => {
    console.log(JSON.stringify(items, null, 2));
    console.error(`서브웨이: ${items.length}개 수집`);
  }).catch((err) => {
    console.error('서브웨이 크롤링 실패:', err.message);
    process.exit(1);
  });
}
