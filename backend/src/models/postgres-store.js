export async function openPostgresStore(pool, initializeUsers) {
  await pool.query(`CREATE TABLE IF NOT EXISTS attendance_state (
    id integer PRIMARY KEY CHECK (id = 1),
    json jsonb NOT NULL
  )`);
  const existing = await pool.query('SELECT id FROM attendance_state WHERE id = 1');
  if (!existing.rowCount) {
    const state = { users: initializeUsers(), records: {}, sessions: {}, trial: { start: '', live: '' } };
    await pool.query('INSERT INTO attendance_state VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [state]);
  }

  return {
    async read() {
      const { rows } = await pool.query('SELECT json FROM attendance_state WHERE id = 1');
      return rows[0].json;
    },
    async update(change) {
      const client = await pool.connect();
      let rollbackError;
      try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT json FROM attendance_state WHERE id = 1 FOR UPDATE');
        const state = rows[0].json;
        const result = change(state);
        await client.query('UPDATE attendance_state SET json = $1 WHERE id = 1', [state]);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); }
        catch (failure) { rollbackError = failure; }
        throw error;
      } finally {
        client.release(rollbackError);
      }
    }
  };
}
