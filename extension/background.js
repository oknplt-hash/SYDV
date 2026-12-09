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
// isteği gibi görünür, oturum çerezleri birinci taraf çerez olarak eklenir).
// Bazı kurulumlarda oturum çerezi eklentiye görünmez; bu yüzden sekme varken
// arka plana düşülmez (düşülürse gerçek hata yerine yanıltıcı "oturum kapalı"
// hatası görünüyordu). Arka plan yalnızca hiç Bütünleşik sekmesi yoksa denenir.
const client = new ButunlesikClient({
    fetch: async (url, opts) => {
        const tabs = await findButunlesikTabs();
        if (tabs.length) {
            let lastErr = null;
            for (const tab of tabs) {
                try {
                    const res = await tabFetch(tab, url, opts);
                    state.lastTransport = 'sekme';
                    return res;
                } catch (e) {
                    lastErr = e;
                    console.warn('Sekme üzerinden gönderilemedi (' + tab.id + '):', e.message);
                }
            }
            state.lastTransport = 'sekme';
            throw new Error('Bütünleşik sekmesine ulaşılamadı (' + (lastErr ? lastErr.message : '?') +
                '). Bütünleşik sekmesini yenileyip tekrar deneyin.');
        }
        state.lastTransport = 'arka plan';
        return backgroundFetch(url, opts);
    }
});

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

/** Söz verilen süre içinde sonuçlanmazsa hata verir (takılı kalan istekler döngüyü kilitlemesin). */
function withTimeout(promise, ms, message) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
    ]).finally(() => clearTimeout(timer));
}

// Arka plan sayfasının bu açılışına özgü kimlik. Eklenti yeniden yüklenince
// sekmelerde eski (artık yanıt veremeyen) dinleyiciler kalır; yeni kimlik
// sayesinde sekmeye yeni dinleyici yüklenir.
const INSTANCE_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);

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

async function refreshCookies() {
    const cookies = await new Promise(resolve =>
        chrome.cookies.getAll({ url: AMF_URL }, c => resolve(c || [])));
    cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');
    return cookies.length;
}

chrome.webRequest.onBeforeSendHeaders.addListener(
    details => {
        if (details.tabId !== -1) return {}; // yalnızca eklentinin kendi istekleri
        const headers = details.requestHeaders.filter(h => {
            const n = h.name.toLowerCase();
            return n !== 'origin' && n !== 'referer' && !(n === 'cookie' && cookieHeader);
        });
        headers.push({ name: 'Origin', value: 'https://butunlesik.aile.gov.tr' });
        headers.push({ name: 'Referer', value: BASE_URL + '/UYGULAMA.swf' });
        if (cookieHeader) headers.push({ name: 'Cookie', value: cookieHeader });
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
        const list = (tabs || []).filter(t => !t.discarded && /^https:\/\/butunlesik\.aile\.gov\.tr\/VO\//i.test(t.url || ''));
        list.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
        resolve(list);
    }));
}

async function findButunlesikTab() {
    return (await findButunlesikTabs())[0] || null;
}

function executeScript(tabId, details) {
    return new Promise((resolve, reject) =>
        chrome.tabs.executeScript(tabId, details, () => {
            const err = chrome.runtime.lastError;
            if (err) reject(new Error(err.message)); else resolve();
        }));
}

async function injectTransport(tabId) {
    await executeScript(tabId, { code: 'window.__sydvTransportInstance = ' + JSON.stringify(INSTANCE_ID) + ';' });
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
    await withTimeout(injectTransport(tab.id), 10000, 'Sekmeye bağlanılamadı (zaman aşımı).');
    const msg = { type: 'sydvAmfRequest', instance: INSTANCE_ID, url, body: toBase64(opts.body) };
    let resp;
    try {
        resp = await withTimeout(sendToTab(tab.id, msg), 45000, 'Sekmeden yanıt gelmedi (zaman aşımı).');
    } catch (e) {
        // Sekme o sırada yenilendi ya da dinleyici kayboldu: bir kez yeniden yükleyip dene.
        if (!/message port closed|Receiving end does not exist|yanıt gelmedi/i.test(e.message)) throw e;
        await sleep(500);
        await withTimeout(injectTransport(tab.id), 10000, 'Sekmeye bağlanılamadı (zaman aşımı).');
        resp = await withTimeout(sendToTab(tab.id, msg), 45000, 'Sekmeden yanıt gelmedi (zaman aşımı).');
    }
    if (!resp.ok) throw new Error(resp.error || 'Sekmeden istek gönderilemedi.');
    return responseLike(resp);
}

async function backgroundFetch(url, opts) {
    await refreshCookies();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
        return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
    } finally {
        clearTimeout(timer);
    }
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

let checkPromise = null;
function checkButunlesik() {
    if (!checkPromise) checkPromise = doCheckButunlesik().finally(() => { checkPromise = null; });
    return checkPromise;
}

