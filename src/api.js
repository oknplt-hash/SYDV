import axios from 'axios';

// Vercel veya Netlify gibi ortamlarda frontend ve backend aynı domain altında olacağı için 
// production'da '/api' kullanmak yeterlidir. Yerelde ise 5000 portuna gider.
export const API_URL = import.meta.env.PROD
    ? '/api'
    : (import.meta.env.VITE_API_URL || 'http://localhost:5000/api');

const api = axios.create({
    baseURL: API_URL
});

api.interceptors.request.use(config => {
    const token = localStorage.getItem('token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
}, error => {
    return Promise.reject(error);
});

// Oturum süresi dolduysa (token geçersiz) kullanıcıyı giriş ekranına gönder.
api.interceptors.response.use(response => response, error => {
    const status = error.response?.status;
    const message = error.response?.data?.error;
    const isAuthCall = (error.config?.url || '').startsWith('/auth/login');
    const tokenProblem = status === 401 || (status === 403 && /token/i.test(message || ''));
    if (tokenProblem && !isAuthCall && localStorage.getItem('token')) {
        localStorage.removeItem('token');
        if (window.location.pathname !== '/login') {
            window.location.assign('/login?expired=1');
        }
    }
    return Promise.reject(error);
});

export default api;
