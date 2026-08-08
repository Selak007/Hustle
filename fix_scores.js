const { Pool } = require('./server/node_modules/pg');
const pool = new Pool({
  connectionString: 'postgresql://neondb_owner:npg_x4TQgop6cJzW@ep-aged-flower-az65q36s-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
  ssl: { rejectUnauthorized: false }
});

(async () => {
  const r = await pool.query('SELECT user_id, log_date FROM daily_logs');
  for (const row of r.rows) {
    const dateStr = row.log_date.toISOString().split('T')[0];
    const tRes = await pool.query('SELECT completed, completed_at FROM tasks WHERE user_id=$1 AND target_date=$2', [row.user_id, dateStr]);
    
    let c = 0;
    let m = 0;
    const today = new Date();
    const ts = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const past = dateStr < ts;
    
    for (const t of tRes.rows) {
      if (t.completed) {
        if (t.completed_at !== null) c++;
      } else {
        if (past) m++;
      }
    }
    const score = (c * 5) - (m * 5);
    await pool.query('UPDATE daily_logs SET score=$1, tasks_completed=$2, tasks_missed=$3 WHERE user_id=$4 AND log_date=$5', [score, c, m, row.user_id, dateStr]);
    console.log(`Updated ${dateStr} score to ${score}`);
  }
  pool.end();
})();
