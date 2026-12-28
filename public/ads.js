// 토스인앱(Apps in Toss) 광고 SDK 연동.
// 일반 브라우저에서는 isSupported()가 false라 전부 조용히 no-op되고,
// 토스 앱 WebView 안에서 열렸을 때만 실제 광고가 붙는다.
import { TossAds, loadFullScreenAd, showFullScreenAd, share, getCurrentLocation, Accuracy, requestNotificationAgreement } from 'https://esm.sh/@apps-in-toss/web-bridge@2.9.2';

const AD_CONFIG = {
  banner: 'ait.v2.live.2d12e1c821d44d97',
  interstitial: 'ait.v2.live.ac39f712a06f42c5',
};

let interstitialReady = false;

// 광고 상태(로드 완료·노출·닫힘)가 바뀔 때 화면의 '광고' 안내 배지와 CTA 문구가
// 바로 최신 상태를 반영하도록 커스텀 이벤트를 띄운다. app.js가 이걸 듣는다.
function notifyAdStateChange() {
  try {
    window.dispatchEvent(new CustomEvent('toss-ad-state'));
  } catch (e) { /* 구형 WebView 등 CustomEvent 미지원이면 배지만 갱신이 늦어질 뿐이다 */ }
}

function loadInterstitial() {
  if (!loadFullScreenAd.isSupported || !loadFullScreenAd.isSupported()) return;
  loadFullScreenAd({
    options: { adGroupId: AD_CONFIG.interstitial },
    onEvent: (event) => {
      if (event.type === 'loaded') {
        interstitialReady = true;
        notifyAdStateChange();
      }
    },
    onError: () => {
      interstitialReady = false;
      notifyAdStateChange();
    },
  });
}

// 전면광고를 실제로 띄우고, 광고가 닫히면(또는 실패·오류 시) done을 반드시 한 번만 호출한다.
// 사용자가 확인 시트에서 '광고 보고 계속'을 누른 뒤에만 불린다.
function showInterstitial(done) {
  if (!interstitialReady) { done?.('not-ready'); return; }

  let settled = false;
  let fallbackTimer = null;
  const finish = (reason) => {
    if (settled) return;
    settled = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    interstitialReady = false;
    loadInterstitial(); // 닫힌 뒤 다음 광고를 다시 받아둔다
    notifyAdStateChange();
    done?.(reason);
  };

  // 어떤 이유로든 SDK 이벤트가 끝내 오지 않아도 사용자가 화면에 갇히지 않게 하는 안전장치.
  // 광고가 실제로 떠 있는 동안 먼저 발동하지 않도록 충분히 길게 잡는다.
  fallbackTimer = setTimeout(() => finish('timeout'), 60000);

  try {
    const ret = showFullScreenAd({
      options: { adGroupId: AD_CONFIG.interstitial },
      onEvent: (event) => {
        if (event.type === 'dismissed' || event.type === 'failedToShow') finish(event.type);
      },
      onError: () => finish('error'),
    });
    if (ret && typeof ret.then === 'function') {
      // SDK 버전에 따라 Promise를 돌려주면 거절도 실패로 처리한다.
      ret.then((ok) => { if (ok === false) finish('failedToShow'); }).catch(() => finish('error'));
    } else if (ret === false) {
      finish('failedToShow');
    }
  } catch (e) {
    finish('error');
  }
}

// 행동 기반 전면광고 트리거.
// skipFirst: 처음 N번은 건너뛴다(그 기능을 처음 써보는 순간을 보호).
// every: 건너뛴 뒤로 몇 번당 한 번 띄울지.
//
// 시작 유예는 두지 않는다. 평균 체류가 34초라 유예를 걸면 광고가 사실상 꺼진다(45초로 뒀다가 겪음).
// 쿨다운·세션 상한도 두지 않는다. 광고를 띄우면 닫힌 뒤 다음 광고를 다시 받아야 하는데,
// 그 로딩 시간이 자연스러운 쿨다운 역할을 한다(준비 안 됐으면 그 회차는 건너뜀).
const AD_RULES = {
  // 길찾기 - 이미 카카오맵으로 나가는 시점이라 탐색을 끊지 않는다. 매번.
  navigation: { skipFirst: 0, every: 1 },
  // 지도 진입 - 처음 써보는 순간은 보호하고, 두 번째 진입부터 매번.
  map: { skipFirst: 1, every: 1 },
  // 행사 상세 - 카드를 열고 닫는 게 이 앱의 기본 탐색이라 가장 보수적으로. 2·4·6번째.
  detail: { skipFirst: 1, every: 2 },
};
const adTriggerCounts = {};

