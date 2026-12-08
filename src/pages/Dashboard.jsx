import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    Users, FileText, ClipboardList, CalendarClock, Plus, ChevronRight,
    Presentation, Pencil, PlugZap, RefreshCw, UserPlus, AlertTriangle
} from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';

const dateFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
const shortDateFmt = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const numberFmt = new Intl.NumberFormat('tr-TR');

function parseDate(value) {
    if (!value) return null;
    // "YYYY-MM-DD" yerel tarih olarak yorumlansın (UTC kayması olmasın)
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
    return isNaN(d.getTime()) ? null : d;
}

function formatDate(value, fmt = dateFmt) {
    const d = parseDate(value);
    return d ? fmt.format(d) : '—';
}

function daysUntil(value) {
    const d = parseDate(value);
    if (!d) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    d.setHours(0, 0, 0, 0);
    return Math.round((d - today) / 86400000);
}

function greeting() {
    const h = new Date().getHours();
    if (h < 6) return 'İyi geceler';
    if (h < 12) return 'Günaydın';
    if (h < 18) return 'İyi günler';
    return 'İyi akşamlar';
}

export function Dashboard() {
    const { user } = useAuth();
    const navigate = useNavigate();
    const [data, setData] = useState(null);
    const [bridge, setBridge] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const load = async () => {
        setLoading(true);
        setError('');
        try {
            const res = await api.get('/stats/dashboard');
            setData(res.data);
        } catch (err) {
            console.error('Dashboard error:', err);
            setError(err.response?.data?.error || 'Özet bilgiler yüklenemedi.');
        } finally {
            setLoading(false);
        }
        api.get('/external/status').then(r => setBridge(r.data)).catch(() => setBridge(null));
    };

    useEffect(() => {
        document.title = 'Ana Sayfa | Şiran SYDV';
        load();
    }, []);

    const firstName = (user?.full_name || user?.username || '').split(' ')[0];
    const upcoming = data?.upcoming_meeting;
    const recentAgendas = Array.isArray(data?.recent_agendas) ? data.recent_agendas : [];
    const recentPersons = Array.isArray(data?.recent_persons) ? data.recent_persons : [];
    const upcomingDays = upcoming ? daysUntil(upcoming.meeting_date) : null;

    return (
        <div className="max-w-7xl mx-auto space-y-6">
            {/* Başlık */}
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                <div>
                    <p className="text-sm font-medium text-slate-500">{dateFmt.format(new Date())}</p>
                    <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900 mt-1">
                        {greeting()}{firstName ? `, ${firstName}` : ''}
                    </h1>
                    <p className="text-sm text-slate-500 mt-1">Vakfın gündem ve hane kayıtlarına genel bakış.</p>
                </div>
                <div className="flex gap-2">
                    <button
                        onClick={() => navigate('/person/new')}
                        className="inline-flex items-center gap-2 h-10 px-4 rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                    >
                        <UserPlus size={16} /> Yeni Hane
                    </button>
                    <button
                        onClick={() => navigate('/agenda/new')}
                        className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-indigo-600 text-sm font-semibold text-white hover:bg-indigo-700 shadow-sm transition-colors"
                    >
                        <Plus size={16} /> Yeni Gündem
                    </button>
                </div>
            </div>

            {error && (
                <div className="flex items-center justify-between gap-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                    <span className="flex items-center gap-2"><AlertTriangle size={16} /> {error}</span>
                    <button onClick={load} className="inline-flex items-center gap-1.5 font-semibold hover:underline">
                        <RefreshCw size={14} /> Tekrar dene
                    </button>
                </div>
            )}

            {/* Göstergeler */}
            <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                <StatCard
                    loading={loading}
                    label="Kayıtlı Hane"
                    value={data ? numberFmt.format(data.household_count || 0) : '—'}
                    hint={data ? `Son 30 günde +${numberFmt.format(data.households_last_30_days || 0)}` : ''}
                    icon={Users}
                    tone="indigo"
                    onClick={() => navigate('/persons')}
                />
                <StatCard
                    loading={loading}
                    label="Gündem"
                    value={data ? numberFmt.format(data.agenda_count || 0) : '—'}
                    hint="Toplam gündem sayısı"
                    icon={FileText}
                    tone="sky"
                    onClick={() => navigate('/agendas')}
                />
                <StatCard
                    loading={loading}
                    label="Gündem Maddesi"
                    value={data ? numberFmt.format(data.application_count || 0) : '—'}
                    hint="Tüm başvurular"
                    icon={ClipboardList}
                    tone="emerald"
                />
                <StatCard
                    loading={loading}
                    label="Yaklaşan Toplantı"
                    value={upcoming ? formatDate(upcoming.meeting_date, shortDateFmt) : 'Planlanmadı'}
                    hint={upcoming
                        ? (upcomingDays === 0 ? 'Bugün' : upcomingDays === 1 ? 'Yarın' : `${upcomingDays} gün sonra`)
                        : 'Toplantı tarihi girilmiş gündem yok'}
                    icon={CalendarClock}
                    tone="amber"
                    onClick={upcoming ? () => navigate(`/agenda/${upcoming.id}/edit`) : undefined}
                    small={!upcoming}
                />
            </div>

            <div className="grid gap-6 lg:grid-cols-3">
                {/* Son gündemler */}
                <section className="lg:col-span-2 rounded-xl border border-slate-200 bg-white shadow-sm">
                    <header className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                        <div>
                            <h2 className="font-semibold text-slate-900">Son Gündemler</h2>
                            <p className="text-xs text-slate-500 mt-0.5">En son oluşturulan gündemler</p>
                        </div>
                        <button
                            onClick={() => navigate('/agendas')}
                            className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-600 hover:text-indigo-700"
                        >
                            Tümü <ChevronRight size={16} />
                        </button>
                    </header>

                    {loading ? (
                        <ListSkeleton rows={4} />
                    ) : recentAgendas.length === 0 ? (
                        <EmptyState
                            icon={FileText}
                            title="Henüz gündem yok"
                            text="İlk toplantı gündemini oluşturarak başlayın."
                            action={{ label: 'Yeni Gündem', onClick: () => navigate('/agenda/new') }}
                        />
                    ) : (
                        <ul className="divide-y divide-slate-100">
                            {recentAgendas.map(agenda => {
                                const md = parseDate(agenda.meeting_date);
                                return (
                                <li key={agenda.id} className="flex items-center gap-4 px-5 py-3.5 hover:bg-slate-50/70 transition-colors">
                                    <div className="hidden sm:flex w-12 shrink-0 flex-col items-center rounded-lg border border-slate-200 bg-slate-50 py-1.5">
                                        <span className="text-[10px] font-semibold uppercase text-slate-500 leading-none">
                                            {md ? new Intl.DateTimeFormat('tr-TR', { month: 'short' }).format(md) : 'Tarih'}
                                        </span>
                                        <span className="text-lg font-bold text-slate-800 leading-tight">
                                            {md ? md.getDate() : '—'}
                                        </span>
                                    </div>
                                    <button
                                        onClick={() => navigate(`/agenda/${agenda.id}/edit`)}
                                        className="flex-1 min-w-0 text-left"
                                    >
                                        <p className="font-semibold text-sm text-slate-900 truncate">{agenda.title}</p>
                                        <p className="text-xs text-slate-500 mt-0.5">
                                            {md ? `Toplantı: ${formatDate(agenda.meeting_date)}` : 'Toplantı tarihi yok'}
                                            <span className="mx-1.5 text-slate-300">•</span>
                                            {agenda.item_count} madde
                                        </p>
                                    </button>
                                    <div className="flex items-center gap-1 shrink-0">
                                        <IconButton title="Sunum" onClick={() => navigate(`/agenda/${agenda.id}/presentation`)}>
                                            <Presentation size={16} />
                                        </IconButton>
                                        <IconButton title="Düzenle" onClick={() => navigate(`/agenda/${agenda.id}/edit`)}>
                                            <Pencil size={16} />
                                        </IconButton>
                                    </div>
                                </li>
                                );
                            })}
                        </ul>
                    )}
                </section>

                <div className="space-y-6">
                    {/* Bütünleşik köprüsü */}
                    <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-5">
                        <div className="flex items-start gap-3">
                            <div className={`p-2 rounded-lg ${bridge?.agent_online ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
                                <PlugZap size={18} />
                            </div>
                            <div className="min-w-0">
                                <h2 className="font-semibold text-slate-900 text-sm">Bütünleşik Bağlantısı</h2>
                                {bridge === null ? (
                                    <p className="text-xs text-slate-500 mt-1">Durum alınamadı.</p>
                                ) : bridge.agent_online ? (
                                    <>
                                        <p className="text-xs text-emerald-700 font-medium mt-1 flex items-center gap-1.5">
                                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Eklenti çevrimiçi
                                        </p>
                                        {bridge.butunlesik_user && (
                                            <p className="text-xs text-slate-500 mt-0.5 truncate">{bridge.butunlesik_user}</p>
                                        )}
                                    </>
                                ) : (
                                    <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
                                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                                        Eklenti çevrimdışı — "Sistemden Çek" kullanılamaz
                                    </p>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* Son eklenen haneler */}
                    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
                        <header className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                            <h2 className="font-semibold text-slate-900">Son Eklenen Haneler</h2>
                            <button
                                onClick={() => navigate('/persons')}
                                className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-600 hover:text-indigo-700"
                            >
                                Tümü <ChevronRight size={16} />
                            </button>
                        </header>
                        {loading ? (
                            <ListSkeleton rows={4} compact />
                        ) : recentPersons.length === 0 ? (
                            <EmptyState
                                icon={Users}
                                title="Henüz hane yok"
                                text="Yeni hane ekleyerek başlayın."
                                action={{ label: 'Yeni Hane', onClick: () => navigate('/person/new') }}
                            />
                        ) : (
                            <ul className="divide-y divide-slate-100">
                                {recentPersons.map(p => (
                                    <li key={p.id}>
                                        <button
                                            onClick={() => navigate(`/person/${p.id}/edit`)}
                                            className="w-full flex items-center gap-3 px-5 py-3 text-left hover:bg-slate-50/70 transition-colors"
                                        >
                                            <div className="w-8 h-8 shrink-0 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold flex items-center justify-center">
                                                {initials(p.full_name)}
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <p className="text-sm font-medium text-slate-900 truncate">{p.full_name || 'İsimsiz kayıt'}</p>
                                                <p className="text-xs text-slate-500">Dosya No: {p.file_no || '—'}</p>
                                            </div>
                                            <span className="text-xs text-slate-400 shrink-0">{formatDate(p.created_at, shortDateFmt)}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                </div>
            </div>
        </div>
    );
}

function initials(name) {
    return String(name || '?').trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toLocaleUpperCase('tr-TR');
}

const TONES = {
    indigo: 'bg-indigo-50 text-indigo-600',
    sky: 'bg-sky-50 text-sky-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600'
};

function StatCard({ label, value, hint, icon, tone, onClick, loading, small }) {
    const Wrapper = onClick ? 'button' : 'div';
    return (
        <Wrapper
            onClick={onClick}
            className={`text-left rounded-xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm transition-all ${onClick ? 'hover:border-indigo-200 hover:shadow-md cursor-pointer' : ''}`}
        >
            <div className="flex items-start justify-between gap-2">
                <p className="text-xs md:text-sm font-medium text-slate-500">{label}</p>
                <div className={`p-2 rounded-lg ${TONES[tone]}`}>
                    {React.createElement(icon, { size: 18 })}
                </div>
            </div>
            {loading ? (
                <div className="mt-2 space-y-2">
                    <div className="h-7 w-20 rounded bg-slate-100 animate-pulse" />
                    <div className="h-3 w-28 rounded bg-slate-100 animate-pulse" />
                </div>
            ) : (
                <>
                    <p className={`${small ? 'text-lg md:text-xl' : 'text-2xl md:text-3xl'} font-bold text-slate-900 mt-1 tracking-tight`}>{value}</p>
                    <p className="text-xs text-slate-500 mt-1 truncate">{hint}</p>
                </>
            )}
        </Wrapper>
    );
}

function IconButton({ title, onClick, children }) {
    return (
        <button
            onClick={onClick}
            title={title}
            aria-label={title}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
        >
            {children}
        </button>
    );
}

function ListSkeleton({ rows, compact }) {
    return (
        <ul className="divide-y divide-slate-100">
            {Array.from({ length: rows }).map((_, i) => (
                <li key={i} className={`flex items-center gap-4 px-5 ${compact ? 'py-3' : 'py-4'}`}>
                    <div className={`${compact ? 'w-8 h-8 rounded-full' : 'w-12 h-11 rounded-lg'} bg-slate-100 animate-pulse`} />
                    <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-2/3 rounded bg-slate-100 animate-pulse" />
                        <div className="h-3 w-1/3 rounded bg-slate-100 animate-pulse" />
                    </div>
                </li>
            ))}
        </ul>
    );
}

function EmptyState({ icon, title, text, action }) {
    return (
        <div className="px-5 py-10 text-center">
            <div className="mx-auto w-11 h-11 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                {React.createElement(icon, { size: 20 })}
            </div>
            <p className="text-sm font-semibold text-slate-900">{title}</p>
            <p className="text-xs text-slate-500 mt-1">{text}</p>
            {action && (
                <button
                    onClick={action.onClick}
                    className="mt-4 inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
                >
                    <Plus size={15} /> {action.label}
                </button>
            )}
        </div>
    );
}
