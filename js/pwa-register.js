// js/pwa-register.js — registers the service worker so the site can be installed as an app.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/service-worker.js').catch(function (e) {
      console.warn('Service worker registration failed:', e);
    });
  });
}
