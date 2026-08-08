const db = require('../config/db');

const recalculateDailyScore = async (userId, dateStr) => {
    // get all tasks for the day
    const tasksRes = await db.query(
        'SELECT completed, rolled_over, completed_at FROM tasks WHERE user_id = $1 AND target_date = $2',
        [userId, dateStr]
    );
    const tasks = tasksRes.rows;
    
    let completedCount = 0;
    let missedCount = 0;

    for (const t of tasks) {
        if (t.completed) {
            // Check if it was just rolled over. In rollover, we mark old tasks as completed but don't give +5.
            // Wait, "mark old tasks as completed (so they don't rollover again) but DON'T give +5 for them".
            // We can determine this by checking if it's completed but has a rolled over equivalent?
            // Actually, if an old task is rolled over, it's marked as completed. We can just add a boolean flag 'was_rolled_over' or similar to 'tasks'. 
            // Wait, the prompt says "new task for today with rolled_over=true". The old task is marked completed.
            // To not give +5 for old rolled over tasks, we can perhaps just not count it if it was marked as rolled_over_from. But we don't have that field.
            // Wait, if an old task is marked as completed during rollover, we can maybe set completed=true, but we can't easily distinguish it from a normally completed task unless we add a column.
            // The prompt says: "Mark old tasks as completed (so they don't rollover again) but DON'T give +5 for them."
            // But we don't have a specific column for "rolled_away". We only have `rolled_over` which is for the *new* task.
            // Let's assume if it's completed but we don't want to count it, maybe we can just count it based on completed_at? Or maybe if it's past target_date?
            // If completed_at > target_date + 1 day? No.
            // Let's calculate: score = (completed_count * 5) - (incomplete_count * 5)
            // But wait, the rollover action marks the old task as completed. How do we distinguish it?
            // "Mark old tasks as completed (so they don't rollover again) but DON'T give +5 for them."
            // If the schema only has: id, user_id, text, target_date, completed, rolled_over, original_date, created_at, completed_at
            // If an old task is completed via rollover, it might not have completed_at set, or we can leave completed_at = NULL to distinguish it.
            // "completeTask(id): toggle completed, set completed_at"
            // So if it's completed by user, completed_at is set. If by rollover, completed_at is NULL!
            if (t.completed_at !== null) {
                completedCount++;
            }
        } else {
            missedCount++;
        }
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
        const { text, targetDate } = req.body;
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

        await recalculateDailyScore(req.user.id, targetDate);

        res.status(201).json({ success: true, data: result.rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error adding task' });
    }
};

exports.completeTask = async (req, res) => {
    try {
        const { id } = req.params;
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

        await recalculateDailyScore(req.user.id, task.target_date.toISOString().split('T')[0]);

        res.json({ success: true, data: updated.rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error completing task' });
    }
};

exports.deleteTask = async (req, res) => {
    try {
        const { id } = req.params;
        const taskRes = await db.query('SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [id, req.user.id]);
        
        if (taskRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Task not found' });
        }

        const task = taskRes.rows[0];
        
        await db.query('DELETE FROM tasks WHERE id = $1', [id]);
        await recalculateDailyScore(req.user.id, task.target_date.toISOString().split('T')[0]);

        res.json({ success: true, data: { id } });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error deleting task' });
    }
};

exports.rollover = async (req, res) => {
    try {
        // Accept today's date from the client to avoid timezone mismatch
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
            const dateStr = task.target_date.toISOString().split('T')[0];
            affectedDates.add(dateStr);
            
            // Mark old task as completed (but leaving completed_at as null so it doesn't get +5)
            await db.query(
                'UPDATE tasks SET completed = true WHERE id = $1',
                [task.id]
            );

            // Create new task for today
            const origDate = task.original_date ? task.original_date.toISOString().split('T')[0] : dateStr;
            const newTaskRes = await db.query(
                'INSERT INTO tasks (user_id, text, target_date, rolled_over, original_date) VALUES ($1, $2, $3, true, $4) RETURNING *',
                [req.user.id, task.text, todayStr, origDate]
            );
            newTasks.push(newTaskRes.rows[0]);
        }

        // Recalculate scores for affected old days
        for (const dateStr of affectedDates) {
            await recalculateDailyScore(req.user.id, dateStr);
        }

        // Also ensure today's log exists and recalculate for today
        await db.query(
            'INSERT INTO daily_logs (user_id, log_date) VALUES ($1, $2) ON CONFLICT (user_id, log_date) DO NOTHING',
            [req.user.id, todayStr]
        );
        await recalculateDailyScore(req.user.id, todayStr);

        res.json({ success: true, data: newTasks });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error during rollover' });
    }
};
