const { Pool, types } = require('pg');

// Return DATE columns as plain 'YYYY-MM-DD' strings instead of JS Date objects.
// Without this, pg converts DATE → JS Date at midnight UTC, which toISOString()
// then renders with a timezone offset, shifting the date by ±1 day for non-UTC locales.
types.setTypeParser(1082, (val) => val); // 1082 = DATE OID

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

module.exports = {
    query: (text, params) => pool.query(text, params),
};
