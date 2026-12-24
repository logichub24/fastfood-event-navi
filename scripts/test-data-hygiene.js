// 데이터 정리 규칙(제목 태그 제거·낡은 행사 판정) 회귀 테스트.
// 실행: node scripts/test-data-hygiene.js
const assert = require('assert');
const { cleanTitle, staleReason, isSentinelEndDate } = require('./runAll');
const { parsePeriod } = require('./crawlers/frankburger');

const TODAY = '2026-12-24';

// --- cleanTitle ---
assert.strictEqual(cleanTitle('겉은 바삭 속은 쫄깃! 2022년 맥윙<sub>™</sub> 출시!'), '겉은 바삭 속은 쫄깃! 2022년 맥윙™ 출시!');
assert.strictEqual(cleanTitle('맥도날드가 찾은 한국의 맛,<br> 우리 쌀의 바삭한 매력!'), '맥도날드가 찾은 한국의 맛, 우리 쌀의 바삭한 매력!');
assert.strictEqual(cleanTitle('세상 가장 맛있는 기부, <br>행운버거<sub class=reg>®</sub>와 함께 하세요!'), '세상 가장 맛있는 기부, 행운버거®와 함께 하세요!');
assert.strictEqual(cleanTitle('  NEW 맥크리스피 &amp; 맥스파이시출시\u200b  '), 'NEW 맥크리스피 & 맥스파이시출시');
assert.strictEqual(cleanTitle('제목 <sub'), '제목');
assert.strictEqual(cleanTitle('A <b 그리고 C'), 'A <b 그리고 C');
assert.strictEqual(cleanTitle(null), '');

// --- isSentinelEndDate ---
assert.strictEqual(isSentinelEndDate('9999-12-31'), true);
assert.strictEqual(isSentinelEndDate('2099-12-31'), true);
assert.strictEqual(isSentinelEndDate('2050-09-30'), true);
assert.strictEqual(isSentinelEndDate('2027-01-31'), false);
assert.strictEqual(isSentinelEndDate(null), false);

// --- staleReason ---
const base = { title: '행사', startDate: '2026-12-01', endDate: '2026-12-31' };
assert.strictEqual(staleReason(base, TODAY), null);
// 날짜가 둘 다 없으면 제외 (맥도날드 2022~2024 옛 행사)
assert.strictEqual(staleReason({ title: '겉은 바삭 속은 쫄깃! 2022년 맥윙™ 출시!', startDate: null, endDate: null }, TODAY), 'no-dates');
assert.strictEqual(staleReason({ title: '맥도날드 M오더', startDate: null, endDate: null }, TODAY), 'no-dates');
// 제목에 지난 연도가 박히면 제외
assert.strictEqual(staleReason({ title: '2024년 맥도날드 패밀리 워킹 페스티벌', startDate: '2026-12-01', endDate: '2026-12-31' }, TODAY), 'old-year:2024');
assert.strictEqual(staleReason({ title: '2026 버거킹 어워즈', startDate: '2026-12-21', endDate: '2026-12-27' }, TODAY), null);
// 상시(센티널/종료일 없음)인데 24개월 넘게 된 시작일
assert.strictEqual(staleReason({ title: '24시간 딜리버리', startDate: '2020-07-10', endDate: '9999-12-31' }, TODAY), 'stale-permanent:2020-07-10');
// 명시적 예외: 롯데리아 리아런치는 24개월이 지났어도 지금도 유효한 상시 할인이라 유지
assert.strictEqual(staleReason({ title: '10:30부터 14시 리아런치 할인!', startDate: '2023-04-14', endDate: '9999-12-31' }, TODAY), null);
assert.strictEqual(staleReason({ brand: 'LOTTERIA', title: '10:30부터 14시 리아런치 할인!', startDate: '2023-04-14', endDate: '9999-12-31' }, TODAY), null);
// 24개월 안쪽의 상시는 유지
assert.strictEqual(staleReason({ title: '신규 회원 가입 혜택', startDate: '2025-01-01', endDate: '2099-12-31' }, TODAY), null);
assert.strictEqual(staleReason({ title: 'Flame 적립', startDate: '2025-12-22', endDate: '2050-09-30' }, TODAY), null);
// 종료일이 null이어도 시작일이 오래됐으면 제외, 최근이면 유지 (프랭크버거·서브웨이 상시)
assert.strictEqual(staleReason({ title: '프랭크버거 런치할인', startDate: '2026-06-01', endDate: null }, TODAY), null);
assert.strictEqual(staleReason({ title: '옛 상시', startDate: '2024-01-01', endDate: null }, TODAY), 'stale-permanent:2024-01-01');

// --- frankburger 기간 파싱 ---
assert.deepStrictEqual(parsePeriod('이벤트 진행중 2026/12/16 ~ 종료시까지'), { startDate: '2026-12-16', endDate: null });
assert.deepStrictEqual(parsePeriod('2026/06/01 ~ 종료시까지'), { startDate: '2026-06-01', endDate: null });
assert.deepStrictEqual(parsePeriod('2026/12/16 ~ 2026/12/31'), { startDate: '2026-12-16', endDate: '2026-12-31' });
assert.deepStrictEqual(parsePeriod('기간 없음'), { startDate: null, endDate: null });

console.log('data hygiene tests: all passed');
