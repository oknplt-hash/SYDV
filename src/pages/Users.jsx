import React, { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
    UserPlus, KeyRound, Trash2, ShieldCheck, Shield, CheckCircle2, AlertCircle, Loader2, X, Users as UsersIcon, Eye, EyeOff
} from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { ConfirmDialog } from '../components/ConfirmDialog';

const MIN_LENGTH = 8;

const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500';

function initials(name) {
    return String(name || '?').trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toLocaleUpperCase('tr-TR');
}

function Modal({ title, icon: Icon, onClose, busy, children }) {
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [busy, onClose]);

    return (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" role="dialog" aria-modal="true">
            <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={() => !busy && onClose()} />
            <div className="relative w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200">
                <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                        {Icon && <Icon size={18} className="text-indigo-600" />}
                        <h2 className="font-semibold text-slate-900">{title}</h2>
                    </div>
                    <button type="button" onClick={onClose} disabled={busy} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100" aria-label="Kapat">
                        <X size={18} />
                    </button>
                </div>
                {children}
            </div>
        </div>
    );
}

function PasswordInput({ id, value, onChange }) {
    const [visible, setVisible] = useState(false);
    return (
        <div className="relative">
            <input
                id={id}
                type={visible ? 'text' : 'password'}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                autoComplete="new-password"
                className={`${inputClass} pr-10`}
            />
            <button
                type="button"
                onClick={() => setVisible(v => !v)}
                className="absolute inset-y-0 right-0 px-3 text-slate-400 hover:text-slate-600"
                aria-label={visible ? 'Şifreyi gizle' : 'Şifreyi göster'}
                tabIndex={-1}
            >
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
        </div>
    );
}

function FormError({ message }) {
    if (!message) return null;
    return (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-700" role="alert">
            <AlertCircle size={18} className="shrink-0 mt-0.5" />
            <span>{message}</span>
        </div>
    );
}

function ModalFooter({ busy, submitLabel, onClose }) {
    return (
        <div className="px-5 py-4 border-t border-slate-100 bg-slate-50/60 rounded-b-2xl flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={busy} className="h-10 px-4 rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Vazgeç
            </button>
            <button type="submit" disabled={busy} className="h-10 px-4 rounded-lg bg-indigo-600 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 inline-flex items-center gap-2">
                {busy && <Loader2 size={16} className="animate-spin" />}
                {submitLabel}
            </button>
        </div>
    );
}

