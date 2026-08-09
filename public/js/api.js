const BASE_URL = '';

const API = {
    getToken() {
        return localStorage.getItem('hustle_token');
    },
    setToken(token) {
        localStorage.setItem('hustle_token', token);
    },
    clearToken() {
        localStorage.removeItem('hustle_token');
    },
    getHeaders() {
        const headers = { 'Content-Type': 'application/json' };
        const token = this.getToken();
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }
        return headers;
    },
    async request(url, options = {}) {
        try {
            const response = await fetch(`${BASE_URL}${url}`, {
                ...options,
                headers: this.getHeaders()
            });

            if (response.status === 401) {
                this.clearToken();
                if (window.App) window.App.showAuth();
                throw new Error('Unauthorized');
            }

            const data = await response.json();
            return data;
        } catch (error) {
            console.error('API Error:', error);
            throw error;
        }
    },
    get(url) {
        return this.request(url, { method: 'GET' });
    },
    post(url, body) {
        return this.request(url, { method: 'POST', body: JSON.stringify(body) });
    },
    patch(url, body) {
        return this.request(url, { method: 'PATCH', body: JSON.stringify(body) });
    },
    delete(url, body) {
        return this.request(url, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined });
    }
};

window.API = API;
