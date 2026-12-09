/*
 * Bütünleşik sistem istemcisi ve veri ayrıştırıcısı.
 *
 * Tarayıcıda açık olan Bütünleşik oturumunun çerezleriyle
 * /VO/messagebroker/amf adresine Flash uygulamasının gönderdiği isteklerin
 * aynısını gönderir, dönen yapıları SYDV formunun beklediği biçime çevirir.
 */
(function (root) {
    'use strict';

    const { encodeRequest, decodeResponse, ArrayCollection, TypedObject } = root.SydvAmf;

    const BASE_URL = 'https://butunlesik.aile.gov.tr/VO';
    const AMF_URL = BASE_URL + '/messagebroker/amf';

    const CITIZEN_CLASS = 'tr.gov.tubitak.uekae.g222.sydgm.houseoperation.citizen.entity.Citizen';
    const HOUSE_RECORD_CLASS = 'tr.gov.tubitak.uekae.g222.sydgm.houseoperation.houserecord.entity.HouseRecord';

    const REMOTING_MEMBERS = ['operation', 'source', 'timeToLive', 'body', 'clientId', 'headers', 'destination', 'messageId', 'timestamp'];
    const COMMAND_MEMBERS = ['operation', 'correlationId', 'timeToLive', 'body', 'clientId', 'headers', 'destination', 'messageId', 'timestamp'];

    class ButunlesikError extends Error {
        constructor(code, message, detail) {
            super(message);
            this.code = code;
            this.detail = detail || '';
        }
    }

    const SESSION_MESSAGE = 'Bütünleşik sistemde oturum açık değil ya da süresi dolmuş. ' +
        'Lütfen Bütünleşik sisteme giriş yapıp tekrar deneyin.';
    const BLOCKED_MESSAGE = 'Bütünleşik sisteminin güvenlik duvarı eklentinin isteğini reddetti. ' +
        'Bütünleşik sekmesinin açık olduğundan emin olup tekrar deneyin.';

    function htmlSummary(html) {
        const title = (String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
        const text = String(html).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        return (title ? 'Başlık: ' + title.trim() + ' | ' : '') + text.slice(0, 240);
    }

    /** Beklenen AMF yerine gelen yanıtı (HTML, yönlendirme, 4xx/5xx) sınıflandırır. */
    async function classifyBadResponse(res, contentType) {
        const where = `HTTP ${res.status}${res.type ? ' ' + res.type : ''}, ${contentType || 'içerik türü yok'}` +
            (res.url && res.url !== AMF_URL ? ', adres: ' + res.url : '');
        if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
            return new ButunlesikError('SESSION', SESSION_MESSAGE, 'Giriş sayfasına yönlendirildi (' + where + ')');
        }
        let body = '';
        try { body = await res.text(); } catch { /* gövde okunamadı */ }
        const summary = body ? htmlSummary(body) : '';
        const detail = where + (summary ? ' — ' + summary : '');
        if (/j_security_check|j_username|j_password/i.test(body)) {
            return new ButunlesikError('SESSION', SESSION_MESSAGE, 'Giriş sayfası döndü (' + detail + ')');
        }
        if (/request(ed)? (url )?(was )?rejected|support id|güvenlik|web application firewall|access denied/i.test(body)) {
            return new ButunlesikError('BLOCKED', BLOCKED_MESSAGE, detail);
        }
        if (res.status === 401) return new ButunlesikError('SESSION', SESSION_MESSAGE, detail);
        if (res.status === 403) return new ButunlesikError('BLOCKED', BLOCKED_MESSAGE, detail);
        return new ButunlesikError('HTTP', 'Bütünleşik sistem beklenmeyen bir yanıt döndürdü (HTTP ' + res.status + ').', detail);
    }

    function uuid() {
        const hex = [];
        const bytes = new Uint8Array(16);
        (root.crypto || globalThis.crypto).getRandomValues(bytes);
        for (const b of bytes) hex.push(b.toString(16).padStart(2, '0'));
        const s = hex.join('').toUpperCase();
        return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
    }

    class ButunlesikClient {
        /**
         * @param {object} opts
         * @param {Function} [opts.fetch] Test için değiştirilebilir fetch.
         */
        constructor(opts) {
            this.fetch = (opts && opts.fetch) || root.fetch.bind(root);
            this.dsId = null;
            this.seq = 0;
        }

        async post(message) {
            const responseUri = '/' + (++this.seq);
            const payload = encodeRequest([{ responseUri, body: message }]);
            let res;
            try {
                res = await this.fetch(AMF_URL, {
                    method: 'POST',
                    credentials: 'include',
                    redirect: 'manual',
                    headers: { 'Content-Type': 'application/x-amf' },
                    body: payload
                });
            } catch (e) {
                throw new ButunlesikError('NETWORK', 'Bütünleşik sisteme ulaşılamadı: ' + e.message);
            }

            const contentType = (res.headers.get('content-type') || '').toLowerCase();
            if (!res.ok || contentType.indexOf('amf') === -1) {
                throw await classifyBadResponse(res, contentType);
            }

            const bytes = new Uint8Array(await res.arrayBuffer());
            let messages;
            try {
                messages = decodeResponse(bytes);
            } catch (e) {
                throw new ButunlesikError('PROTOCOL', 'Bütünleşik yanıtı çözülemedi.', e.message + ' (' + bytes.length + ' bayt)');
            }
            const msg = messages.find(m => m.target.indexOf(responseUri + '/') === 0) || messages[0];
            if (!msg) throw new ButunlesikError('PROTOCOL', 'Bütünleşik sistemden boş yanıt geldi.');

            if (/\/onStatus$/.test(msg.target)) {
                const err = msg.body || {};
                const detail = [err.faultCode, err.faultString, err.faultDetail].filter(Boolean).join(' | ');
                const code = String(err.faultCode || '');
                if (/Authentication|Security|NotLoggedIn|Credentials/i.test(code) ||
                    /oturum (açık değil|sonlan|süresi)|giriş yap|not (logged|authenticated)|authentication/i.test(err.faultString || '')) {
                    throw new ButunlesikError('SESSION', SESSION_MESSAGE, detail);
                }
                if (/DuplicateSession|UnknownFlexClient|FlexClient/i.test(detail)) {
                    throw new ButunlesikError('CLIENT', 'Bütünleşik bağlantısı yenilenmeli.', detail);
                }
                throw new ButunlesikError('FAULT', 'Bütünleşik sistem hatası: ' + (err.faultString || 'bilinmeyen hata'), detail);
            }
            return msg.body;
        }

        async ensureClient() {
            if (this.dsId) return this.dsId;
            const ack = await this.post(new TypedObject('flex.messaging.messages.CommandMessage', COMMAND_MEMBERS, {
                operation: 5, // CLIENT_PING
                correlationId: '',
                timeToLive: 0,
                body: {},
                clientId: null,
                headers: { DSMessagingVersion: 1, DSId: 'nil' },
                destination: '',
                messageId: uuid(),
                timestamp: 0
            }));
            this.dsId = (ack && ack.headers && ack.headers.DSId) || null;
            if (!this.dsId) throw new ButunlesikError('PROTOCOL', 'Bütünleşik sistemle bağlantı kurulamadı (DSId alınamadı).');
            return this.dsId;
        }

        async call(destination, operation, args) {
            await this.ensureClient();
            const make = () => new TypedObject('flex.messaging.messages.RemotingMessage', REMOTING_MEMBERS, {
                operation,
                source: null,
                timeToLive: 0,
                body: args,
                clientId: null,
                headers: { DSId: this.dsId, DSEndpoint: 'my-amf' },
                destination,
                messageId: uuid(),
                timestamp: 0
            });
            try {
                const ack = await this.post(make());
                return ack ? ack.body : null;
            } catch (e) {
                // DSId geçersizleşmiş olabilir: bir kez yeniden bağlanıp dene.
                if ((e.code === 'CLIENT' || e.code === 'SESSION') && this.dsId) {
                    this.dsId = null;
                    await this.ensureClient();
                    const ack = await this.post(make());
                    return ack ? ack.body : null;
                }
                throw e;
            }
        }

        /** Tanılama için: yeni bir istemci kimliği (DSId) almayı dener. */
        async ping() {
            this.dsId = null;
            return this.ensureClient();
        }

        /** Oturumu doğrular, giriş yapan personelin adını döndürür. */
        async whoAmI() {
            const info = await this.call('LoginManager', 'getApplicationStartUpInformation', []);
            const user = (info && info.user) || {};
            const name = [user.name, user.surname].filter(Boolean).join(' ');
            const foundation = user.foundation;
            return {
                name: name || user.username || null,
                foundation: (foundation && foundation.foundationName) || null
            };
        }

        /** Bir hane için SYDV formunun ihtiyaç duyduğu tüm bilgileri toplar. */
        async fetchHousehold(fileNo) {
            const id = parseHouseholdId(fileNo);
            const warnings = [];
            const attempt = async (label, fn) => {
                try {
                    return await fn();
                } catch (e) {
                    if (['SESSION', 'NETWORK', 'BLOCKED', 'CLIENT'].indexOf(e.code) !== -1) throw e;
                    warnings.push(label + ': ' + e.message);
                    return null;
                }
            };

            // Oturumu ve hane kaydını ilk istekte doğrula: burada hata
            // alınırsa devam etmenin anlamı yok.
            const houseRecords = await this.call('SearchManager', 'getEntitiesWithTouchedProperties', [
                HOUSE_RECORD_CLASS, 'id', [id],
                new ArrayCollection([
                    'owner.currentAddress.district.city',
                    'owner.currentAddress.district.foundation',
                    'houseRecordLabelList',
                    'currentFoundation',
                    'localSocialInvestigationList'
                ]),
                true, null
            ]);
            const houseRecord = Array.isArray(houseRecords) ? houseRecords[0] : null;
            if (!houseRecord) {
                throw new ButunlesikError('NOT_FOUND', `${id} numaralı hane Bütünleşik sistemde bulunamadı.`);
            }

            const citizens = await attempt('Hane üyeleri', () =>
                this.call('SearchManager', 'getEntitiesWithTouchedProperties', [
                    CITIZEN_CLASS, 'activeHouseRecord.id', [id],
                    new ArrayCollection(['citizenLabelList']), false, null
                ]));
            const central = await attempt('Merkezi sorgu özeti', () =>
                this.call('CentralInvestigationManager', 'getCentralInvestigationSummaryOfHouseRecord', [id]));
            const snt = await attempt('Şartlı nakit özeti', () =>
                this.call('ConditionalAidManager', 'getSNTSummaryOfHouseRecord', [id]));
            const income = await attempt('Gelir testi özeti', () =>
                this.call('HouseRecordManager', 'getIncomeTestAndSummaryInfoOfHouseRecord', [id]));
            const aids = await attempt('Yardım özeti', () =>
                this.call('AidManager', 'getAidSummaryOfHouseRecord', [id]));

            const result = buildPerson({
                fileNo: String(fileNo).trim(),
                houseRecord,
                citizens: Array.isArray(citizens) ? citizens : [],
                centralSummary: typeof central === 'string' ? central : '',
                centralOk: typeof central === 'string',
                sntSummary: typeof snt === 'string' ? snt : '',
                incomeSummary: typeof income === 'string' ? income : '',
                aidSummary: typeof aids === 'string' ? aids : ''
            });
            result.warnings = warnings;
            return result;
        }
    }

    function parseHouseholdId(fileNo) {
        const digits = String(fileNo || '').trim();
        if (!/^\d{1,12}$/.test(digits)) {
            throw new ButunlesikError('INPUT', 'Dosya No yalnızca rakamlardan oluşmalı (Bütünleşik hane numarası).');
        }
        return Number(digits);
    }

    // ------------------------------------------------------------ Ayrıştırma

    function pad2(n) { return String(n).padStart(2, '0'); }

    /**
     * AMF tarihleri UTC milisaniye olarak gelir; sunucu Türkiye saatinde
     * gece yarısını kaydettiği için UTC+3'e kaydırıp tarih kısmını alıyoruz.
     */
    function isoDate(d) {
        if (!(d instanceof Date) || isNaN(d.getTime())) return '';
        const t = new Date(d.getTime() + 3 * 3600 * 1000);
        return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
    }

    function fullName(c) {
        return [c && c.name, c && c.surname].filter(Boolean).join(' ').trim();
    }

    function validPhone(p) {
        const s = String(p || '').replace(/\D/g, '');
        if (/^5\d{9}$/.test(s)) return '0' + s;
        if (/^05\d{9}$/.test(s)) return s;
        return '';
    }

    function formatAddress(a) {
        if (!a) return '';
        const parts = [];
        if (a.mahalle) parts.push(a.mahalle);
        if (a.csmb) parts.push(a.csmb);
        if (a.koy && !a.mahalle) parts.push(a.koy);
        if (a.disKapiNo) parts.push('No: ' + a.disKapiNo + (a.icKapiNo ? '/' + a.icKapiNo : ''));
        const district = a.district || {};
        const ilce = district.districtName || '';
        const il = (district.city && district.city.cityName) || '';
        if (ilce && il) parts.push(ilce + '/' + il);
        else if (ilce || il) parts.push(ilce || il);
        return parts.join(' ').replace(/\s+/g, ' ').trim();
    }

    function stripHtml(s) {
        return String(s || '').replace(/<[^>]+>/g, '').replace(/\r/g, '\n').trim();
    }

    function parseMoney(s) {
        // "1.234,56" -> "1234.56"
        return String(s).replace(/\./g, '').replace(',', '.');
    }

    /*
     * Merkezi programlar yalnızca sistemin ürettiği kayıt adlarından tespit
     * edilir. Anahtarlar program adına özgü olmalı: örn. yalnızca "eşi vefat"
     * yazmak, hane açıklamasındaki "eşi vefat etmiş" gibi ifadeleri de
     * yakalayıp E.V.E.K'yı yanlışlıkla işaretliyordu.
     */
    const CENTRAL_PROGRAMS = [
        ['Engelli Aylığı', [/engelli (yakını )?aylığı/]],
        ['Yaşlı Aylığı', [/yaşlı aylığı/, /65 yaş aylığı/]],
        ['Elektrik Tüketim Desteği', [/elektrik tüketim/]],
        ['Şartlı Eğitim Sağlık', [/şartlı (eğitim|sağlık|gebelik|nakit)/]],
        ['Doğalgaz Tüketim Desteği', [/doğal ?gaz tüketim/]],
        ['E.V.E.K', [/eşi vefat etmiş kadın/, /\be\.?v\.?e\.?k\b/]]
    ];

    // Ödemenin sürmediğini gösteren durumlar: bu kayıtlar programdan yararlanma sayılmaz.
    const INACTIVE_RE = /redd|fesh|iptal|pasif|sonlan|kesil|durdur|askı|bekle|başvuru aşama|uygun değil|hak (sahibi )?değil|yok\b/;

    function trLower(s) {
        return String(s || '').toLocaleLowerCase('tr-TR');
    }

    /**
     * Özet metnini "Ad(ayrıntı)" biçimindeki kayıtlara böler. Üye başlıkları
     * ("<b>AD</b> <b>(52</b>- <b>Kendisi)</b>") ve HTML atılır, virgüller
     * yalnızca parantez dışında ayırıcı kabul edilir.
     */
    function splitSummaryItems(text) {
        const items = [];
        const lines = String(text || '')
            .replace(/<b>[^<]*<\/b>\s*<b>\(\d+<\/b>\s*-\s*<b>[^<]*<\/b>/gi, '\n')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .split(/\r?\n/);
        for (const line of lines) {
            let depth = 0, cur = '';
            const push = () => {
                const raw = cur.trim();
                cur = '';
                if (!raw) return;
                const p = raw.indexOf('(');
                items.push({
                    name: (p === -1 ? raw : raw.slice(0, p)).trim(),
                    detail: p === -1 ? '' : raw.slice(p + 1).replace(/\)\s*$/, '').trim()
                });
            };
            for (const ch of line) {
                if (ch === '(') depth++;
                else if (ch === ')') depth = Math.max(0, depth - 1);
                if (ch === ',' && depth === 0) push();
                else cur += ch;
            }
            push();
        }
        return items;
    }

    /**
     * Merkezi sorgu ve şartlı nakit özetlerindeki kayıtlardan hanenin
     * yararlandığı merkezi programları bulur. Hane ziyareti açıklaması gibi
     * serbest metinler bilerek kullanılmaz.
     */
    function detectCentralPrograms(texts) {
        const found = new Set();
        for (const item of texts.flatMap(splitSummaryItems)) {
            const name = trLower(item.name);
            const detail = trLower(item.detail);
            if (/medeni/.test(name)) continue;
            if (INACTIVE_RE.test(detail) || INACTIVE_RE.test(name)) continue;
            const hay = name + ' ' + detail;
            for (const [program, patterns] of CENTRAL_PROGRAMS) {
                if (patterns.some(re => re.test(hay))) found.add(program);
            }
        }
        return CENTRAL_PROGRAMS.map(([program]) => program).filter(p => found.has(p));
    }

    function socialSecurityFrom(text) {
        // Örnek: "Sağlık Güvencesi(60/g İsteğe Bağlı GSS Primi Ödeyenler-Kendisi)"
        const re = /Sağlık Güvencesi\(([^)]*)\)/gi;
        let fallback = '';
        let m;
        while ((m = re.exec(text))) {
            const sg = trLower(m[1]);
            let val = '';
            if (sg.indexOf('60/c3') !== -1 && sg.indexOf('65 yaş') !== -1) val = '65 Maaşı';
            else if (sg.indexOf('60/c1') !== -1) val = 'G0';
            else if (sg.indexOf('60/g') !== -1) val = 'G1';
            else if (sg.indexOf('yaşlılık') !== -1 || sg.indexOf('ölüm') !== -1 || sg.indexOf('emekli') !== -1) val = 'Emekli';
            else if (sg.indexOf('zorunlu sigortalı') !== -1) val = 'SGK';
            if (!val) continue;
            if (sg.indexOf('kendisi') !== -1) return val;
            if (!fallback) fallback = val;
        }
        return fallback;
    }

    /**
     * Merkezi sorgu özetinden kişi/yakınlık listesi çıkarır.
     * Biçim: "<b>AD SOYAD</b> <b>(52</b>- <b>Kendisi)</b> ..."
     */
    function parseMembers(text) {
        const members = [];
        const re = /<b>([^<]+)<\/b>\s*<b>\((\d+)<\/b>\s*-\s*<b>([^<)]+)\)?<\/b>/gi;
        let m;
        while ((m = re.exec(text))) {
            members.push({ name: m[1].trim(), age: Number(m[2]), relation: m[3].trim() });
        }
        return members;
    }

    const TR_MONTHS = {
        'ocak': '01', 'şubat': '02', 'mart': '03', 'nisan': '04', 'mayıs': '05', 'haziran': '06',
        'temmuz': '07', 'ağustos': '08', 'eylül': '09', 'ekim': '10', 'kasım': '11', 'aralık': '12'
    };

    function parseTurkishDate(s) {
        s = String(s || '').trim();
        let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
        if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
        m = s.match(/^(\d{1,2})\s+(\S+)\s+(\d{4})$/);
        if (m && TR_MONTHS[trLower(m[2])]) return `${m[3]}-${TR_MONTHS[trLower(m[2])]}-${pad2(m[1])}`;
        return null;
    }

    function mapAidType(raw) {
        const t = trLower(raw);
        if (t.indexOf('eğitim') !== -1) return 'Eğitim Yardımı';
        if (t.indexOf('gıda') !== -1) return 'Gıda Yardımı';
        if (t.indexOf('kömür') !== -1 || t.indexOf('tki') !== -1) return 'Kömür Yardımı';
        if (t.indexOf('sağlık') !== -1) return 'Sağlık Yardımı';
        if (t.indexOf('aile') !== -1) return 'Aile Yardımı';
        if (t.indexOf('eşya') !== -1) return 'Ev Eşyası Yardımı';
        if (t.indexOf('kira') !== -1) return 'Kira Yardımı';
        if (t.indexOf('nakit') !== -1) return 'Nakit Yardım';
        if (t.indexOf('yol') !== -1) return 'Yol Yardımı';
        if (t.indexOf('doğalgaz') !== -1 || t.indexOf('doğal gaz') !== -1) return 'Doğalgaz Desteği';
        if (t.indexOf('shçek') !== -1) return 'SHÇEK';
        if (t.indexOf('65') !== -1) return 'Yaşlı Aylığı';
        if (t.indexOf('engelli') !== -1) return 'Engelli Aylığı';
        return 'Diğer';
    }

    /**
     * Yardım özeti tek satır gelir:
     * "<b>TÜR</b>   20 Şubat 2026   Tamamlandı   2.000,00TL<b>TÜR</b>..."
     */
    function parseAids(text) {
        const out = [];
        for (const seg of String(text || '').split('<b>')) {
            if (seg.indexOf('</b>') === -1) continue;
            const [typePart, rest] = seg.split('</b>');
            const fields = rest.split(/\s{3,}|\n/).map(s => s.trim()).filter(Boolean);
            const date = parseTurkishDate(fields[0]);
            const status = fields[1] || '';
            const amountField = fields.find(f => /TL\s*$/i.test(f));
            if (!date || !amountField) continue; // tutarı olmayan (reddedilen vb.) kayıtları atla
            if (/redd|fesh|iptal/i.test(status)) continue;
            out.push({
                type: mapAidType(typePart),
                raw_type: typePart.trim(),
                date,
                status,
                amount: amountField.replace(/TL/i, '').replace(/\s/g, '')
            });
        }
        return out.sort((a, b) => (a.date < b.date ? 1 : -1));
    }

    function parseIncome(text) {
        const out = { description: '', total: '', perCapita: '' };
        const m = String(text || '').match(/Ziyareti A[çc][ıi]klamas[ıi]\s*:\s*<\/b>([\s\S]*?)(?:<b>|$)/i);
        if (!m) return out;
        out.description = stripHtml(m[1]).replace(/\n{2,}/g, '\n');
        const total = out.description.match(/TOPLAM\s*:\s*([\d.]+(?:,\d+)?)/i);
        if (total) out.total = parseMoney(total[1]);
        const per = out.description.match(/K[İI]Ş[İI]\s*BA[ŞS][İI]\s+AYLIK[^:]*:\s*([\d.]+(?:,\d+)?)/i);
        if (per) out.perCapita = parseMoney(per[1]);
        return out;
    }

    const CHILD_RE = /(oğlu|kızı)/i;
    const SPOUSE_RE = /^eşi$/i;
    const SELF_RE = /^kendisi$/i;

    function buildPerson(src) {
        const hr = src.houseRecord || {};
        const owner = hr.owner || {};
        const members = parseMembers(src.centralSummary);
        const income = parseIncome(src.incomeSummary);

        const ownerMember = members.find(m => SELF_RE.test(m.relation));
        const spouse = members.find(m => SPOUSE_RE.test(m.relation));
        const children = members.filter(m => CHILD_RE.test(m.relation));

        const phone = validPhone(owner.mobilePhoneNumber) || validPhone(hr.mobilePhoneNumber);

        let householdSize = src.citizens.length || members.length;
        if (!householdSize && (owner.name || ownerMember)) householdSize = 1;

        return {
            file_no: src.fileNo,
            full_name: fullName(owner) || (ownerMember ? ownerMember.name : ''),
            national_id: /^[1-9]\d{10}$/.test(String(owner.citizenNo || '')) ? String(owner.citizenNo) : '',
            birth_date: isoDate(owner.birthdate),
            phone,
            spouse_name: spouse ? spouse.name : '',
            address: formatAddress(owner.currentAddress),
            household_description: income.description,
            household_size: householdSize || '',
            children_count: members.length ? children.length : '',
            household_income: income.total,
            per_capita_income: income.perCapita,
            social_security: socialSecurityFrom(src.centralSummary),
            central_programs: detectCentralPrograms([src.centralSummary, src.sntSummary]),
            // Merkezi sorgu alınabildiyse boş liste de geçerli bir sonuçtur.
            central_checked: Boolean(src.centralOk),
            assistance_records: parseAids(src.aidSummary).slice(0, 3),
            members
        };
    }

    root.SydvButunlesik = {
        ButunlesikClient,
        ButunlesikError,
        BASE_URL,
        AMF_URL,
        // Test için dışa açık
        _internal: { buildPerson, splitSummaryItems, parseMembers, parseAids, parseIncome, socialSecurityFrom, detectCentralPrograms, parseTurkishDate }
    };
})(typeof self !== 'undefined' ? self : globalThis);
