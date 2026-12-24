const fs = require('fs');
const path = require('path');

const { crawlMcdonalds } = require('./crawlers/mcdonalds');
const { crawlKFC } = require('./crawlers/kfc');
const { crawlLotteria } = require('./crawlers/lotteria');
const { crawlMomstouch } = require('./crawlers/momstouch');
const { crawlFrankburger } = require('./crawlers/frankburger');
const { crawlShakeshack } = require('./crawlers/shakeshack');
const { crawlSubway } = require('./crawlers/subway');
const { crawlBurgerking } = require('./crawlers/burgerking');
const { crawlNobrandburger } = require('./crawlers/nobrandburger');

const OUT_PATH = path.join(__dirname, '..', 'public', 'deals.json');

// 이벤트 제목 키워드로 카테고리를 추정한다. 앱의 CATEGORIES 목록과 맞춰야 함.
// 순서가 우선순위 - 위에서부터 먼저 매칭되는 카테고리로 분류한다.
const CATEGORY_RULES = [
  ['신메뉴', /신메뉴|신제품|NEW\b|출시/i],
  ['시간대 특가', /타임|런치|브레이크|나이트|올데이|데이!|시부터.*시까지|시~.*시/],
  ['세트･콤보', /세트|콤보|박스|팩\b/],
  ['배달', /배달|배민|쿠팡이츠|요기요|땡겨요|딜리버리/],
  ['멤버십･앱', /멤버십|회원|APP|앱\b/i],
  ['쿠폰･할인', /쿠폰|할인|무료|세일|이벤트/],
];

// 브랜드 표시 이름(로그·요약용).
const BRAND_LABELS = {
  MCDONALDS: '맥도날드',
  KFC: 'KFC',
  LOTTERIA: '롯데리아',
  MOMSTOUCH: '맘스터치',
  FRANKBURGER: '프랭크버거',
  SHAKESHACK: '쉐이크쉑',
  SUBWAY: '서브웨이',
  BURGERKING: '버거킹',
  NOBRANDBURGER: '노브랜드버거',
};

// 종료일을 2050년 이후로 박아둔 값(9999-12-31, 2099-12-31, 2050-09-30 등)은
// 실제 마감일이 아니라 "상시/무기한" 표기다. 24개월보다 오래된 상시 행사는
// 낡은 안내문이 목록에 영구히 남으므로 정리 대상으로 본다.
const SENTINEL_END_MIN_YEAR = 2050;
const STALE_PERMANENT_MONTHS = 24;
// 시작일이 24개월을 넘겼지만 지금도 유효한 상시 혜택은 명시적으로 유지한다.
// 예: 롯데리아 '10:30부터 14시 리아런치 할인!' (2023-04-14~상시, 현재도 진행 중)
const STALE_EXCEPTIONS = [/리아런치/];

function decodeEntities(str) {
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, code) => {
    const key = code.toLowerCase();
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    if (Object.prototype.hasOwnProperty.call(named, key)) return named[key];
    if (key.startsWith('#')) {
      const n = key.startsWith('#x') ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      if (Number.isFinite(n) && n > 0 && n < 0x110000) return String.fromCodePoint(n);
    }
    return m;
  });
}

// 소스 HTML에서 제목을 가져올 때 섞여 들어오는 태그·엔티티를 걷어낸다.
// 예: '겉은 바삭 속은 쫄깃! 2022년 맥윙<sub>™</sub> 출시!' -> '겉은 바삭 속은 쫄깃! 2022년 맥윙™ 출시!'
//     '한국의 맛,<br> 우리 쌀의…' -> '한국의 맛, 우리 쌀의…'
function cleanTitle(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw;
  s = s.replace(/<\s*br\s*\/?\s*>/gi, ' ');
  s = s.replace(/<\s*\/\s*(p|div|li|span)\s*>/gi, ' ');
  s = s.replace(/<[^>]*>/g, '');
  s = s.replace(/<\/?[a-zA-Z][^>\s]*$/, ''); // 끝이 잘린 태그 (공백이 없을 때만)
  s = decodeEntities(s);
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function monthsBefore(isoDate, months) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 - months, d));
  return dt.toISOString().slice(0, 10);
}

function isSentinelEndDate(endDate) {
  return !!endDate && Number(endDate.slice(0, 4)) >= SENTINEL_END_MIN_YEAR;
}

// 목록에서 빼야 할 낡은 항목인지 판정한다. 문제가 없으면 null.
// - 시작일도 종료일도 없음: 상시로 둘 근거가 없고, 실제로 2022~2024년 맥도날드 옛 행사가 여기 해당한다.
// - 제목에 현재 연도보다 오래된 연도가 명시됨: 예 '2022년 맥윙 … 출시!'
// - 종료일 없음/센티널(2050년 이후)인 상시 행사인데 시작일이 24개월보다 오래됨.
function staleReason(item, today) {
  const title = String(item.title || '');
  if (STALE_EXCEPTIONS.some((re) => re.test(title))) return null;

  const startDate = item.startDate || null;
  const endDate = item.endDate || null;
  if (!startDate && !endDate) return 'no-dates';

  const years = [...String(item.title || '').matchAll(/\b((?:19|20)\d{2})\s*년/g)].map((m) => Number(m[1]));
  const currentYear = Number(today.slice(0, 4));
  if (years.length > 0) {
    const newest = Math.max(...years);
    if (newest < currentYear) return `old-year:${newest}`;
  }

  const openEnded = !endDate || isSentinelEndDate(endDate);
  if (openEnded && startDate) {
    const cutoff = monthsBefore(today, STALE_PERMANENT_MONTHS);
    if (startDate < cutoff) return `stale-permanent:${startDate}`;
  }
  return null;
}

