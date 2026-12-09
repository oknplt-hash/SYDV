// Gündem Excel raporu oluşturucu.
// "_lib" klasörü alt çizgiyle başladığı için Vercel bunu ayrı bir uç nokta yapmaz.
import ExcelJS from 'exceljs';

export const POVERTY_THRESHOLD = 9358.5;

const ORG_NAME = 'SOSYAL YARDIMLAŞMA VE DAYANIŞMA VAKFI';
const REPORT_NAME = 'TOPLANTI GÜNDEMİ, HANE İNCELEME VE KARAR RAPORU';
const DECISION_OPTIONS = ['Kabul Edildi', 'Reddedildi', 'Ertelendi', 'Ek İnceleme'];

const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];

// Renkler
const C = {
    navy: 'FF1E3A8A',
    blue: 'FF2563EB',
    blueSoft: 'FFDBEAFE',
    blueFaint: 'FFEFF6FF',
    slate: 'FF334155',
    slateSoft: 'FFF1F5F9',
    grid: 'FFCBD5E1',
    zebra: 'FFF8FAFC',
    white: 'FFFFFFFF',
    green: 'FF047857',
    greenSoft: 'FFD1FAE5',
    red: 'FFB91C1C',
    redSoft: 'FFFEE2E2',
    amberSoft: 'FFFEF9C3',
    amber: 'FF92400E'
};

// ---------- Yardımcılar ----------

const toDateParts = (value) => {
    if (!value) return null;
    if (value instanceof Date) {
        if (isNaN(value)) return null;
        return { y: value.getFullYear(), m: value.getMonth() + 1, d: value.getDate() };
    }
    const match = String(value).match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
    if (match) return { y: +match[1], m: +match[2], d: match[3] ? +match[3] : null };
    const parsed = new Date(value);
    if (isNaN(parsed)) return null;
    return { y: parsed.getFullYear(), m: parsed.getMonth() + 1, d: parsed.getDate() };
};

const pad = (n) => String(n).padStart(2, '0');

export const formatDateShort = (value) => {
    const p = toDateParts(value);
    if (!p) return '';
    return p.d ? `${pad(p.d)}.${pad(p.m)}.${p.y}` : `${pad(p.m)}.${p.y}`;
};

export const formatDateLong = (value) => {
    const p = toDateParts(value);
    if (!p) return '';
    if (!p.d) return `${MONTHS[p.m - 1]} ${p.y}`;
    const weekday = DAYS[new Date(p.y, p.m - 1, p.d).getDay()];
    return `${p.d} ${MONTHS[p.m - 1]} ${p.y} ${weekday}`;
};

const toNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
    return isNaN(n) ? null : n;
};

