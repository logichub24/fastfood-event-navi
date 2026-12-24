const axios = require('axios');
const cheerio = require('cheerio');

// board=event_01&tab=1 이 서버사이드에서 이미 "진행중 이벤트"만 걸러줌
const URL = 'https://frankburger.co.kr/board/index.php?board=event_01&tab=1';
const SITE = 'https://frankburger.co.kr';

// 목록의 기간 표기는 두 가지다.
//   '2026/12/16 ~ 2026/12/31'  -> 시작·종료 모두 있음
//   '2026/12/16 ~ 종료시까지'   -> 시작일만 있고 종료일 없음(상시)
// 종료일이 없는 상시 행사는 그동안 날짜 파싱에 실패해 startDate/endDate가 둘 다 null로
// 저장됐고, 그 결과 "날짜 없는 상시"로만 보였다. 시작일은 살리고 종료일만 null로 둔다.
function parsePeriod(text) {
  const full = text.match(/(\d{4})\/(\d{2})\/(\d{2})\s*~\s*(\d{4})\/(\d{2})\/(\d{2})/);
  if (full) {
    return {
      startDate: `${full[1]}-${full[2]}-${full[3]}`,
      endDate: `${full[4]}-${full[5]}-${full[6]}`,
    };
  }
  const open = text.match(/(\d{4})\/(\d{2})\/(\d{2})\s*~\s*(?:종료\s*시까지|상시)/);
  if (open) {
    return { startDate: `${open[1]}-${open[2]}-${open[3]}`, endDate: null };
  }
  return { startDate: null, endDate: null };
}

async function crawlFrankburger() {
  const { data } = await axios.get(URL, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    timeout: 15000,
  });
  const $ = cheerio.load(data);
  const items = [];

  $('ul.board_list > li').each((_, el) => {
    const $el = $(el);
    const title = $el.find('.board_list_title').first().text().trim();
    if (!title) return;

    const descText = $el.find('.board_list_desc').first().text().replace(/\s+/g, ' ').trim();
    const { startDate, endDate } = parsePeriod(descText);

    const rawImg = $el.find('.board_list_thumb img').attr('src') || '';
    const image = rawImg.startsWith('http') ? rawImg : SITE + rawImg;

    const rawLink = $el.find('a').first().attr('href') || '';
    const link = rawLink.startsWith('http') ? rawLink : SITE + rawLink;
    const idMatch = rawLink.match(/idx=(\d+)/);

    items.push({
      brand: 'FRANKBURGER',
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

module.exports = { crawlFrankburger, parsePeriod };

if (require.main === module) {
  crawlFrankburger().then((items) => {
    console.log(JSON.stringify(items, null, 2));
    console.error(`프랭크버거: ${items.length}개 수집`);
  }).catch((err) => {
    console.error('프랭크버거 크롤링 실패:', err.message);
    process.exit(1);
  });
}
