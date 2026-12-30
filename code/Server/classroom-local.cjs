// Local account mode uses the same transaction and projections as the cloud function.
'use strict';
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { classroom } = require('../WechatMiniProgram/cloudfunctions/mathWebAccount/classroom');

async function main() {
  const { actor, input } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const db = new DatabaseSync(process.argv[2]);
  try {
    db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, value TEXT NOT NULL); BEGIN IMMEDIATE');
    const read = db.prepare('SELECT value FROM records WHERE id=?');
    const save = db.prepare('INSERT OR REPLACE INTO records VALUES (?,?)');
    const remove = db.prepare('DELETE FROM records WHERE id=?');
    const result = await classroom({
      get: id => JSON.parse(read.get(id)?.value || 'null'),
      put: (id, value) => save.run(id, JSON.stringify(value)),
      remove: id => remove.run(id)
    }, actor, input);
    db.exec('COMMIT');
    process.stdout.write(JSON.stringify(result));
  } catch (error) {
    if (!error.classroomStatus) throw error;
    process.stdout.write(JSON.stringify({ error: error.message, status: error.classroomStatus }));
  } finally {
    db.close();
  }
}
main().catch(() => { process.exitCode = 1; });
