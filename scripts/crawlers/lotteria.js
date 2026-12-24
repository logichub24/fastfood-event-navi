const axios = require('axios');
const cheerio = require('cheerio');

// 롯데리아는 자체 도메인(lotteria.com) 대신 롯데GRS 통합 플랫폼 LOTTE EATZ에서 운영됨.
// divcd=10 파라미터로 롯데리아 브랜드만 필터링해서 가져올 수 있음(엔제리너스=20, 크리스피크림도넛=40).
const ENDPOINT = 'https://www.lotteeatz.com/event/main/eventListAjax';
const SITE = 'https://www.lotteeatz.com';
const DIVCD_LOTTERIA = '10';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html, */*; q=0.01',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
  'X-Requested-With': 'XMLHttpRequest',
  Origin: SITE,
  Referer: `${SITE}/event/eventList?divcd=${DIVCD_LOTTERIA}`,
};

const REQUEST_TIMEOUT_MS = 30000;

// ⚠️ 2026-12-24 GitHub Actions 러너(20.168.119.82)에서 확인:
// 롯데잇츠는 Imperva WAF 뒤에 있고, 러너 IP대해 아래 JSON을 403으로 돌려준다.
//   {"errorCode":"16","description":"This request was blocked by our security service","clientIp":"20.168.…"}
// 브라우저 헤더를 갖춰도 GET 홈페이지부터 막히므로 헤더로 해결되지 않는다.
// (2026-08에는 Actions에서 수집됐으나 이후 Imperva 차단 정책이 강화된 것으로 보임)
// 실패 시 runAll.js가 전날 데이터로 대체하고 Actions 요약에 경고를 남긴다.
async function fetchPage(page) {
  const { data } = await axios.post(
    ENDPOINT,
    { divcd: DIVCD_LOTTERIA, page, eventSttusCode: '' },
    {
      headers: { ...BROWSER_HEADERS, 'Content-Type': 'application/json' },
      timeout: REQUEST_TIMEOUT_MS,
    }
  );
  const $ = cheerio.load(data);
  const items = [];
  $('li.grid-item').each((_, el) => {
    const $el = $(el);
    const title = $el.find('.grid-title').first().text().replace(/\s+/g, ' ').trim();
    if (!title) return;

    const period = $el.find('.grid-period').first().text().replace(/\s+/g, ' ').trim();
    // '2026.06.25 ~ 2026.06.26' -> ['2026-06-25', '2026-06-26']
    const dateMatch = period.match(/(\d{4})\.(\d{2})\.(\d{2})\s*~\s*(\d{4})\.(\d{2})\.(\d{2})/);
    const startDate = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : null;
    const endDate = dateMatch ? `${dateMatch[4]}-${dateMatch[5]}-${dateMatch[6]}` : null;

    const rawImg = $el.find('.thumb-box img').attr('src') || '';
    const image = rawImg.startsWith('http') ? rawImg : SITE + rawImg;

    const rawLink = $el.find('a.btn-link').attr('href') || $el.find('a').first().attr('href') || '';
    const link = rawLink.startsWith('http') ? rawLink : SITE + rawLink;
    const idMatch = rawLink.match(/selectEvent\/(\d+)/);

    items.push({
      brand: 'LOTTERIA',
      id: idMatch ? idMatch[1] : title,
      title,
      image,
      link,
      startDate,
      endDate,
    });
  });
  return items;
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function crawlLotteria({ maxPages = 20, delayMs = 300 } = {}) {
  const all = [];
  const seenIds = new Set();
  const today = todayIso();

  for (let page = 1; page <= maxPages; page++) {
    const items = await fetchPage(page);
    if (items.length === 0) break;

    let newCount = 0;
    for (const item of items) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      all.push(item);
      newCount++;
    }
    if (newCount === 0) break; // 다음 페이지가 같은 목록을 반복하면 중단

    // 목록은 최신순이므로, 이 페이지의 모든 항목이 이미 종료된 이벤트라면
    // 다음 페이지도 전부 과거 이벤트일 뿐이라 더 가져올 필요가 없음.
    const allExpired = items.every((item) => item.endDate && item.endDate < today);
    if (allExpired) break;

    await new Promise((r) => setTimeout(r, delayMs));
  }
  return all;
}

module.exports = { crawlLotteria };

if (require.main === module) {
  crawlLotteria().then((items) => {
    console.log(JSON.stringify(items, null, 2));
    console.error(`롯데리아: ${items.length}개 수집`);
  }).catch((err) => {
    console.error('롯데리아 크롤링 실패:', err.message);
    process.exit(1);
  });
}
