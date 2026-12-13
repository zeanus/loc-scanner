// PWA 자동 업데이트 지원 서비스 워커 (v40.3.1 - 네트워크 우선 + 구캐시 자동 정리)
const SW_VERSION = 'v40.3.1-20261213';
const CACHE_NAME = 'wms-scanner-' + SW_VERSION;

self.addEventListener('install', (event) => {
  // 최초 설치(기존 컨트롤러 없음)일 때만 즉시 활성화; 업데이트 시에는 waiting 상태로 대기해 업데이트 배너 표시
  if (!self.registration.active) {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 외부 API(Apps Script 등)나 버전 체크 요청은 서비스 워커가 캐시하지 않음
  if (url.origin !== self.location.origin || url.searchParams.has('vchk')) {
    return;
  }

  // HTML 문서는 항상 네트워크 우선(최신 index.html 보장), 오프라인 시에만 캐시 폴백
  const isHtmlNav = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isHtmlNav) {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
  }
});