function guessCategory(title) {
  for (const [category, pattern] of CATEGORY_RULES) {
    if (pattern.test(title)) return category;
  }
  return '메뉴소식';
}

// 크롤은 GitHub Actions(UTC)와 이 PC(KST) 양쪽에서 도는데 사용자는 모두 한국에 있다.
// 실행 환경의 로컬 시각을 쓰면 UTC 러너에서 하루 늦게 계산돼,
// 어제 끝난 행사가 "오늘 마감"으로 하루 더 노출된다(실제로 발생함).
// daysBetween()이 이미 +09:00 기준이므로 여기도 KST로 맞춘다.
function todayStr() {
  const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
  return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  const from = new Date(fromIso + 'T00:00:00+09:00');
  const to = new Date(toIso + 'T00:00:00+09:00');
  return Math.round((to - from) / 86400000);
}

// 재시도 로직: 실패 시 delayMs 간격으로 최대 maxRetries회 재시도
async function withRetry(fn, label, maxRetries = 3, delayMs = 3000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn();
      if (attempt > 1) console.error(`${label}: ${attempt}번째 시도에서 성공`);
      return result;
    } catch (err) {
      console.error(`${label}: 시도 ${attempt}/${maxRetries} 실패 - ${err.message}`);
      if (attempt < maxRetries) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error(`${label}: ${maxRetries}회 시도 모두 실패`);
}

function extractBrandItemsFromOldDB(oldDB, brand) {
  return oldDB.filter((p) => p.brand === brand);
}

// GitHub Actions 로그에 노란 경고로 띄우는 워크플로 명령. 한 줄이어야 한다.
function escapeWorkflowCommand(msg) {
  return String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    fs.appendFileSync(summaryPath, markdown + '\n', 'utf-8');
  } catch (e) {
    console.error(`GITHUB_STEP_SUMMARY 기록 실패: ${e.message}`);
  }
}

function buildSummaryMarkdown(today, statuses, finalCount, droppedLog) {
  const lines = [];
  lines.push(`## 패스트푸드 행사 크롤 결과 (${today} KST)`);
  lines.push('');
  lines.push(`최종 반영 **${finalCount}건**`);
  lines.push('');
  lines.push('| 브랜드 | 상태 | 수집 | 반영 | 비고 |');
  lines.push('| --- | --- | ---: | ---: | --- |');
  for (const s of statuses) {
    const label = BRAND_LABELS[s.brand] || s.brand;
    const statusText = s.status === 'ok' ? '✅ 성공' : s.status === 'fallback' ? '⚠️ 전날 데이터 유지' : '❌ 실패';
    const note = [];
    if (s.status !== 'ok') note.push(s.error || '수집 0건');
    if (s.fallback > 0) note.push(`기존 ${s.fallback}건 재사용`);
    if (s.dropped > 0) note.push(`정리 ${s.dropped}건 제외`);
    lines.push(`| ${label} | ${statusText} | ${s.crawled} | ${s.used} | ${note.join(', ')} |`);
  }
  if (droppedLog.length > 0) {
    lines.push('');
    lines.push('<details><summary>정리된 항목</summary>');
    lines.push('');
    for (const d of droppedLog) lines.push(`- \`${d.brand}:${d.id}\` ${d.title} — ${d.reason}`);
    lines.push('');
    lines.push('</details>');
  }
  return lines.join('\n');
}