const formatMoney = (value) => {
    const n = toNumber(value);
    if (n === null) return '-';
    return `${n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;
};

const calcAge = (birthDate) => {
    const p = toDateParts(birthDate);
    if (!p || !p.d) return null;
    const now = new Date();
    let age = now.getFullYear() - p.y;
    if (now.getMonth() + 1 < p.m || (now.getMonth() + 1 === p.m && now.getDate() < p.d)) age--;
    return age >= 0 ? age : null;
};

const povertyStatus = (perCapita) => {
    const n = toNumber(perCapita);
    if (n === null) return null;
    return n >= POVERTY_THRESHOLD ? 'above' : 'below';
};

const cleanLine = (line) => String(line).replace(/\*+/g, '').replace(/\s+/g, ' ').trim();

// Hane inceleme metnini okunur satırlara çevirir.
const reportLines = (text, normalize) => {
    if (!text || !String(text).trim()) return [];
    const lines = normalize ? normalize(String(text)) : String(text).split(/\n+/);
    return lines.map(cleanLine).filter(Boolean);
};

// Satır yüksekliği tahmini (Excel birleşik hücrelerde otomatik yükseklik hesaplamaz).
const estimateLines = (text, widthChars, fontSize) => {
    if (!text) return 1;
    const perLine = Math.max(4, Math.floor(widthChars * (11 / fontSize) * 1.15));
    return String(text).split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
};

const heightFor = (lines, fontSize) => Math.min(409, Math.max(15, lines * fontSize * 1.32 + 6));

const thin = (color = C.grid) => ({ style: 'thin', color: { argb: color } });
const boxBorder = (color) => ({ top: thin(color), left: thin(color), bottom: thin(color), right: thin(color) });
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

const colLetter = (n) => {
    let s = '';
    while (n > 0) {
        const m = (n - 1) % 26;
        s = String.fromCharCode(65 + m) + s;
        n = Math.floor((n - 1) / 26);
    }
    return s;
};

// Aralığı birleştirip ilk hücreyi biçimler; birleşik alandaki tüm hücrelere kenarlık uygular.
const mergeCell = (ws, row, c1, c2, value, style = {}) => {
    if (c2 > c1) ws.mergeCells(row, c1, row, c2);
    const cell = ws.getCell(row, c1);
    cell.value = value;
    if (style.font) cell.font = style.font;
    if (style.alignment) cell.alignment = style.alignment;
    for (let c = c1; c <= c2; c++) {
        const target = ws.getCell(row, c);
        if (style.fill) target.fill = style.fill;
        if (style.border) target.border = style.border;
    }
    return cell;
};

const groupByHousehold = (items) => {
    const map = new Map();
    for (const item of items) {
        if (!map.has(item.person_id)) {
            map.set(item.person_id, { person: item, requests: [] });
        }
        map.get(item.person_id).requests.push({
            assistance_type: item.assistance_type || 'Belirtilmemiş',
            application_date: item.application_date,
            notes: item.notes
        });
    }
    return [...map.values()];
};

const assistanceSummary = (items) => {
    const counts = new Map();
    for (const item of items) {
        const type = item.assistance_type || 'Belirtilmemiş';
        if (!counts.has(type)) counts.set(type, { count: 0, households: new Set() });
        const entry = counts.get(type);
        entry.count++;
        entry.households.add(item.person_id);
    }
    return [...counts.entries()]
        .map(([type, v]) => ({ type, count: v.count, households: v.households.size }))
        .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type, 'tr'));
};

const applyPrintSetup = (ws, { titleRows, lastCol }) => {
    ws.pageSetup = {
        paperSize: 9, // A4
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.5, header: 0.2, footer: 0.25 },
        ...(titleRows ? { printTitlesRow: titleRows } : {})
    };
    ws.headerFooter = {
        oddFooter: `&L&8${ORG_NAME}&C&8Sayfa &P / &N&R&8Rapor tarihi: &D`,
        evenFooter: `&L&8${ORG_NAME}&C&8Sayfa &P / &N&R&8Rapor tarihi: &D`
    };
    ws.properties.defaultRowHeight = 15;
    ws.views = [{ showGridLines: false }];
    ws.lastColLetter = colLetter(lastCol);
};

// ---------- Ana sayfa: Gündem Raporu ----------

const MAIN_COLUMNS = [
    { key: 'no', header: 'Sıra', width: 5 },
    { key: 'file_no', header: 'Dosya No', width: 9 },
    { key: 'name', header: 'Ad Soyad / T.C. / Telefon', width: 23 },
    { key: 'address', header: 'Adres', width: 22 },
    { key: 'household', header: 'Hane\nNüf./Çoc./Öğr.', width: 11 },
    { key: 'income', header: 'Gelir ve Güvence Durumu', width: 19 },
    { key: 'requests', header: 'Talep Edilen Yardım\n(Başvuru Tarihi)', width: 21 },
    { key: 'notes', header: 'Notlar', width: 17 },
    { key: 'report', header: 'Hane İnceleme Raporu', width: 46 },
    { key: 'decision', header: 'KARAR', width: 18 }
];

const buildMainSheet = (wb, { agenda, households, items, summary, generatedAt }) => {
    const ws = wb.addWorksheet('Gündem Raporu', {
        properties: { tabColor: { argb: C.blue } }
    });
    const LAST = MAIN_COLUMNS.length;
    ws.columns = MAIN_COLUMNS.map(c => ({ key: c.key, width: c.width }));

    const belowCount = households.filter(h => povertyStatus(h.person.per_capita_income) === 'below').length;
    const aboveCount = households.filter(h => povertyStatus(h.person.per_capita_income) === 'above').length;

    let r = 1;
    // Başlık bloğu
    mergeCell(ws, r, 1, LAST, ORG_NAME, {
        font: { name: 'Calibri', size: 11, bold: true, color: { argb: C.white } },
        alignment: { horizontal: 'center', vertical: 'middle' },
        fill: fill(C.navy)
    });
    ws.getRow(r).height = 20; r++;
    mergeCell(ws, r, 1, LAST, REPORT_NAME, {
        font: { name: 'Calibri', size: 10, bold: true, color: { argb: C.blueSoft } },
        alignment: { horizontal: 'center', vertical: 'middle' },
        fill: fill(C.navy)
    });
    ws.getRow(r).height = 17; r++;
    mergeCell(ws, r, 1, LAST, agenda.title || 'Gündem', {
        font: { name: 'Calibri', size: 18, bold: true, color: { argb: C.navy } },
        alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
        fill: fill(C.blueFaint)
    });
    ws.getRow(r).height = 34; r++;
    mergeCell(ws, r, 1, LAST, '', { fill: fill(C.blue) });
    ws.getRow(r).height = 4; r++;
    ws.getRow(r).height = 8; r++;

    // Toplantı bilgileri (sol) ve özet göstergeler (sağ)
    const infoRows = [
        ['Toplantı Başlığı', agenda.title || '-'],
        ['Toplantı Tarihi', formatDateLong(agenda.meeting_date) || 'Belirtilmemiş'],
        ['Gündem No', `#${agenda.id}`],
        ['Açıklama', agenda.description || '-'],
        ['Rapor Tarihi', `${formatDateShort(generatedAt)} ${pad(generatedAt.getHours())}:${pad(generatedAt.getMinutes())}`]
    ];
    const kpis = [
        ['Gündemdeki Hane Sayısı', households.length, C.navy],
        ['Toplam Başvuru (Gündem Maddesi)', items.length, C.navy],
        ['Farklı Yardım Türü', summary.length, C.navy],
        ['Muhtaçlık Sınırı Altındaki Hane', belowCount, C.green],
        ['Muhtaçlık Sınırı Üzerindeki Hane', aboveCount, C.red]
    ];
    const labelStyle = {
        font: { name: 'Calibri', size: 9, bold: true, color: { argb: C.slate } },
        alignment: { vertical: 'middle', indent: 1 },
        fill: fill(C.slateSoft),
        border: boxBorder()
    };
    infoRows.forEach(([label, value], i) => {
        mergeCell(ws, r, 1, 2, label, labelStyle);
        mergeCell(ws, r, 3, 5, value, {
            font: { name: 'Calibri', size: 10, bold: i < 2, color: { argb: 'FF0F172A' } },
            alignment: { vertical: 'middle', wrapText: true, indent: 1 },
            border: boxBorder()
        });
        const [kLabel, kValue, kColor] = kpis[i];
        mergeCell(ws, r, 7, 8, kLabel, labelStyle);
        mergeCell(ws, r, 9, 9, kValue, {
            font: { name: 'Calibri', size: 12, bold: true, color: { argb: kColor } },
            alignment: { horizontal: 'center', vertical: 'middle' },
            border: boxBorder()
        });
        const lines = estimateLines(String(value), 52, 10);
        ws.getRow(r).height = Math.max(19, heightFor(lines, 10));
        r++;
    });
    mergeCell(ws, r, 7, 9, `Muhtaçlık sınırı: kişi başı aylık ${formatMoney(POVERTY_THRESHOLD)}`, {
        font: { name: 'Calibri', size: 8, italic: true, color: { argb: 'FF64748B' } },
        alignment: { horizontal: 'right' }
    });
    r++;
    ws.getRow(r).height = 8; r++;

    // Yardım türü dağılımı
    const sectionTitle = (text) => {
        mergeCell(ws, r, 1, LAST, text, {
            font: { name: 'Calibri', size: 11, bold: true, color: { argb: C.white } },
            alignment: { vertical: 'middle', indent: 1 },
            fill: fill(C.blue)
        });
        ws.getRow(r).height = 20;
        r++;
    };
    sectionTitle('YARDIM TÜRLERİNE GÖRE DAĞILIM');

    const headStyle = {
        font: { name: 'Calibri', size: 9, bold: true, color: { argb: C.navy } },
        alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
        fill: fill(C.blueSoft),
        border: boxBorder()
    };
    mergeCell(ws, r, 1, 1, 'No', headStyle);
    mergeCell(ws, r, 2, 4, 'Yardım Türü', headStyle);
    mergeCell(ws, r, 5, 5, 'Başvuru', headStyle);
    mergeCell(ws, r, 6, 6, 'Hane', headStyle);
    mergeCell(ws, r, 7, 7, 'Oran', headStyle);
    mergeCell(ws, r, 8, 9, 'Dağılım', headStyle);
    ws.getRow(r).height = 18; r++;

    const maxCount = Math.max(1, ...summary.map(s => s.count));
    const summaryStart = r;
    summary.forEach((s, i) => {
        const rowFill = i % 2 ? fill(C.zebra) : undefined;
        const base = { border: boxBorder(), fill: rowFill };
        mergeCell(ws, r, 1, 1, i + 1, { ...base, font: { name: 'Calibri', size: 9 }, alignment: { horizontal: 'center', vertical: 'middle' } });
        mergeCell(ws, r, 2, 4, s.type, { ...base, font: { name: 'Calibri', size: 10, bold: true }, alignment: { vertical: 'middle', indent: 1 } });
        mergeCell(ws, r, 5, 5, s.count, { ...base, font: { name: 'Calibri', size: 10, bold: true, color: { argb: C.navy } }, alignment: { horizontal: 'center', vertical: 'middle' } });
        mergeCell(ws, r, 6, 6, s.households, { ...base, font: { name: 'Calibri', size: 10 }, alignment: { horizontal: 'center', vertical: 'middle' } });
        const pct = mergeCell(ws, r, 7, 7, items.length ? s.count / items.length : 0, { ...base, font: { name: 'Calibri', size: 10 }, alignment: { horizontal: 'center', vertical: 'middle' } });
        pct.numFmt = '0.0%';
        const barLen = Math.max(1, Math.round((s.count / maxCount) * 40));
        mergeCell(ws, r, 8, 9, '█'.repeat(barLen), { ...base, font: { name: 'Calibri', size: 9, color: { argb: C.blue } }, alignment: { vertical: 'middle', indent: 1 } });
        ws.getRow(r).height = 17;
        r++;
    });
    if (summary.length === 0) {
        mergeCell(ws, r, 1, 9, 'Bu gündemde henüz başvuru bulunmuyor.', {
            font: { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF64748B' } },
            alignment: { horizontal: 'center' },
            border: boxBorder()
        });
        r++;
    }
    const totalStyle = {
        font: { name: 'Calibri', size: 10, bold: true, color: { argb: C.white } },
        alignment: { horizontal: 'center', vertical: 'middle' },
        fill: fill(C.slate),
        border: boxBorder(C.slate)
    };
    mergeCell(ws, r, 1, 4, 'TOPLAM', { ...totalStyle, alignment: { horizontal: 'right', vertical: 'middle', indent: 1 } });
    mergeCell(ws, r, 5, 5, summary.length ? { formula: `SUM(E${summaryStart}:E${r - 1})`, result: items.length } : 0, totalStyle);
    mergeCell(ws, r, 6, 6, households.length, totalStyle);
    const totalPct = mergeCell(ws, r, 7, 7, items.length ? 1 : 0, totalStyle);
    totalPct.numFmt = '0%';
    mergeCell(ws, r, 8, 9, '', totalStyle);
    ws.getRow(r).height = 18; r++;
    ws.getRow(r).height = 10; r++;

    // Gündem maddeleri tablosu
    sectionTitle('GÜNDEM MADDELERİ, HANE İNCELEME RAPORLARI VE KARARLAR');
    const headerRowNo = r;
    MAIN_COLUMNS.forEach((col, i) => {
        const cell = ws.getCell(r, i + 1);
        cell.value = col.header;
        const isDecision = col.key === 'decision';
        cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: isDecision ? C.amber : C.white } };
        cell.fill = fill(isDecision ? 'FFFDE68A' : C.navy);
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = boxBorder(C.navy);
    });
    ws.getRow(r).height = 34;
    r++;

    const FONT = 9;
    households.forEach((h, i) => {
        const p = h.person;
        const status = povertyStatus(p.per_capita_income);
        // Tabloda yer kazanmak için metin paragraf olarak kalır; madde madde hali detay sayfasındadır.
        const rawReport = String(p.household_description || '')
            .replace(/\r\n/g, '\n')
            .split(/\n+/)
            .map(cleanLine)
            .filter(Boolean)
            .join('\n');
        const reportText = rawReport || 'Hane inceleme raporu girilmemiş.';

        const nameRich = { richText: [{ text: p.full_name || '-', font: { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } } }] };
        const subLines = [];
        if (p.national_id) subLines.push(`T.C.: ${p.national_id}`);
        if (p.phone) subLines.push(`Tel: ${p.phone}`);
        if (subLines.length) nameRich.richText.push({ text: `\n${subLines.join('\n')}`, font: { name: 'Calibri', size: 8, color: { argb: 'FF475569' } } });

        const incomeRich = {
            richText: [
                { text: `Hane: ${formatMoney(p.household_income)}\n`, font: { name: 'Calibri', size: FONT } },
                { text: `Kişi başı: ${formatMoney(p.per_capita_income)}\n`, font: { name: 'Calibri', size: FONT, bold: true } },
                { text: `Güvence: ${p.social_security || '-'}`, font: { name: 'Calibri', size: 8, color: { argb: 'FF475569' } } }
            ]
        };
        if (status) {
            incomeRich.richText.push({
                text: status === 'below' ? '\n▼ Sınırın altında' : '\n▲ Sınırın üzerinde',
                font: { name: 'Calibri', size: 8, bold: true, color: { argb: status === 'below' ? C.green : C.red } }
            });
        }

        const requestsText = h.requests
            .map(q => `• ${q.assistance_type}${q.application_date ? ` (${formatDateShort(q.application_date)})` : ''}`)
            .join('\n');
        const notesText = h.requests
            .map(q => (q.notes || '').trim())
            .filter(Boolean)
            .map((n, idx, arr) => (arr.length > 1 ? `• ${n}` : n))
            .join('\n');

        const values = {
            no: i + 1,
            file_no: p.file_no || '-',
            name: nameRich,
            address: p.address || '-',
            household: `${p.household_size ?? '-'} / ${p.children_count ?? '-'} / ${p.student_count ?? '-'}`,
            income: incomeRich,
            requests: requestsText,
            notes: notesText || '-',
            report: reportText,
            decision: ''
        };

        const row = ws.getRow(r);
        MAIN_COLUMNS.forEach((col, ci) => {
            const cell = row.getCell(ci + 1);
            cell.value = values[col.key];
            cell.font = { name: 'Calibri', size: FONT };
            const centered = ['no', 'file_no', 'household'].includes(col.key);
            cell.alignment = { vertical: 'top', horizontal: centered ? 'center' : 'left', wrapText: true };
            cell.border = boxBorder();
            if (col.key === 'decision') {
                cell.fill = fill(C.amberSoft);
                cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: C.amber } };
                cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                cell.dataValidation = {
                    type: 'list',
                    allowBlank: true,
                    formulae: [`"${DECISION_OPTIONS.join(',')}"`],
                    showErrorMessage: false,
                    showInputMessage: true,
                    promptTitle: 'Karar',
                    prompt: 'Listeden seçin veya kararı yazın.'
                };
            } else if (i % 2 === 1) {
                cell.fill = fill(C.zebra);
            }
        });
        row.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: C.navy } };
        row.getCell(2).font = { name: 'Calibri', size: FONT, bold: true };
        if (status) {
            row.getCell(6).fill = fill(status === 'below' ? 'FFF0FDF4' : 'FFFEF2F2');
        }

        const est = Math.max(
            estimateLines(reportText, 46, FONT),
            estimateLines(requestsText, 21, FONT),
            estimateLines(notesText, 17, FONT),
            estimateLines(p.address || '', 22, FONT),
            estimateLines(p.full_name || '', 23, 10) + subLines.length,
            status ? 4 : 3
        );
        row.height = Math.max(50, heightFor(est, FONT));
        r++;
    });

    if (households.length === 0) {
        mergeCell(ws, r, 1, LAST, 'Bu gündemde madde bulunmuyor.', {
            font: { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF64748B' } },
            alignment: { horizontal: 'center' },
            border: boxBorder()
        });
        r++;
    }
    ws.getRow(r).height = 12; r++;

    // Karar bölümü
    sectionTitle('HEYET KARARI');
    const decisionText =
        `${formatDateLong(agenda.meeting_date) || '..../..../........'} tarihinde toplanan Heyetimizce, "${agenda.title || ''}" ` +
        `gündeminde yer alan ${households.length} haneye ait ${items.length} adet yardım başvurusu, hane inceleme raporları ` +
        `ve gelir durumları dikkate alınarak incelenmiştir. Her başvuruya ilişkin karar yukarıdaki tabloda ilgili hanenin ` +
        `"KARAR" sütununda belirtilmiştir.`;
    mergeCell(ws, r, 1, LAST, decisionText, {
        font: { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } },
        alignment: { vertical: 'middle', wrapText: true, indent: 1 },
        border: boxBorder()
    });
    ws.getRow(r).height = heightFor(estimateLines(decisionText, 190, 10), 10) + 6;
    r++;
    mergeCell(ws, r, 1, LAST, 'Ek Karar / Açıklama:', {
        font: { name: 'Calibri', size: 9, bold: true, color: { argb: C.slate } },
        alignment: { vertical: 'top', indent: 1 },
        border: { left: thin(), right: thin(), top: thin() }
    });
    ws.getRow(r).height = 16; r++;
    for (let k = 0; k < 3; k++) {
        mergeCell(ws, r, 1, LAST, '', {
            border: { left: thin(), right: thin(), bottom: { style: 'dotted', color: { argb: 'FF94A3B8' } } }
        });
        ws.getRow(r).height = 20; r++;
    }
    for (let c = 1; c <= LAST; c++) ws.getCell(r - 1, c).border = { ...ws.getCell(r - 1, c).border, bottom: thin() };
    ws.getRow(r).height = 14; r++;

    // İmza alanı: 2 satır x 4 kişi
    const sigGroups = [[1, 3], [4, 5], [6, 8], [9, 10]];
    const sigTitles = [['Heyet Başkanı', 'Üye', 'Üye', 'Üye'], ['Üye', 'Üye', 'Üye', 'Raportör']];
    sigTitles.forEach((titles) => {
        sigGroups.forEach(([c1, c2], gi) => {
            mergeCell(ws, r, c1, c2, titles[gi], {
                font: { name: 'Calibri', size: 10, bold: true, color: { argb: C.navy } },
                alignment: { horizontal: 'center', vertical: 'bottom' }
            });
            mergeCell(ws, r + 1, c1, c2, 'Adı Soyadı / İmza', {
                font: { name: 'Calibri', size: 8, italic: true, color: { argb: 'FF94A3B8' } },
                alignment: { horizontal: 'center', vertical: 'top' }
            });
            mergeCell(ws, r + 2, c1, c2, '..........................................', {
                font: { name: 'Calibri', size: 10, color: { argb: 'FF94A3B8' } },
                alignment: { horizontal: 'center', vertical: 'bottom' }
            });
        });
        ws.getRow(r).height = 18;
        ws.getRow(r + 1).height = 12;
        ws.getRow(r + 2).height = 30;
        ws.getRow(r + 3).height = 10;
        r += 4;
    });

    applyPrintSetup(ws, { titleRows: `${headerRowNo}:${headerRowNo}`, lastCol: LAST });
    ws.pageSetup.printArea = `A1:${colLetter(LAST)}${r - 1}`;
    return ws;
};

