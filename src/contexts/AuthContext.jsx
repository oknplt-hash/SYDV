import React, { createContext, useState, useContext, useEffect } from 'react';
import api from '../api';

const AuthContext = createContext();

// Ağ hatasında kullanıcı bilgisini token içinden okumak için (imza doğrulanmaz;
// sunucu her istekte token'ı ayrıca doğrular).
function decodeToken(token) {
    try {
        const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const json = decodeURIComponent(Array.from(atob(part), c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
        return JSON.parse(json);
    } catch {
        return null;
    }
}

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const token = localStorage.getItem('token');
        if (token) {
            checkAuth();
        } else {
            setLoading(false);
        }
    }, []);

    const checkAuth = async () => {
        try {
            const response = await api.get('/auth/me');
            setUser(response.data);
        } catch (error) {
            // Yalnızca token gerçekten geçersizse çıkış yap; ağ hatasında oturumu koru.
            const status = error.response?.status;
            if (status === 401 || status === 403) {
                localStorage.removeItem('token');
                setUser(null);
            } else {
                const payload = decodeToken(localStorage.getItem('token'));
                if (payload && (!payload.exp || payload.exp * 1000 > Date.now())) {
                    setUser({ id: payload.id, username: payload.username, full_name: payload.full_name, role: payload.role || 'user' });
                } else {
                    localStorage.removeItem('token');
                    setUser(null);
                }
            }
        } finally {
            setLoading(false);
        }
    };

    const login = async (username, password) => {
        try {
            const response = await api.post('/auth/login', { username, password });
            const { token, user } = response.data;
            localStorage.setItem('token', token);
            setUser(user);
            return { success: true };
        } catch (error) {
            return {
                success: false,
                error: error.response?.data?.error || 'Giriş yapılamadı'
            };
        }
    };

    const logout = () => {
        localStorage.removeItem('token');
        setUser(null);
    };

    return (
        <AuthContext.Provider value={{ user, loading, login, logout }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);
