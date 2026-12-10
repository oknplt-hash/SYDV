/*
 * SYDV Bütünleşik Köprüsü - arka plan sayfası.
 *
 * SYDV sunucusunu uzun yoklama (long polling) ile dinler; gelen "Sistemden
 * Çek" isteklerini bu tarayıcıdaki Bütünleşik oturumunu kullanarak yanıtlar.
 */
/* global chrome, SydvButunlesik */
'use strict';

const VERSION = chrome.runtime.getManifest().version;
const { ButunlesikClient, AMF_URL, BASE_URL } = SydvButunlesik;

const state = {
    config: null,            // { sydvUrl, agentToken, username, agentId }
    sydv: 'disconnected',    // disconnected | connecting | connected | unauthorized | error
    sydvError: '',
    butunlesik: 'unknown',   // unknown | ok | session | error
    butunlesikUser: null,
    butunlesikError: '',
    butunlesikDetail: '',
    lastTransport: '',
    hostPermission: true,    // SYDV adresine erişim izni (yoksa CORS'a takılabilir)
    lastJob: null,           // { fileNo, ok, message, at }
    loopRunning: false,
    loopGeneration: 0
};

// İstekler açık Bütünleşik sekmesinin içinden gönderilir (sistemin kendi
// isteği gibi görünür). Arka plan yalnızca hiç Bütünleşik sekmesi yoksa
// kullanılır.
//
// Neden arka plana düşülmüyor: Bütünleşik'e yeniden giriş yapıldığında oturum
// çerezi eklentinin arka plan sayfasının gördüğü çerez deposunda bulunmayabilir
// (tanılamada yalnızca BIGipServer çerezi görünüyor). Sekme bir an için
// ulaşılamazsa (sayfa giriş sonrası yeniden yükleniyor vb.) arka plana düşmek
// hem "oturum açık değil" diye yanlış bir hata gösteriyor hem de sekmenin
// oturumuna ait DSId'yi başka bir HTTP oturumunda kullanıp bağlantıyı
// bozuyordu.
const client = new ButunlesikClient({
    fetch: async (url, opts) => {
        const tabs = await findButunlesikTabs();
        if (!tabs.length) {
            if (state.lastTransport && state.lastTransport !== 'arka plan') client.dsId = null;
            state.lastTransport = 'arka plan';
            return backgroundFetch(url, opts);
        }
        // Etkin sekme önce; o olmazsa diğer Bütünleşik sekmeleri.
        tabs.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
        let lastError = null;
        for (const tab of tabs) {
            try {
                const res = await tabFetch(tab, url, opts);
                state.lastTransport = 'sekme';
                return res;
            } catch (e) {
                lastError = e;
                console.warn('Sekme ' + tab.id + ' üzerinden gönderilemedi:', e.message);
            }
        }
        throw new Error('Bütünleşik sekmesine ulaşılamadı (' + (lastError ? lastError.message : '?') +
            '). Bütünleşik sekmesini yenileyip tekrar deneyin.');
    }
});

// Eklenti yeniden yüklendiğinde sekmede eski (artık çalışmayan) dinleyici
// kalabiliyor; her arka plan sayfası örneği kendi kimliğiyle enjekte eder.
const TRANSPORT_INSTANCE = Date.now().toString(36) + Math.random().toString(36).slice(2);

// ------------------------------------------------------------------ Yardımcılar

function storageGet(keys) {
    return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}