// ---------- İkinci sayfa: Hane Detayları (her hane ayrı sayfa) ----------

const DETAIL_WIDTHS = [17, 24, 17, 24, 17, 24];

const buildDetailSheet = (wb, { agenda, households, history, normalize }) => {
    const ws = wb.addWorksheet('Hane İnceleme Raporları', {
        properties: { tabColor: { argb: C.green } }
    });
    const LAST = DETAIL_WIDTHS.length;
    ws.columns = DETAIL_WIDTHS.map(w => ({ width: w }));
    let r = 1;

    const label = (row, col, text) => mergeCell(ws, row, col, col, text, {
        font: { name: 'Calibri', size: 9, bold: true, color: { argb: C.slate } },
        alignment: { vertical: 'middle', indent: 1, wrapText: true },
        fill: fill(C.slateSoft),
        border: boxBorder()
    });
    const value = (row, c1, c2, v, extra = {}) => mergeCell(ws, row, c1, c2, v, {
        font: { name: 'Calibri', size: 10, ...(extra.font || {}) },
        alignment: { vertical: 'middle', wrapText: true, indent: 1, ...(extra.alignment || {}) },
        border: boxBorder(),
        fill: extra.fill
    });
    const subTitle = (text, color = C.blue) => {
        mergeCell(ws, r, 1, LAST, text, {
            font: { name: 'Calibri', size: 10, bold: true, color: { argb: C.white } },
            alignment: { vertical: 'middle', indent: 1 },
            fill: fill(color)
        });
        ws.getRow(r).height = 18;
        r++;
    };
    const tableHead = (cols) => {
        cols.forEach(([c1, c2, text]) => mergeCell(ws, r, c1, c2, text, {
            font: { name: 'Calibri', size: 9, bold: true, color: { argb: C.navy } },
            alignment: { horizontal: 'center', vertical: 'middle' },
            fill: fill(C.blueSoft),
            border: boxBorder()
        }));
        ws.getRow(r).height = 17;
        r++;
    };

    if (households.length === 0) {
        mergeCell(ws, r, 1, LAST, 'Bu gündemde hane bulunmuyor.', { font: { italic: true } });
    }

    households.forEach((h, idx) => {
        const p = h.person;
        const status = povertyStatus(p.per_capita_income);
        const age = calcAge(p.birth_date);

        // Hane başlığı
        mergeCell(ws, r, 1, LAST, `${agenda.title || 'Gündem'}  •  ${formatDateLong(agenda.meeting_date) || ''}`, {
            font: { name: 'Calibri', size: 9, color: { argb: C.blueSoft } },
            alignment: { vertical: 'middle', indent: 1 },
            fill: fill(C.navy)
        });
        ws.getRow(r).height = 16; r++;
        mergeCell(ws, r, 1, 4, `${idx + 1}. ${p.full_name || '-'}`, {
            font: { name: 'Calibri', size: 15, bold: true, color: { argb: C.navy } },
            alignment: { vertical: 'middle', indent: 1 },
            fill: fill(C.blueFaint)
        });
        mergeCell(ws, r, 5, 6, `Dosya No: ${p.file_no || '-'}`, {
            font: { name: 'Calibri', size: 12, bold: true, color: { argb: C.navy } },
            alignment: { horizontal: 'right', vertical: 'middle', indent: 1 },
            fill: fill(C.blueFaint)
        });
        ws.getRow(r).height = 28; r++;
        ws.getRow(r).height = 4; r++;

        // Kimlik ve hane bilgileri
        subTitle('KİŞİ VE HANE BİLGİLERİ');
        const centralList = Array.isArray(p.central_assistance) ? p.central_assistance.filter(Boolean) : [];
        const grid = [
            [['T.C. Kimlik No', p.national_id || '-'], ['Doğum Tarihi / Yaş', `${formatDateShort(p.birth_date) || '-'}${age !== null ? ` (${age} yaş)` : ''}`], ['Telefon', p.phone || '-']],
            [['Eş Adı', p.spouse_name || '-'], ['Sosyal Güvence', p.social_security || '-'], ['Engel Durumu', `${p.disability_status || '-'}${toNumber(p.disability_rate) ? ` (%${toNumber(p.disability_rate)})` : ''}`]],
            [['Hane Nüfusu', p.household_size ?? '-'], ['Çocuk Sayısı', p.children_count ?? '-'], ['Öğrenci Sayısı', p.student_count ?? '-']],
            [['Hane Geliri', formatMoney(p.household_income)], ['Kişi Başı Gelir', formatMoney(p.per_capita_income)], ['Muhtaçlık Durumu', status === 'below' ? '▼ Sınırın altında' : status === 'above' ? '▲ Sınırın üzerinde' : '-']]
        ];
        grid.forEach(rowPairs => {
            rowPairs.forEach(([l, v], pi) => {
                label(r, pi * 2 + 1, l);
                const isStatus = l === 'Muhtaçlık Durumu' && status;
                value(r, pi * 2 + 2, pi * 2 + 2, String(v), isStatus ? {
                    font: { bold: true, color: { argb: status === 'below' ? C.green : C.red } },
                    fill: fill(status === 'below' ? C.greenSoft : C.redSoft)
                } : {});
            });
            ws.getRow(r).height = 17;
            r++;
        });
        label(r, 1, 'Adres');
        value(r, 2, LAST, p.address || '-');
        ws.getRow(r).height = Math.max(17, heightFor(estimateLines(p.address || '', 110, 10), 10));
        r++;
        label(r, 1, 'Merkezi Yardımlar');
        value(r, 2, LAST, centralList.length ? centralList.join(', ') : '-');
        ws.getRow(r).height = Math.max(17, heightFor(estimateLines(centralList.join(', '), 110, 10), 10));
        r++;
        ws.getRow(r).height = 4; r++;

        // Bu gündemdeki talepler + karar
        subTitle('BU GÜNDEMDEKİ TALEPLER VE KARAR');
        tableHead([[1, 2, 'Talep Edilen Yardım'], [3, 3, 'Başvuru Tarihi'], [4, 5, 'Notlar'], [6, 6, 'KARAR']]);
        h.requests.forEach(q => {
            value(r, 1, 2, q.assistance_type, { font: { bold: true } });
            value(r, 3, 3, formatDateShort(q.application_date) || '-', { alignment: { horizontal: 'center', indent: 0 } });
            value(r, 4, 5, (q.notes || '').trim() || '-', { font: { size: 9 } });
            const dec = value(r, 6, 6, '', {
                font: { bold: true, color: { argb: C.amber } },
                alignment: { horizontal: 'center', indent: 0 },
                fill: fill(C.amberSoft)
            });
            dec.dataValidation = {
                type: 'list', allowBlank: true, formulae: [`"${DECISION_OPTIONS.join(',')}"`], showErrorMessage: false
            };
            ws.getRow(r).height = Math.max(19, heightFor(estimateLines((q.notes || '').trim(), 41, 9), 9));
            r++;
        });
        ws.getRow(r).height = 4; r++;

        // Geçmiş yardımlar
        const past = history[p.person_id] || [];
        subTitle(`SON ALINAN YARDIMLAR${past.length ? ` (son ${past.length} kayıt)` : ''}`, C.slate);
        if (past.length) {
            tableHead([[1, 3, 'Yardım Türü'], [4, 4, 'Tarih'], [5, 6, 'Tutar']]);
            past.forEach(a => {
                value(r, 1, 3, a.assistance_type || '-');
                value(r, 4, 4, formatDateShort(a.assistance_date) || '-', { alignment: { horizontal: 'center', indent: 0 } });
                value(r, 5, 6, toNumber(a.assistance_amount) !== null ? formatMoney(a.assistance_amount) : '-', { alignment: { horizontal: 'right' } });
                ws.getRow(r).height = 18;
                r++;
            });
        } else {
            value(r, 1, LAST, 'Kayıtlı yardım geçmişi bulunmuyor.', { font: { italic: true, color: { argb: 'FF64748B' } } });
            ws.getRow(r).height = 18; r++;
        }
        ws.getRow(r).height = 4; r++;

        // Hane sosyal inceleme raporu
        subTitle('HANE SOSYAL İNCELEME RAPORU', C.green);
        const lines = reportLines(p.household_description, normalize);
        if (lines.length === 0) {
            value(r, 1, LAST, 'Hane inceleme raporu girilmemiş.', { font: { italic: true, color: { argb: 'FF64748B' } } });
            ws.getRow(r).height = 20; r++;
        } else {
            // Uzun metinleri satır yüksekliği sınırına takılmayacak parçalara böl.
            const chunks = [];
            let current = [];
            let currentLines = 0;
            lines.forEach(l => {
                const n = estimateLines(`• ${l}`, 140, 10);
                if (current.length && currentLines + n > 8) {
                    chunks.push(current);
                    current = [];
                    currentLines = 0;
                }
                current.push(`• ${l}`);
                currentLines += n;
            });
            if (current.length) chunks.push(current);
            chunks.forEach((chunk, ci) => {
                const text = chunk.join('\n');
                mergeCell(ws, r, 1, LAST, text, {
                    font: { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } },
                    alignment: { vertical: 'top', wrapText: true, indent: 1 },
                    fill: fill('FFF7FEF9'),
                    border: {
                        left: thin(), right: thin(),
                        top: ci === 0 ? thin() : undefined,
                        bottom: ci === chunks.length - 1 ? thin() : undefined
                    }
                });
                ws.getRow(r).height = heightFor(estimateLines(text, 140, 10), 10);
                r++;
            });
        }
        ws.getRow(r).height = 4; r++;

        // Karar ve imza
        subTitle('HEYET KARARI', C.amber);
        mergeCell(ws, r, 1, LAST, '', { border: boxBorder(), fill: fill(C.amberSoft) });
        ws.getRow(r).height = 34; r++;
        ws.getRow(r).height = 8; r++;
        [[1, 2, 'Heyet Başkanı'], [3, 4, 'Üye'], [5, 6, 'Raportör']].forEach(([c1, c2, t]) => {
            mergeCell(ws, r, c1, c2, t, { font: { name: 'Calibri', size: 9, bold: true, color: { argb: C.navy } }, alignment: { horizontal: 'center' } });
            mergeCell(ws, r + 1, c1, c2, 'Adı Soyadı / İmza', { font: { name: 'Calibri', size: 8, italic: true, color: { argb: 'FF94A3B8' } }, alignment: { horizontal: 'center' } });
        });
        mergeCell(ws, r + 2, 1, 2, '..........................................', { alignment: { horizontal: 'center', vertical: 'bottom' }, font: { name: 'Calibri', size: 10, color: { argb: 'FF94A3B8' } } });
        mergeCell(ws, r + 2, 3, 4, '..........................................', { alignment: { horizontal: 'center', vertical: 'bottom' }, font: { name: 'Calibri', size: 10, color: { argb: 'FF94A3B8' } } });
        mergeCell(ws, r + 2, 5, 6, '..........................................', { alignment: { horizontal: 'center', vertical: 'bottom' }, font: { name: 'Calibri', size: 10, color: { argb: 'FF94A3B8' } } });
        ws.getRow(r).height = 14;
        ws.getRow(r + 1).height = 11;
        ws.getRow(r + 2).height = 22;
        r += 3;

        if (idx < households.length - 1) {
            ws.getRow(r - 1).addPageBreak();
        }
    });

    applyPrintSetup(ws, { lastCol: LAST });
    ws.pageSetup.printArea = `A1:${colLetter(LAST)}${Math.max(1, r - 1)}`;
    return ws;
};

// ---------- Dışa açık fonksiyon ----------

export const buildAgendaWorkbook = async ({ agenda, items, history = {}, normalize }) => {
    const wb = new ExcelJS.Workbook();
    wb.creator = ORG_NAME;
    wb.title = agenda.title || 'Gündem Raporu';
    const generatedAt = new Date();
    wb.created = generatedAt;

    const households = groupByHousehold(items);
    const summary = assistanceSummary(items);

    buildMainSheet(wb, { agenda, households, items, summary, generatedAt });
    buildDetailSheet(wb, { agenda, households, history, normalize });

    return wb;
};

export const reportFileName = (agenda) => {
    const date = toDateParts(agenda.meeting_date);
    const datePart = date ? `${date.y}-${pad(date.m)}${date.d ? `-${pad(date.d)}` : ''}` : `no-${agenda.id}`;
    const titlePart = String(agenda.title || 'gundem')
        .trim()
        .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
        .replace(/\s+/g, '_')
        .slice(0, 60) || 'gundem';
    return `Gundem_Raporu_${titlePart}_${datePart}.xlsx`;
};
