CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    text VARCHAR(500) NOT NULL,
    target_date DATE NOT NULL,
    completed BOOLEAN DEFAULT FALSE,
    rolled_over BOOLEAN DEFAULT FALSE,
    original_date DATE NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    completed_at TIMESTAMP NULL
);

CREATE TABLE IF NOT EXISTS daily_logs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    log_date DATE NOT NULL,
    score INTEGER DEFAULT 0,
    tasks_completed INTEGER DEFAULT 0,
    tasks_missed INTEGER DEFAULT 0,
    next_day_planned BOOLEAN DEFAULT FALSE,
    UNIQUE(user_id, log_date)
);

CREATE INDEX IF NOT EXISTS idx_tasks_user_id_target_date ON tasks(user_id, target_date);
CREATE INDEX IF NOT EXISTS idx_daily_logs_user_id_log_date ON daily_logs(user_id, log_date);
