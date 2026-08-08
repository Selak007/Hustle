const Auth = {
    init() {
        this.loginForm = document.getElementById('login-form');
        this.signupForm = document.getElementById('signup-form');
        this.loginView = document.getElementById('login-view');
        this.signupView = document.getElementById('signup-view');
        this.showLoginBtn = document.getElementById('show-login');
        this.showSignupBtn = document.getElementById('show-signup');

        this.bindEvents();
    },
    bindEvents() {
        this.showSignupBtn.addEventListener('click', (e) => {
            e.preventDefault();
            this.showSignup();
        });

        this.showLoginBtn.addEventListener('click', (e) => {
            e.preventDefault();
            this.showLogin();
        });

        this.loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('login-email').value;
            const password = document.getElementById('login-password').value;

            try {
                const res = await window.API.post('/api/auth/login', { email, password });
                if (res.success) {
                    window.API.setToken(res.data.token);
                    window.App.showToast('Session initialized', 'success');
                    window.App.showDashboard();
                } else {
                    window.App.showToast(res.error || 'Login failed', 'error');
                }
            } catch (err) {
                window.App.showToast('Network error', 'error');
            }
        });

        this.signupForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const username = document.getElementById('signup-username').value;
            const email = document.getElementById('signup-email').value;
            const password = document.getElementById('signup-password').value;

            if (password.length < 6) {
                window.App.showToast('Password must be at least 6 characters', 'error');
                return;
            }

            try {
                const res = await window.API.post('/api/auth/signup', { username, email, password });
                if (res.success) {
                    window.API.setToken(res.data.token);
                    window.App.showToast('Entity constructed successfully', 'success');
                    window.App.showDashboard();
                } else {
                    window.App.showToast(res.error || 'Signup failed', 'error');
                }
            } catch (err) {
                window.App.showToast('Network error', 'error');
            }
        });
    },
    showLogin() {
        this.signupView.classList.add('hidden');
        this.signupView.classList.remove('active');
        this.loginView.classList.remove('hidden');
        this.loginView.classList.add('active');
    },
    showSignup() {
        this.loginView.classList.add('hidden');
        this.loginView.classList.remove('active');
        this.signupView.classList.remove('hidden');
        this.signupView.classList.add('active');
    },
    logout() {
        window.API.clearToken();
        window.App.showAuth();
        window.App.showToast('Session terminated', 'info');
    }
};

window.Auth = Auth;
