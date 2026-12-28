// 토스인앱(Apps in Toss) 광고 SDK 연동.
// SDK 3.x부터 web-bridge/web-analytics가 web-framework 하나로 합쳐졌다.
// 3.x의 isSupported()는 토스 밖에서 false를 주지 않고 TypeError를 던지므로
// 호출부를 반드시 try/catch로 감싼다(2.x는 조용히 false였다).
// 토스 앱 WebView 안에서 열렸을 때만 실제 광고가 붙는다.
import { TossAds, loadFullScreenAd, showFullScreenAd, share, getCurrentLocation, Accuracy, requestNotificationAgreement, Analytics, graniteEvent, Screen } from 'https://esm.sh/@apps-in-toss/web-framework@3.1.1';

const AD_CONFIG = {
  interstitial: 'ait.v2.live.ac39f712a06f42c5',
};

// 광고 상태. 어떤 실패가 나도 UI 이동을 막지 않도록 모든 SDK 호출은 아래 상태 기계를 거친다.
// - ready: 미리 로드된 전면광고를 지금 띄울 수 있는지
// - loading: load 요청이 진행 중인지(중복 load 금지)
// - restricted: 에러 코드 1005(광고 운영 정책상 제한된 지면)를 받았는지.
//   2026-12-26부터 자연 유입 방문자 500명 미만 미니앱은 광고가 제한되고 요청 시 1005를 받는다.
//   한 번 1005를 받으면 이번 세션에서는 다시 요청하지 않는다(짧은 간격 반복 요청 금지).
const adState = {
  ready: false,
  loading: false,
  restricted: false,
  retryTimer: null,
  loadTimer: null,
};

// 1003(재고 부족)·네트워크 오류 뒤 다시 요청하기까지 기다리는 간격.
// 실패한 광고를 짧은 간격으로 반복 요청하지 않도록 한다.
const LOAD_RETRY_DELAY_MS = 60000;
// 표시 실패(failedToShow) 뒤 다음 광고를 다시 로드하기까지의 간격.
const SHOW_FAIL_RETRY_DELAY_MS = 20000;
// loaded 이벤트가 영영 오지 않는 경우 loading 플래그가 고착되지 않도록 하는 안전 해제.
const LOAD_STUCK_MS = 30000;

// 광고 상태(로드 완료·노출·실패·제한)가 바뀔 때 화면의 '광고' 안내 배지와 CTA 문구가
// 바로 최신 상태를 반영하도록 커스텀 이벤트를 띄운다. app.js가 이걸 듣는다.
function notifyAdStateChange() {
  try {
    window.dispatchEvent(new CustomEvent('toss-ad-state'));
  } catch (e) { /* 구형 WebView 등 CustomEvent 미지원이면 배지 갱신이 늦어질 뿐이다 */ }
}

function adErrorCode(error) {
  if (!error || typeof error !== 'object') return null;
  const code = error.code ?? error.errorCode ?? null;
  if (code === null || code === undefined) return null;
  const n = Number(code);
  return Number.isFinite(n) ? n : code;
}

function isSupportedSafely(api) {
  try {
    return !!(api && typeof api.isSupported === 'function' && api.isSupported());
  } catch (e) {
    return false;
  }
}

function clearRetryTimer() {
  if (adState.retryTimer) {
    clearTimeout(adState.retryTimer);
    adState.retryTimer = null;
  }
}

function scheduleLoad(delayMs) {
  if (adState.restricted || adState.retryTimer) return;
  adState.retryTimer = setTimeout(() => {
    adState.retryTimer = null;
    loadInterstitial();
  }, delayMs);
}

function handleAdError(stage, error) {
  adState.ready = false;
  adState.loading = false;
  if (adState.loadTimer) { clearTimeout(adState.loadTimer); adState.loadTimer = null; }
  notifyAdStateChange();

  const code = adErrorCode(error);
  const message = String(error && error.message ? error.message : error || '');
  window.tossLog?.('impression', { log_name: 'interstitial_error', stage, code: code ?? 'unknown' });

  if (code === 1005) {
    // 광고가 제한된 지면: 다시 요청하지 않고 광고를 끈다.
    adState.restricted = true;
    clearRetryTimer();
    return;
  }
  // 1003(광고 재고 부족), NO_AD(구형 안드로이드), 네트워크 오류 등은 일시 상황일 수 있다.
  // 한 번만, 충분한 간격을 두고 다시 시도한다.
  scheduleLoad(stage === 'show' ? SHOW_FAIL_RETRY_DELAY_MS : LOAD_RETRY_DELAY_MS);
  if (message) {
    // 진단용 로그(사용자 화면에는 아무것도 띄우지 않는다)
    try { console.warn(`[ads] ${stage} 실패:`, message); } catch (e) {}
  }
}

