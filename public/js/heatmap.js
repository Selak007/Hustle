const Heatmap = {
    init() {
        this.grid = document.getElementById('heatmap-grid');
        this.tooltip = document.getElementById('heatmap-tooltip');
        this.currentYear = new Date().getFullYear();
        this.refresh();

        document.addEventListener('mousemove', (e) => {
            if (!this.tooltip.classList.contains('hidden')) {
                this.tooltip.style.left = e.pageX + 15 + 'px';
                this.tooltip.style.top = e.pageY - 10 + 'px';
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
            // If no data yet, render empty grid
            this.renderHeatmap([]);
        }
    },
    renderHeatmap(data) {
        this.grid.innerHTML = '';

        // Build a lookup map from API data: { 'YYYY-MM-DD': { score, nextDayPlanned, ... } }
        const dataMap = {};
        if (Array.isArray(data)) {
            data.forEach(day => {
                dataMap[day.date] = day;
            });
        }

        // Generate all days for the year
        const year = this.currentYear;
        const startDate = new Date(year, 0, 1); // Jan 1 local
        const endDate = new Date(year, 11, 31); // Dec 31 local
        const todayStr = this.toLocalDateStr(new Date());

        // Adjust start to the previous Sunday (so grid starts on Sunday)
        const startDay = startDate.getDay(); // 0=Sun, 1=Mon...
        const gridStart = new Date(startDate);
        gridStart.setDate(gridStart.getDate() - startDay);

        // Adjust end to the next Saturday
        const endDay = endDate.getDay();
        const gridEnd = new Date(endDate);
        if (endDay < 6) {
            gridEnd.setDate(gridEnd.getDate() + (6 - endDay));
        }

        // Create month labels container
        const monthLabels = document.createElement('div');
        monthLabels.className = 'heatmap-months';
        
        // Create day labels (Mon, Wed, Fri)
        const dayLabelsContainer = document.createElement('div');
        dayLabelsContainer.className = 'heatmap-day-labels';
        const dayNames = ['', 'Mon', '', 'Wed', '', 'Fri', ''];
        dayNames.forEach(name => {
            const label = document.createElement('span');
            label.textContent = name;
            dayLabelsContainer.appendChild(label);
        });

        // Create the grid wrapper
        const gridWrapper = document.createElement('div');
        gridWrapper.className = 'heatmap-grid-inner';

        // Track weeks and months for labels
        let currentDate = new Date(gridStart);
        let weekIndex = 0;
        let lastMonth = -1;
        const monthPositions = [];
        let cellIndex = 0;

        while (currentDate <= gridEnd) {
            // Use LOCAL date string — fixes timezone offset bug
            const dateStr = this.toLocalDateStr(currentDate);
            const dayData = dataMap[dateStr];
            const isFuture = dateStr > todayStr;
            const isCurrentYear = currentDate.getFullYear() === year;

            // Track month changes for labels
            if (currentDate.getDay() === 0) {
                const month = currentDate.getMonth();
                if (month !== lastMonth && isCurrentYear) {
                    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 
                                       'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    monthPositions.push({ name: monthNames[month], week: weekIndex });
                    lastMonth = month;
                }
                weekIndex++;
            }

            // Create cell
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

            // Staggered animation
            cell.style.animationDelay = `${cellIndex * 2}ms`;

            // Tooltip events
            if (isCurrentYear && !isFuture) {
                cell.addEventListener('mouseenter', () => {
                    const score = dayData ? dayData.score : 0;
                    const completed = dayData ? (dayData.tasksCompleted || 0) : 0;
                    const missed = dayData ? (dayData.tasksMissed || 0) : 0;
                    const planned = dayData ? dayData.nextDayPlanned : false;
                    
                    this.tooltip.innerHTML = `
                        <strong>${this.formatDate(dateStr)}</strong><br>
                        Score: <span style="color: ${score >= 0 ? 'var(--accent-green)' : 'var(--accent-red)'}">${score >= 0 ? '+' : ''}${score}</span><br>
                        Completed: ${completed} | Missed: ${missed}<br>
                        Planned: ${planned ? '✓ Yes' : '✗ No'}
                    `;
                    this.tooltip.classList.remove('hidden');
                });

                cell.addEventListener('mouseleave', () => {
                    this.tooltip.classList.add('hidden');
                });
            }

            gridWrapper.appendChild(cell);
            cellIndex++;
            currentDate.setDate(currentDate.getDate() + 1);
        }

        // Build month labels with proper positioning
        monthPositions.forEach(pos => {
            const label = document.createElement('span');
            label.textContent = pos.name;
            label.style.gridColumnStart = pos.week + 1;
            monthLabels.appendChild(label);
        });

        // Assemble the final layout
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
        return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    }
};

window.Heatmap = Heatmap;
