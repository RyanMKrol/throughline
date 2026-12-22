import { home } from './helpers.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
const { setStartAtLogin, startsAtLogin } = await import('../src/login.ts');
const { update, updatesItself } = await import('../src/update.ts');

test('update: moves forward only, says what the change needs, and leaves your own changes and branches alone', async () => {
  const far = join(home, 'far'), near = join(home, 'near'), git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
  mkdirSync(join(far, 'src', 'web'), { recursive: true }); git(far, 'init', '-q', '-b', 'main');
  const commit = (file: string, text: string) => { writeFileSync(join(far, file), text); git(far, 'add', '-A'); git(far, 'commit', '-qm', text); return git(far, 'rev-parse', 'HEAD'); };
  commit('src/a.ts', '1'); git(home, 'clone', '-q', far, near);
  assert.equal(await updatesItself(near), false); git(near, 'config', 'albums.autoupdate', 'true'); assert.equal(await updatesItself(near), true);
  assert.equal(await update(near), 'none');
  commit('src/web/app.js', 'page'); assert.equal(await update(near), 'page'); assert.equal(readFileSync(join(near, 'src/web/app.js'), 'utf8'), 'page');
  const two = commit('src/a.ts', '2'); assert.equal(await update(near, two), 'none'); assert.equal(await update(near), 'restart');
  commit('src/a.ts', '3'); writeFileSync(join(near, 'src/a.ts'), 'mine'); assert.equal(await update(near), 'none'); assert.equal(readFileSync(join(near, 'src/a.ts'), 'utf8'), 'mine');
  git(near, 'checkout', '-q', 'src/a.ts'); git(near, 'switch', '-qc', 'other'); assert.equal(await update(near), 'none');
  git(near, 'switch', '-q', 'main'); git(near, 'commit', '-q', '--allow-empty', '-m', 'mine'); assert.equal(await update(near), 'none');
});

test('start at login: on writes one file with a clean path, off removes it', async () => {
  const mac = join(home, 'mac & me'), file = join(mac, 'Library/LaunchAgents/com.photo-album-picker.plist');
  assert.equal(startsAtLogin(mac), false);
  await setStartAtLogin(true, mac, { PATH: '/x/node_modules/.bin:/opt/bin:/usr/bin:/opt/bin', ALBUMS_HOME: '/a & b', ANTHROPIC_API_KEY: 'secret' });
  assert.equal(startsAtLogin(mac), true);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /<string>\/opt\/bin:\/usr\/bin<\/string>/); assert.ok(text.includes('/a &amp; b')); assert.ok(!text.includes('secret'));
  await setStartAtLogin(false, mac); assert.equal(startsAtLogin(mac), false); await setStartAtLogin(false, mac);
});
