// Service worker minimal: syarat instalasi PWA. Tidak menyimpan cache agar halaman & API selalu terbaru.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
