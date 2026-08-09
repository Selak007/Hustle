// One-off repair script: recomputes every daily_logs row from the tasks table.
// Run with:  DATABASE_URL=postgres://... node fix_scores.js [--dry-run]
//
// The scoring rule must stay in sync with recalculateDailyScore() in
// server/controllers/taskController.js — see docs/system-design/05-domain-logic.md.
require('dotenv').config({ path: require('path').join(__dirname, 'server', '.env') });
const { Pool, types } = require('./server/node_modules/pg');

// Return DATE as a plain 'YYYY-MM-DD' string (same as the server does).
types.setTypeParser(1082, (val) => val);

const dryRun = process.argv.includes('--dry-run');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Refusing to run.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

(async () => {
  const today = new Date();
  const ts = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  console.log(`Today (local): ${ts}${dryRun ? '  [DRY RUN — no writes]' : ''}`);

  const r = await pool.query('SELECT user_id, log_date FROM daily_logs ORDER BY log_date');
  for (const row of r.rows) {
    const dateStr = row.log_date; // plain string, e.g. '2026-08-08'
    const tRes = await pool.query(
      'SELECT completed, completed_at FROM tasks WHERE user_id=$1 AND target_date=$2',
      [row.user_id, dateStr]
    );

    let c = 0, m = 0;
    const past = dateStr < ts;

    for (const t of tRes.rows) {
      if (t.completed && t.completed_at !== null) {
        c++; // genuinely completed
      } else if (t.completed && t.completed_at === null) {
        // rolled over — no penalty
      } else if (!t.completed && past) {
        m++; // truly missed
      }
    }

    const score = (c * 5) - (m * 5);
    if (!dryRun) {
      await pool.query(
        'UPDATE daily_logs SET score=$1, tasks_completed=$2, tasks_missed=$3 WHERE user_id=$4 AND log_date=$5',
        [score, c, m, row.user_id, dateStr]
      );
    }
    console.log(`  ${dateStr}: score=${score}, done=${c}, missed=${m} (${tRes.rows.length} tasks found)`);
  }

  pool.end();
  console.log('Done.');
})();
