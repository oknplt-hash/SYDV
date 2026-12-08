/* global chrome */
'use strict';

const origin = new URLSearchParams(location.search).get('origin') || '';
document.getElementById('origin').textContent = origin || '(adres yok)';

function show(text, ok) {
    const el = document.getElementById('message');
    el.hidden = false;
    el.textContent = text;
    el.className = 'message' + (ok ? ' ok' : '');
}

document.getElementById('grant').addEventListener('click', () => {
    if (!/^https?:\/\/[^/]+$/i.test(origin)) {
        show('Geçersiz adres. Eklentiden tekrar deneyin.');
        return;
    }
    chrome.permissions.request({ origins: [origin + '/*'] }, granted => {
        if (chrome.runtime.lastError) {
            show('İzin istenemedi: ' + chrome.runtime.lastError.message);
        } else if (granted) {
            show('İzin verildi. Bu sekme kapanıyor…', true);
            setTimeout(() => window.close(), 1500);
        } else {
            show('İzin verilmedi. Bağlantı çalışmaya devam eder ama ara ara CORS hatası görülebilir.');
        }
    });
});
