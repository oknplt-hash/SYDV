import React from 'react';
import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Users, FileText, X, LogOut, ShieldCheck, KeyRound, UserCog } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

export function Sidebar({ isOpen, setIsOpen }) {
    const { user, logout } = useAuth();
    const navItems = [
        { to: "/", icon: LayoutDashboard, label: "Ana Sayfa" },
        { to: "/persons", icon: Users, label: "Haneler" },
        { to: "/agendas", icon: FileText, label: "Gündemler" },
        ...(user?.role === 'admin' ? [{ to: "/users", icon: UserCog, label: "Kullanıcılar" }] : []),
    ];

    return (
        <>
            {/* Mobile Backdrop */}
            {isOpen && (
                <div
                    className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-40 md:hidden"
                    onClick={() => setIsOpen(false)}
                />
            )}

            <aside className={`
                fixed inset-y-0 left-0 w-64 border-r bg-card flex flex-col z-50 transition-transform duration-300 ease-in-out md:relative md:translate-x-0
                ${isOpen ? 'translate-x-0' : '-translate-x-full'}
            `}>
                <div className="h-16 px-5 border-b flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                            <ShieldCheck size={20} />
                        </div>
                        <div>
                            <h1 className="text-base font-bold text-slate-900 leading-tight">Şiran SYDV</h1>
                            <p className="text-[11px] text-slate-500 font-medium">Gündem Sistemi</p>
                        </div>
                    </div>
                    <button
                        onClick={() => setIsOpen(false)}
                        className="p-2 hover:bg-secondary rounded-md md:hidden"
                    >
                        <X size={20} />
                    </button>
                </div>

                <nav className="flex-1 p-3 space-y-1">
                    {navItems.map((item) => (
                        <NavLink
                            key={item.to}
                            to={item.to}
                            end={item.to === '/'}
                            onClick={() => setIsOpen(false)}
                            className={({ isActive }) =>
                                `flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${isActive
                                    ? "bg-indigo-50 text-indigo-700 font-semibold"
                                    : "text-slate-600 font-medium hover:bg-slate-100 hover:text-slate-900"
                                }`
                            }
                        >
                            <item.icon size={18} />
                            <span>{item.label}</span>
                        </NavLink>
                    ))}
                </nav>

                <div className="p-3 border-t">
                    <div className="flex items-center gap-3 px-2 py-2">
                        <div className="w-9 h-9 shrink-0 rounded-full bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-center">
                            {String(user?.full_name || user?.username || '?').trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toLocaleUpperCase('tr-TR')}
                        </div>
                        <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-slate-900 truncate">{user?.full_name || user?.username || 'Kullanıcı'}</p>
                            <p className="text-xs text-slate-500 truncate">{user?.username}</p>
                        </div>
                        <NavLink
                            to="/account"
                            onClick={() => setIsOpen(false)}
                            className={({ isActive }) => `p-2 rounded-lg transition-colors ${isActive ? 'text-indigo-700 bg-indigo-50' : 'text-slate-500 hover:text-indigo-600 hover:bg-indigo-50'}`}
                            title="Hesabım / Şifre Değiştir"
                            aria-label="Hesabım / Şifre Değiştir"
                        >
                            <KeyRound size={18} />
                        </NavLink>
                        <button
                            onClick={logout}
                            className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                            title="Güvenli Çıkış"
                            aria-label="Güvenli Çıkış"
                        >
                            <LogOut size={18} />
                        </button>
                    </div>
                </div>
            </aside>
        </>
    );
}
