const db = require('../config/db');

exports.getHeatmap = async (req, res) => {
    try {
        const { year } = req.query;
        if (!year) {
            return res.status(400).json({ success: false, error: 'Year query parameter is required' });
        }

        const result = await db.query(
            `SELECT log_date as date, score, tasks_completed as "tasksCompleted", 
                    tasks_missed as "tasksMissed", next_day_planned as "nextDayPlanned" 
             FROM daily_logs 
             WHERE user_id = $1 AND EXTRACT(YEAR FROM log_date) = $2
             ORDER BY log_date ASC`,
            [req.user.id, year]
        );

        // Convert dates to string YYYY-MM-DD (pg now returns DATE as plain strings via type parser)
        const formattedData = result.rows.map(row => ({
            ...row,
            date: row.date  // already a string from pg DATE parser
        }));

        res.json({ success: true, data: formattedData });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error fetching heatmap' });
    }
};

exports.getSummary = async (req, res) => {
    try {
        const sumResult = await db.query(
            'SELECT SUM(score) as total_score FROM daily_logs WHERE user_id = $1',
            [req.user.id]
        );
        
        const totalScore = parseInt(sumResult.rows[0].total_score) || 0;

        // Fetch logs for streak calculation
        const logsResult = await db.query(
            'SELECT log_date, next_day_planned FROM daily_logs WHERE user_id = $1 ORDER BY log_date ASC',
            [req.user.id]
        );

        // Build a date map for streak calculations
        const logMap = {};
        logsResult.rows.forEach(r => {
            logMap[r.log_date] = r.next_day_planned;  // log_date is already a plain string
        });

        // Calculate best streak from sorted dates
        const sortedDates = Object.keys(logMap).sort();
        let bestStreak = 0;
        let currentRun = 0;

        for (let i = 0; i < sortedDates.length; i++) {
            if (logMap[sortedDates[i]]) {
                if (i === 0 || isConsecutive(sortedDates[i - 1], sortedDates[i])) {
                    currentRun++;
                } else {
                    currentRun = 1;
                }
                if (currentRun > bestStreak) bestStreak = currentRun;
            } else {
                currentRun = 0;
            }
        }

        // Calculate current streak going backwards from today (client uses local date; server uses UTC here for streak check only)
        let currentStreak = 0;
        const now = new Date();
        let checkDateStr = `${now.getUTCFullYear()}-${String(now.getUTCMonth()+1).padStart(2,'0')}-${String(now.getUTCDate()).padStart(2,'0')}`;
        
        // If today isn't logged yet, start from yesterday
        if (!logMap[checkDateStr]) {
            const yesterday = new Date(now);
            yesterday.setUTCDate(yesterday.getUTCDate() - 1);
            checkDateStr = `${yesterday.getUTCFullYear()}-${String(yesterday.getUTCMonth()+1).padStart(2,'0')}-${String(yesterday.getUTCDate()).padStart(2,'0')}`;
        }
        
        while (logMap[checkDateStr]) {
            currentStreak++;
            const d = new Date(checkDateStr + 'T00:00:00Z');
            d.setUTCDate(d.getUTCDate() - 1);
            checkDateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
        }

        res.json({ 
            success: true, 
            data: { totalScore, currentStreak, bestStreak } 
        });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error fetching summary' });
    }
};



function isConsecutive(date1Str, date2Str) {
    const d1 = new Date(date1Str);
    const d2 = new Date(date2Str);
    const diff = (d2 - d1) / (1000 * 60 * 60 * 24);
    return Math.round(diff) === 1;
}

exports.planTomorrow = async (req, res) => {
    try {
        // Accept today's date from the client to avoid timezone mismatch
        const todayStr = req.body.todayDate || new Date().toISOString().split('T')[0];
        
        await db.query(
            `INSERT INTO daily_logs (user_id, log_date, next_day_planned) 
             VALUES ($1, $2, true) 
             ON CONFLICT (user_id, log_date) 
             DO UPDATE SET next_day_planned = true`,
            [req.user.id, todayStr]
        );

        res.json({ success: true, data: { message: 'Planned for tomorrow' } });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error planning tomorrow' });
    }
};
