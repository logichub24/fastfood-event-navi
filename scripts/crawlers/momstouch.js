const axios = require('axios');
const cheerio = require('cheerio');

// s_level=Y 파라미터로 진행중인 프로모션만 서버에서 걸러서 내려줌.
const URL = 'https://momstouch.co.kr/promotion/list.php?s_level=Y';
const SITE = 'https://momstouch.co.kr';

// 응답이 느린 사이트라 여유를 준다. 2026-12-24 GitHub Actions 러너(20.96.174.92)에서
// 45초를 기다려도 연결 자체가 열리지 않았다(ECONNABORTED). 맘스터치는 가비아 호스팅
// 단일 IP(103.219.125.74)로, 해외 데이터센터 IP의 TCP 연결을 버리는 것으로 보인다.
// 같은 시각 일반 인터넷 경로에서는 페이지가 정상 응답한다 → 사이트 다운이 아니라 IP 차단.
const REQUEST_TIMEOUT_MS = 60000;

async function crawlMomstouch() {
  const { data } = await axios.get(URL, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
    },
    timeout: REQUEST_TIMEOUT_MS,
  });
  const $ = cheerio.load(data);
  const items = [];

  $('.card-news li').each((_, el) => {
    const $el = $(el);
    const title = $el.find('.title').first().text().trim();
    if (!title) return;

    const period = $el.find('.date').first().text().trim();
    const dateMatch = period.match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
    const startDate = dateMatch ? dateMatch[1] : null;
    const endDate = dateMatch ? dateMatch[2] : null;

    const style = $el.find('figure').attr('style') || '';
    const imgMatch = style.match(/url\((['"]?)(.*?)\1\)/);
    const rawImg = imgMatch ? imgMatch[2] : '';
    const image = rawImg ? (rawImg.startsWith('http') ? rawImg : SITE + rawImg) : '';

    const onclick = $el.find('a').attr('onclick') || $el.find('a').attr('href') || '';
    const idMatch = onclick.match(/go_view\('(\d+)'\)/);
    const id = idMatch ? idMatch[1] : title;
    const link = idMatch ? `${SITE}/promotion/view.php?idx=${idMatch[1]}` : `${SITE}/promotion/list.php`;

    items.push({ brand: 'MOMSTOUCH', id, title, image, link, startDate, endDate });
  });

  return items;
}

module.exports = { crawlMomstouch };

if (require.main === module) {
  crawlMomstouch().then((items) => {
    console.log(JSON.stringify(items, null, 2));
    console.error(`맘스터치: ${items.length}개 수집`);
  }).catch((err) => {
    console.error('맘스터치 크롤링 실패:', err.message);
    process.exit(1);
  });
}
