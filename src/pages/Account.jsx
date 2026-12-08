import React, { useState } from 'react';
import { KeyRound, Eye, EyeOff, CheckCircle2, AlertCircle, Loader2, UserCircle2 } from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';

const MIN_LENGTH = 8;

function PasswordField({ id, label, value, onChange, autoComplete, hint }) {
    const [visible, setVisible] = useState(false);
    return (
        <div>
            <label htmlFor={id} className="block text-sm font-medium text-slate-700 mb-1.5">{label}</label>
            <div className="relative">
                <input
                    id={id}
                    type={visible ? 'text' : 'password'}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    autoComplete={autoComplete}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 pr-10 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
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
            {hint && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
        </div>
    );
}

export function Account() {
    const { user } = useAuth();
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setSuccess('');

        if (!current || !next || !confirm) {
            setError('Lütfen tüm alanları doldurun.');
            return;
        }
        if (next.length < MIN_LENGTH) {
            setError(`Yeni şifre en az ${MIN_LENGTH} karakter olmalıdır.`);
            return;
        }
        if (next !== confirm) {
            setError('Yeni şifre ile tekrarı eşleşmiyor.');
            return;
        }
        if (next === current) {
            setError('Yeni şifre mevcut şifreyle aynı olamaz.');
            return;
        }

        setBusy(true);
        try {
            const res = await api.post('/auth/change-password', {
                current_password: current,
                new_password: next,
            });
            setSuccess(res.data?.message || 'Şifreniz başarıyla değiştirildi.');
            setCurrent('');
            setNext('');
            setConfirm('');
        } catch (err) {
            setError(err.response?.data?.error || 'Şifre değiştirilemedi. Lütfen tekrar deneyin.');
        } finally {
            setBusy(false);
        }
    };

    const mismatch = confirm.length > 0 && next !== confirm;

    return (
        <div className="max-w-2xl mx-auto space-y-6">
            <div>
                <h1 className="text-2xl font-bold text-slate-900">Hesabım</h1>
                <p className="text-sm text-slate-500 mt-1">Hesap bilgileriniz ve şifre işlemleri</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-5 flex items-center gap-4">
                <div className="w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <UserCircle2 size={28} />
                </div>
                <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{user?.full_name || user?.username}</p>
                    <p className="text-sm text-slate-500 truncate">Kullanıcı adı: {user?.username}</p>
                </div>
            </div>

            <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl shadow-sm">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
                    <KeyRound size={18} className="text-indigo-600" />
                    <h2 className="font-semibold text-slate-900">Şifre Değiştir</h2>
                </div>

                <div className="p-5 space-y-4">
                    {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-700" role="alert">
                            <AlertCircle size={18} className="shrink-0 mt-0.5" />
                            <span>{error}</span>
                        </div>
                    )}
                    {success && (
                        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-700" role="status">
                            <CheckCircle2 size={18} className="shrink-0 mt-0.5" />
                            <span>{success} Bir sonraki girişinizde yeni şifrenizi kullanın.</span>
                        </div>
                    )}

                    <PasswordField id="current-password" label="Mevcut Şifre" value={current} onChange={setCurrent} autoComplete="current-password" />
                    <PasswordField id="new-password" label="Yeni Şifre" value={next} onChange={setNext} autoComplete="new-password" hint={`En az ${MIN_LENGTH} karakter.`} />
                    <div>
                        <PasswordField id="confirm-password" label="Yeni Şifre (Tekrar)" value={confirm} onChange={setConfirm} autoComplete="new-password" />
                        {mismatch && <p className="mt-1.5 text-xs text-rose-600">Şifreler eşleşmiyor.</p>}
                    </div>
                </div>

                <div className="px-5 py-4 border-t border-slate-100 bg-slate-50/60 rounded-b-xl flex justify-end">
                    <button
                        type="submit"
                        disabled={busy}
                        className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                        {busy ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
                        {busy ? 'Kaydediliyor...' : 'Şifreyi Değiştir'}
                    </button>
                </div>
            </form>
        </div>
    );
}
