const Tasks = {
    init() {
        this.todayList = document.getElementById('today-tasks');
        this.tomorrowList = document.getElementById('tomorrow-tasks');
        this.addForm = document.getElementById('add-task-form');
        this.addTomorrowForm = document.getElementById('add-tomorrow-task-form');
        this.planBtn = document.getElementById('plan-tomorrow-btn');
        this.scoreValue = document.getElementById('score-value');
        this.streakValue = document.getElementById('streak-value');

        // Use local timezone formatting to avoid UTC date shift
        const now = new Date();
        this.todayDate = this.toLocalDateStr(now);
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        this.tomorrowDate = this.toLocalDateStr(tomorrow);

        this.bindEvents();
        this.bootSequence();
    },
    bindEvents() {
        this.addForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = document.getElementById('new-task-input');
            this.addTask(input.value, this.todayDate, this.todayList);
            input.value = '';
        });

        this.addTomorrowForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = document.getElementById('new-tomorrow-task-input');
            this.addTask(input.value, this.tomorrowDate, this.tomorrowList);
            input.value = '';
        });

        this.planBtn.addEventListener('click', () => {
            this.planTomorrow();
        });
    },
    async bootSequence() {
        // Recalculate dates in case we just crossed midnight
        const now = new Date();
        this.todayDate = this.toLocalDateStr(now);
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        this.tomorrowDate = this.toLocalDateStr(tomorrow);

        await this.rolloverTasks();
        this.loadTasks(this.todayDate, this.todayList);
        this.loadTasks(this.tomorrowDate, this.tomorrowList);
        this.updateScore();
    },
    async loadTasks(date, container) {
        try {
            const res = await window.API.get(`/api/tasks?date=${date}`);
            if (res.success) {
                container.innerHTML = '';
                res.data.forEach(task => {
                    this.renderTask(task, container);
                });
            }
        } catch (err) {
            console.error('Failed to load tasks', err);
        }
    },
    renderTask(task, container) {
        const li = document.createElement('li');
        li.className = `task-item ${task.completed ? 'completed' : ''}`;
        li.id = `task-${task.id}`;

        const checkboxId = `cb-${task.id}`;
        
        let badgesHtml = '';
        if (task.rolled_over) {
            badgesHtml += `<span class="badge-rollover" title="Rolled Over">↻</span>`;
        }

        li.innerHTML = `
            <label class="checkbox-container">
                <input type="checkbox" id="${checkboxId}" ${task.completed ? 'checked' : ''}>
                <span class="checkmark"></span>
            </label>
            <span class="task-text">${this.escapeHtml(task.text)}</span>
            <div class="task-badges">${badgesHtml}</div>
            <button class="btn-delete" data-id="${task.id}">×</button>
        `;

        container.appendChild(li);

        // Bind events for this specific task
        const checkbox = li.querySelector(`#${checkboxId}`);
        checkbox.addEventListener('change', async (e) => {
            try {
                const res = await window.API.patch(`/api/tasks/${task.id}/complete`, { todayDate: window.Tasks.todayDate });
                if (res.success) {
                    if (res.data.completed) {
                        li.classList.add('completed');
                        window.App.showToast('Mission complete! +5', 'success');
                    } else {
                        li.classList.remove('completed');
                    }
                    this.updateScore();
                    if (window.Heatmap) window.Heatmap.refresh();
                }
            } catch (err) {
                e.target.checked = !e.target.checked; // Revert
                window.App.showToast('Failed to update task', 'error');
            }
        });

        const deleteBtn = li.querySelector('.btn-delete');
        deleteBtn.addEventListener('click', async () => {
            try {
                const res = await window.API.delete(`/api/tasks/${task.id}`, { todayDate: window.Tasks.todayDate });
                if (res.success) {
                    li.style.animation = 'fadeOutRight 0.3s ease forwards';
                    setTimeout(() => li.remove(), 300);
                    this.updateScore();
                    if (window.Heatmap) window.Heatmap.refresh();
                }
            } catch (err) {
                window.App.showToast('Failed to delete task', 'error');
            }
        });
    },
    async addTask(text, targetDate, container) {
        if (!text.trim()) return;
        try {
            const res = await window.API.post('/api/tasks', { text, targetDate, todayDate: this.todayDate });
            if (res.success) {
                this.renderTask(res.data, container);
            }
        } catch (err) {
            window.App.showToast('Failed to add task', 'error');
        }
    },
    async planTomorrow() {
        try {
            const res = await window.API.post('/api/stats/plan-tomorrow', { todayDate: this.todayDate });
            if (res.success) {
                window.App.showToast('Briefing locked in for tomorrow', 'success');
                this.updateScore();
                if (window.Heatmap) window.Heatmap.refresh();
            } else {
                window.App.showToast(res.error || 'Failed to lock in', 'error');
            }
        } catch (err) {
            window.App.showToast('Network error', 'error');
        }
    },
    async rolloverTasks() {
        try {
            await window.API.post('/api/tasks/rollover', { todayDate: this.todayDate });
        } catch (err) {
            console.error('Rollover failed', err);
        }
    },
    async updateScore() {
        try {
            const res = await window.API.get('/api/stats/summary');
            if (res.success) {
                this.animateValue(this.scoreValue, parseInt(this.scoreValue.innerText), res.data.totalScore, 1000);
                this.streakValue.innerText = res.data.currentStreak;
            }
        } catch (err) {}
    },
    animateValue(obj, start, end, duration) {
        let startTimestamp = null;
        const step = (timestamp) => {
            if (!startTimestamp) startTimestamp = timestamp;
            const progress = Math.min((timestamp - startTimestamp) / duration, 1);
            obj.innerHTML = Math.floor(progress * (end - start) + start);
            if (progress < 1) {
                window.requestAnimationFrame(step);
            } else {
                obj.innerHTML = end;
            }
        };
        window.requestAnimationFrame(step);
    },
    toLocalDateStr(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    },
    escapeHtml(unsafe) {
        return unsafe
             .replace(/&/g, "&amp;")
             .replace(/</g, "&lt;")
             .replace(/>/g, "&gt;")
             .replace(/"/g, "&quot;")
             .replace(/'/g, "&#039;");
    }
};

window.Tasks = Tasks;
