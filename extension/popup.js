/* global chrome */
'use strict';

const $ = id => document.getElementById(id);

function send(msg) {
    return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

function showMessage(text, ok) {
    const el = $('message');
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'message' + (ok ? ' ok' : '');
}

function setPill(el, text, kind) {
    el.textContent = text;
    el.className = 'pill' + (kind ? ' ' + kind : '');
}

function render(state) {
    if (!state) return;
    $('version').textContent = 'v' + state.version;

    const tech = $('butunlesikTech');
    const techText = [state.butunlesikDetail, state.lastTransport ? 'yol: ' + state.lastTransport : '']
        .filter(Boolean).join(' — ');
    tech.hidden = state.butunlesik === 'ok' || !state.butunlesikDetail;
    tech.textContent = techText;

    const b = $('butunlesikStatus');
    if (state.butunlesik === 'ok') {
        setPill(b, 'Açık', 'ok');
        $('butunlesikDetail').textContent = state.butunlesikUser || '';
    } else if (state.butunlesik === 'session') {
        setPill(b, 'Kapalı', 'warn');
        $('butunlesikDetail').textContent = state.butunlesikError;
    } else if (state.butunlesik === 'error') {
        setPill(b, 'Hata', 'err');
        $('butunlesikDetail').textContent = state.butunlesikError;
    } else {
        setPill(b, 'Bilinmiyor');
        $('butunlesikDetail').textContent = '';
    }

    const s = $('sydvStatus');
    const loggedIn = !!state.username && state.sydv !== 'disconnected' && state.sydv !== 'unauthorized';
    const labels = {
        connected: ['Bağlı', 'ok'],
        connecting: ['Bağlanıyor…', ''],
        error: ['Hata', 'err'],
        unauthorized: ['Yeniden giriş gerekli', 'warn'],
        disconnected: ['Bağlı değil', 'err']
    };
    const [label, kind] = labels[state.sydv] || ['?', ''];
    setPill(s, label, kind);
    $('sydvDetail').textContent = loggedIn
        ? state.username + ' @ ' + state.sydvUrl + (state.sydvError ? ' — ' + state.sydvError : '')
        : (state.sydvError || 'SYDV hesabınızla bir kez giriş yapın.');
    $('loginForm').hidden = loggedIn;
    $('connectedBox').hidden = !loggedIn;
    $('permissionBox').hidden = !loggedIn || state.hostPermission !== false;
    if (!$('sydvUrl').value && state.sydvUrl) $('sydvUrl').value = state.sydvUrl;
    if (!$('username').value && state.username) $('username').value = state.username;

    if (state.lastJob && $('testResult').hidden) {
        const when = new Date(state.lastJob.at).toLocaleTimeString('tr-TR');
        $('testResult').hidden = false;
        $('testResult').textContent = `Son sorgu (${when}) — ${state.lastJob.fileNo}: ` +
            (state.lastJob.ok ? '✓ ' : '✗ ') + state.lastJob.message;
    }
}

async function withButton(btn, fn) {
    btn.disabled = true;
    showMessage('');
    try { await fn(); } finally { btn.disabled = false; }
}

$('loginForm').addEventListener('submit', e => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    withButton(btn, async () => {
        const r = await send({
            type: 'login',
            sydvUrl: $('sydvUrl').value,
            username: $('username').value.trim(),
            password: $('password').value
        });
        $('password').value = '';
        render(r.state);
        showMessage(r.ok ? 'SYDV bağlantısı kuruldu.' : r.error, r.ok);
    });
});

$('logout').addEventListener('click', e => withButton(e.target, async () => {
    const r = await send({ type: 'logout' });
    render(r.state);
}));

$('checkButunlesik').addEventListener('click', e => withButton(e.target, async () => {
    const r = await send({ type: 'checkButunlesik' });
    render(r.state);
}));

$('diagnose').addEventListener('click', e => withButton(e.target, async () => {
    $('diagBox').hidden = false;
    $('diagResult').textContent = 'Tanılama yapılıyor…';
    const r = await send({ type: 'diagnose' });
    $('diagResult').textContent = r.ok ? r.data : '✗ ' + r.error;
}));

$('copyDiag').addEventListener('click', () => {
    const text = $('diagResult').textContent;
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showMessage('Rapor panoya kopyalandı.', true);
});

$('grantPermission').addEventListener('click', () => send({ type: 'grantPermission' }));

$('openButunlesik').addEventListener('click', () => send({ type: 'openButunlesik' }));

$('testForm').addEventListener('submit', e => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    withButton(btn, async () => {
        const out = $('testResult');
        out.hidden = false;
        out.textContent = 'Sorgulanıyor…';
        const r = await send({ type: 'testFetch', fileNo: $('testFileNo').value.trim() });
        if (r.ok) {
            const d = Object.assign({}, r.data);
            delete d.members;
            out.textContent = JSON.stringify(d, null, 2);
        } else {
            out.textContent = '✗ ' + r.error;
        }
        render(r.state);
    });
});

send({ type: 'getState' }).then(r => {
    if (!r) return;
    render(r.state);
    // Açılır pencere açıldığında oturum durumu güncel değilse hemen yeniden kontrol et.
    if (r.state && r.state.butunlesik !== 'ok') send({ type: 'checkButunlesik' }).then(c => c && render(c.state));
});
setInterval(() => send({ type: 'getState' }).then(r => r && render(r.state)), 2000);