async function run() {
  let oldDB = [];
  try {
    oldDB = JSON.parse(fs.readFileSync(OUT_PATH, 'utf-8'));
    console.error(`기존 deals.json 로드: ${oldDB.length}건`);
  } catch (e) {
    // 첫 실행 등으로 기존 파일이 없으면 폴백 없이 진행
  }
  const oldIds = new Set(oldDB.map((p) => `${p.brand}:${p.id}`));

  const crawlers = [
    ['MCDONALDS', crawlMcdonalds],
    ['KFC', crawlKFC],
    ['LOTTERIA', crawlLotteria],
    ['MOMSTOUCH', crawlMomstouch],
    ['FRANKBURGER', crawlFrankburger],
    ['SHAKESHACK', crawlShakeshack],
    ['SUBWAY', crawlSubway],
    ['BURGERKING', crawlBurgerking],
    ['NOBRANDBURGER', crawlNobrandburger],
  ];

  let all = [];
  const statuses = [];
  for (const [brand, crawlFn] of crawlers) {
    const label = BRAND_LABELS[brand] || brand;
    let items = [];
    let crawled = 0;
    let error = '';
    try {
      items = await withRetry(() => crawlFn(), brand);
      crawled = items.length;
      console.error(`${brand}: ${items.length}개 수집 완료`);
    } catch (err) {
      error = err.message;
      console.error(`${brand} 크롤링 최종 실패:`, err.message);
    }

    // 제목 정규화는 폴백 데이터에도 적용한다(예전 크롤이 넣은 태그가 남아 있을 수 있음).
    items = items
      .map((item) => ({ ...item, title: cleanTitle(item.title) }))
      .filter((item) => item.title);

    let status = crawled > 0 ? 'ok' : 'failed';
    let fallbackCount = 0;
    if (items.length === 0) {
      const fallback = extractBrandItemsFromOldDB(oldDB, brand);
      if (fallback.length > 0) {
        fallbackCount = fallback.length;
        console.error(`${brand}: 0건 수집되어 전날 데이터 ${fallback.length}건으로 대체합니다. (크롤러 점검 필요)`);
        items = fallback
          .map(({ category, ongoing, daysLeft, isNew, ...rest }) => ({ ...rest, title: cleanTitle(rest.title) }))
          .filter((item) => item.title);
        status = 'fallback';
      }
    }

    const oldCount = oldDB.filter((p) => p.brand === brand).length;
    if (oldCount > 0 && items.length < oldCount * 0.3) {
      console.error(`⚠️  ${brand}: 수집량 급감 감지 (전날 ${oldCount}건 → 오늘 ${items.length}건). 크롤러 점검 권장.`);
    }

    statuses.push({ brand, status, crawled, fallback: fallbackCount, used: items.length, error, dropped: 0 });
    if (status !== 'ok') {
      // 조용히 넘어가지 않게 Actions 요약과 경고 주석으로 드러낸다. (배포 자체는 막지 않음)
      console.log(
        `::warning title=${escapeWorkflowCommand(`${label} 크롤 ${status === 'fallback' ? '대체' : '실패'}`)}::` +
          escapeWorkflowCommand(
            status === 'fallback'
              ? `수집 0건 (${error || '결과 없음'}) → 기존 데이터 ${items.length}건 유지`
              : `수집 0건 (${error || '결과 없음'}) → 반영할 데이터 없음`
          )
      );
    }
    all = all.concat(items);
  }

  if (all.length === 0) {
    console.error('모든 브랜드 수집에 실패하여 deals.json을 갱신하지 않습니다.');
    appendStepSummary('## 패스트푸드 행사 크롤 결과\n\n❌ 모든 브랜드 수집 실패 — deals.json을 갱신하지 않았습니다.\n');
    process.exit(1);
  }

  const today = todayStr();
  const droppedLog = [];
  const final = [];
  for (const item of all) {
    const reason = staleReason(item, today);
    if (reason) {
      droppedLog.push({ brand: item.brand, id: item.id, title: item.title, reason });
      const st = statuses.find((s) => s.brand === item.brand);
      if (st) st.dropped += 1;
      continue;
    }
    // 센티널 종료일은 상시(null)로 정규화해 앱이 '상시 진행'으로 표시하고
    // 정렬에서도 뒤로 가게 한다.
    const endDate = isSentinelEndDate(item.endDate) ? null : item.endDate || null;
    const startDate = item.startDate || null;
    const ongoing = !endDate || endDate >= today;
    const daysLeft = endDate ? daysBetween(today, endDate) : null;
    final.push({
      ...item,
      startDate,
      endDate,
      category: guessCategory(item.title),
      ongoing,
      daysLeft,
      isNew: !oldIds.has(`${item.brand}:${item.id}`),
    });
  }

  const ongoingFinal = final
    .filter((item) => item.ongoing) // 종료된 이벤트는 목록에서 제외
    .sort((a, b) => {
      // 마감 임박순 정렬, 상시(daysLeft null)는 맨 뒤로
      if (a.daysLeft === null && b.daysLeft === null) return 0;
      if (a.daysLeft === null) return 1;
      if (b.daysLeft === null) return -1;
      return a.daysLeft - b.daysLeft;
    });

  for (const s of statuses) {
    s.used = ongoingFinal.filter((x) => x.brand === s.brand).length;
  }

  if (droppedLog.length > 0) {
    console.error(`정리: 낡은 항목 ${droppedLog.length}건 제외`);
    for (const d of droppedLog) console.error(`  - ${d.brand}:${d.id} "${d.title}" (${d.reason})`);
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(ongoingFinal, null, 2), 'utf-8');
  console.error(`deals.json 작성 완료: 이벤트 ${ongoingFinal.length}건 (${OUT_PATH})`);

  const summaryMarkdown = buildSummaryMarkdown(today, statuses, ongoingFinal.length, droppedLog);
  appendStepSummary(summaryMarkdown);
}

module.exports = {
  run,
  cleanTitle,
  staleReason,
  isSentinelEndDate,
  guessCategory,
  monthsBefore,
  todayStr,
  daysBetween,
  SENTINEL_END_MIN_YEAR,
  STALE_PERMANENT_MONTHS,
};

if (require.main === module) {
  run();
}
