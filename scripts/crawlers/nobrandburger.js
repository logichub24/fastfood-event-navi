// 노브랜드버거 이벤트를 수집한다.
// 신세계푸드 코퍼레이트 사이트(shinsegaefood.com) 이벤트 페이지는 2024년 이후 갱신이 없어,
// 실제 진행중 행사가 올라오는 주문 사이트(order.nobrandburger.com)의 API를 쓴다.
// POST /nbb.app/NB70201.json, form `message=<JSON>` 형식. eventTypeCode:"60"이 이벤트 목록.
//
// ⚠️ 2026-12-24 원인 확인: order.nobrandburger.com 은 GSLB(신세계 GSLB)가 A레코드 2개를
// 돌려주는데, 그중 한 IP(202.3.21.52)는 연결이 막혀 응답이 오지 않는다.
//   - 202.3.21.52  → 연결 타임아웃
//   - 202.3.28.159 → 0.4초 내 200 응답
// Node의 dns.lookup은 이 중 하나를 골라 쓰기 때문에, 운 나쁘게 막힌 IP를 고르면
// 15초/60초 타임아웃이 반복됐다. 그래서 A레코드를 모두 받아 reachable한 IP를 찾아 쓴다.

const dns = require('dns');
const axios = require('axios');

const HOST = 'order.nobrandburger.com';
const ENDPOINT = `https://${HOST}/nbb.app/NB70201.json`;
const LINK = 'https://order.nobrandburger.com/event/';

// 실제 브라우저가 보내는 헤더 묶음. 'Mozilla/5.0'만 보내면 응답이 느려지거나 막혔다.
const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
  'Content-Type': 'application/x-www-form-urlencoded',
  Origin: 'https://order.nobrandburger.com',
  Referer: 'https://order.nobrandburger.com/event/',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
};

// IP 하나당 연결 시도 상한. 정상 IP는 0.5초 안에 응답하므로 넉넉하다.
const PER_IP_TIMEOUT_MS = 12000;
// 한 브랜드 수집 시도 전체에서 기다려 줄 최대 시간. 이 안에 여러 IP를 차례로 시도한다.
const TOTAL_BUDGET_MS = 55000;
const MAX_ROUNDS = 3;

function toIsoDate(yyyymmdd) {
  const m = String(yyyymmdd || '').match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// c-ares(resolve4)와 OS 리졸버(getaddrinfo)가 서로 다른 IP를 돌려줄 때가 있어
// 둘 다 조회해 후보를 모은다.
function resolveIps() {
  return new Promise((resolve) => {
    dns.resolve4(HOST, (err, addresses) => {
      resolve(err || !Array.isArray(addresses) ? [] : addresses);
    });
  });
}

function lookupIps() {
  return new Promise((resolve) => {
    dns.lookup(HOST, { all: true, family: 4 }, (err, addresses) => {
      resolve(err || !Array.isArray(addresses) ? [] : addresses.map((a) => a.address));
    });
  });
}

function postToIp(body, ip, timeoutMs) {
  return axios.post(ENDPOINT, body, {
    headers: BROWSER_HEADERS,
    timeout: timeoutMs,
    // 이 요청에서만 지정한 IP로 연결한다(TLS SNI·Host 헤더는 그대로 도메인 유지).
    lookup: (hostname, options, cb) => cb(null, ip, 4),
  });
}

async function requestEvents(body) {
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const tried = new Set();
  let lastError = null;

  for (let round = 0; round < MAX_ROUNDS && Date.now() < deadline; round++) {
    const candidates = [];
    for (const ips of [await resolveIps(), await lookupIps()]) {
      for (const ip of ips) {
        if (!tried.has(ip) && !candidates.includes(ip)) candidates.push(ip);
      }
    }

    for (const ip of candidates) {
      const remaining = deadline - Date.now();
      if (remaining < 2000) break;
      tried.add(ip);
      try {
        const { data } = await postToIp(body, ip, Math.min(PER_IP_TIMEOUT_MS, remaining));
        console.error(`노브랜드버거: ${ip} 응답 성공`);
        return data;
      } catch (err) {
        lastError = err;
        console.error(`노브랜드버거: ${ip} 시도 실패 - ${err.message}`);
      }
    }

    // GSLB가 다음 조회에서 다른 IP를 줄 수 있으므로 잠시 뒤 다시 조회한다.
    if (Date.now() < deadline) await new Promise((r) => setTimeout(r, 800));
  }

  // 끝까지 안 되면 기본 경로(OS 리졸버, 60초)로 마지막 시도
  try {
    const { data } = await axios.post(ENDPOINT, body, { headers: BROWSER_HEADERS, timeout: 60000 });
    return data;
  } catch (err) {
    throw lastError ? lastError : err;
  }
}

async function crawlNobrandburger() {
  const message = JSON.stringify({
    header: { trcode: 'NB70201', app_key: 'NOBBANP0', is_crypt: false, member_number: '', device_os_type: 'Web' },
    body: { eventTypeCode: '60', eventUseYesNo: 'Y', pagingRowCount: '100', pagingStartRow: '1' },
  });
  const data = await requestEvents(`message=${encodeURIComponent(message)}`);

  const list = data?.body?.eventList || [];

  return list
    .filter((e) => e.eventTitle && e.eventUseYesNo === 'Y')
    .map((e) => ({
      brand: 'NOBRANDBURGER',
      id: String(e.eventCode),
      title: e.eventTitle.trim(),
      image: e.eventListImageUrl || e.eventMainImageUrl || '',
      link: LINK,
      startDate: toIsoDate(e.eventStartDate),
      endDate: toIsoDate(e.eventEndDate),
      isOngoingText: '진행중',
    }));
}

module.exports = { crawlNobrandburger };

if (require.main === module) {
  crawlNobrandburger().then((items) => {
    console.log(JSON.stringify(items, null, 2));
    console.error(`노브랜드버거: ${items.length}개 수집`);
  }).catch((err) => {
    console.error('노브랜드버거 크롤링 실패:', err.message);
    process.exit(1);
  });
}
