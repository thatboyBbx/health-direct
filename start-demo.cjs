// Starts the sample-data version on this computer with its own private database. Run with: node start-demo.cjs
const fs = require('node:fs'), path = require('node:path'), { randomBytes } = require('node:crypto'), { spawnSync } = require('node:child_process');
const root = __dirname, data = path.join(root, '.staff-test'), db = path.join(data, 'database'), secret = path.join(data, 'db-password.txt');
const bin = path.join(data, 'tools', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin'), dbPort = '15438', appPort = '3118';
const run = (file, args, options = {}) => { const r = spawnSync(file, args, { cwd: root, stdio: 'inherit', ...options }); if (r.error || r.status !== 0) throw r.error || new Error(`${path.basename(file)} failed (${r.status})`); };
process.chdir(root);
if (!fs.existsSync(path.join(db, 'PG_VERSION'))) {
  fs.writeFileSync(secret, randomBytes(24).toString('hex'));
  run(path.join(bin, 'initdb.exe'), ['-D', db, '-U', 'demo', `--pwfile=${secret}`, '--auth=scram-sha-256', '--encoding=UTF8', '--no-locale']);
}
const password = fs.readFileSync(secret, 'utf8').trim(), ctl = path.join(bin, 'pg_ctl.exe');
if (spawnSync(ctl, ['-D', db, 'status']).status !== 0) run(ctl, ['-D', db, '-l', path.join(data, 'database.log'), '-o', `-p ${dbPort} -h 127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
Object.assign(process.env, { DATABASE_URL: `postgresql://demo:${password}@127.0.0.1:${dbPort}/postgres`, STAFF_PORT: appPort, NODE_ENV: '' });
if (process.argv[2] === 'setup') run(process.execPath, ['apps/api/scripts/staff-test.cjs', 'setup']);
else { console.log(`Health Direct is starting at http://127.0.0.1:${appPort}\nSign-in details: ${path.join(data, 'accounts.txt')}\nKeep this window open. Press Ctrl+C to stop.`); process.argv = [process.argv[0], path.join(root, 'apps/api/scripts/staff-test.cjs'), 'start']; require('./apps/api/scripts/staff-test.cjs'); }