// 전면광고가 열리기 전에 띄우는 사전 확인 시트 문구.
// 앱인토스 심사 반려(20261225-19 "유저가 예상하기 어려운 시점에 광고가 노출돼요") 대응으로,
// 광고를 바로 띄우지 않고 무엇을 하려다 광고를 만나는지 먼저 알리고 선택을 받는다.
const AD_GATE_COPY = {
  detail: '행사 상세를 보기 전에',
  map: '지도를 보기 전에',
  navigation: '카카오맵 길찾기로 이동하기 전에',
};

let pendingGate = null; // { trigger, count, onProceed }

function isRuleDue(trigger, count) {
  const rule = AD_RULES[trigger];
  if (!rule) return false;
  if (count <= rule.skipFirst) return false;
  return (count - rule.skipFirst - 1) % rule.every === 0;
}

function nextAttemptCount(trigger) {
  return (adTriggerCounts[trigger] || 0) + 1;
}

// UI가 '다음 탭에서 광고 안내를 어떻게 보여줄지' 물어보는 창구.
// due: 규칙상 다음 탭이 광고 회차인지
// ready: 전면광고가 지금 준비돼 있는지
// willShow: 다음 탭에서 실제로 사전 확인 시트가 뜨는지(토스 앱 안 + 규칙 해당 + 광고 준비됨)
window.getAdGateState = function getAdGateState(trigger) {
  const inTossApp = document.body.classList.contains('in-toss-app');
  const due = isRuleDue(trigger, nextAttemptCount(trigger));
  return { inTossApp, due, ready: interstitialReady, willShow: inTossApp && due && interstitialReady };
};

// 다음 탭이 실제로 광고 확인 시트를 띄우는 회차인지 (간단 버전).
window.willNextAdTrigger = function willNextAdTrigger(trigger) {
  return window.getAdGateState(trigger).willShow;
};

function closeAdGateUi() {
  const bg = document.getElementById('adGateBg');
  if (bg) bg.classList.remove('active');
}

function openAdGate(trigger, count, proceed) {
  const bg = document.getElementById('adGateBg');
  const desc = document.getElementById('adGateDesc');
  if (!bg || !desc) {
    // 확인 시트 마크업이 없으면 광고를 띄우지 않고 바로 진행한다 (사용자가 막히지 않게).
    adTriggerCounts[trigger] = count;
    proceed();
    return;
  }
  const lead = AD_GATE_COPY[trigger] || '계속하기 전에';
  desc.textContent = `${lead}\n짧은 광고를 시청하면 바로 이어서 열려요.`;
  pendingGate = { trigger, count, onProceed: proceed };
  bg.classList.add('active');
}

// 확인 시트의 '광고 보고 계속': 광고를 띄우고, 광고가 닫히면(또는 실패해도) 원래 동작을 이어간다.
window.confirmAdGate = function confirmAdGate() {
  if (!pendingGate) return;
  const gate = pendingGate;
  pendingGate = null;
  closeAdGateUi();

  adTriggerCounts[gate.trigger] = gate.count;
  window.tossLog?.('impression', { log_name: `interstitial_${gate.trigger}` });
  notifyAdStateChange();
  showInterstitial(() => gate.onProceed());
};

// 확인 시트의 '닫기': 광고도, 원래 동작도 진행하지 않는다.
// 회차 카운트를 소모하지 않으므로 다시 누르면 같은 안내가 다시 뜬다.
window.cancelAdGate = function cancelAdGate() {
  if (!pendingGate) return;
  pendingGate = null;
  closeAdGateUi();
  notifyAdStateChange();
};

// 광고 트리거 진입점. 원래 동작(onProceed)은
// 1) 광고 회차가 아니거나 2) 광고가 준비 안 됐으면 곧바로,
// 3) 광고 회차이고 준비됐으면 사전 확인 시트에서 '광고 보고 계속'을 누른 뒤 광고가 닫히면 실행된다.
// 반환값: 사전 확인 시트/광고 흐름으로 넘겼으면 true(호출부가 기본 동작을 막아야 함), 바로 진행했으면 false.
window.onAdTrigger = function onAdTrigger(trigger, onProceed) {
  const proceed = typeof onProceed === 'function' ? onProceed : function () {};
  if (!AD_RULES[trigger]) { proceed(); return false; }

  const count = nextAttemptCount(trigger);

  // 1) 규칙상 광고 회차가 아니면: 기존과 동일하게 광고 없이 바로 진행.
  if (!isRuleDue(trigger, count)) {
    adTriggerCounts[trigger] = count;
    notifyAdStateChange();
    proceed();
    return false;
  }

  // 2) 광고 회차지만 전면광고가 준비돼 있지 않으면: 확인 시트 없이 바로 진행
  //    (기존과 동일하게 이 회차는 광고 없이 넘어간다).
  if (!interstitialReady) {
    adTriggerCounts[trigger] = count;
    notifyAdStateChange();
    proceed();
    return false;
  }

  // 3) 광고 회차 + 준비됨: 전면광고를 바로 띄우지 않고 사전 확인 시트부터 연다.
  openAdGate(trigger, count, proceed);
  return true;
};

