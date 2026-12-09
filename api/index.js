import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import multer from 'multer';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import pkg from 'pg';
const { Pool } = pkg;
import dotenv from 'dotenv';
import { DateTime } from 'luxon';
import { Readable } from 'stream';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';



dotenv.config();

const app = express();
const port = process.env.PORT || 5000;

// Database Connection
console.log('Database connecting to:', process.env.DATABASE_URL ? process.env.DATABASE_URL.split('@')[1] : 'UNDEFINED');
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        rejectUnauthorized: false
    },
    // Sunucusuz ortam için: boşta bağlantıyı veritabanı koparmadan biz kapatalım.
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    keepAlive: true
});

// Veritabanı boştaki bir bağlantıyı kapattığında havuz 'error' yayar. Dinleyen
// yoksa Node süreci çöker ve o anda süren tüm istekler yanıtsız kalır
// (tarayıcıda "Failed to fetch" / CORS hatası olarak görünür).
pool.on('error', (err) => {
    console.error('PostgreSQL havuz hatası (boştaki bağlantı):', err.message);
});

process.on('unhandledRejection', (reason) => {
    console.error('Yakalanmamış promise hatası:', reason);
});

// Middleware
app.use(cors());
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Constants
const BULLET_PREFIX_RE = /^[\-\*\u2022\u2023\u25AA\u25CF\s]+/;
const STAR_BREAK_RE = /(?<!^)(?<!\n)(\*+)/g;
const NUMBER_BREAK_RE = /(?<!^)(?<!\n)(\d{1,2}\s*[.\-):])/g;
const UPPER_BREAK_RE = /(?<!^)(?<!\n)\s{3,}(?=[A-ZÇĞİÖŞÜ])/g;
const CURRENCY_BREAK_RE = /(?<=TL)\s+(?=[A-ZÇĞİÖŞÜ])/g;

// Utilities
const parseIntSafe = (val) => {
    const parsed = parseInt(val, 10);
    return isNaN(parsed) ? null : parsed;
};

const parseFloatSafe = (val) => {
    if (!val) return null;
    const cleaned = String(val).replace(',', '.');
    const parsed = parseFloat(cleaned);
    return isNaN(parsed) ? null : parsed;
};

const normalizeDescription = (text) => {
    if (!text) return [];
    let normalized = text.replace(/\r\n/g, '\n');
    normalized = normalized.replace(STAR_BREAK_RE, '\n$1');
    normalized = normalized.replace(NUMBER_BREAK_RE, '\n$1');
    normalized = normalized.replace(UPPER_BREAK_RE, '\n');
    normalized = normalized.replace(CURRENCY_BREAK_RE, '\n');
    normalized = normalized.replace(/\n{2,}/g, '\n');

    let segments = normalized.split(/\n+/).map(s => s.trim()).filter(Boolean);

    if (segments.length <= 1) {
        let baseText = segments[0] || text.trim();
        if (baseText) {
            baseText = baseText.replace(STAR_BREAK_RE, '\n$1');
            baseText = baseText.replace(NUMBER_BREAK_RE, '\n$1');
            baseText = baseText.replace(UPPER_BREAK_RE, '\n');
            baseText = baseText.replace(CURRENCY_BREAK_RE, '\n');
            baseText = baseText.replace(/\n{2,}/g, '\n');

            const candidates = baseText.split(/(?<=[.!?;:])\s+/);
            const refined = [];
            for (let candidate of candidates) {
                let original = candidate.trim();
                let cleaned = original.replace(BULLET_PREFIX_RE, '');
                if (original.startsWith('**') && !cleaned.startsWith('**')) {
                    cleaned = '**' + cleaned;
                }
                if (!cleaned) continue;
                if (cleaned.length > 110 && cleaned.includes(',')) {
                    refined.push(...cleaned.split(',').map(p => p.trim()).filter(Boolean));
                } else {
                    refined.push(cleaned);
                }
            }
            segments = refined;
        }
    }
    return segments;
};

const calculateAge = (birthDateStr) => {
    if (!birthDateStr) return null;
    const birthDate = DateTime.fromISO(birthDateStr);
    if (!birthDate.isValid) return null;
    const now = DateTime.now();
    const age = Math.floor(now.diff(birthDate, 'years').years);
    return age >= 0 ? age : null;
};

const normalizeDate = (date) => {
    if (!date) return null;
    // If it's YYYY-MM, append -01 for Postgres DATE compatibility
    if (typeof date === 'string' && date.match(/^\d{4}-\d{2}$/)) {
        return `${date}-01`;
    }
    return date;
};

const parseJsonSafe = (val, defaultVal = []) => {
    if (!val) return defaultVal;
    let data;
    if (typeof val === 'string') {
        try {
            data = JSON.parse(val);
        } catch (e) {
            return defaultVal;
        }
    } else {
        data = val;
    }

    if (!Array.isArray(data)) return defaultVal;

    // Repair character-spread arrays: [" [ ", " \" ", " Y ", ... ]
    if (data.length > 5 && data[0] === '[' && (data.includes('"') || data.includes("'"))) {
        try {
            const joined = data.join('');
            const repaired = JSON.parse(joined);
            if (Array.isArray(repaired)) return repaired;
        } catch (e) { }
    }

    return data;
};

// Storage configuration
const storage = multer.memoryStorage();
const upload = multer({ storage });

// Auth Middleware
const SECRET_KEY = process.env.SECRET_KEY || 'dev-secret-key';

// Kullanıcı tablosunda rol sütununu sağlamaya çalışır; hiç yönetici yoksa
// ADMIN_USERNAME (varsayılan: okanpolat) hesabını yönetici yapar.
// Bu adım ASLA girişi engellememelidir: veritabanı kullanıcısının tabloyu
// değiştirme yetkisi yoksa hata loglanır ve sistem çalışmaya devam eder.
const DEFAULT_ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'okanpolat';
const usersSchema = { hasRole: false, checkedAt: 0 };
let usersSchemaPromise = null;

