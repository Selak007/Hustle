// This script repairs existing DB records after the scoring logic changes.
// Run with: node fix_scores.js
const { Pool, types } = require('./server/node_modules/pg');

// Return DATE as plain string (same as server does now)
types.setTypeParser(1082, (val) => val);

const pool = new Pool({
  connectionString: 'postgresql://neondb_owner:npg_x4TQgop6cJzW@ep-aged-flower-az65q36s-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
  ssl: { rejectUnauthorized: false }
});

(async () => {
  const today = new Date();
  const ts = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  console.log('Today (local):', ts);

  const r = await pool.query('SELECT user_id, log_date FROM daily_logs ORDER BY log_date');
  for (const row of r.rows) {
    const dateStr = row.log_date; // now a plain string e.g. '2026-08-08'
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
    await pool.query(
      'UPDATE daily_logs SET score=$1, tasks_completed=$2, tasks_missed=$3 WHERE user_id=$4 AND log_date=$5',
      [score, c, m, row.user_id, dateStr]
    );
    console.log(`  ${dateStr}: score=${score}, done=${c}, missed=${m} (${tRes.rows.length} tasks found)`);
  }

  pool.end();
  console.log('Done.');
})();