function storageSet(obj) {
    return new Promise(resolve => chrome.storage.local.set(obj, resolve));
}
function storageRemove(keys) {
    return new Promise(resolve => chrome.storage.local.remove(keys, resolve));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function randomId() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function normalizeUrl(url) {
    url = String(url || '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
    return url.replace(/\/api$/i, '');
}

function updateBadge() {
    let text = '', color = '#9ca3af', title = 'SYDV Bütünleşik Köprüsü';
    if (state.sydv === 'connecting') {
        text = '…'; color = '#2563eb';
        title += '\nSYDV\'ye bağlanıyor';
    } else if (state.sydv !== 'connected') {
        text = '×'; color = '#dc2626';
        title += '\nSYDV bağlantısı yok';
    } else if (state.butunlesik === 'session') {
        text = '!'; color = '#d97706';
        title += '\nBütünleşik oturumu kapalı';
    } else if (state.butunlesik === 'error') {
        text = '!'; color = '#dc2626';
        title += '\nBütünleşik hatası: ' + state.butunlesikError;
    } else if (state.butunlesik === 'ok') {
        text = '✓'; color = '#16a34a';
        title += '\nHazır' + (state.butunlesikUser ? ' (' + state.butunlesikUser + ')' : '');
    } else {
        text = '…'; color = '#2563eb';
        title += '\nSYDV bağlı';
    }
    chrome.browserAction.setBadgeText({ text });
    chrome.browserAction.setBadgeBackgroundColor({ color });
    chrome.browserAction.setTitle({ title });
}

function publicState() {
    return {
        version: VERSION,
        sydvUrl: state.config ? state.config.sydvUrl : '',
        username: state.config ? state.config.username : '',
        sydv: state.sydv,
        sydvError: state.sydvError,
        butunlesik: state.butunlesik,
        butunlesikUser: state.butunlesikUser,
        butunlesikError: state.butunlesikError,
        butunlesikDetail: state.butunlesikDetail,
        lastTransport: state.lastTransport,
        hostPermission: state.hostPermission,
        lastJob: state.lastJob
    };
}

// ------------------------------------------------- Bütünleşik istek başlıkları
//
// Arka plan sayfasından giden istekler Flash uygulamasınınki gibi görünsün:
// Origin/Referer Bütünleşik'i göstersin ve tarayıcının o siteye ait
// çerezleri (oturum) mutlaka eklensin.

let cookieHeader = '';

function mergeCookieHeaders(first, second) {
    const seen = {};
    const out = [];
    for (const part of (first + ';' + second).split(';')) {
        const p = part.trim();
        if (!p) continue;
        const name = p.split('=')[0];
        if (seen[name]) continue;
        seen[name] = true;
        out.push(p);
    }
    return out.join('; ');
}

async function refreshCookies() {
    const cookies = await new Promise(resolve =>
        chrome.cookies.getAll({ url: AMF_URL }, c => resolve(c || [])));
    cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');
    return cookies.length;
}

chrome.webRequest.onBeforeSendHeaders.addListener(
    details => {
        if (details.tabId !== -1) return {}; // yalnızca eklentinin kendi istekleri
        // Tarayıcının kendi eklediği çerezler silinmez; eksik olanlar eklenir.
        // (Eskiden tarayıcının Cookie başlığı tamamen değiştiriliyordu; çerez
        // API'sinin görmediği bir oturum çerezi varsa o da siliniyordu.)
        let browserCookie = '';
        const headers = details.requestHeaders.filter(h => {
            const n = h.name.toLowerCase();
            if (n === 'cookie') { browserCookie = h.value || ''; return false; }
            return n !== 'origin' && n !== 'referer';
        });
        headers.push({ name: 'Origin', value: 'https://butunlesik.aile.gov.tr' });
        headers.push({ name: 'Referer', value: BASE_URL + '/UYGULAMA.swf' });
        const merged = mergeCookieHeaders(browserCookie, cookieHeader);
        if (merged) headers.push({ name: 'Cookie', value: merged });
        return { requestHeaders: headers };
    },
    { urls: [AMF_URL] },
    ['blocking', 'requestHeaders', 'extraHeaders']
);

// ------------------------------------------------------ İstek gönderme yolları

const BUTUNLESIK_TAB_PATTERN = 'https://butunlesik.aile.gov.tr/*';

function findButunlesikTabs() {
    return new Promise(resolve => chrome.tabs.query({ url: BUTUNLESIK_TAB_PATTERN }, tabs => {
        void chrome.runtime.lastError;
        resolve((tabs || []).filter(t => !t.discarded && /^https:\/\/butunlesik\.aile\.gov\.tr\/VO\//i.test(t.url || '')));
    }));
}

async function findButunlesikTab() {
    const tabs = await findButunlesikTabs();
    return tabs.find(t => t.active) || tabs[0] || null;
}

function executeScript(tabId, details) {
    return new Promise((resolve, reject) =>
        chrome.tabs.executeScript(tabId, details, () => {
            const err = chrome.runtime.lastError;
            if (err) reject(new Error(err.message)); else resolve();
        }));
}

async function injectTransport(tabId) {
    await executeScript(tabId, { code: 'window.__sydvTransportInstance = ' + JSON.stringify(TRANSPORT_INSTANCE) + ';' });
    await executeScript(tabId, { file: 'lib/page-transport.js' });
}

function sendToTab(tabId, msg) {
    return new Promise((resolve, reject) =>
        chrome.tabs.sendMessage(tabId, msg, resp => {
            const err = chrome.runtime.lastError;
            if (err) reject(new Error(err.message));
            else if (!resp) reject(new Error('Sekmeden yanıt gelmedi.'));
            else resolve(resp);
        }));
}

function toBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
}

function fromBase64(b64) {
    const bin = atob(b64 || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/** Sekmeden gelen yanıtı fetch Response arayüzüne benzetir. */
function responseLike(r) {
    const bytes = fromBase64(r.body);
    return {
        status: r.status,
        type: r.type,
        url: r.url,
        ok: r.status >= 200 && r.status < 300,
        headers: { get: name => (String(name).toLowerCase() === 'content-type' ? r.contentType : null) },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
        text: async () => new TextDecoder('utf-8').decode(bytes)
    };
}

async function tabFetch(tab, url, opts) {
    await injectTransport(tab.id);
    const resp = await sendToTab(tab.id, { type: 'sydvAmfRequest', instance: TRANSPORT_INSTANCE, url, body: toBase64(opts.body) });
    if (!resp.ok) throw new Error(resp.error || 'Sekmeden istek gönderilemedi.');
    return responseLike(resp);
}

async function backgroundFetch(url, opts) {
    await refreshCookies();
    return fetch(url, opts);
}

// ----------------------------------------------------------- Bütünleşik işleri

function markButunlesikError(e) {
    if (e.code === 'SESSION') {
        state.butunlesik = 'session';
        state.butunlesikUser = null;
        client.dsId = null;
    } else if (e.code === 'INPUT' || e.code === 'NOT_FOUND') {
        return; // hane bulunamadı vb.: oturum durumunu değiştirmez
    } else {
        state.butunlesik = 'error';
        client.dsId = null;
    }
    state.butunlesikError = e.message;
    state.butunlesikDetail = e.detail ? String(e.detail) : '';
    updateBadge();
}

async function checkButunlesik() {
    try {
        const tab = await findButunlesikTab();
        if (!tab && !(await refreshCookies())) {
            const e = new Error('Bu tarayıcıda Bütünleşik oturumu bulunamadı. Lütfen Bütünleşik sisteme giriş yapın.');
            e.code = 'SESSION';
            throw e;
        }
        const who = await client.whoAmI();
        state.butunlesik = 'ok';
        state.butunlesikUser = [who.name, who.foundation ? '(' + who.foundation + ' SYDV)' : ''].filter(Boolean).join(' ') || 'oturum açık';
        state.butunlesikError = '';
        state.butunlesikDetail = '';
        updateBadge();
        return true;
    } catch (e) {
        markButunlesikError(e);
        return false;
    }
}

/**
 * SYDV sunucusuna ulaşılabildiğini anahtarsız bir istekle sınar: uygulama
 * 401 + JSON döndürmelidir (iş almaz, kayıt değiştirmez). Başka bir yanıt,
 * isteğin yolda (ör. Vercel güvenlik duvarında) durdurulduğunu gösterir.
 */
async function diagnoseSydv() {
    const base = state.config ? state.config.sydvUrl : '';
    if (!base) return '[SYDV] test atlandı: SYDV adresi kayıtlı değil';
    const started = Date.now();
    let res;
    try {
        res = await fetch(base + '/api/agent/poll', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        });
    } catch (e) {
        return '[SYDV] ulaşılamadı: ' + e.message;
    }
    const ms = Date.now() - started;
    const mitigated = res.headers.get('x-vercel-mitigated');
    let data = null;
    try { data = await res.json(); } catch { /* JSON değil */ }
    if (res.status === 401 && data && data.error) return '[SYDV] bağlantı: OK (' + ms + ' ms)';
    return '[SYDV] bağlantı HATASI: HTTP ' + res.status + (mitigated ? ' (x-vercel-mitigated: ' + mitigated + ')' : '') +
        (data && data.error ? ' — ' + data.error : ' — yanıt SYDV uygulamasından gelmiyor (güvenlik duvarı?)');
}

/** Sorunu bulmak için her iki gönderim yolunu ayrı ayrı dener; rapor metni döner. */
async function diagnose() {
    const lines = [];
    const add = s => lines.push(s);
    add('SYDV Bütünleşik Köprüsü v' + VERSION + ' — ' + new Date().toLocaleString('tr-TR'));
    add('Tarayıcı: ' + navigator.userAgent);
    add('SYDV: ' + (state.config ? state.config.sydvUrl + ' (' + state.sydv + ')' +
            (state.sydvError ? ' — ' + state.sydvError : '')
        : 'bağlı değil — eklentide SYDV hesabıyla "Bağlan" yapılmadan "Sistemden Çek" çalışmaz'));
    add(await diagnoseSydv());
    add('Bütünleşik durumu: ' + state.butunlesik + (state.butunlesikError ? ' — ' + state.butunlesikError : '') +
        (state.lastTransport ? ' (son yol: ' + state.lastTransport + ')' : ''));

    const amfCookies = await new Promise(r => chrome.cookies.getAll({ url: AMF_URL }, c => r(c || [])));
    add('AMF adresi için çerezler: ' + (amfCookies.length
        ? amfCookies.map(c => c.name + '[' + c.path + (c.sameSite ? ',' + c.sameSite : '') + ']').join(', ')
        : 'YOK'));
    const allCookies = await new Promise(r => chrome.cookies.getAll({ domain: 'butunlesik.aile.gov.tr' }, c => r(c || [])));
    add('Alan adındaki tüm çerezler: ' + (allCookies.map(c => c.name + '[' + c.path + ']').join(', ') || 'YOK'));

    const tabs = await findButunlesikTabs();
    add('Açık Bütünleşik sekmesi: ' + (tabs.length ? tabs.map(t => (t.url || '').replace(/^https:\/\/[^/]+/, '')).join(', ') : 'YOK'));

    const modes = [['sekme', tabs[0]], ['arka plan', null]];
    for (const [label, tab] of modes) {
        if (label === 'sekme' && !tab) { add('[sekme] atlandı: açık Bütünleşik sekmesi yok'); continue; }
        const c = new ButunlesikClient({ fetch: tab ? (u, o) => tabFetch(tab, u, o) : backgroundFetch });
        try {
            await c.ping();
            add('[' + label + '] bağlantı: OK');
        } catch (e) {
            add('[' + label + '] bağlantı HATASI: ' + (e.code || '') + ' ' + e.message + (e.detail ? '\n    ayrıntı: ' + e.detail : ''));
            continue;
        }
        try {
            const who = await c.whoAmI();
            add('[' + label + '] oturum: OK (' + (who.name || '?') + ')');
        } catch (e) {
            add('[' + label + '] oturum HATASI: ' + (e.code || '') + ' ' + e.message + (e.detail ? '\n    ayrıntı: ' + e.detail : ''));
            if (label === 'arka plan' && tabs.length) {
                add('    (Bütünleşik sekmesi açıkken sorgular sekme üzerinden yapılır; bu satır yalnızca bilgi içindir.)');
            }
        }
    }
    return lines.join('\n');
}

async function runFetch(fileNo) {
    try {
        const data = await client.fetchHousehold(fileNo);
        state.butunlesik = 'ok';
        state.butunlesikError = '';
        state.lastJob = { fileNo, ok: true, message: data.full_name || 'Tamamlandı', at: Date.now() };
        updateBadge();
        return data;
    } catch (e) {
        markButunlesikError(e);
        state.lastJob = { fileNo, ok: false, message: e.message, at: Date.now() };
        throw e;
    }
}

// ------------------------------------------- Bütünleşik'e yeniden giriş
//
// Bütünleşik'ten çıkış/giriş yapıldığında eski durum ("oturum kapalı") ve
// eski oturuma ait DSId en fazla 3 dakikada bir yapılan kontrole kadar
// kalıyordu; SYDV bağlı değilse hiç yenilenmiyordu. Bu sürede eklenti
// "bağlanamıyor" görünüyor, sonra kendiliğinden düzeliyordu. Artık Bütünleşik
// sekmesi yüklendiğinde ya da çerezleri değiştiğinde durum hemen yenilenir.

let relogTimer = null;
function onButunlesikChanged() {
    clearTimeout(relogTimer);
    relogTimer = setTimeout(() => {
        client.dsId = null; // eski HTTP oturumunun FlexClient kimliği
        checkButunlesik();
    }, 2000);
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status === 'complete' && /^https:\/\/butunlesik\.aile\.gov\.tr\/VO\//i.test((tab && tab.url) || '')) {
        onButunlesikChanged();
    }
});

if (chrome.cookies.onChanged) {
    chrome.cookies.onChanged.addListener(change => {
        const c = change.cookie || {};
        if (/(^|\.)butunlesik\.aile\.gov\.tr$/i.test(String(c.domain || '').replace(/^\./, '')) &&
            !/^BIGipServer/i.test(c.name || '')) {
            onButunlesikChanged();
        }
    });
}

// ----------------------------------------------------- SYDV erişim izni
//
// Eklentiye SYDV adresi için izin verilirse istekler CORS denetimine
// takılmaz (ön kontrol isteği gönderilmez). İzin, açılır pencere izin
// penceresinde kapanabildiği için ayrı bir sekmede istenir.

function originOf(url) {
    try { return new URL(url).origin; } catch { return ''; }
}

async function refreshHostPermission() {
    const origin = state.config ? originOf(state.config.sydvUrl) : '';
    if (!origin) { state.hostPermission = true; return true; }
    state.hostPermission = await new Promise(resolve =>
        chrome.permissions.contains({ origins: [origin + '/*'] }, ok => resolve(!!ok)));
    return state.hostPermission;
}

function openGrantPage() {
    const origin = state.config ? originOf(state.config.sydvUrl) : '';
    if (!origin) return;
    chrome.tabs.create({ url: chrome.runtime.getURL('grant.html') + '?origin=' + encodeURIComponent(origin) });
}

if (chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(() => refreshHostPermission());
if (chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(() => refreshHostPermission());

// --------------------------------------------------------------- SYDV yoklama

// SYDV uygulaması hatalarını her zaman JSON ile döndürür. JSON olmayan bir
// 403/429 yanıtı, isteğin uygulamaya ulaşmadan Vercel'in güvenlik duvarında
// (otomatik DDoS koruması, bot koruması, özel kural) durdurulduğunu gösterir.
const FIREWALL_STATUSES = [403, 429];

function sydvHttpError(res, data) {
    const mitigated = res.headers.get('x-vercel-mitigated');
    if (!(data && data.error) && (mitigated || FIREWALL_STATUSES.includes(res.status))) {
        const err = new Error('SYDV sunucusunun önündeki Vercel güvenlik duvarı isteği engelledi (HTTP ' +
            res.status + (mitigated ? ', ' + mitigated : '') + '). Eklenti biraz bekleyip kendiliğinden yeniden dener.');
        err.code = 'FIREWALL';
        return err;
    }
    return new Error((data && data.error) || ('SYDV hata döndürdü (HTTP ' + res.status + ')'));
}

async function sydvRequest(path, body) {
    let res;
    try {
        res = await fetch(state.config.sydvUrl + '/api' + path, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + state.config.agentToken
            },
            body: JSON.stringify(body)
        });
    } catch (e) {
        throw new Error(state.hostPermission
            ? 'SYDV sunucusuna ulaşılamadı (' + e.message + ').'
            : 'SYDV sunucusuna ulaşılamadı. Eklentiye SYDV erişim izni verin.');
    }
    let data = null;
    try { data = await res.json(); } catch { /* boş yanıt */ }
    if (res.status === 401) {
        const err = new Error((data && data.error) || 'Eklenti anahtarı geçersiz.');
        err.code = 'UNAUTHORIZED';
        throw err;
    }
    if (!res.ok) throw sydvHttpError(res, data);
    return data;
}

async function handleJob(job) {
    let payload;
    try {
        const result = await runFetch(job.file_no);
        payload = { agent_id: state.config.agentId, result };
    } catch (e) {
        payload = { agent_id: state.config.agentId, error: e.message || String(e) };
    }
    await sydvRequest('/agent/jobs/' + encodeURIComponent(job.id) + '/result', payload);
}

async function pollLoop(generation) {
    if (state.loopRunning) return;
    state.loopRunning = true;
    let backoff = 2000;
    let lastSessionCheck = 0;
    let firstPoll = true;
    let failures = 0;
    try {
        while (generation === state.loopGeneration && state.config && state.config.agentToken) {
            // Bütünleşik oturumunu birkaç dakikada bir doğrula (rozet ve SYDV'deki durum için).
            // Oturum kapalı görünüyorsa daha sık bak: yeniden girişten sonra
            // durum dakikalarca "kapalı" kalmasın.
            const checkEvery = state.butunlesik === 'ok' ? 3 * 60 * 1000 : 20 * 1000;
            if (Date.now() - lastSessionCheck > checkEvery) {
                lastSessionCheck = Date.now();
                checkButunlesik();
            }
            try {
                if (state.sydv !== 'connected') { state.sydv = 'connecting'; updateBadge(); }
                const data = await sydvRequest('/agent/poll', {
                    agent_id: state.config.agentId,
                    version: VERSION,
                    butunlesik_user: state.butunlesik === 'ok' ? state.butunlesikUser : null,
                    wait: !firstPoll // ilk yoklama hemen dönsün ki bağlantı durumu hemen görünsün
                });
                firstPoll = false;
                if (generation !== state.loopGeneration) break; // bu arada çıkış yapıldı
                state.sydv = 'connected';
                state.sydvError = '';
                updateBadge();
                backoff = 2000;
                failures = 0;
                if (data && data.job) await handleJob(data.job);
            } catch (e) {
                if (generation !== state.loopGeneration) break; // çıkış yapıldı
                if (e.code === 'UNAUTHORIZED') {
                    state.sydv = 'unauthorized';
                    state.sydvError = e.message;
                    updateBadge();
                    break; // kullanıcı yeniden giriş yapana kadar dur
                }
                // Tek seferlik kesintiler (ağ, sunucu zaman aşımı) durumu bozmasın:
                // hemen bir kez daha dene, üst üste hata olursa göster ve bekle.
                failures++;
                console.warn('SYDV yoklaması başarısız (' + failures + '):', e.message);
                if (failures === 1 && state.sydv === 'connected') {
                    await sleep(1000);
                    continue;
                }
                state.sydv = 'error';
                state.sydvError = e.message;
                updateBadge();
                // Güvenlik duvarı engelliyorsa sık denemek engeli uzatır: daha uzun bekle.
                if (e.code === 'FIREWALL') backoff = Math.max(backoff, 15000);
                await sleep(backoff);
                backoff = Math.min(backoff * 2, e.code === 'FIREWALL' ? 120000 : 30000);
            }
        }
    } finally {
        state.loopRunning = false;
    }
}

function startLoop() {
    state.loopGeneration++;
    const gen = state.loopGeneration;
    // Çalışan döngü varsa nesil değişince kendiliğinden çıkar; yenisini bekleyip başlat.
    (async () => {
        while (state.loopRunning) await sleep(200);
        if (gen === state.loopGeneration) pollLoop(gen);
    })();
}

// ------------------------------------------------------------ Açılır pencere

// SYDV giriş ekranı listede "Okan POLAT" gösterir ama kullanıcı adı
// "okanpolat" biçimindedir: görünen ad yazılırsa kullanıcı adına çevir.
function normalizeUsername(name) {
    const map = { 'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' };
    return String(name || '')
        .trim()
        .toLocaleLowerCase('tr-TR')
        .replace(/[çğıöşüâîû]/g, ch => map[ch])
        .replace(/\s+/g, '');
}

async function login({ sydvUrl, username, password }) {
    username = normalizeUsername(username);
    const base = normalizeUrl(sydvUrl);
    if (!base) throw new Error('SYDV adresini girin.');
    const loginRes = await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
    });
    const loginData = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok) throw sydvHttpError(loginRes, loginData);
    if (!loginData.token) throw new Error(loginData.error || 'SYDV girişi başarısız.');

    const tokenRes = await fetch(base + '/api/external/agent-token', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + loginData.token }
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok && !tokenData.error) throw sydvHttpError(tokenRes, tokenData);
    if (!tokenRes.ok || !tokenData.token) {
        throw new Error(tokenData.error || 'Eklenti anahtarı alınamadı. SYDV sunucusu güncel mi?');
    }

    const stored = await storageGet(['agentId']);
    state.config = {
        sydvUrl: base,
        agentToken: tokenData.token,
        username: tokenData.username || username,
        agentId: stored.agentId || randomId()
    };
    await storageSet(state.config);
    state.sydv = 'connecting';
    state.sydvError = '';
    updateBadge();
    startLoop();
    checkButunlesik();
    if (!(await refreshHostPermission())) openGrantPage();
}

