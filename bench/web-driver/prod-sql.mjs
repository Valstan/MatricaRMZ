// Прогон read-only SQL на проде: файл SQL → base64 → ssh → psql.
// Секреты берутся из env-файла прод-сервиса НА СЕРВЕРЕ, наружу уходят только
// результаты запроса. Скрипт на node — чтобы не ломалась передача аргументов
// через PowerShell.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const sqlFile = process.argv[2];
const sql = readFileSync(sqlFile, 'utf8').replace(/\r\n/g, '\n').trimEnd();
const b64 = Buffer.from(sql, 'utf8').toString('base64');

const remote = [
  'set -a',
  '. /etc/matricarmz/matricarmz.env',
  'set +a',
  `printf %s '${b64}' | base64 -d | psql -At -X -v ON_ERROR_STOP=1 -f -`,
].join('; ');

const res = spawnSync(
  'ssh',
  ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', 'matricarmz', remote],
  { encoding: 'utf8', env: { ...process.env, HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*' } },
);

console.log((res.stdout || '').trim() || '(пусто)');
const err = (res.stderr || '').trim();
if (err) console.log('--- stderr:\n' + err);
console.log('--- exit:', res.status, res.error ? String(res.error) : '');