async function prepareUsersSchema() {
    const client = await pool.connect();
    try {
        await client.query(`SET lock_timeout = '3s'`);
        await client.query(`SET statement_timeout = '8s'`);
        const cols = await client.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'users'`
        );
        const names = new Set(cols.rows.map(r => r.column_name));
        if (!names.has('role')) {
            try {
                await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'user'`);
                names.add('role');
            } catch (err) {
                console.error('users.role sütunu eklenemedi:', err.message);
            }
        }
        if (!names.has('created_at')) {
            try {
                await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()`);
            } catch (err) {
                console.error('users.created_at sütunu eklenemedi:', err.message);
            }
        }
        usersSchema.hasRole = names.has('role');
        if (usersSchema.hasRole) {
            try {
                await client.query(
                    `UPDATE users SET role = 'admin'
                     WHERE username = $1 AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')`,
                    [DEFAULT_ADMIN_USERNAME]
                );
            } catch (err) {
                console.error('Varsayılan yönetici atanamadı:', err.message);
            }
        }
    } finally {
        client.release();
    }
}

function ensureUsersSchema() {
    // Başarısız olursa en fazla dakikada bir yeniden dener.
    if (!usersSchemaPromise || (!usersSchema.hasRole && Date.now() - usersSchema.checkedAt > 60000)) {
        usersSchema.checkedAt = Date.now();
        usersSchemaPromise = prepareUsersSchema().catch((err) => {
            console.error('Kullanıcı tablosu hazırlanamadı:', err.message);
        });
    }
    return usersSchemaPromise;
}

// Rol sütunu yoksa (eklenemediyse) ADMIN_USERNAME yönetici sayılır.
function roleOf(row) {
    if (row.role) return row.role;
    return row.username === DEFAULT_ADMIN_USERNAME ? 'admin' : 'user';
}

function publicUser(row) {
    return { id: row.id, username: row.username, full_name: row.full_name, role: roleOf(row), created_at: row.created_at };
}

// Token'ı doğrular ve kullanıcıyı veritabanından okur: silinen kullanıcı
// erişimini hemen kaybeder, rol değişiklikleri anında geçerli olur.
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ error: 'Token bulunamadı' });

    jwt.verify(token, SECRET_KEY, async (err, payload) => {
        if (err) return res.status(403).json({ error: 'Token geçersiz' });
        try {
            await ensureUsersSchema();
            const r = await pool.query('SELECT * FROM users WHERE id = $1', [payload.id]);
            if (r.rows.length === 0) {
                return res.status(401).json({ error: 'Kullanıcı hesabı bulunamadı' });
            }
            const u = publicUser(r.rows[0]);
            req.user = { id: u.id, username: u.username, full_name: u.full_name, role: u.role };
            next();
        } catch (error) {
            console.error('Auth lookup error:', error);
            res.status(500).json({ error: 'Kimlik doğrulanamadı' });
        }
    });
};

const requireAdmin = (req, res, next) => {
    if (req.user?.role !== 'admin') {
        return res.status(403).json({ error: 'Bu işlem için yönetici yetkisi gerekir' });
    }
    next();
};

// Auth Routes
app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        await ensureUsersSchema();
        const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Kullanıcı adı veya şifre hatalı' });
        }

        const user = result.rows[0];
        const validPassword = await bcrypt.compare(password, user.password);
        if (!validPassword) {
            return res.status(401).json({ error: 'Kullanıcı adı veya şifre hatalı' });
        }

        const token = jwt.sign(
            { id: user.id, username: user.username, full_name: user.full_name, role: roleOf(user) },
            SECRET_KEY,
            { expiresIn: '24h' }
        );

        res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                full_name: user.full_name,
                role: roleOf(user)
            }
        });
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Giriş yapılamadı' });
    }
});

// Giriş ekranındaki kullanıcı listesi (yalnızca kullanıcı adı ve görünen ad).
app.get('/api/auth/users', async (req, res) => {
    try {
        const result = await pool.query('SELECT username, full_name FROM users ORDER BY full_name NULLS LAST, username');
        res.json({ users: result.rows });
    } catch (error) {
        console.error('User list error:', error);
        res.status(500).json({ error: 'Kullanıcı listesi alınamadı' });
    }
});

app.get('/api/auth/me', authenticateToken, (req, res) => {
    res.json(req.user);
});

// Kullanıcının kendi şifresini değiştirmesi.
const MIN_PASSWORD_LENGTH = 8;
app.post('/api/auth/change-password', authenticateToken, async (req, res) => {
    const currentPassword = typeof req.body?.current_password === 'string' ? req.body.current_password : '';
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

    if (!currentPassword || !newPassword) {
        return res.status(400).json({ error: 'Mevcut şifre ve yeni şifre zorunludur' });
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({ error: `Yeni şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalıdır` });
    }
    if (newPassword.length > 72) {
        // bcrypt 72 bayttan sonrasını yok sayar.
        return res.status(400).json({ error: 'Yeni şifre en fazla 72 karakter olabilir' });
    }
    if (newPassword === currentPassword) {
        return res.status(400).json({ error: 'Yeni şifre mevcut şifreyle aynı olamaz' });
    }

    try {
        const result = await pool.query('SELECT id, password FROM users WHERE id = $1', [req.user.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
        }

        const valid = await bcrypt.compare(currentPassword, result.rows[0].password);
        if (!valid) {
            // 401 değil 400: istemci oturumu kapatmasın.
            return res.status(400).json({ error: 'Mevcut şifre hatalı' });
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await pool.query('UPDATE users SET password = $1 WHERE id = $2', [hashed, req.user.id]);
        res.json({ success: true, message: 'Şifreniz başarıyla değiştirildi.' });
    } catch (error) {
        console.error('Change password error:', error);
        res.status(500).json({ error: 'Şifre değiştirilemedi' });
    }
});

// --- Yönetici: kullanıcı yönetimi ---
const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;
const VALID_ROLES = ['user', 'admin'];

function validateNewPassword(pw) {
    if (typeof pw !== 'string' || pw.length < MIN_PASSWORD_LENGTH) {
        return `Şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalıdır`;
    }
    if (pw.length > 72) return 'Şifre en fazla 72 karakter olabilir';
    return null;
}

const ROLE_UNAVAILABLE = 'Yetki bilgisi veritabanında saklanamıyor (users tablosunda role sütunu yok). Veritabanı yöneticisinin bu sütunu eklemesi gerekir.';

async function countOtherAdmins(excludeId) {
    const r = await pool.query('SELECT * FROM users WHERE id <> $1', [excludeId]);
    return r.rows.filter(row => roleOf(row) === 'admin').length;
}

app.use('/api/admin', authenticateToken, requireAdmin);

app.get('/api/admin/users', async (req, res) => {
    try {
        const r = await pool.query('SELECT * FROM users ORDER BY full_name NULLS LAST, username');
        res.json({ users: r.rows.map(publicUser) });
    } catch (error) {
        console.error('Admin list users error:', error);
        res.status(500).json({ error: 'Kullanıcılar alınamadı' });
    }
});

app.post('/api/admin/users', async (req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const fullName = String(req.body?.full_name || '').trim();
    const password = req.body?.password;
    const role = req.body?.role || 'user';

    if (!USERNAME_RE.test(username)) {
        return res.status(400).json({ error: 'Kullanıcı adı 3-32 karakter olmalı; yalnızca küçük harf (a-z), rakam, nokta, tire ve alt çizgi içerebilir' });
    }
    if (!fullName) return res.status(400).json({ error: 'Ad soyad zorunludur' });
    if (fullName.length > 100) return res.status(400).json({ error: 'Ad soyad çok uzun' });
    if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: 'Geçersiz rol' });
    const pwError = validateNewPassword(password);
    if (pwError) return res.status(400).json({ error: pwError });

    try {
        const hashed = await bcrypt.hash(password, 10);
        if (role === 'admin' && !usersSchema.hasRole) {
            return res.status(400).json({ error: ROLE_UNAVAILABLE });
        }
        const r = usersSchema.hasRole
            ? await pool.query(
                'INSERT INTO users (username, password, full_name, role) VALUES ($1, $2, $3, $4) RETURNING *',
                [username, hashed, fullName, role]
            )
            : await pool.query(
                'INSERT INTO users (username, password, full_name) VALUES ($1, $2, $3) RETURNING *',
                [username, hashed, fullName]
            );
        res.status(201).json({ user: publicUser(r.rows[0]) });
    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: 'Bu kullanıcı adı zaten kullanılıyor' });
        }
        console.error('Admin create user error:', error);
        res.status(500).json({ error: 'Kullanıcı eklenemedi' });
    }
});