async function logout() {
    const keepId = state.config && state.config.agentId;
    await storageRemove(['sydvUrl', 'agentToken', 'username']);
    if (keepId) await storageSet({ agentId: keepId });
    state.config = null;
    state.loopGeneration++;
    state.sydv = 'disconnected';
    state.sydvError = '';
    updateBadge();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const reply = p => p.then(
        data => sendResponse({ ok: true, data, state: publicState() }),
        err => sendResponse({ ok: false, error: err.message || String(err), state: publicState() })
    );
    switch (msg && msg.type) {
        case 'getState': sendResponse({ ok: true, state: publicState() }); return false;
        case 'login': reply(login(msg)); return true;
        case 'logout': reply(logout()); return true;
        case 'checkButunlesik': reply(checkButunlesik()); return true;
        case 'testFetch': reply(runFetch(msg.fileNo)); return true;
        case 'diagnose': reply(diagnose()); return true;
        case 'grantPermission': openGrantPage(); sendResponse({ ok: true, state: publicState() }); return false;
        case 'openButunlesik': chrome.tabs.create({ url: BASE_URL + '/' }); sendResponse({ ok: true }); return false;
        default: return false;
    }
});

// ------------------------------------------------------------------- Başlangıç

(async () => {
    const cfg = await storageGet(['sydvUrl', 'agentToken', 'username', 'agentId']);
    if (!cfg.agentId) {
        cfg.agentId = randomId();
        await storageSet({ agentId: cfg.agentId });
    }
    if (cfg.sydvUrl && cfg.agentToken) {
        state.config = cfg;
        state.sydv = 'connecting';
        await refreshHostPermission();
        startLoop();
    }
    updateBadge();
    checkButunlesik();
})();
