import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths } from './config.ts';
import { writeAtomic } from './images.ts';

const LABEL = 'com.photo-album-picker';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const file = (home: string) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Does the tool start by itself when you log in to the Mac? */
export const startsAtLogin = (home = homedir()) => existsSync(file(home));

/**
 * Turns that on or off with a file macOS reads at login. The copy that is running now is left alone either way.
 * A copy macOS started is started again if it stops. It is told where node and claude are, because macOS starts it without your Terminal's settings.
 */
export async function setStartAtLogin(on: boolean, home = homedir(), env = process.env): Promise<void> {
  if (!on) return rm(file(home), { force: true });
  // npm adds folders of its own to the path while it runs something. They don't belong in here.
  const path = [...new Set((env.PATH ?? '').split(delimiter).filter((p) => p && !p.includes('node_modules') && !p.includes('node-gyp-bin')))].join(delimiter);
  const vars = Object.entries({ PATH: path, ALBUMS_HOME: env.ALBUMS_HOME, ALBUMS_PORT: env.ALBUMS_PORT, ALBUMS_ADDRESS: env.ALBUMS_ADDRESS }).filter(([, v]) => v), log = join(paths.logs(), 'serve-background.log');
  await writeAtomic(file(home), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(join(ROOT, 'bin', 'albums'))}</string><string>serve</string></array>
  <key>WorkingDirectory</key><string>${xml(ROOT)}</string>
  <key>EnvironmentVariables</key><dict>${vars.map(([k, v]) => `<key>${k}</key><string>${xml(v!)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`);
}