function CreateUserModal({ onClose, onCreated }) {
    const [form, setForm] = useState({ full_name: '', username: '', password: '', confirm: '', role: 'user' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const set = (key) => (value) => setForm(f => ({ ...f, [key]: value }));

    const submit = async (e) => {
        e.preventDefault();
        setError('');
        const username = form.username.trim().toLowerCase();
        if (!form.full_name.trim() || !username || !form.password) return setError('Lütfen tüm alanları doldurun.');
        if (!/^[a-z0-9._-]{3,32}$/.test(username)) return setError('Kullanıcı adı 3-32 karakter olmalı; yalnızca küçük harf (a-z), rakam, nokta, tire ve alt çizgi içerebilir.');
        if (form.password.length < MIN_LENGTH) return setError(`Şifre en az ${MIN_LENGTH} karakter olmalıdır.`);
        if (form.password !== form.confirm) return setError('Şifre ile tekrarı eşleşmiyor.');

        setBusy(true);
        try {
            const res = await api.post('/admin/users', {
                full_name: form.full_name.trim(), username, password: form.password, role: form.role,
            });
            onCreated(res.data.user);
        } catch (err) {
            setError(err.response?.data?.error || 'Kullanıcı eklenemedi.');
            setBusy(false);
        }
    };

    return (
        <Modal title="Yeni Kullanıcı" icon={UserPlus} onClose={onClose} busy={busy}>
            <form onSubmit={submit}>
                <div className="p-5 space-y-4">
                    <FormError message={error} />
                    <div>
                        <label htmlFor="nu-name" className="block text-sm font-medium text-slate-700 mb-1.5">Ad Soyad</label>
                        <input id="nu-name" value={form.full_name} onChange={(e) => set('full_name')(e.target.value)} className={inputClass} autoFocus />
                    </div>
                    <div>
                        <label htmlFor="nu-username" className="block text-sm font-medium text-slate-700 mb-1.5">Kullanıcı Adı</label>
                        <input id="nu-username" value={form.username} onChange={(e) => set('username')(e.target.value)} className={inputClass} autoComplete="off" autoCapitalize="none" placeholder="örn. ahmetyilmaz" />
                        <p className="mt-1.5 text-xs text-slate-500">Küçük harf, rakam, nokta, tire veya alt çizgi. Türkçe karakter kullanmayın.</p>
                    </div>
                    <div>
                        <label htmlFor="nu-password" className="block text-sm font-medium text-slate-700 mb-1.5">Şifre</label>
                        <PasswordInput id="nu-password" value={form.password} onChange={set('password')} />
                        <p className="mt-1.5 text-xs text-slate-500">En az {MIN_LENGTH} karakter.</p>
                    </div>
                    <div>
                        <label htmlFor="nu-confirm" className="block text-sm font-medium text-slate-700 mb-1.5">Şifre (Tekrar)</label>
                        <PasswordInput id="nu-confirm" value={form.confirm} onChange={set('confirm')} />
                    </div>
                    <div>
                        <label htmlFor="nu-role" className="block text-sm font-medium text-slate-700 mb-1.5">Yetki</label>
                        <select id="nu-role" value={form.role} onChange={(e) => set('role')(e.target.value)} className={inputClass}>
                            <option value="user">Kullanıcı</option>
                            <option value="admin">Yönetici</option>
                        </select>
                    </div>
                </div>
                <ModalFooter busy={busy} submitLabel="Kullanıcıyı Ekle" onClose={onClose} />
            </form>
        </Modal>
    );
}

function SetPasswordModal({ target, onClose, onDone }) {
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const submit = async (e) => {
        e.preventDefault();
        setError('');
        if (password.length < MIN_LENGTH) return setError(`Şifre en az ${MIN_LENGTH} karakter olmalıdır.`);
        if (password !== confirm) return setError('Şifre ile tekrarı eşleşmiyor.');
        setBusy(true);
        try {
            const res = await api.post(`/admin/users/${target.id}/password`, { new_password: password });
            onDone(res.data?.message || 'Şifre değiştirildi.');
        } catch (err) {
            setError(err.response?.data?.error || 'Şifre değiştirilemedi.');
            setBusy(false);
        }
    };

    return (
        <Modal title="Şifre Belirle" icon={KeyRound} onClose={onClose} busy={busy}>
            <form onSubmit={submit}>
                <div className="p-5 space-y-4">
                    <p className="text-sm text-slate-600">
                        <span className="font-semibold text-slate-900">{target.full_name || target.username}</span> ({target.username}) için yeni şifre belirleyin. Kullanıcının mevcut şifresi geçersiz olur.
                    </p>
                    <FormError message={error} />
                    <div>
                        <label htmlFor="sp-password" className="block text-sm font-medium text-slate-700 mb-1.5">Yeni Şifre</label>
                        <PasswordInput id="sp-password" value={password} onChange={setPassword} />
                        <p className="mt-1.5 text-xs text-slate-500">En az {MIN_LENGTH} karakter.</p>
                    </div>
                    <div>
                        <label htmlFor="sp-confirm" className="block text-sm font-medium text-slate-700 mb-1.5">Yeni Şifre (Tekrar)</label>
                        <PasswordInput id="sp-confirm" value={confirm} onChange={setConfirm} />
                    </div>
                </div>
                <ModalFooter busy={busy} submitLabel="Şifreyi Kaydet" onClose={onClose} />
            </form>
        </Modal>
    );
}

export function Users() {
    const { user } = useAuth();
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [notice, setNotice] = useState('');
    const [actionError, setActionError] = useState('');
    const [creating, setCreating] = useState(false);
    const [passwordTarget, setPasswordTarget] = useState(null);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deleteBusy, setDeleteBusy] = useState(false);
    const [deleteError, setDeleteError] = useState('');
    const [roleBusyId, setRoleBusyId] = useState(null);

    const isAdmin = user?.role === 'admin';

    const load = useCallback(async () => {
        try {
            const res = await api.get('/admin/users');
            setUsers(res.data.users || []);
            setLoadError('');
        } catch (err) {
            setLoadError(err.response?.data?.error || 'Kullanıcılar yüklenemedi.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (isAdmin) load();
    }, [isAdmin, load]);

    const showNotice = (msg) => {
        setActionError('');
        setNotice(msg);
        window.setTimeout(() => setNotice(n => (n === msg ? '' : n)), 5000);
    };

    const toggleRole = async (u) => {
        const role = u.role === 'admin' ? 'user' : 'admin';
        setRoleBusyId(u.id);
        setActionError('');
        try {
            const res = await api.put(`/admin/users/${u.id}`, { role });
            setUsers(list => list.map(x => (x.id === u.id ? res.data.user : x)));
            showNotice(`${u.full_name || u.username} artık ${role === 'admin' ? 'yönetici' : 'standart kullanıcı'}.`);
        } catch (err) {
            setNotice('');
            setActionError(err.response?.data?.error || 'Yetki değiştirilemedi.');
        } finally {
            setRoleBusyId(null);
        }
    };

    const confirmDelete = async () => {
        setDeleteBusy(true);
        setDeleteError('');
        try {
            await api.delete(`/admin/users/${deleteTarget.id}`);
            setUsers(list => list.filter(x => x.id !== deleteTarget.id));
            showNotice(`${deleteTarget.full_name || deleteTarget.username} hesabı silindi.`);
            setDeleteTarget(null);
        } catch (err) {
            setDeleteError(err.response?.data?.error || 'Kullanıcı silinemedi.');
        } finally {
            setDeleteBusy(false);
        }
    };

    if (!isAdmin) return <Navigate to="/" replace />;

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900">Kullanıcılar</h1>
                    <p className="text-sm text-slate-500 mt-1">Hesap ekleme, silme, yetki ve şifre işlemleri</p>
                </div>
                <button
                    onClick={() => setCreating(true)}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 h-11 text-sm font-bold text-white shadow-sm hover:bg-indigo-700"
                >
                    <UserPlus size={18} /> Yeni Kullanıcı
                </button>
            </div>

            {notice && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700" role="status">
                    <CheckCircle2 size={16} /> {notice}
                </div>
            )}
            {actionError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700" role="alert">
                    <AlertCircle size={16} /> {actionError}
                </div>
            )}

            {loading ? (
                <div className="flex items-center justify-center py-12 text-slate-500 gap-2">
                    <Loader2 size={20} className="animate-spin" /> Yükleniyor...
                </div>
            ) : loadError ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{loadError}</div>
            ) : users.length === 0 ? (
                <div className="rounded-2xl border-2 border-dashed p-12 text-center text-slate-500">
                    <UsersIcon size={40} className="mx-auto mb-3 text-slate-300" /> Kullanıcı bulunmuyor.
                </div>
            ) : (
                <div className="rounded-2xl border border-slate-200 bg-white shadow-sm divide-y divide-slate-100">
                    {users.map((u) => {
                        const isSelf = u.id === user.id;
                        const admin = u.role === 'admin';
                        return (
                            <div key={u.id} className="flex flex-col sm:flex-row sm:items-center gap-3 px-5 py-4" data-username={u.username}>
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <div className={`w-10 h-10 shrink-0 rounded-full text-xs font-bold flex items-center justify-center ${admin ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-700'}`}>
                                        {initials(u.full_name || u.username)}
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <p className="font-semibold text-slate-900 truncate">{u.full_name || u.username}</p>
                                            {admin ? (
                                                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700"><ShieldCheck size={12} /> Yönetici</span>
                                            ) : (
                                                <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">Kullanıcı</span>
                                            )}
                                            {isSelf && <span className="text-[11px] font-medium text-slate-400">(siz)</span>}
                                        </div>
                                        <p className="text-sm text-slate-500 truncate">{u.username}</p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 sm:justify-end flex-wrap">
                                    <button
                                        onClick={() => setPasswordTarget(u)}
                                        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                        <KeyRound size={15} /> Şifre
                                    </button>
                                    <button
                                        onClick={() => toggleRole(u)}
                                        disabled={isSelf || roleBusyId === u.id}
                                        title={isSelf ? 'Kendi yetkinizi değiştiremezsiniz' : undefined}
                                        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                        {roleBusyId === u.id ? <Loader2 size={15} className="animate-spin" /> : admin ? <Shield size={15} /> : <ShieldCheck size={15} />}
                                        {admin ? 'Yöneticiliği Kaldır' : 'Yönetici Yap'}
                                    </button>
                                    <button
                                        onClick={() => { setDeleteError(''); setDeleteTarget(u); }}
                                        disabled={isSelf}
                                        title={isSelf ? 'Kendi hesabınızı silemezsiniz' : 'Hesabı sil'}
                                        aria-label="Hesabı sil"
                                        className="inline-flex items-center justify-center h-9 w-9 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-500"
                                    >
                                        <Trash2 size={15} />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {creating && (
                <CreateUserModal
                    onClose={() => setCreating(false)}
                    onCreated={(created) => {
                        setCreating(false);
                        setUsers(list => [...list, created].sort((a, b) => (a.full_name || a.username).localeCompare(b.full_name || b.username, 'tr')));
                        showNotice(`${created.full_name || created.username} hesabı oluşturuldu.`);
                    }}
                />
            )}
            {passwordTarget && (
                <SetPasswordModal
                    target={passwordTarget}
                    onClose={() => setPasswordTarget(null)}
                    onDone={(msg) => { setPasswordTarget(null); showNotice(msg); }}
                />
            )}
            <ConfirmDialog
                open={!!deleteTarget}
                title="Kullanıcı silinsin mi?"
                message={deleteTarget ? <><span className="font-semibold">{deleteTarget.full_name || deleteTarget.username}</span> ({deleteTarget.username}) hesabı kalıcı olarak silinecek ve kullanıcı sisteme bir daha giriş yapamayacak. Kullanıcının eklediği haneler ve gündemler silinmez.</> : ''}
                confirmLabel="Hesabı Sil"
                busy={deleteBusy}
                error={deleteError}
                onConfirm={confirmDelete}
                onCancel={() => setDeleteTarget(null)}
            />
        </div>
    );
}
