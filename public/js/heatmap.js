const Heatmap = {
    init() {
        this.grid = document.getElementById('heatmap-grid');
        this.panel = document.getElementById('heatmap-panel');
        this.panelClose = document.getElementById('heatmap-panel-close');
        this.currentYear = new Date().getFullYear();
        this.refresh();

        // Close panel on close button click
        if (this.panelClose) {
            this.panelClose.addEventListener('click', () => this.closePanel());
        }

        // Close panel when clicking outside the heatmap section
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.heatmap-cell') && !e.target.closest('#heatmap-panel')) {
                this.closePanel();
            }
        });
    },
    // Timezone-safe date formatter — always uses LOCAL time, not UTC
    toLocalDateStr(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    },
    async refresh() {
        try {
            const res = await window.API.get(`/api/stats/heatmap?year=${this.currentYear}`);
            if (res.success) {
                this.renderHeatmap(res.data);
            }
        } catch (err) {
            this.renderHeatmap([]);
        }
    },
    openPanel(dateStr, dayData) {
        if (!this.panel) return;
        const score = dayData ? dayData.score : 0;
        const completed = dayData ? (dayData.tasksCompleted || 0) : 0;
        const missed = dayData ? (dayData.tasksMissed || 0) : 0;
        const planned = dayData ? dayData.nextDayPlanned : false;
        const todayStr = this.toLocalDateStr(new Date());
        const isFuture = dateStr > todayStr;

        const scoreColor = score > 0 ? 'var(--accent-green)' : score < 0 ? 'var(--accent-red)' : 'var(--text-secondary)';
        const scorePrefix = score > 0 ? '+' : '';

        this.panel.innerHTML = `
            <button id="heatmap-panel-close" class="panel-close">✕</button>
            <div class="panel-date">${this.formatDate(dateStr)}</div>
            ${isFuture ? `
                <div class="panel-stat"><span class="panel-label">STATUS</span><span class="panel-val" style="color:var(--text-secondary)">Future</span></div>
            ` : dayData ? `
                <div class="panel-stat"><span class="panel-label">SCORE</span><span class="panel-val" style="color:${scoreColor}">${scorePrefix}${score}</span></div>
                <div class="panel-stat"><span class="panel-label">DONE</span><span class="panel-val" style="color:var(--accent-green)">${completed}</span></div>
                <div class="panel-stat"><span class="panel-label">MISSED</span><span class="panel-val" style="color:var(--accent-red)">${missed}</span></div>
                <div class="panel-stat"><span class="panel-label">PLANNED</span><span class="panel-val">${planned ? '<span style="color:var(--accent-green)">✓ Yes</span>' : '<span style="color:var(--accent-red)">✗ No</span>'}</span></div>
            ` : `
                <div class="panel-stat"><span class="panel-label">STATUS</span><span class="panel-val" style="color:var(--text-secondary)">No activity</span></div>
            `}
        `;

        // Re-bind close on dynamically created button
        const closeBtn = this.panel.querySelector('#heatmap-panel-close');
        if (closeBtn) closeBtn.addEventListener('click', () => this.closePanel());

        this.panel.classList.add('open');
    },
    closePanel() {
        if (this.panel) this.panel.classList.remove('open');
    },
    renderHeatmap(data) {
        this.grid.innerHTML = '';

        // Build a lookup map from API data
        const dataMap = {};
        if (Array.isArray(data)) {
            data.forEach(day => { dataMap[day.date] = day; });
        }

        const year = this.currentYear;
        const startDate = new Date(year, 0, 1);
        const endDate = new Date(year, 11, 31);
        const todayStr = this.toLocalDateStr(new Date());

        // Adjust start to the previous Sunday
        const startDay = startDate.getDay();
        const gridStart = new Date(startDate);
        gridStart.setDate(gridStart.getDate() - startDay);

        // Adjust end to the next Saturday
        const endDay = endDate.getDay();
        const gridEnd = new Date(endDate);
        if (endDay < 6) gridEnd.setDate(gridEnd.getDate() + (6 - endDay));

        // Create month labels container
        const monthLabels = document.createElement('div');
        monthLabels.className = 'heatmap-months';
        
        // Create day labels
        const dayLabelsContainer = document.createElement('div');
        dayLabelsContainer.className = 'heatmap-day-labels';
        ['', 'Mon', '', 'Wed', '', 'Fri', ''].forEach(name => {
            const label = document.createElement('span');
            label.textContent = name;
            dayLabelsContainer.appendChild(label);
        });

        const gridWrapper = document.createElement('div');
        gridWrapper.className = 'heatmap-grid-inner';

        let currentDate = new Date(gridStart);
        let weekIndex = 0;
        let lastMonth = -1;
        const monthPositions = [];
        let cellIndex = 0;

        while (currentDate <= gridEnd) {
            const dateStr = this.toLocalDateStr(currentDate);
            const dayData = dataMap[dateStr];
            const isFuture = dateStr > todayStr;
            const isCurrentYear = currentDate.getFullYear() === year;

            if (currentDate.getDay() === 0) {
                const month = currentDate.getMonth();
                if (month !== lastMonth && isCurrentYear) {
                    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                    monthPositions.push({ name: monthNames[month], week: weekIndex });
                    lastMonth = month;
                }
                weekIndex++;
            }

            const cell = document.createElement('div');
            let level = 0;

            if (!isCurrentYear || isFuture) {
                cell.className = 'heatmap-cell level-empty';
            } else if (dayData && dayData.nextDayPlanned) {
                if (dayData.score <= 0) level = 1;
                else if (dayData.score <= 10) level = 2;
                else if (dayData.score <= 20) level = 3;
                else level = 4;
                cell.className = `heatmap-cell level-${level}`;
            } else {
                cell.className = 'heatmap-cell level-0';
            }

            cell.dataset.date = dateStr;
            cell.style.animationDelay = `${cellIndex * 2}ms`;
            cell.title = dateStr; // basic tooltip for accessibility

            // Click to open side panel
            if (isCurrentYear) {
                cell.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.openPanel(dateStr, dayData);
                });
            }

            gridWrapper.appendChild(cell);
            cellIndex++;
            currentDate.setDate(currentDate.getDate() + 1);
        }

        // Build month labels
        monthPositions.forEach(pos => {
            const label = document.createElement('span');
            label.textContent = pos.name;
            label.style.gridColumnStart = pos.week + 1;
            monthLabels.appendChild(label);
        });

        this.grid.innerHTML = '';
        this.grid.appendChild(monthLabels);

        const gridBody = document.createElement('div');
        gridBody.className = 'heatmap-body';
        gridBody.appendChild(dayLabelsContainer);
        gridBody.appendChild(gridWrapper);
        this.grid.appendChild(gridBody);
    },
    formatDate(dateStr) {
        const d = new Date(dateStr + 'T00:00:00');
        return d.toLocaleDateString('en-US', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
    }
};

window.Heatmap = Heatmap;
