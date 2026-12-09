// PWA 설치 지원용 경량 서비스 워커 (항상 최신 네트워크 우선)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // 캐시 충돌 방지를 위해 기본 네트워크 요청 유지
});