async function doCheckButunlesik() {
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

// Oturum durumu yalnızca açılışta kontrol edilirse (ör. tarayıcı açılırken
// Bütünleşik henüz açık değilken) "kapalı" olarak takılı kalıyordu. Bütünleşik
// sekmesi yüklendiğinde ve düzenli aralıklarla yeniden kontrol et.
let tabCheckTimer = null;
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status !== 'complete' || !/^https:\/\/butunlesik\.aile\.gov\.tr\/VO\//i.test(tab.url || '')) return;
    clearTimeout(tabCheckTimer);
    tabCheckTimer = setTimeout(checkButunlesik, 3000);
});
setInterval(() => { if (!state.loopRunning) checkButunlesik(); }, 2 * 60 * 1000);

/** Sorunu bulmak için her iki gönderim yolunu ayrı ayrı dener; rapor metni döner. */
async function diagnose() {
    const lines = [];
    const add = s => lines.push(s);
    add('SYDV Bütünleşik Köprüsü v' + VERSION + ' — ' + new Date().toLocaleString('tr-TR'));
    add('Tarayıcı: ' + navigator.userAgent);
    add('SYDV: ' + (state.config ? state.config.sydvUrl + ' (' + state.sydv + ')' : 'bağlı değil'));

    const amfCookies = await new Promise(r => chrome.cookies.getAll({ url: AMF_URL }, c => r(c || [])));
    add('AMF adresi için çerezler: ' + (amfCookies.length
        ? amfCookies.map(c => c.name + '[' + c.path + (c.sameSite ? ',' + c.sameSite : '') + ']').join(', ')
        : 'YOK'));
    const allCookies = await new Promise(r => chrome.cookies.getAll({ domain: 'butunlesik.aile.gov.tr' }, c => r(c || [])));
    add('Alan adındaki tüm çerezler: ' + (allCookies.map(c => c.name + '[' + c.path + ']').join(', ') || 'YOK'));

    const tabs = await findButunlesikTabs();
    add('Açık Bütünleşik sekmesi: ' + (tabs.length ? tabs.map(t => (t.url || '').replace(/^https:\/\/[^/]+/, '')).join(', ') : 'YOK'));

    add('Eklenti durumu: ' + state.butunlesik + (state.lastTransport ? ' (yol: ' + state.lastTransport + ')' : '') +
        (state.butunlesikError ? ' — ' + state.butunlesikError : ''));

    const modes = tabs.map((t, i) => ['sekme ' + (i + 1) + (t.active ? ' (etkin)' : ''), t]);
    if (!tabs.length) modes.push(['sekme', null]);
    modes.push(['arka plan', null]);
    for (const [label, tab] of modes) {
        if (label.indexOf('sekme') === 0 && !tab) { add('[sekme] atlandı: açık Bütünleşik sekmesi yok'); continue; }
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
        }
    }
    // Teşhisten sonra eklentinin kendi durumunu da güncelle.
    await checkButunlesik();
    add('Kontrol sonrası eklenti durumu: ' + state.butunlesik + (state.butunlesikError ? ' — ' + state.butunlesikError : ''));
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

async function sydvRequest(path, body) {
    // Yanıt gelmeyen bir istek yoklama döngüsünü sonsuza kadar kilitlemesin
    // (uyku modu, ağ değişimi vb. sonrası görülen "bağlanmıyor" durumu).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    let res, data = null;
    try {
        try {
            res = await fetch(state.config.sydvUrl + '/api' + path, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + state.config.agentToken
                },
                body: JSON.stringify(body),
                signal: ctrl.signal
            });
        } catch (e) {
            if (e.name === 'AbortError') throw new Error('SYDV sunucusu zamanında yanıt vermedi.');
            throw new Error(state.hostPermission
                ? 'SYDV sunucusuna ulaşılamadı (' + e.message + ').'
                : 'SYDV sunucusuna ulaşılamadı. Eklentiye SYDV erişim izni verin.');
        }
        try { data = await res.json(); } catch { /* boş yanıt */ }
    } finally {
        clearTimeout(timer);
    }
    if (res.status === 401) {
        const err = new Error((data && data.error) || 'Eklenti anahtarı geçersiz.');
        err.code = 'UNAUTHORIZED';
        throw err;
    }
    if (!res.ok) throw new Error((data && data.error) || ('SYDV hata döndürdü (HTTP ' + res.status + ')'));
    return data;
}

async function handleJob(job) {
    let payload;
    try {
        const result = await withTimeout(runFetch(job.file_no), 80000, 'Bütünleşik sorgusu zaman aşımına uğradı.');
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
            if (Date.now() - lastSessionCheck > 3 * 60 * 1000) {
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
                await sleep(backoff);
                backoff = Math.min(backoff * 2, 10000);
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
    let base = normalizeUrl(sydvUrl);
    if (!base) throw new Error('SYDV adresini girin.');
    const loginRes = await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
    });
    const loginData = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok || !loginData.token) throw new Error(loginData.error || 'SYDV girişi başarısız.');
    // Adres başka bir adrese yönlendiriyorsa (ör. ssydv.online -> www.ssydv.online)
    // yoklamada da son adresi kullan; yönlendirme her istekte CORS'a takılabiliyor.
    if (loginRes.redirected && loginRes.url) {
        const finalOrigin = originOf(loginRes.url);
        if (finalOrigin) base = finalOrigin;
    }

    const tokenRes = await fetch(base + '/api/external/agent-token', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + loginData.token }
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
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
