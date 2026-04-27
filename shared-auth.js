(function () {
    function getToken() {
        return localStorage.getItem('abroadly_token') || '';
    }

    function getUser() {
        try {
            return JSON.parse(localStorage.getItem('abroadly_user') || 'null');
        } catch (error) {
            return null;
        }
    }

    function saveSession(token, user) {
        if (token) localStorage.setItem('abroadly_token', token);
        if (user) localStorage.setItem('abroadly_user', JSON.stringify(user));
    }

    function clearSession() {
        localStorage.removeItem('abroadly_token');
        localStorage.removeItem('abroadly_user');
    }

    function getDashboardPath(role) {
        return role === 'mentor' ? 'mentor-dashboard.html' : 'user-dashboard.html';
    }

    async function fetchCurrentUser(token = getToken()) {
        if (!token) return null;
        const response = await fetch('/api/user/me', {
            headers: { Authorization: 'Bearer ' + token }
        });
        if (!response.ok) {
            throw new Error('invalid_session');
        }
        return response.json();
    }

    async function ensureSession() {
        const token = getToken();
        if (!token) return null;

        try {
            const user = await fetchCurrentUser(token);
            saveSession(token, user);
            return { token, user };
        } catch (error) {
            clearSession();
            return null;
        }
    }

    function beginSocialAuth(provider, options = {}) {
        const params = new URLSearchParams();
        if (options.mode) params.set('mode', options.mode);
        if (options.role) params.set('role', options.role);
        if (options.returnTo) params.set('returnTo', options.returnTo);
        window.location.href = `/api/auth/${provider}/start?${params.toString()}`;
    }

    window.AbroadlyAuth = {
        beginSocialAuth,
        clearSession,
        ensureSession,
        fetchCurrentUser,
        getDashboardPath,
        getToken,
        getUser,
        saveSession
    };
})();