app.put('/api/admin/users/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Geçersiz kullanıcı' });
    const fullName = req.body?.full_name !== undefined ? String(req.body.full_name).trim() : undefined;
    const role = req.body?.role;

    if (fullName !== undefined && (!fullName || fullName.length > 100)) {
        return res.status(400).json({ error: 'Ad soyad geçersiz' });
    }
    if (role !== undefined && !VALID_ROLES.includes(role)) {
        return res.status(400).json({ error: 'Geçersiz rol' });
    }

    try {
        if (role !== undefined && !usersSchema.hasRole) {
            return res.status(400).json({ error: ROLE_UNAVAILABLE });
        }
        const existing = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
        if (existing.rows.length === 0) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
        if (role === 'user' && roleOf(existing.rows[0]) === 'admin') {
            if (id === req.user.id) {
                return res.status(400).json({ error: 'Kendi yönetici yetkinizi kaldıramazsınız' });
            }
            if (await countOtherAdmins(id) === 0) {
                return res.status(400).json({ error: 'Sistemde en az bir yönetici kalmalıdır' });
            }
        }
        const r = role !== undefined
            ? await pool.query(
                'UPDATE users SET full_name = COALESCE($1, full_name), role = $2 WHERE id = $3 RETURNING *',
                [fullName ?? null, role, id]
            )
            : await pool.query(
                'UPDATE users SET full_name = COALESCE($1, full_name) WHERE id = $2 RETURNING *',
                [fullName ?? null, id]
            );
        res.json({ user: publicUser(r.rows[0]) });
    } catch (error) {
        console.error('Admin update user error:', error);
        res.status(500).json({ error: 'Kullanıcı güncellenemedi' });
    }
});

app.post('/api/admin/users/:id/password', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Geçersiz kullanıcı' });
    const pwError = validateNewPassword(req.body?.new_password);
    if (pwError) return res.status(400).json({ error: pwError });

    try {
        const hashed = await bcrypt.hash(req.body.new_password, 10);
        const r = await pool.query('UPDATE users SET password = $1 WHERE id = $2 RETURNING username', [hashed, id]);
        if (r.rows.length === 0) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
        res.json({ success: true, message: `${r.rows[0].username} kullanıcısının şifresi değiştirildi.` });
    } catch (error) {
        console.error('Admin set password error:', error);
        res.status(500).json({ error: 'Şifre değiştirilemedi' });
    }
});

app.delete('/api/admin/users/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Geçersiz kullanıcı' });
    if (id === req.user.id) return res.status(400).json({ error: 'Kendi hesabınızı silemezsiniz' });

    try {
        const existing = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
        if (existing.rows.length === 0) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
        if (roleOf(existing.rows[0]) === 'admin' && await countOtherAdmins(id) === 0) {
            return res.status(400).json({ error: 'Sistemde en az bir yönetici kalmalıdır' });
        }
        await pool.query('DELETE FROM users WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (error) {
        console.error('Admin delete user error:', error);
        res.status(500).json({ error: 'Kullanıcı silinemedi' });
    }
});

// --- Public Media & Report Routes (Must be before authentication protection) ---

