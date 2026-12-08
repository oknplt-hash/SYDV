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
    lastJob: null,           // { fileNo, ok, message, at }
    loopRunning: false,
    loopGeneration: 0
};

// Her istekten önce çerezleri tazele: sunucu oturum çerezini yenileyebilir.
const client = new ButunlesikClient({
    fetch: async (url, opts) => {
        await refreshCookies();
        return fetch(url, opts);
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

// ----------------------------------------------------------- Bütünleşik işleri

function markButunlesikError(e) {
    if (e.code === 'SESSION') {
        state.butunlesik = 'session';
        state.butunlesikUser = null;
        client.dsId = null;
    } else if (e.code === 'NETWORK') {
        state.butunlesik = 'error';
    }
    state.butunlesikError = e.message;
    updateBadge();
}

async function checkButunlesik() {
    try {
        const count = await refreshCookies();
        if (!count) {
            const e = new Error('Bu tarayıcıda Bütünleşik sisteme ait oturum çerezi yok. Lütfen Bütünleşik sisteme giriş yapın.');
            e.code = 'SESSION';
            throw e;
        }
        const who = await client.whoAmI();
        state.butunlesik = 'ok';
        state.butunlesikUser = [who.name, who.foundation ? '(' + who.foundation + ' SYDV)' : ''].filter(Boolean).join(' ') || 'oturum açık';
        state.butunlesikError = '';
        updateBadge();
        return true;
    } catch (e) {
        markButunlesikError(e);
        return false;
    }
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

// --------------------------------------------------------------- SYDV yoklama

async function sydvRequest(path, body) {
    const res = await fetch(state.config.sydvUrl + '/api' + path, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + state.config.agentToken
        },
        body: JSON.stringify(body)
    });
    let data = null;
    try { data = await res.json(); } catch { /* boş yanıt */ }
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
                if (data && data.job) await handleJob(data.job);
            } catch (e) {
                if (generation !== state.loopGeneration) break; // çıkış yapıldı
                if (e.code === 'UNAUTHORIZED') {
                    state.sydv = 'unauthorized';
                    state.sydvError = e.message;
                    updateBadge();
                    break; // kullanıcı yeniden giriş yapana kadar dur
                }
                state.sydv = 'error';
                state.sydvError = e.message;
                updateBadge();
                await sleep(backoff);
                backoff = Math.min(backoff * 2, 30000);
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
    if (!loginRes.ok || !loginData.token) throw new Error(loginData.error || 'SYDV girişi başarısız.');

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
        startLoop();
    }
    updateBadge();
    checkButunlesik();
})();
