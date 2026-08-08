const App = {
    init() {
        this.authSection = document.getElementById('auth-section');
        this.dashboardSection = document.getElementById('dashboard-section');
        this.toastContainer = document.getElementById('toast-container');
        this.logoutBtn = document.getElementById('logout-btn');

        this.logoutBtn.addEventListener('click', () => {
            if (window.Auth) window.Auth.logout();
        });

        this.checkSession();
        this.setupMidnightTimer();
    },
    async checkSession() {
        const token = window.API.getToken();
        if (token) {
            try {
                const res = await window.API.get('/api/auth/me');
                if (res.success) {
                    this.showDashboard();
                    return;
                }
            } catch (err) {
                // Token invalid
                window.API.clearToken();
            }
        }
        this.showAuth();
    },
    showDashboard() {
        this.authSection.classList.remove('active');
        this.authSection.classList.add('hidden');
        this.dashboardSection.classList.remove('hidden');
        this.dashboardSection.classList.add('active');

        if (window.Tasks) window.Tasks.init();
        if (window.Heatmap) window.Heatmap.init();
    },
    showAuth() {
        this.dashboardSection.classList.remove('active');
        this.dashboardSection.classList.add('hidden');
        this.authSection.classList.remove('hidden');
        this.authSection.classList.add('active');

        if (window.Auth) window.Auth.init();
    },
    showToast(message, type = 'info') {
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.innerText = message;
        this.toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.style.animation = 'fadeOutRight 0.3s ease forwards';
            setTimeout(() => {
                toast.remove();
            }, 300);
        }, 3000);
    },
    setupMidnightTimer() {
        const now = new Date();
        const midnight = new Date();
        midnight.setHours(24, 0, 0, 0);
        const msUntilMidnight = midnight.getTime() - now.getTime();

        setTimeout(() => {
            if (window.Tasks) {
                window.Tasks.bootSequence();
            }
            if (window.Heatmap) {
                window.Heatmap.refresh();
            }
            this.showToast('Day rolled over. Matrix updated.', 'info');
            this.setupMidnightTimer(); // Re-arm for next day
        }, msUntilMidnight);
    }
};

window.App = App;

document.addEventListener('DOMContentLoaded', () => {
    window.App.init();
});