app.get('/api/person/:id/profile_photo', async (req, res) => {
    try {
        const result = await pool.query('SELECT profile_photo, profile_photo_mimetype FROM persons WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0 || !result.rows[0].profile_photo) return res.status(404).end();
        res.setHeader('Content-Type', result.rows[0].profile_photo_mimetype || 'image/jpeg');
        res.send(result.rows[0].profile_photo);
    } catch (error) {
        console.error(error);
        res.status(500).end();
    }
});

app.get('/api/household_image/:id', async (req, res) => {
    try {
        const result = await pool.query('SELECT image_data, mimetype FROM household_images WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) return res.status(404).end();
        res.setHeader('Content-Type', result.rows[0].mimetype || 'image/jpeg');
        res.send(result.rows[0].image_data);
    } catch (error) {
        console.error(error);
        res.status(500).end();
    }
});

app.get('/api/agenda/:id/report.xlsx', async (req, res) => {
    try {
        const agendaResult = await pool.query('SELECT * FROM agendas WHERE id = $1', [req.params.id]);
        if (agendaResult.rows.length === 0) return res.status(404).end();

        const itemsResult = await pool.query(`
            SELECT p.file_no, p.full_name, p.phone, ai.application_date, ai.assistance_type, ai.notes,
                   p.address, p.social_security, p.household_size, p.children_count, p.student_count,
                   p.household_income, p.per_capita_income
            FROM agenda_items ai
            JOIN persons p ON p.id = ai.person_id
            WHERE ai.agenda_id = $1
            ORDER BY ai.sort_order ASC, ai.created_at DESC`,
            [req.params.id]
        );

        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Gündem Raporu');

        worksheet.columns = [
            { header: 'Dosya No', key: 'file_no', width: 12 },
            { header: 'Ad Soyad', key: 'full_name', width: 25 },
            { header: 'Telefon', key: 'phone', width: 15 },
            { header: 'Başvuru Tarihi', key: 'application_date', width: 15 },
            { header: 'Yardım Türü', key: 'assistance_type', width: 20 },
            { header: 'Notlar', key: 'notes', width: 35 },
            { header: 'Adres', key: 'address', width: 40 },
            { header: 'Sosyal Güvence', key: 'social_security', width: 15 },
            { header: 'Hane Nüfusu', key: 'household_size', width: 12 },
            { header: 'Çocuk', key: 'children_count', width: 10 },
            { header: 'Öğrenci', key: 'student_count', width: 10 },
            { header: 'Hane Geliri (TL)', key: 'household_income', width: 15 },
            { header: 'Kişi Başı (TL)', key: 'per_capita_income', width: 15 }
        ];

        // Header Style
        const headerRow = worksheet.getRow(1);
        headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF2563EB' } // Blue-600
        };
        headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

        itemsResult.rows.forEach((row, index) => {
            const addedRow = worksheet.addRow(row);
            // Zebra striping
            if (index % 2 === 1) {
                addedRow.fill = {
                    type: 'pattern',
                    pattern: 'solid',
                    fgColor: { argb: 'FFF9FAFB' }
                };
            }
            addedRow.alignment = { vertical: 'middle' };
        });

        // Add border to all cells
        worksheet.eachRow((row) => {
            row.eachCell((cell) => {
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
                    left: { style: 'thin', color: { argb: 'FFE5E7EB' } },
                    bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
                    right: { style: 'thin', color: { argb: 'FFE5E7EB' } }
                };
            });
        });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=gundem_${req.params.id}_rapor.xlsx`);

        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error("Excel Export Error:", error);
        res.status(500).end();
    }
});

// --- Protected Routes ---

// Protect all other routes
app.use('/api/persons', authenticateToken);
app.use('/api/person', authenticateToken);
app.use('/api/agendas', authenticateToken);
app.use('/api/agenda', authenticateToken);
app.use('/api/household_image', authenticateToken);
app.use('/api/external', authenticateToken);
app.use('/api/stats', authenticateToken);

// --- Bütünleşik Sistem Köprüsü (tarayıcı eklentisi üzerinden) ---
//
// Bütünleşik sisteme yalnızca personelin, oturumu açık olan tarayıcısından
// erişilebiliyor. Bu yüzden sorguyu sunucu değil, o tarayıcıdaki SYDV
// eklentisi yapar:
//   1. Form "Sistemden Çek" ile bir iş oluşturur   (POST /api/external/jobs)
//   2. Eklenti işi alır                               (POST /api/agent/poll)
//   3. Eklenti Bütünleşik'ten veriyi çekip yazar      (POST /api/agent/jobs/:id/result)
//   4. Form sonucu okur                               (GET  /api/external/jobs/:id)

const AGENT_SECRET = SECRET_KEY + ':butunlesik-agent';
const AGENT_ONLINE_SECONDS = 30;   // bu süre içinde yoklama yapan eklenti "çevrimiçi" sayılır
const JOB_PENDING_SECONDS = 90;    // alınmayan iş bu süreden sonra zaman aşımına düşer
const JOB_PROCESSING_SECONDS = 90; // alınıp sonuçlanmayan iş bu süreden sonra zaman aşımına düşer
const JOB_RETENTION_MINUTES = 30;  // kişisel veri içerdiği için sonuçlar kısa süre saklanır
const AGENT_POLL_WAIT_MS = 5000;   // uzun yoklama süresi (Vercel süre sınırının epey altında)

let externalTablesReady = null;
function ensureExternalTables() {
    if (!externalTablesReady) {
        externalTablesReady = pool.query(`
            CREATE TABLE IF NOT EXISTS external_fetch_jobs (
                id SERIAL PRIMARY KEY,
                file_no TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                result JSONB,
                error TEXT,
                requested_by INTEGER,
                agent_id TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                claimed_at TIMESTAMPTZ,
                finished_at TIMESTAMPTZ
            );
            CREATE INDEX IF NOT EXISTS external_fetch_jobs_status_idx ON external_fetch_jobs (status, id);
            CREATE TABLE IF NOT EXISTS external_agents (
                agent_id TEXT PRIMARY KEY,
                user_id INTEGER,
                username TEXT,
                agent_version TEXT,
                butunlesik_user TEXT,
                last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `).catch(err => {
            externalTablesReady = null;
            throw err;
        });
    }
    return externalTablesReady;
}

const authenticateAgent = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Eklenti anahtarı bulunamadı' });
    jwt.verify(token, AGENT_SECRET, (err, payload) => {
        if (err || payload.scope !== 'agent') {
            return res.status(401).json({ error: 'Eklenti anahtarı geçersiz. Eklentiden tekrar giriş yapın.' });
        }
        pool.query('SELECT 1 FROM users WHERE id = $1', [payload.id]).then((r) => {
            if (r.rows.length === 0) {
                return res.status(401).json({ error: 'Kullanıcı hesabı bulunamadı. Eklentiden tekrar giriş yapın.' });
            }
            req.agent = payload;
            next();
        }).catch((error) => {
            console.error('Agent auth lookup error:', error);
            res.status(500).json({ error: 'Kimlik doğrulanamadı' });
        });
    });
};

const isValidAgentId = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id);

async function agentOnlineInfo() {
    const r = await pool.query(
        `SELECT username, butunlesik_user, last_seen FROM external_agents
         WHERE last_seen > NOW() - ($1 || ' seconds')::interval
         ORDER BY last_seen DESC LIMIT 1`,
        [String(AGENT_ONLINE_SECONDS)]
    );
    return r.rows[0] || null;
}

// Eklentinin uzun ömürlü anahtarı: kullanıcı oturumu ile alınır, yalnızca
// /api/agent/* uç noktalarında geçerlidir.
app.post('/api/external/agent-token', async (req, res) => {
    const token = jwt.sign(
        { scope: 'agent', id: req.user.id, username: req.user.username },
        AGENT_SECRET,
        { expiresIn: '180d' }
    );
    res.json({ token, username: req.user.username });
});

app.get('/api/external/status', async (req, res) => {
    try {
        await ensureExternalTables();
        const agent = await agentOnlineInfo();
        res.json({
            agent_online: !!agent,
            agent_username: agent ? agent.username : null,
            butunlesik_user: agent ? agent.butunlesik_user : null
        });
    } catch (error) {
        console.error('External status error:', error);
        res.status(500).json({ error: 'Eklenti durumu okunamadı.' });
    }
});

app.post('/api/external/jobs', async (req, res) => {
    const fileNo = String((req.body && req.body.file_no) || '').trim();
    if (!/^\d{1,12}$/.test(fileNo)) {
        return res.status(400).json({ error: 'Dosya No yalnızca rakamlardan oluşmalı (Bütünleşik hane numarası).' });
    }
    try {
        await ensureExternalTables();
        // Eski işleri ve içerdikleri kişisel verileri temizle.
        await pool.query(
            `DELETE FROM external_fetch_jobs WHERE created_at < NOW() - ($1 || ' minutes')::interval`,
            [String(JOB_RETENTION_MINUTES)]
        );
        const agent = await agentOnlineInfo();
        if (!agent) {
            return res.status(409).json({
                error: 'Bütünleşik eklentisi çevrimiçi değil. Eklentinin kurulu olduğu Chrome açık olmalı ' +
                       've eklentide SYDV hesabıyla giriş yapılmış olmalı.',
                code: 'AGENT_OFFLINE'
            });
        }
        const r = await pool.query(
            `INSERT INTO external_fetch_jobs (file_no, requested_by) VALUES ($1, $2) RETURNING id, status`,
            [fileNo, req.user.id]
        );
        res.status(201).json({ id: r.rows[0].id, status: r.rows[0].status });
    } catch (error) {
        console.error('Create external job error:', error);
        res.status(500).json({ error: 'Sorgu isteği oluşturulamadı.' });
    }
});

app.get('/api/external/jobs/:id', async (req, res) => {
    try {
        await ensureExternalTables();
        // Zaman aşımına uğrayan işleri sonuçlandır.
        await pool.query(
            `UPDATE external_fetch_jobs
             SET status = 'error', finished_at = NOW(),
                 error = CASE WHEN status = 'pending'
                     THEN 'Eklenti isteği almadı. Eklentinin kurulu olduğu Chrome açık mı?'
                     ELSE 'Eklenti zamanında yanıt vermedi. Lütfen tekrar deneyin.' END
             WHERE id = $1 AND (
                 (status = 'pending' AND created_at < NOW() - ($2 || ' seconds')::interval) OR
                 (status = 'processing' AND claimed_at < NOW() - ($3 || ' seconds')::interval)
             )`,
            [req.params.id, String(JOB_PENDING_SECONDS), String(JOB_PROCESSING_SECONDS)]
        );
        const r = await pool.query(
            `SELECT id, file_no, status, result, error FROM external_fetch_jobs WHERE id = $1 AND requested_by = $2`,
            [req.params.id, req.user.id]
        );
        if (r.rows.length === 0) return res.status(404).json({ error: 'Sorgu bulunamadı.' });
        res.json(r.rows[0]);
    } catch (error) {
        console.error('Read external job error:', error);
        res.status(500).json({ error: 'Sorgu durumu okunamadı.' });
    }
});

// --- Eklenti (agent) uç noktaları ---
app.use('/api/agent', authenticateAgent);

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function claimNextJob(agentId) {
    const r = await pool.query(
        `UPDATE external_fetch_jobs SET status = 'processing', agent_id = $1, claimed_at = NOW()
         WHERE id = (
             SELECT id FROM external_fetch_jobs
             WHERE status = 'pending' AND created_at > NOW() - ($2 || ' seconds')::interval
             ORDER BY id LIMIT 1
             FOR UPDATE SKIP LOCKED
         )
         RETURNING id, file_no`,
        [agentId, String(JOB_PENDING_SECONDS)]
    );
    return r.rows[0] || null;
}

app.post('/api/agent/poll', async (req, res) => {
    const { agent_id, version, butunlesik_user } = req.body || {};
    if (!isValidAgentId(agent_id)) return res.status(400).json({ error: 'Geçersiz eklenti kimliği.' });
    const wait = req.body && req.body.wait === false ? 0 : AGENT_POLL_WAIT_MS;
    try {
        await ensureExternalTables();
        const heartbeat = () => pool.query(
            `INSERT INTO external_agents (agent_id, user_id, username, agent_version, butunlesik_user, last_seen)
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (agent_id) DO UPDATE SET user_id = $2, username = $3, agent_version = $4,
                 butunlesik_user = $5, last_seen = NOW()`,
            [agent_id, req.agent.id, req.agent.username, String(version || ''), butunlesik_user ? String(butunlesik_user).slice(0, 200) : null]
        );
        await heartbeat();

        // Uzun yoklama: iş gelene ya da süre dolana kadar saniyede bir bak.
        const deadline = Date.now() + wait;
        let closed = false;
        res.on('close', () => { if (!res.writableEnded) closed = true; });
        for (;;) {
            const job = await claimNextJob(agent_id);
            if (job) return res.json({ job });
            if (closed || Date.now() >= deadline) break;
            await sleep(1000);
        }
        await heartbeat();
        res.json({ job: null });
    } catch (error) {
        console.error('Agent poll error:', error);
        res.status(500).json({ error: 'Yoklama başarısız.' });
    }
});

app.post('/api/agent/jobs/:id/result', async (req, res) => {
    const { agent_id, result, error } = req.body || {};
    if (!isValidAgentId(agent_id)) return res.status(400).json({ error: 'Geçersiz eklenti kimliği.' });
    try {
        await ensureExternalTables();
        const r = await pool.query(
            `UPDATE external_fetch_jobs
             SET status = $1, result = $2, error = $3, finished_at = NOW()
             WHERE id = $4 AND agent_id = $5 AND status = 'processing'
             RETURNING id`,
            [
                error ? 'error' : 'done',
                error ? null : JSON.stringify(result || {}),
                error ? String(error).slice(0, 1000) : null,
                req.params.id,
                agent_id
            ]
        );
        if (r.rows.length === 0) return res.status(404).json({ error: 'İş bulunamadı ya da zaman aşımına uğradı.' });
        res.json({ ok: true });
    } catch (err) {
        console.error('Agent result error:', err);
        res.status(500).json({ error: 'Sonuç kaydedilemedi.' });
    }
});

// Routes

// Persons API
app.get('/api/persons', async (req, res) => {
    const page = parseInt(req.query.page) || 1;
    const perPage = parseInt(req.query.per_page) || 20;
    const offset = (page - 1) * perPage;
    const search = req.query.search || '';

    try {
        let countQuery = 'SELECT COUNT(*) as total FROM persons';
        let dataQuery = `SELECT id, file_no, full_name, phone, social_security, created_at, updated_at
                       FROM persons`;
        let countParams = [];
        let dataParams = [perPage, offset];

        if (search) {
            const searchPattern = `%${search}%`;
            const whereClause = ' WHERE (full_name ILIKE $1 OR file_no ILIKE $1 OR CAST(national_id AS TEXT) ILIKE $1)';
            countQuery += whereClause;
            countParams.push(searchPattern);

            dataQuery += ' WHERE (full_name ILIKE $3 OR file_no ILIKE $3 OR CAST(national_id AS TEXT) ILIKE $3)';
            dataParams.push(searchPattern);
        }

        dataQuery += ' ORDER BY created_at DESC LIMIT $1 OFFSET $2';

        const totalResult = await pool.query(countQuery, countParams);
        const totalCount = parseInt(totalResult.rows[0].total);

        const result = await pool.query(dataQuery, dataParams);

        res.json({
            persons: result.rows,
            total_count: totalCount,
            page,
            per_page: perPage,
            total_pages: Math.ceil(totalCount / perPage) || 1
        });
    } catch (error) {
        console.error('DATABASE ERROR in /api/persons:', error);
        res.status(500).json({ error: 'Veritabanı hatası: ' + error.message });
    }
});

app.get('/api/persons/check/:file_no', async (req, res) => {
    try {
        const { file_no } = req.params;
        const result = await pool.query('SELECT id, full_name FROM persons WHERE file_no = $1', [file_no]);
        if (result.rows.length > 0) {
            return res.json({ exists: true, person: result.rows[0] });
        }
        res.json({ exists: false });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/person/:id', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM persons WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Person not found' });

        const person = result.rows[0];

        // Fetch assistance records
        const assistanceResult = await pool.query(
            'SELECT id, assistance_type, assistance_date, assistance_amount FROM assistance_records WHERE person_id = $1 ORDER BY assistance_date DESC',
            [person.id]
        );

        // Fetch household images (metadata only)
        const imagesResult = await pool.query(
            'SELECT id, filename FROM household_images WHERE person_id = $1 ORDER BY id',
            [person.id]
        );

        res.json({
            ...person,
            central_assistance: parseJsonSafe(person.central_assistance),
            assistance_records: assistanceResult.rows,
            household_images: imagesResult.rows,
            has_profile_photo: !!person.profile_photo,
            household_description_lines: normalizeDescription(person.household_description)
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/person/new', upload.fields([
    { name: 'profile_photo', maxCount: 1 },
    { name: 'household_images' }
]), async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const b = req.body;
        const now = new Date().toISOString();

        // Server-side duplicate check
        const checkResult = await client.query('SELECT id FROM persons WHERE file_no = $1', [b.file_no]);
        if (checkResult.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `Bu dosya numarası (${b.file_no}) zaten kayıtlı!` });
        }

        const result = await client.query(
            `INSERT INTO persons (
        file_no, full_name, national_id, birth_date, spouse_name, household_size,
        children_count, student_count, phone, address, social_security,
        disability_status, disability_rate, central_assistance,
        household_description, household_income, per_capita_income,
        profile_photo, profile_photo_filename, profile_photo_mimetype,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
      RETURNING id`,
            [
                b.file_no, b.full_name, b.national_id, b.birth_date || null, b.spouse_name, parseIntSafe(b.household_size),
                parseIntSafe(b.children_count), parseIntSafe(b.student_count), b.phone, b.address, b.social_security,
                b.disability_status, b.disability_rate || null, JSON.stringify(req.body.central_assistance || []),
                b.household_description, parseFloatSafe(b.household_income), parseFloatSafe(b.per_capita_income),
                req.files.profile_photo ? req.files.profile_photo[0].buffer : null,
                req.files.profile_photo ? req.files.profile_photo[0].originalname : null,
                req.files.profile_photo ? req.files.profile_photo[0].mimetype : null,
                now, now
            ]
        );
        const personId = result.rows[0].id;

        // Handle assistance records
        console.log('[NEW] Body keys:', Object.keys(b));
        const types = ensureArray(b['assistance_type[]'] || b.assistance_type);
        const dates = ensureArray(b['assistance_date[]'] || b.assistance_date);
        const amounts = ensureArray(b['assistance_amount[]'] || b.assistance_amount);
        console.log(`[NEW] Processing ${types.length} assistance records`);

        for (let i = 0; i < types.length; i++) {
            if (types[i] || dates[i] || amounts[i]) {
                await client.query(
                    'INSERT INTO assistance_records (person_id, assistance_type, assistance_date, assistance_amount) VALUES ($1, $2, $3, $4)',
                    [personId, types[i], normalizeDate(dates[i]), parseFloatSafe(amounts[i])]
                );
            }
        }

        // Handle household images
        if (req.files.household_images) {
            for (const file of req.files.household_images) {
                await client.query(
                    'INSERT INTO household_images (person_id, image_data, filename, mimetype, created_at) VALUES ($1, $2, $3, $4, $5)',
                    [personId, file.buffer, file.originalname, file.mimetype, now]
                );
            }
        }

        await client.query('COMMIT');
        res.json({ message: 'Success', id: personId });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error(error);
        res.status(500).json({ error: error.message });
    } finally {
        client.release();
    }
});

const ensureArray = (val) => {
    if (val === undefined || val === null) return [];
    return Array.isArray(val) ? val : [val];
};

app.post('/api/person/:id/edit', upload.fields([
    { name: 'profile_photo', maxCount: 1 },
    { name: 'household_images' }
]), async (req, res) => {
    console.log(`[EDIT] Request received for ID: ${req.params.id}`);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const personId = req.params.id;
        const b = req.body;
        console.log('[EDIT] Body parsed. Processing...');

        const now = new Date().toISOString();
        const centralAssistance = ensureArray(b.central_assistance);

        await client.query(
            `UPDATE persons
        SET file_no = $1, full_name = $2, national_id = $3, birth_date = $4, spouse_name = $5,
            household_size = $6, children_count = $7, student_count = $8,
            phone = $9, address = $10, social_security = $11, disability_status = $12,
            disability_rate = $13, central_assistance = $14, household_description = $15,
            household_income = $16, per_capita_income = $17, updated_at = $18
        WHERE id = $19`,
            [
                b.file_no, b.full_name, b.national_id, b.birth_date || null, b.spouse_name, parseIntSafe(b.household_size),
                parseIntSafe(b.children_count), parseIntSafe(b.student_count), b.phone, b.address, b.social_security,
                b.disability_status, b.disability_rate || null, JSON.stringify(centralAssistance),
                b.household_description, parseFloatSafe(b.household_income), parseFloatSafe(b.per_capita_income),
                now, personId
            ]
        );
        console.log('[EDIT] Main record updated.');

        if (req.files && req.files.profile_photo) {
            const f = req.files.profile_photo[0];
            await client.query(
                'UPDATE persons SET profile_photo = $1, profile_photo_filename = $2, profile_photo_mimetype = $3 WHERE id = $4',
                [f.buffer, f.originalname, f.mimetype, personId]
            );
            console.log('[EDIT] Profile photo updated.');
        }

        // Deletions
        const deleteImageIds = ensureArray(b.delete_image_ids).filter(Boolean);
        if (deleteImageIds.length > 0) {
            await client.query('DELETE FROM household_images WHERE person_id = $1 AND id = ANY($2)', [personId, deleteImageIds]);
            console.log('[EDIT] Images deleted.');
        }

        // Assistance Records Replacement
        await client.query('DELETE FROM assistance_records WHERE person_id = $1', [personId]);

        console.log('[EDIT] Body keys:', Object.keys(b));
        const types = ensureArray(b['assistance_type[]'] || b.assistance_type);
        const dates = ensureArray(b['assistance_date[]'] || b.assistance_date);
        const amounts = ensureArray(b['assistance_amount[]'] || b.assistance_amount);
        console.log(`[EDIT] Processing ${types.length} assistance records for items:`, { types, dates, amounts });

        for (let i = 0; i < types.length; i++) {
            if (types[i] || dates[i] || amounts[i]) {
                await client.query(
                    'INSERT INTO assistance_records (person_id, assistance_type, assistance_date, assistance_amount) VALUES ($1, $2, $3, $4)',
                    [personId, types[i], normalizeDate(dates[i]), parseFloatSafe(amounts[i])]
                );
            }
        }
        console.log('[EDIT] Assistance records updated.');

        // New Images
        if (req.files && req.files.household_images) {
            for (const file of req.files.household_images) {
                await client.query(
                    'INSERT INTO household_images (person_id, image_data, filename, mimetype, created_at) VALUES ($1, $2, $3, $4, $5)',
                    [personId, file.buffer, file.originalname, file.mimetype, now]
                );
            }
            console.log('[EDIT] New images inserted.');
        }

        await client.query('COMMIT');
        console.log('[EDIT] Transaction committed.');
        res.json({ message: 'Success', id: personId });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('[EDIT] ERROR:', error);
        res.status(500).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.delete('/api/person/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const personId = req.params.id;

        // Delete related records first (cascade manually)
        await client.query('DELETE FROM agenda_items WHERE person_id = $1', [personId]);
        await client.query('DELETE FROM assistance_records WHERE person_id = $1', [personId]);
        await client.query('DELETE FROM household_images WHERE person_id = $1', [personId]);

        // Delete the person
        await client.query('DELETE FROM persons WHERE id = $1', [personId]);

        await client.query('COMMIT');
        res.json({ message: 'Deleted' });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error(error);
        res.status(500).json({ error: error.message });
    } finally {
        client.release();
    }
});

// Agendas API
// Ana sayfa özeti
app.get('/api/stats/dashboard', async (req, res) => {
    try {
        const [households, agendas, applications, upcoming, recentAgendas, recentPersons] = await Promise.all([
            pool.query(`
                SELECT COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE created_at::timestamptz > NOW() - INTERVAL '30 days')::int AS last_30_days
                FROM persons`),
            pool.query('SELECT COUNT(*)::int AS total FROM agendas'),
            pool.query('SELECT COUNT(*)::int AS total FROM agenda_items'),
            pool.query(`
                SELECT a.id, a.title, a.meeting_date, COUNT(ai.id)::int AS item_count
                FROM agendas a
                LEFT JOIN agenda_items ai ON ai.agenda_id = a.id
                WHERE NULLIF(a.meeting_date::text, '')::date >= CURRENT_DATE
                GROUP BY a.id
                ORDER BY NULLIF(a.meeting_date::text, '')::date ASC
                LIMIT 1`),
            pool.query(`
                SELECT a.id, a.title, a.description, a.meeting_date, a.created_at, COUNT(ai.id)::int AS item_count
                FROM agendas a
                LEFT JOIN agenda_items ai ON ai.agenda_id = a.id
                GROUP BY a.id
                ORDER BY a.created_at DESC
                LIMIT 6`),
            pool.query(`
                SELECT id, file_no, full_name, created_at
                FROM persons
                ORDER BY created_at DESC NULLS LAST, id DESC
                LIMIT 6`)
        ]);
        res.json({
            household_count: households.rows[0].total,
            households_last_30_days: households.rows[0].last_30_days,
            agenda_count: agendas.rows[0].total,
            application_count: applications.rows[0].total,
            upcoming_meeting: upcoming.rows[0] || null,
            recent_agendas: recentAgendas.rows,
            recent_persons: recentPersons.rows
        });
    } catch (error) {
        console.error('Dashboard stats error:', error);
        res.status(500).json({ error: 'Özet bilgiler alınamadı' });
    }
});

// Gündemi ve tüm maddelerini sil
app.delete('/api/agenda/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const items = await client.query('DELETE FROM agenda_items WHERE agenda_id = $1', [req.params.id]);
        const result = await client.query('DELETE FROM agendas WHERE id = $1 RETURNING id, title', [req.params.id]);
        if (result.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Gündem bulunamadı' });
        }
        await client.query('COMMIT');
        res.json({ message: 'Deleted', id: result.rows[0].id, deleted_items: items.rowCount });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Agenda delete error:', error);
        res.status(500).json({ error: 'Gündem silinemedi' });
    } finally {
        client.release();
    }
});

app.get('/api/agendas', async (req, res) => {
    try {
        const result = await pool.query(`
      SELECT a.*, COUNT(ai.id) AS item_count
      FROM agendas a
      LEFT JOIN agenda_items ai ON ai.agenda_id = a.id
      GROUP BY a.id
      ORDER BY a.created_at DESC
    `);
        res.json({ agendas: result.rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/agenda/new', async (req, res) => {
    try {
        const { title, meeting_date, description } = req.body;
        const now = new Date().toISOString();
        const result = await pool.query(
            'INSERT INTO agendas (title, meeting_date, description, created_at, updated_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
            [title, meeting_date || null, description || null, now, now]
        );
        res.status(201).json({ message: 'Created', id: result.rows[0].id });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/agenda/:id', async (req, res) => {
    try {
        await pool.query('ALTER TABLE agenda_items ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0');
        const agendaResult = await pool.query('SELECT * FROM agendas WHERE id = $1', [req.params.id]);
        if (agendaResult.rows.length === 0) return res.status(404).json({ error: 'Agenda not found' });

        const itemsResult = await pool.query(`
      SELECT ai.id, ai.agenda_id, ai.application_date, ai.assistance_type,
             ai.notes, ai.created_at, p.id AS person_id, p.file_no, p.full_name,
             p.phone, p.address
      FROM agenda_items ai
      JOIN persons p ON p.id = ai.person_id
      WHERE ai.agenda_id = $1
      ORDER BY ai.sort_order ASC, ai.created_at DESC`,
            [req.params.id]
        );

        res.json({
            ...agendaResult.rows[0],
            items: itemsResult.rows.map(item => ({
                ...item,
                person: { id: item.person_id, file_no: item.file_no, full_name: item.full_name }
            }))
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/agenda/:id/reorder', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE agenda_items ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0');

        const { person_ids } = req.body;
        if (!Array.isArray(person_ids)) throw new Error('Invalid person_ids array');

        for (let i = 0; i < person_ids.length; i++) {
            await client.query(
                'UPDATE agenda_items SET sort_order = $1 WHERE agenda_id = $2 AND person_id = $3',
                [i, req.params.id, person_ids[i]]
            );
        }

        await client.query('COMMIT');
        res.json({ message: 'Order updated' });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error(error);
        res.status(500).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.post('/api/agenda/:id/update', async (req, res) => {
    try {
        const { title, meeting_date, description } = req.body;
        const now = new Date().toISOString();
        await pool.query(
            'UPDATE agendas SET title = $1, meeting_date = $2, description = $3, updated_at = $4 WHERE id = $5',
            [title, meeting_date || null, description || null, now, req.params.id]
        );
        res.json({ message: 'Updated' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/agenda/:id/add_item', async (req, res) => {
    try {
        const { person_id, application_date, assistance_type, notes } = req.body;
        const now = new Date().toISOString();
        await pool.query(
            'INSERT INTO agenda_items (agenda_id, person_id, application_date, assistance_type, notes, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
            [req.params.id, person_id, application_date || null, assistance_type, notes, now]
        );
        res.json({ message: 'Added' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/agenda_item/:id/update', async (req, res) => {
    try {
        const { application_date, assistance_type, notes } = req.body;
        await pool.query(
            'UPDATE agenda_items SET application_date = $1, assistance_type = $2, notes = $3 WHERE id = $4',
            [application_date || null, assistance_type, notes, req.params.id]
        );
        res.json({ message: 'Updated' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.delete('/api/agenda_item/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM agenda_items WHERE id = $1', [req.params.id]);
        res.json({ message: 'Deleted' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

// Presentation API
const PRESENTATION_ASSISTANCE_LIMIT = 3;
app.get('/api/agenda/:id/presentation', async (req, res) => {
    try {
        await pool.query('ALTER TABLE agenda_items ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0');
        const agendaResult = await pool.query('SELECT * FROM agendas WHERE id = $1', [req.params.id]);
        if (agendaResult.rows.length === 0) return res.status(404).json({ error: 'Agenda not found' });

        const itemsResult = await pool.query(`
      SELECT ai.id AS agenda_item_id, ai.agenda_id, ai.application_date, ai.assistance_type, ai.notes, ai.created_at AS agenda_item_created_at,
             p.id AS person_id, p.file_no, p.full_name, p.national_id, p.birth_date, p.spouse_name,
             p.household_size, p.children_count, p.student_count, p.phone, p.address, p.social_security,
             p.disability_status, p.disability_rate, p.central_assistance, p.household_description,
             p.household_income, p.per_capita_income, p.profile_photo IS NOT NULL AS has_profile_photo
      FROM agenda_items ai
      JOIN persons p ON p.id = ai.person_id
      WHERE ai.agenda_id = $1
      ORDER BY ai.sort_order DESC, ai.created_at DESC`,
            [req.params.id]
        );

        const personIds = [...new Set(itemsResult.rows.map(r => r.person_id))];
        const assistanceMap = {};
        const imagesMap = {};

        if (personIds.length > 0) {
            // Her hane için en son alınan (tarih sınırı olmadan) en fazla 3 yardım.
            const assistanceResult = await pool.query(`
        SELECT person_id, assistance_type, assistance_date, assistance_amount
        FROM (
          SELECT person_id, assistance_type, assistance_date, assistance_amount, id,
                 ROW_NUMBER() OVER (
                   PARTITION BY person_id
                   ORDER BY NULLIF(assistance_date::text, '') DESC NULLS LAST, id DESC
                 ) AS rn
          FROM assistance_records
          WHERE person_id = ANY($1)
        ) ranked
        WHERE rn <= $2
        ORDER BY person_id, rn`,
                [personIds, PRESENTATION_ASSISTANCE_LIMIT]
            );
            assistanceResult.rows.forEach(r => {
                if (!assistanceMap[r.person_id]) assistanceMap[r.person_id] = [];
                assistanceMap[r.person_id].push(r);
            });

            const imagesResult = await pool.query(
                'SELECT id, person_id, filename FROM household_images WHERE person_id = ANY($1) ORDER BY person_id, id',
                [personIds]
            );
            imagesResult.rows.forEach(r => {
                if (!imagesMap[r.person_id]) imagesMap[r.person_id] = [];
                imagesMap[r.person_id].push({ id: r.id, filename: r.filename });
            });
        }

        const slides = itemsResult.rows.map(row => {
            return {
                agenda_item_id: row.agenda_item_id,
                application_date: row.application_date,
                assistance_type: row.assistance_type,
                notes: row.notes,
                person: {
                    ...row,
                    id: row.person_id,
                    age: calculateAge(row.birth_date),
                    household_description_lines: normalizeDescription(row.household_description)
                },
                central_assistance: parseJsonSafe(row.central_assistance),
                assistance_records: assistanceMap[row.person_id] || [],
                household_images: imagesMap[row.person_id] || []
            };
        });

        res.json({
            agenda: agendaResult.rows[0],
            slides
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

app.listen(port, () => {
    console.log(`Server running on port ${port}`);
});

export default app;