// TODO: 콘솔 > 스마트 발송 > 기능성 탭에서 알림 동의문(발송 코드)을 등록한 뒤 아래 코드로 교체할 것.
// 이 값이 없으면 실제 동의창이 뜨지 않거나 에러가 남 (등록 전까지는 호출부에서 안내만 노출).
const NOTIFICATION_TEMPLATE_CODE = 'PLACEHOLDER_TEMPLATE_CODE';

// 알림 수신 동의를 요청하는 클라이언트 측 훅. 동의를 받아도 실제 발송은 별도로
// (콘솔의 "토스에게 발송 요청" 또는 서버의 스마트 발송 API 호출) 이뤄져야 함 - 이 함수는 그 전 단계인
// "사용자 동의"만 담당한다.
window.tossRequestNotificationAgreement = function tossRequestNotificationAgreement() {
  return new Promise((resolve, reject) => {
    if (!requestNotificationAgreement) { reject(new Error('알림 동의 기능을 지원하지 않아요.')); return; }
    // 템플릿 코드 미등록 상태로 호출하면 동의창이 안 뜨거나 에러가 난다.
    // 등록 전까지는 SDK를 부르지 않고 안내만 하도록 여기서 끊는다.
    if (NOTIFICATION_TEMPLATE_CODE === 'PLACEHOLDER_TEMPLATE_CODE') {
      reject(new Error('알림 기능을 준비 중이에요.'));
      return;
    }
    requestNotificationAgreement({
      options: { templateCode: NOTIFICATION_TEMPLATE_CODE },
      onEvent: (event) => resolve(event),
      onError: (error) => reject(error),
    });
  });
};

// 계측(@apps-in-toss/web-analytics)은 제거했다.
// 이 패키지는 @apps-in-toss/web-bridge를 peerDependency로 갖는데, esm.sh에서 동적 import하면
// 브릿지 SDK가 두 번째 사본으로 또 로드된다. 네이티브 통신 채널이 충돌해 광고가 전부 죽었다.
// (출시본은 정상, 계측을 넣은 빌드만 광고 미노출 → 이 import가 원인)
// 다시 넣으려면 esm.sh 런타임 로드가 아니라 브릿지와 같은 인스턴스를 쓰는 방식이어야 한다.
// 호출부는 모두 window.tossLog?.(...) 형태라 이 함수가 없어도 조용히 넘어간다.

// 토스 앱 안에서는 navigator.share 대신 SDK 네이티브 공유 시트를 써야 함.
window.tossShare = function tossShare(message) {
  return share({ message });
};

// 토스 앱 안에서는 navigator.geolocation이 막혀있을 수 있어 SDK 전용 위치 정보 함수를 써야 함.
// 권한 거부/실패 시 reject되므로 호출 쪽에서 catch로 토스트 안내를 띄워야 함.
window.tossGetCurrentLocation = function tossGetCurrentLocation() {
  return getCurrentLocation({ accuracy: Accuracy.Balanced });
};

function init() {
  // 토스 앱 밖에서는 isSupported()가 false를 주지 않고 예외를 던지는 경우가 있다
  // (esm.sh가 주는 SDK 빌드에 따라 다름). 예외가 새면 아래 배너·전면광고 등록이
  // 통째로 건너뛰어지므로 여기서 잡는다. 토스 앱 안에서의 동작은 그대로다.
  let supported = false;
  try {
    supported = !!(TossAds.initialize.isSupported && TossAds.initialize.isSupported());
  } catch (e) {
    return;
  }
  if (!supported) return;

  document.body.classList.add('in-toss-app');
  window.isTossAdSupported = true;
  // 토스 앱 안이 된 순간부터 광고 안내 배지와 CTA 문구가 보이도록 알린다.
  notifyAdStateChange();

  TossAds.initialize({
    callbacks: {
      onInitialized: () => {
        const slot = document.getElementById('adBannerSlot');
        if (slot) TossAds.attachBanner(AD_CONFIG.banner, slot);
        loadInterstitial();
      },
    },
  });
}

// 이 파일은 type="module"이고 esm.sh에서 SDK를 받아온다. 그 네트워크 요청이 늦어지면
// 모듈 본문이 DOMContentLoaded 이후에 실행될 수 있는데, 그때 리스너만 걸어두면 init이 영영 안 돈다.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