function loadInterstitial() {
  if (adState.restricted || adState.loading) return;
  if (!isSupportedSafely(loadFullScreenAd)) return;
  adState.loading = true;
  adState.loadTimer = setTimeout(() => {
    // 응답 없이 오래 걸리면 다음 기회에 다시 시도할 수 있게만 해제한다.
    adState.loading = false;
    adState.loadTimer = null;
  }, LOAD_STUCK_MS);
  try {
    loadFullScreenAd({
      options: { adGroupId: AD_CONFIG.interstitial },
      onEvent: (event) => {
        if (event && event.type === 'loaded') {
          adState.loading = false;
          adState.ready = true;
          if (adState.loadTimer) { clearTimeout(adState.loadTimer); adState.loadTimer = null; }
          notifyAdStateChange();
        }
      },
      onError: (error) => handleAdError('load', error),
    });
  } catch (e) {
    handleAdError('load', e);
  }
}

// 전면광고를 실제로 띄우고, 광고가 닫히면(또는 실패·오류 시) done을 반드시 한 번만 호출한다.
// 사전 확인 시트에서 사용자가 '광고 보고 계속'을 누른 뒤에만 불린다.
function showInterstitial(done) {
  if (adState.restricted || !adState.ready) { done?.('not-ready'); return; }
  if (!isSupportedSafely(showFullScreenAd)) {
    adState.ready = false;
    notifyAdStateChange();
    done?.('not-ready');
    return;
  }

  let settled = false;
  let fallbackTimer = null;
  const finish = (reason) => {
    if (settled) return;
    settled = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    notifyAdStateChange();
    done?.(reason);
  };

  // 어떤 이유로든 SDK 이벤트가 끝내 오지 않아도 사용자가 화면에 갇히지 않게 하는 안전장치.
  // 광고가 실제로 떠 있는 동안 먼저 발동하지 않도록 충분히 길게 잡는다.
  fallbackTimer = setTimeout(() => finish('timeout'), 60000);

  // 한 번 표시한 광고는 다시 표시할 수 없다. 표시를 시도하는 즉시 ready를 내린다.
  adState.ready = false;
  notifyAdStateChange();
  try {
    const ret = showFullScreenAd({
      options: { adGroupId: AD_CONFIG.interstitial },
      onEvent: (event) => {
        const type = event && event.type;
        if (type === 'dismissed') {
          // 광고가 닫히면 다음 광고를 미리 로드해 둔다(로드→표시→로드 패턴).
          loadInterstitial();
          finish('dismissed');
        } else if (type === 'failedToShow') {
          // 표시 실패: 로딩 상태를 해제하고 잠시 뒤 다음 광고를 다시 로드한다.
          adState.ready = false;
          scheduleLoad(SHOW_FAIL_RETRY_DELAY_MS);
          finish('failedToShow');
        }
      },
      onError: (error) => {
        handleAdError('show', error);
        finish('error');
      },
    });
    if (ret && typeof ret.then === 'function') {
      // SDK 버전에 따라 Promise를 돌려주면 거절도 실패로 처리한다.
      ret.then((ok) => {
        if (ok === false) {
          adState.ready = false;
          scheduleLoad(SHOW_FAIL_RETRY_DELAY_MS);
          finish('failedToShow');
        }
      }).catch((error) => {
        handleAdError('show', error);
        finish('error');
      });
    } else if (ret === false) {
      adState.ready = false;
      scheduleLoad(SHOW_FAIL_RETRY_DELAY_MS);
      finish('failedToShow');
    }
  } catch (e) {
    handleAdError('show', e);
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
  // 행사 상세 - 카드를 열고 닫는 게 이 앱의 기본 탐색이라 가장 보수적으로.
  // 첫 상세 진입은 절대 광고를 띄우지 않는다(skipFirst: 1). 두 번째부터 2·4·6번째.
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
// ready: 전면광고가 지금 준비돼 있는지(1005 제한 포함)
// willShow: 다음 탭에서 실제로 사전 확인 시트가 뜨는지(토스 앱 안 + 규칙 해당 + 광고 준비됨)
window.getAdGateState = function getAdGateState(trigger) {
  const inTossApp = document.body.classList.contains('in-toss-app');
  const due = isRuleDue(trigger, nextAttemptCount(trigger));
  const ready = adState.ready && !adState.restricted;
  return { inTossApp, due, ready, willShow: inTossApp && due && ready };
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
// 1) 광고 회차가 아니거나 2) 광고가 준비 안 됐으면(1005 제한 포함) 곧바로,
// 3) 광고 회차이고 준비됐으면 사전 확인 시트에서 '광고 보고 계속'을 누른 뒤 광고가 닫히면 실행된다.
// 어떤 경우에도 예외를 밖으로 던지지 않는다.
// 광고 로드/표시 실패(1005 포함)가 상세 열기·탭 전환·길찾기 같은 화면 이동을 막으면 안 된다.
// 반환값: 사전 확인 시트/광고 흐름으로 넘겼으면 true(호출부가 기본 동작을 막아야 함), 바로 진행했으면 false.
window.onAdTrigger = function onAdTrigger(trigger, onProceed) {
  const proceed = typeof onProceed === 'function' ? onProceed : function () {};
  try {
    const rule = AD_RULES[trigger];
    if (!rule) { proceed(); return false; }

    const count = nextAttemptCount(trigger);

    // 1) 규칙상 광고 회차가 아니면: 기존과 동일하게 광고 없이 바로 진행.
    if (!isRuleDue(trigger, count)) {
      adTriggerCounts[trigger] = count;
      notifyAdStateChange();
      proceed();
      return false;
    }

    // 2) 광고 회차지만 지금 전면광고가 준비돼 있지 않으면(1005 제한 포함): 확인 시트 없이 바로 진행
    //    (기존과 동일하게 이 회차는 광고 없이 넘어간다).
    if (adState.restricted || !adState.ready) {
      adTriggerCounts[trigger] = count;
      notifyAdStateChange();
      proceed();
      return false;
    }

    // 3) 광고 회차 + 준비됨: 전면광고를 바로 띄우지 않고 사전 확인 시트부터 연다.
    openAdGate(trigger, count, proceed);
    return true;
  } catch (e) {
    // 광고는 사용자 동작을 막지 않는다.
    proceed();
    return false;
  }
};

// TODO: 콘솔 > 스마트 발송 > 기능성 탭에서 알림 동의문(발송 코드)을 등록한 뒤 아래 코드로 교체할 것.
// 이 값이 없으면 실제 동의창이 뜨지 않거나 에러가 남 (등록 전까지는 호출부에서 안내만 노출).
const NOTIFICATION_TEMPLATE_CODE = 'PLACEHOLDER_TEMPLATE_CODE';
window.tossNotificationReady = NOTIFICATION_TEMPLATE_CODE !== 'PLACEHOLDER_TEMPLATE_CODE';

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

// 계측. 2.x에서는 web-analytics가 web-bridge를 peerDependency로 갖는 탓에 esm.sh에서
// 브릿지 SDK가 두 번째 사본으로 로드돼 네이티브 채널이 충돌했고 광고가 전부 죽었다.
// 3.x에서는 web-framework 하나로 합쳐져 같은 인스턴스를 쓰므로 그 문제가 없다.
// 그래도 계측 실패가 앱을 막지는 않도록 호출은 전부 삼킨다.
window.tossLog = function tossLog(type, params) {
  try {
    const result = Analytics?.[type]?.(params);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch (e) {
    // 계측 실패가 사용자 동작을 막지 않도록 삼킨다.
  }
};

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
  // 3.x는 토스 밖에서 isSupported()가 false가 아니라 TypeError를 던진다
  // (window.__appsInTossConstants가 undefined). 예외가 새면 아래 배너·전면광고
  // 등록이 통째로 건너뛰어지므로 여기서 잡는다. 토스 앱 안 동작은 그대로다.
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

  // 토스의 시스템 뒤로가기를 앱 안 탐색에 먼저 사용한다. 홈에서만 토스가 앱을 닫는다.
  graniteEvent.addEventListener('backEvent', {
    onEvent: () => {
      if (!window.handleTossBack?.()) Screen.close().catch(() => {});
    },
    onError: () => {},
  });

  TossAds.initialize({
    callbacks: {
      onInitialized: () => {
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
