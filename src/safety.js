import dns from 'node:dns/promises';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import chalk from 'chalk';

export async function ensureOnline(host = 'github.com') {
  try {
    await dns.lookup(host);
    return true;
  } catch {
    return false;
  }
}

export async function waitForOnline({ intervalMs = 30_000, maxTries = 20 } = {}) {
  for (let i = 0; i < maxTries; i++) {
    if (await ensureOnline()) return true;
    console.log(chalk.yellow(`⚠ offline, retry ${i + 1}/${maxTries} in ${intervalMs / 1000}s`));
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

export async function handleConflict(git, err, remote, branch) {
  const m = String(err?.message ?? err);
  if (/non-fast-forward|rejected|fetch first|failed to push/i.test(m)) {
    console.log(chalk.yellow('⤺ remote ahead — pulling --rebase'));
    try {
      await git.pull(remote, branch, { '--rebase': 'true' });
      await git.push(remote, branch);
      return 'pushed';
    } catch (e2) {
      if (/conflict/i.test(String(e2?.message))) {
        console.log(chalk.red('✖ merge conflict — abort rebase, skip push this cycle'));
        await git.rebase(['--abort']).catch(() => {});
        return 'skipped';
      }
      throw e2;
    }
  }
  throw err;
}

export async function excludeStateFile(targetDir) {
  const gitignorePath = path.join(targetDir, '.gitignore');
  const entry = '.ghostcommit-state.json';
  let content = '';
  try { content = await readFile(gitignorePath, 'utf8'); } catch { /* no .gitignore yet */ }
  if (content.includes(entry)) return;
  const updated = content ? `${content.trimEnd()}\n${entry}\n` : `${entry}\n`;
  await writeFile(gitignorePath, updated);
}

export async function preflightRepo(git) {
  const isRepo = await git.checkIsRepo().catch(() => false);
  if (!isRepo) throw new Error('target is not a git repo. run `git init` first.');

  const status = await git.status();
  if (!status.isClean()) {
    throw new Error(
      'target working tree dirty. commit or stash existing changes before Ghost-Commit.'
    );
  }

  // Warn if git user identity not set — commits will fail without it
  const cfg = await git.listConfig().catch(() => null);
  const entries = cfg?.all ?? {};
  const name = entries['user.name'];
  const email = entries['user.email'];
  if (!name || !email) {
    const missing = [!name && 'user.name', !email && 'user.email'].filter(Boolean).join(', ');
    throw new Error(
      `git identity not set (${missing}). run:\n` +
      `  git config user.name "Your Name"\n` +
      `  git config user.email "you@example.com"\n` +
      `inside the target repo, then retry.`
    );
  }
}
