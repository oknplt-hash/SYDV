/*
 * Minimal AMF0 / AMF3 kodlayıcı-çözücü.
 *
 * Bütünleşik Sosyal Yardım Bilgi Sistemi bir Flex (BlazeDS) uygulamasıdır ve
 * sunucuyla /VO/messagebroker/amf adresine AMF ikili formatında konuşur.
 * Bu dosya yalnızca o sistemle konuşmak için gereken kadarını uygular:
 *  - AMF0 zarf (envelope) yazma/okuma
 *  - AMF3 değer yazma/okuma (referans tabloları dahil)
 *  - BlazeDS'in "small message" (DSK / DSA / DSC) externalizable sınıfları
 *  - flex.messaging.io.ArrayCollection / ArrayList / ObjectProxy
 *
 * Chrome 87 uyumluluğu için modül değil, düz betik olarak yazıldı.
 */
(function (root) {
    'use strict';

    const utf8Encoder = new TextEncoder();
    const utf8Decoder = new TextDecoder('utf-8');

    // ------------------------------------------------------------------ Yazıcı

    class ByteWriter {
        constructor() {
            this.buf = new Uint8Array(1024);
            this.len = 0;
        }
        ensure(n) {
            if (this.len + n <= this.buf.length) return;
            let size = this.buf.length * 2;
            while (size < this.len + n) size *= 2;
            const next = new Uint8Array(size);
            next.set(this.buf.subarray(0, this.len));
            this.buf = next;
        }
        u8(v) { this.ensure(1); this.buf[this.len++] = v & 0xff; }
        u16(v) { this.u8(v >>> 8); this.u8(v); }
        u32(v) { this.u8(v >>> 24); this.u8(v >>> 16); this.u8(v >>> 8); this.u8(v); }
        bytes(arr) { this.ensure(arr.length); this.buf.set(arr, this.len); this.len += arr.length; }
        f64(v) {
            const b = new Uint8Array(8);
            new DataView(b.buffer).setFloat64(0, v, false);
            this.bytes(b);
        }
        result() { return this.buf.slice(0, this.len); }
    }

    /** Flex'in externalizable olarak bildiği koleksiyon sarmalayıcısı. */
    class ArrayCollection {
        constructor(source) { this.source = source || []; }
    }

    /** Sınıf adı belirtilmiş (typed) nesne yazmak için. */
    class TypedObject {
        constructor(className, members, values) {
            this.className = className;
            this.members = members;      // sıralı üye adları (sealed)
            this.values = values || {};  // ad -> değer
        }
    }

    const INT_MIN = -0x10000000;
    const INT_MAX = 0x0fffffff;

    function writeU29(w, v) {
        v &= 0x1fffffff;
        if (v < 0x80) {
            w.u8(v);
        } else if (v < 0x4000) {
            w.u8(((v >> 7) & 0x7f) | 0x80);
            w.u8(v & 0x7f);
        } else if (v < 0x200000) {
            w.u8(((v >> 14) & 0x7f) | 0x80);
            w.u8(((v >> 7) & 0x7f) | 0x80);
            w.u8(v & 0x7f);
        } else {
            w.u8(((v >> 22) & 0x7f) | 0x80);
            w.u8(((v >> 15) & 0x7f) | 0x80);
            w.u8(((v >> 8) & 0x7f) | 0x80);
            w.u8(v & 0xff);
        }
    }

    // Kodlamada referans tablosu kullanmıyoruz: her değer satır içi yazılır.
    // Bu AMF3 açısından geçerlidir, yalnızca biraz daha uzun çıktı üretir.
    function writeAmf3String(w, s) {
        if (s === '') { w.u8(0x01); return; }
        const bytes = utf8Encoder.encode(s);
        writeU29(w, (bytes.length << 1) | 1);
        w.bytes(bytes);
    }

    function writeAmf3(w, v) {
        if (v === undefined) { w.u8(0x00); return; }
        if (v === null) { w.u8(0x01); return; }
        if (v === false) { w.u8(0x02); return; }
        if (v === true) { w.u8(0x03); return; }
        if (typeof v === 'number') {
            if (Number.isInteger(v) && v >= INT_MIN && v <= INT_MAX) {
                w.u8(0x04); writeU29(w, v);
            } else {
                w.u8(0x05); w.f64(v);
            }
            return;
        }
        if (typeof v === 'string') { w.u8(0x06); writeAmf3String(w, v); return; }
        if (v instanceof Date) { w.u8(0x08); w.u8(0x01); w.f64(v.getTime()); return; }
        if (Array.isArray(v)) {
            w.u8(0x09);
            writeU29(w, (v.length << 1) | 1);
            w.u8(0x01); // ilişkisel kısım boş
            for (const item of v) writeAmf3(w, item);
            return;
        }
        if (v instanceof ArrayCollection) {
            w.u8(0x0a);
            w.u8(0x07); // satır içi, externalizable trait
            writeAmf3String(w, 'flex.messaging.io.ArrayCollection');
            writeAmf3(w, v.source);
            return;
        }
        if (v instanceof TypedObject) {
            w.u8(0x0a);
            writeU29(w, (v.members.length << 4) | 0x03); // satır içi, sealed
            writeAmf3String(w, v.className);
            for (const m of v.members) writeAmf3String(w, m);
            for (const m of v.members) writeAmf3(w, v.values[m]);
            return;
        }
        if (typeof v === 'object') {
            // Anonim dinamik nesne
            w.u8(0x0a);
            w.u8(0x0b);
            w.u8(0x01); // sınıf adı yok
            for (const k of Object.keys(v)) {
                if (k === '') continue;
                writeAmf3String(w, k);
                writeAmf3(w, v[k]);
            }
            w.u8(0x01);
            return;
        }
        throw new Error('AMF3: desteklenmeyen değer türü ' + typeof v);
    }

    function writeAmf0String(w, s) {
        const bytes = utf8Encoder.encode(s);
        w.u16(bytes.length);
        w.bytes(bytes);
    }

    /**
     * Tek mesajlık AMF0 zarfı üretir. Gövde, Flash'ın yaptığı gibi tek
     * elemanlı bir AMF0 dizisinin içinde AMF3'e geçilerek yazılır.
     */
    function encodeRequest(messages) {
        const w = new ByteWriter();
        w.u16(3);            // AMF sürümü
        w.u16(0);            // başlık sayısı
        w.u16(messages.length);
        for (const m of messages) {
            writeAmf0String(w, 'null');
            writeAmf0String(w, m.responseUri);
            const body = new ByteWriter();
            body.u8(0x0a);   // AMF0 strict array
            body.u32(1);
            body.u8(0x11);   // AMF3'e geç
            writeAmf3(body, m.body);
            const bytes = body.result();
            w.u32(bytes.length);
            w.bytes(bytes);
        }
        return w.result();
    }

    // ------------------------------------------------------------------ Okuyucu

    class Amf3Reader {
        constructor(bytes, pos) {
            this.b = bytes;
            this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            this.pos = pos || 0;
            this.strings = [];
            this.objects = [];
            this.traits = [];
        }
        u8() {
            if (this.pos >= this.b.length) throw new Error('AMF3: beklenmeyen veri sonu');
            return this.b[this.pos++];
        }
        u29() {
            let result = 0;
            for (let i = 0; i < 3; i++) {
                const byte = this.u8();
                if (byte & 0x80) {
                    result = (result << 7) | (byte & 0x7f);
                } else {
                    return (result << 7) | byte;
                }
            }
            return (result << 8) | this.u8();
        }
        int29() {
            const v = this.u29();
            return (v & 0x10000000) ? v - 0x20000000 : v;
        }
        f64() {
            const v = this.dv.getFloat64(this.pos, false);
            this.pos += 8;
            return v;
        }
        rawString(len) {
            const s = utf8Decoder.decode(this.b.subarray(this.pos, this.pos + len));
            this.pos += len;
            return s;
        }
        string() {
            const ref = this.u29();
            if ((ref & 1) === 0) return this.strings[ref >> 1];
            const len = ref >> 1;
            if (len === 0) return '';
            const s = this.rawString(len);
            this.strings.push(s);
            return s;
        }
        value() {
            const marker = this.u8();
            switch (marker) {
                case 0x00: return undefined;
                case 0x01: return null;
                case 0x02: return false;
                case 0x03: return true;
                case 0x04: return this.int29();
                case 0x05: return this.f64();
                case 0x06: return this.string();
                case 0x07: // XMLDocument
                case 0x0b: { // XML
                    const ref = this.u29();
                    if ((ref & 1) === 0) return this.objects[ref >> 1];
                    const s = this.rawString(ref >> 1);
                    this.objects.push(s);
                    return s;
                }
                case 0x08: {
                    const ref = this.u29();
                    if ((ref & 1) === 0) return this.objects[ref >> 1];
                    const d = new Date(this.f64());
                    this.objects.push(d);
                    return d;
                }
                case 0x09: return this.array();
                case 0x0a: return this.object();
                case 0x0c: {
                    const ref = this.u29();
                    if ((ref & 1) === 0) return this.objects[ref >> 1];
                    const len = ref >> 1;
                    const out = this.b.slice(this.pos, this.pos + len);
                    this.pos += len;
                    this.objects.push(out);
                    return out;
                }
                case 0x0d: case 0x0e: case 0x0f: case 0x10: return this.vector(marker);
                case 0x11: return this.dictionary();
                default:
                    throw new Error('AMF3: bilinmeyen işaretçi 0x' + marker.toString(16) + ' @' + (this.pos - 1));
            }
        }
        array() {
            const ref = this.u29();
            if ((ref & 1) === 0) return this.objects[ref >> 1];
            const len = ref >> 1;
            const arr = [];
            this.objects.push(arr);
            // İlişkisel kısım (genelde boş)
            for (;;) {
                const key = this.string();
                if (key === '') break;
                arr[key] = this.value();
            }
            for (let i = 0; i < len; i++) arr.push(this.value());
            return arr;
        }
        vector(marker) {
            const ref = this.u29();
            if ((ref & 1) === 0) return this.objects[ref >> 1];
            const len = ref >> 1;
            this.u8(); // fixed
            const out = [];
            this.objects.push(out);
            if (marker === 0x10) this.string(); // tür adı
            for (let i = 0; i < len; i++) {
                if (marker === 0x0d) { out.push(this.dv.getInt32(this.pos, false)); this.pos += 4; }
                else if (marker === 0x0e) { out.push(this.dv.getUint32(this.pos, false)); this.pos += 4; }
                else if (marker === 0x0f) { out.push(this.f64()); }
                else out.push(this.value());
            }
            return out;
        }
        dictionary() {
            const ref = this.u29();
            if ((ref & 1) === 0) return this.objects[ref >> 1];
            const len = ref >> 1;
            this.u8(); // weak keys
            const out = new Map();
            this.objects.push(out);
            for (let i = 0; i < len; i++) out.set(this.value(), this.value());
            return out;
        }
        object() {
            const ref = this.u29();
            if ((ref & 1) === 0) return this.objects[ref >> 1];

            let traits;
            if ((ref & 2) === 0) {
                traits = this.traits[ref >> 2];
            } else {
                traits = {
                    externalizable: (ref & 4) !== 0,
                    dynamic: (ref & 8) !== 0,
                    count: ref >> 4,
                    className: this.string(),
                    members: []
                };
                for (let i = 0; i < traits.count; i++) traits.members.push(this.string());
                this.traits.push(traits);
            }

            if (traits.externalizable) return this.externalizable(traits.className);

            const obj = {};
            if (traits.className) Object.defineProperty(obj, '__class', { value: traits.className, enumerable: false });
            this.objects.push(obj);
            for (const m of traits.members) obj[m] = this.value();
            if (traits.dynamic) {
                for (;;) {
                    const key = this.string();
                    if (key === '') break;
                    obj[key] = this.value();
                }
            }
            return obj;
        }
        externalizable(className) {
            switch (className) {
                case 'flex.messaging.io.ArrayCollection':
                case 'flex.messaging.io.ArrayList':
                case 'flex.messaging.io.ObjectProxy': {
                    // Nesne tablosundaki yerini koru, ardından içeriği oku.
                    const idx = this.objects.length;
                    this.objects.push(null);
                    const inner = this.value();
                    this.objects[idx] = inner;
                    return inner;
                }
                case 'DSK': case 'DSA': case 'DSC':
                    return this.smallMessage(className);
                default:
                    throw new Error('AMF3: desteklenmeyen externalizable sınıf ' + className);
            }
        }
        readFlags() {
            const flags = [];
            for (;;) {
                const f = this.u8();
                flags.push(f);
                if ((f & 0x80) === 0) break;
            }
            return flags;
        }
        /** Okunması gerekip anlamını bilmediğimiz bayrak bitlerini atla. */
        skipUnknown(flags, knownBitsPerByte) {
            flags.forEach((f, i) => {
                const reserved = i < knownBitsPerByte.length ? knownBitsPerByte[i] : 0;
                for (let bit = reserved; bit < 7; bit++) {
                    if ((f >> bit) & 1) this.value();
                }
            });
        }
        smallMessage(className) {
            const msg = { __class: className };
            this.objects.push(msg);

            // AbstractMessage
            const f = this.readFlags();
            const f0 = f[0] || 0, f1 = f[1] || 0;
            if (f0 & 0x01) msg.body = this.value();
            if (f0 & 0x02) msg.clientId = this.value();
            if (f0 & 0x04) msg.destination = this.value();
            if (f0 & 0x08) msg.headers = this.value();
            if (f0 & 0x10) msg.messageId = this.value();
            if (f0 & 0x20) msg.timestamp = this.value();
            if (f0 & 0x40) msg.timeToLive = this.value();
            if (f1 & 0x01) msg.clientIdBytes = this.value();
            if (f1 & 0x02) msg.messageIdBytes = this.value();
            this.skipUnknown(f, [7, 2]);

            // AsyncMessage
            const a = this.readFlags();
            if (a[0] & 0x01) msg.correlationId = this.value();
            if (a[0] & 0x02) msg.correlationIdBytes = this.value();
            this.skipUnknown(a, [2]);

            if (className === 'DSC') {
                const c = this.readFlags();
                if (c[0] & 0x01) msg.operation = this.value();
                this.skipUnknown(c, [1]);
            } else if (className === 'DSK') {
                const k = this.readFlags();
                this.skipUnknown(k, [0]);
            }
            return msg;
        }
    }

    function readAmf0(r) {
        const marker = r.u8();
        switch (marker) {
            case 0x00: return r.f64();
            case 0x01: return r.u8() !== 0;
            case 0x02: { const len = (r.u8() << 8) | r.u8(); return r.rawString(len); }
            case 0x03: {
                const obj = {};
                for (;;) {
                    const len = (r.u8() << 8) | r.u8();
                    const key = r.rawString(len);
                    if (r.b[r.pos] === 0x09) { r.pos++; break; }
                    obj[key] = readAmf0(r);
                }
                return obj;
            }
            case 0x05: case 0x06: return null;
            case 0x0a: {
                const n = r.dv.getUint32(r.pos, false); r.pos += 4;
                const arr = [];
                for (let i = 0; i < n; i++) arr.push(readAmf0(r));
                return arr;
            }
            case 0x11: return new Amf3Reader(r.b, r.pos).valueAndSync(r);
            default:
                throw new Error('AMF0: desteklenmeyen işaretçi 0x' + marker.toString(16));
        }
    }

    // AMF0 içinden AMF3'e geçildiğinde, okuma konumunu geri senkronize et.
    Amf3Reader.prototype.valueAndSync = function (outer) {
        const v = this.value();
        outer.pos = this.pos;
        return v;
    };

    /** AMF0 zarfını çözer: [{ target, response, body }] döner. */
    function decodeResponse(bytes) {
        const r = new Amf3Reader(bytes, 0);
        const u16 = () => (r.u8() << 8) | r.u8();
        const version = u16();
        if (version !== 0 && version !== 3) throw new Error('AMF: geçersiz sürüm ' + version);
        const headerCount = u16();
        for (let i = 0; i < headerCount; i++) {
            r.rawString(u16());
            r.u8(); // mustUnderstand
            r.pos += 4;
            readAmf0(r);
        }
        const messageCount = u16();
        const messages = [];
        for (let i = 0; i < messageCount; i++) {
            const target = r.rawString(u16());
            const response = r.rawString(u16());
            r.pos += 4; // uzunluk (güvenilmez, -1 olabilir)
            messages.push({ target, response, body: readAmf0(r) });
        }
        return messages;
    }

    root.SydvAmf = { encodeRequest, decodeResponse, ArrayCollection, TypedObject };
})(typeof self !== 'undefined' ? self : globalThis);
