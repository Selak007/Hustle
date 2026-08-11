const db = require('../config/db');

// clientTodayStr is the user's local date passed from the frontend (YYYY-MM-DD)
// This prevents timezone issues on UTC-based servers like Render
const recalculateDailyScore = async (userId, dateStr, clientTodayStr) => {
    const tasksRes = await db.query(
        'SELECT completed, rolled_over, completed_at FROM tasks WHERE user_id = $1 AND target_date = $2',
        [userId, dateStr]
    );
    const tasks = tasksRes.rows;
    
    let completedCount = 0;
    let missedCount = 0;

    // Use the client's today string if provided, else fall back to UTC server date
    const todayStr = clientTodayStr || new Date().toISOString().split('T')[0];
    const isPast = dateStr < todayStr;

    for (const t of tasks) {
        if (t.completed && t.completed_at !== null) {
            // User genuinely completed this task — award +5
            completedCount++;
        } else if (isPast) {
            // Day has passed and task was either:
            // - not completed (completed=false) — truly missed
            // - rolled over (completed=true, completed_at=null) — missed on this day, carried forward
            // Both cases get -5 penalty on the original day
            missedCount++;
        }
        // else: task is incomplete but day hasn't passed yet → no action
    }

    const score = (completedCount * 5) - (missedCount * 5);

    await db.query(
        `INSERT INTO daily_logs (user_id, log_date, score, tasks_completed, tasks_missed) 
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, log_date) 
         DO UPDATE SET score = EXCLUDED.score, tasks_completed = EXCLUDED.tasks_completed, tasks_missed = EXCLUDED.tasks_missed`,
        [userId, dateStr, score, completedCount, missedCount]
    );
};

exports.getTasks = async (req, res) => {
    try {
        const { date } = req.query;
        if (!date) {
            return res.status(400).json({ success: false, error: 'Date query parameter is required' });
        }

        const result = await db.query(
            'SELECT * FROM tasks WHERE user_id = $1 AND target_date = $2 ORDER BY created_at ASC',
            [req.user.id, date]
        );

        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error fetching tasks' });
    }
};

exports.addTask = async (req, res) => {
    try {
        const { text, targetDate, todayDate } = req.body;
        if (!text || !targetDate) {
            return res.status(400).json({ success: false, error: 'Text and targetDate are required' });
        }

        const result = await db.query(
            'INSERT INTO tasks (user_id, text, target_date) VALUES ($1, $2, $3) RETURNING *',
            [req.user.id, text, targetDate]
        );

        // Upsert daily_log
        await db.query(
            'INSERT INTO daily_logs (user_id, log_date) VALUES ($1, $2) ON CONFLICT (user_id, log_date) DO NOTHING',
            [req.user.id, targetDate]
        );

        await recalculateDailyScore(req.user.id, targetDate, todayDate);

        res.status(201).json({ success: true, data: result.rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error adding task' });
    }
};

exports.completeTask = async (req, res) => {
    try {
        const { id } = req.params;
        const { todayDate } = req.body;
        const taskRes = await db.query('SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [id, req.user.id]);
        
        if (taskRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Task not found' });
        }

        const task = taskRes.rows[0];
        const newCompleted = !task.completed;
        const newCompletedAt = newCompleted ? new Date() : null;

        const updated = await db.query(
            'UPDATE tasks SET completed = $1, completed_at = $2 WHERE id = $3 RETURNING *',
            [newCompleted, newCompletedAt, id]
        );

        // target_date is returned as a plain 'YYYY-MM-DD' string by pg (DATE type parser set in db.js)
        await recalculateDailyScore(req.user.id, task.target_date, todayDate);

        res.json({ success: true, data: updated.rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error completing task' });
    }
};

exports.deleteTask = async (req, res) => {
    try {
        const { id } = req.params;
        const { todayDate } = req.body;
        const taskRes = await db.query('SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [id, req.user.id]);
        
        if (taskRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Task not found' });
        }

        const task = taskRes.rows[0];
        await db.query('DELETE FROM tasks WHERE id = $1', [id]);
        await recalculateDailyScore(req.user.id, task.target_date, todayDate);

        res.json({ success: true, data: { id } });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error deleting task' });
    }
};

exports.rollover = async (req, res) => {
    try {
        // Accept today's date from the client to avoid timezone mismatch on UTC servers
        const todayStr = req.body.todayDate || new Date().toISOString().split('T')[0];

        const oldTasksRes = await db.query(
            'SELECT * FROM tasks WHERE user_id = $1 AND completed = false AND target_date < $2',
            [req.user.id, todayStr]
        );

        const oldTasks = oldTasksRes.rows;
        if (oldTasks.length === 0) {
            return res.json({ success: true, data: [] });
        }

        const affectedDates = new Set();
        const newTasks = [];

        for (const task of oldTasks) {
            affectedDates.add(task.target_date);
            
            // Mark old task as completed (completed_at stays null = rolled over, penalized on original day)
            await db.query(
                'UPDATE tasks SET completed = true WHERE id = $1',
                [task.id]
            );

            // Idempotency check: don't create a duplicate if this task was already rolled to today
            const origDate = task.original_date || task.target_date;
            const existingRes = await db.query(
                'SELECT id FROM tasks WHERE user_id = $1 AND target_date = $2 AND text = $3 AND rolled_over = true AND original_date = $4',
                [req.user.id, todayStr, task.text, origDate]
            );
            if (existingRes.rows.length > 0) {
                // Already rolled over — skip to prevent duplicates
                continue;
            }

            // Create new task for today
            const newTaskRes = await db.query(
                'INSERT INTO tasks (user_id, text, target_date, rolled_over, original_date) VALUES ($1, $2, $3, true, $4) RETURNING *',
                [req.user.id, task.text, todayStr, origDate]
            );
            newTasks.push(newTaskRes.rows[0]);
        }

        // Recalculate scores for affected old days
        for (const dateStr of affectedDates) {
            await recalculateDailyScore(req.user.id, dateStr, todayStr);
        }

        // Ensure today's log exists and recalculate
        await db.query(
            'INSERT INTO daily_logs (user_id, log_date) VALUES ($1, $2) ON CONFLICT (user_id, log_date) DO NOTHING',
            [req.user.id, todayStr]
        );
        await recalculateDailyScore(req.user.id, todayStr, todayStr);

        res.json({ success: true, data: newTasks });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error during rollover' });
    }
};
