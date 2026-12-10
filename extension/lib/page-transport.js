/*
 * Açık Bütünleşik sekmesine enjekte edilir. Arka plan sayfasından gelen AMF
 * isteklerini sekmenin kendi adresinden (aynı köken) gönderir; böylece istek
 * Bütünleşik uygulamasının kendi isteği gibi görünür ve oturum çerezleri
 * birinci taraf çerez olarak eklenir.
 */
/* global chrome */
(function () {
    'use strict';
    // Eklenti yeniden yüklenince sekmede eski bayrak kalır ama eski dinleyici
    // artık çalışmaz; bu yüzden bayrak arka plan sayfası örneğine bağlıdır.
    const instance = window.__sydvTransportInstance || 'default';
    if (window.__sydvPageTransport === instance) return;
    window.__sydvPageTransport = instance;

    function toBase64(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
    }

    function fromBase64(b64) {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg || msg.type !== 'sydvAmfRequest' || (msg.instance && msg.instance !== instance)) return false;
        fetch(msg.url, {
            method: 'POST',
            credentials: 'include',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/x-amf' },
            body: fromBase64(msg.body)
        }).then(async res => {
            const bytes = new Uint8Array(await res.arrayBuffer());
            sendResponse({
                ok: true,
                status: res.status,
                type: res.type,
                url: res.url,
                contentType: res.headers.get('content-type') || '',
                body: toBase64(bytes)
            });
        }).catch(err => {
            sendResponse({ ok: false, error: err.message || String(err) });
        });
        return true; // yanıt asenkron
    });
})();
