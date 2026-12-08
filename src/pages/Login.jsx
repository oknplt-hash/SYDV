import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Navigate, useNavigate, useLocation } from 'react-router-dom';
import { Lock, User, LogIn, AlertCircle, ShieldCheck, ChevronDown, Eye, EyeOff, Info } from 'lucide-react';
import api from '../api';

// Sunucuya ulaşılamazsa kullanılacak yedek liste
const FALLBACK_USERS = [
    { username: 'okanpolat', full_name: 'Okan POLAT' },
    { username: 'kursaddagdelen', full_name: 'Kürşad DAĞDELEN' },
    { username: 'harunsahin', full_name: 'Harun ŞAHİN' },
    { username: 'osmangul', full_name: 'Osman GÜL' },
    { username: 'eliftug', full_name: 'Elif TUĞ' }
];

const LAST_USER_KEY = 'lastUsername';

export default function Login() {
    const [users, setUsers] = useState(FALLBACK_USERS);
    const [username, setUsername] = useState(() => localStorage.getItem(LAST_USER_KEY) || '');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [capsLock, setCapsLock] = useState(false);
    const [error, setError] = useState('');
    const [submitting, setSubmitting] = useState(false);

    const { user, loading, login } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();

    const from = location.state?.from?.pathname || '/';
    const sessionExpired = new URLSearchParams(location.search).get('expired') === '1';

    useEffect(() => {
        document.title = 'Giriş | Şiran SYDV';
        let cancelled = false;
        api.get('/auth/users')
            .then(res => {
                const list = res.data?.users;
                if (!cancelled && Array.isArray(list) && list.length > 0) setUsers(list);
            })
            .catch(() => { /* yedek liste kullanılır */ });
        return () => { cancelled = true; };
    }, []);

    // Listede olmayan eski bir seçim kalmışsa yok say
    const selectedUser = users.some(u => u.username === username) ? username : '';

    if (!loading && user) {
        return <Navigate to={from} replace />;
    }

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!selectedUser) {
            setError('Lütfen kullanıcı seçin.');
            return;
        }
        if (!password) {
            setError('Lütfen şifrenizi girin.');
            return;
        }
        setError('');
        setSubmitting(true);

        const result = await login(selectedUser, password);
        if (result.success) {
            localStorage.setItem(LAST_USER_KEY, selectedUser);
            navigate(from, { replace: true });
        } else {
            setError(result.error);
            setPassword('');
            setSubmitting(false);
        }
    };

    const checkCapsLock = (e) => {
        if (typeof e.getModifierState === 'function') setCapsLock(e.getModifierState('CapsLock'));
    };

    return (
        <div className="relative min-h-screen flex items-center justify-center bg-gradient-to-br from-indigo-950 via-slate-900 to-slate-950 p-4">
            <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
                <div className="absolute -top-24 -left-24 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl"></div>
                <div className="absolute -bottom-24 -right-24 w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl"></div>
            </div>

            <div className="w-full max-w-md relative z-10">
                <div className="bg-white/[0.07] backdrop-blur-2xl border border-white/10 rounded-3xl shadow-2xl overflow-hidden">
                    <div className="p-8 md:p-10">
                        <div className="flex flex-col items-center mb-8">
                            <div className="w-16 h-16 bg-gradient-to-br from-indigo-500 to-blue-600 rounded-2xl flex items-center justify-center shadow-lg shadow-indigo-500/20 mb-5">
                                <ShieldCheck size={32} className="text-white" />
                            </div>
                            <h1 className="text-2xl font-bold text-white tracking-tight">Şiran SYDV</h1>
                            <p className="text-indigo-200/70 text-sm mt-1">Gündem ve Hane Yönetim Sistemi</p>
                        </div>

                        {sessionExpired && !error && (
                            <div className="mb-5 p-3.5 bg-amber-500/10 border border-amber-400/20 rounded-xl flex items-start gap-3" role="status">
                                <Info className="text-amber-300 shrink-0 mt-0.5" size={18} />
                                <p className="text-amber-100 text-sm">Oturumunuzun süresi doldu. Lütfen tekrar giriş yapın.</p>
                            </div>
                        )}

                        {error && (
                            <div className="mb-5 p-3.5 bg-rose-500/10 border border-rose-400/20 rounded-xl flex items-start gap-3" role="alert">
                                <AlertCircle className="text-rose-300 shrink-0 mt-0.5" size={18} />
                                <p className="text-rose-100 text-sm">{error}</p>
                            </div>
                        )}

                        <form onSubmit={handleSubmit} className="space-y-5" noValidate>
                            <div className="space-y-2">
                                <label htmlFor="login-user" className="text-xs font-semibold text-indigo-200/70 uppercase tracking-wider">
                                    Kullanıcı
                                </label>
                                <div className="relative">
                                    <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none text-indigo-300/50">
                                        <User size={18} />
                                    </div>
                                    <select
                                        id="login-user"
                                        className="w-full h-12 bg-white/5 border border-white/10 rounded-xl pl-11 pr-10 text-white focus:outline-none focus:ring-2 focus:ring-indigo-400/50 focus:border-indigo-400/50 transition-colors appearance-none cursor-pointer"
                                        value={selectedUser}
                                        onChange={(e) => { setUsername(e.target.value); setError(''); }}
                                    >
                                        <option value="" disabled className="bg-slate-900">Kullanıcı seçin</option>
                                        {users.map(u => (
                                            <option key={u.username} value={u.username} className="bg-slate-900 text-white">
                                                {u.full_name || u.username}
                                            </option>
                                        ))}
                                    </select>
                                    <div className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-indigo-300/50">
                                        <ChevronDown size={18} />
                                    </div>
                                </div>
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="login-password" className="text-xs font-semibold text-indigo-200/70 uppercase tracking-wider">
                                    Şifre
                                </label>
                                <div className="relative">
                                    <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none text-indigo-300/50">
                                        <Lock size={18} />
                                    </div>
                                    <input
                                        id="login-password"
                                        type={showPassword ? 'text' : 'password'}
                                        autoComplete="current-password"
                                        className="w-full h-12 bg-white/5 border border-white/10 rounded-xl pl-11 pr-12 text-white focus:outline-none focus:ring-2 focus:ring-indigo-400/50 focus:border-indigo-400/50 transition-colors placeholder:text-white/30"
                                        placeholder="Şifrenizi girin"
                                        value={password}
                                        onChange={(e) => { setPassword(e.target.value); setError(''); }}
                                        onKeyUp={checkCapsLock}
                                        onKeyDown={checkCapsLock}
                                        onBlur={() => setCapsLock(false)}
                                        autoFocus={!!selectedUser}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(v => !v)}
                                        className="absolute inset-y-0 right-2 my-auto h-8 w-8 flex items-center justify-center rounded-lg text-indigo-200/60 hover:text-white hover:bg-white/10 transition-colors"
                                        aria-label={showPassword ? 'Şifreyi gizle' : 'Şifreyi göster'}
                                        title={showPassword ? 'Şifreyi gizle' : 'Şifreyi göster'}
                                    >
                                        {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                    </button>
                                </div>
                                {capsLock && (
                                    <p className="text-xs text-amber-300 flex items-center gap-1.5">
                                        <Info size={13} /> Caps Lock açık
                                    </p>
                                )}
                            </div>

                            <button
                                type="submit"
                                disabled={submitting}
                                className="w-full h-12 mt-2 bg-indigo-500 hover:bg-indigo-400 text-white font-semibold rounded-xl shadow-lg shadow-indigo-950/40 active:scale-[0.99] transition-colors disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                            >
                                {submitting ? (
                                    <>
                                        <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                        <span>Giriş yapılıyor…</span>
                                    </>
                                ) : (
                                    <>
                                        <span>Giriş Yap</span>
                                        <LogIn size={18} />
                                    </>
                                )}
                            </button>
                        </form>
                    </div>

                    <div className="bg-white/[0.03] py-4 border-t border-white/10 text-center">
                        <p className="text-[11px] text-indigo-200/40 font-medium tracking-wide">
                            Gümüşhane Şiran Sosyal Yardımlaşma ve Dayanışma Vakfı © {new Date().getFullYear()}
                        </p>
                    </div>
                </div>
            </div>
        </div>
    );
}
