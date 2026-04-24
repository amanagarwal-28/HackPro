import { simpleGit } from 'simple-git';
import { copyFile, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import chalk from 'chalk';
import { computeDelay, nextFatigueBucket } from './timing.js';
import { buildMessage } from './messages.js';
import { ensureOnline, waitForOnline, handleConflict, preflightRepo, excludeStateFile } from './safety.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STATE_FILE = '.ghostcommit-state.json';

function fmtDuration(ms) {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return `${h}h${rem ? ` ${rem}m` : ''}`;
}

async function loadState(dir) {
  try {
    const raw = await readFile(path.join(dir, STATE_FILE), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveState(dir, state) {
  await writeFile(path.join(dir, STATE_FILE), JSON.stringify(state, null, 2));
}

// Create a fresh git instance with optional env overrides — avoids env bleed across calls
// GIT_EDITOR filtered: simple-git blocks it unless allowUnsafeEditor is set
function gitWith(targetDir, env = {}) {
  const { GIT_EDITOR, ...base } = process.env;
  return simpleGit(targetDir).env({ ...base, ...env });
}

export async function execute({
  sourceDir,
  targetDir,
  queue,
  push = true,
  remote = 'origin',
  branch,
  dryRun = false,
  speedMultiplier = 1,
  resume = false,
  startTime = null,   // Date — virtual start of work session
  author = null,      // "Name <email>" — overrides committer identity
}) {
  const git = simpleGit(targetDir);

  if (!dryRun) {
    await preflightRepo(git);
    await excludeStateFile(targetDir);  // ② auto-exclude state file
  }

  if (!branch) {
    const b = await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => 'main');
    branch = b.trim() || 'main';
  }

  let startIndex = 0;
  if (resume) {
    const s = await loadState(targetDir);
    if (s && s.total === queue.length) {
      startIndex = s.nextIndex;
      console.log(chalk.cyan(`↻ resuming at commit ${startIndex + 1}/${queue.length}`));
    }
  }

  const totalCommits = queue.length;
  let fatigueBucket = nextFatigueBucket();
  let sinceBreak = 0;

  const delays = queue.map((c, i) =>
    computeDelay({
      linesOfCode: c.totalLines,
      kind: c.kind,
      commitIndex: i,
      fatigueBucketSize: fatigueBucket,
      speedMultiplier,
    })
  );

  // ③ Compute virtual timestamp for each commit
  const sessionStart = startTime ? new Date(startTime) : new Date();
  const scheduledTimes = [];
  {
    let t = sessionStart.getTime();
    for (let i = 0; i < queue.length; i++) {
      scheduledTimes.push(new Date(t));
      if (i < delays.length - 1) t += delays[i].delay;
    }
  }

  const totalMs = delays.slice(startIndex).reduce((a, b) => a + b.delay, 0);
  const etaDone = new Date(sessionStart.getTime() + delays.reduce((a, b) => a + b.delay, 0));

  console.log(chalk.cyan.bold(`\n[Ghost-Commit] ${totalCommits - startIndex} commits to run`));
  console.log(chalk.gray(`branch: ${branch}  remote: ${remote}  push: ${push}  dryRun: ${dryRun}`));
  if (startTime) console.log(chalk.gray(`backdating from: ${sessionStart.toLocaleString()}`));
  if (author) console.log(chalk.gray(`author: ${author}`));
  console.log(chalk.gray(`ETA: ${etaDone.toLocaleString()} (~${fmtDuration(totalMs)})\n`));

  // ① SIGINT / SIGTERM graceful shutdown
  let currentIndex = startIndex;
  let interrupted = false;

  const cleanup = async () => {
    if (interrupted) return;
    interrupted = true;
    console.log(chalk.yellow(`\n⚠ interrupted at commit ${currentIndex + 1}/${totalCommits}`));
    await saveState(targetDir, {
      nextIndex: currentIndex,
      total: queue.length,
      interrupted: true,
      savedAt: new Date().toISOString(),
    }).catch(() => {});
    console.log(chalk.yellow('state saved. resume with --resume=true'));
    process.exit(130);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  try {
    for (let i = startIndex; i < queue.length; i++) {
      currentIndex = i;
      const cluster = queue[i];
      const commitDate = scheduledTimes[i].toISOString();

      if (!dryRun) {
        for (const f of cluster.files) {
          const src = path.join(sourceDir, f.file);
          const dst = path.join(targetDir, f.file);
          await mkdir(path.dirname(dst), { recursive: true });
          await copyFile(src, dst);
          // Re-append state file exclusion if .gitignore was just overwritten by source copy
          if (f.file === '.gitignore') await excludeStateFile(targetDir);
        }
        await git.add(cluster.files.map((f) => f.file));
      }

      const msg = buildMessage(cluster);

      if (!dryRun) {
        // ③ + ④ backdate + author
        const commitOpts = {
          '--date': commitDate,
        };
        if (author) commitOpts['--author'] = author;

        try {
          await gitWith(targetDir, { GIT_COMMITTER_DATE: commitDate }).commit(
            msg,
            undefined,
            commitOpts
          );
        } catch (err) {
          console.log(chalk.red(`✖ commit failed: ${err.message}`));
          await saveState(targetDir, { nextIndex: i, total: queue.length, failedAt: Date.now() });
          throw err;
        }

        if (push) {
          const online = await ensureOnline();
          if (!online) {
            console.log(chalk.yellow('⚠ offline — waiting up to 10 min'));
            const back = await waitForOnline({ intervalMs: 30_000, maxTries: 20 });
            if (!back) console.log(chalk.yellow('… still offline, skipping push this cycle'));
          }
          if (await ensureOnline()) {
            try {
              await git.push(remote, branch);
            } catch (err) {
              try {
                await handleConflict(git, err, remote, branch);
              } catch (fatal) {
                console.log(chalk.red(`push fatal: ${fatal.message}`));
              }
            }
          }
        }
      }

      await saveState(targetDir, { nextIndex: i + 1, total: queue.length, lastMsg: msg });

      const nextDelay = delays[i + 1]?.delay ?? 0;
      const remainMs = delays.slice(i + 1).reduce((a, b) => a + b.delay, 0);
      const etaLine = new Date(Date.now() + remainMs).toLocaleTimeString();
      const filesLabel = cluster.files.map((f) => f.file).join(', ');
      const timeLabel = scheduledTimes[i].toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      console.log(
        chalk.green(`✓ [${i + 1}/${totalCommits}]`),
        chalk.gray(timeLabel),
        chalk.white(msg),
        chalk.gray(`(${filesLabel})`)
      );

      if (i < queue.length - 1) {
        console.log(
          chalk.gray(
            `   next in ${fmtDuration(nextDelay)}  done ~${etaLine}  remaining ${fmtDuration(remainMs)}`
          )
        );
      }

      sinceBreak++;
      if (sinceBreak >= fatigueBucket) {
        fatigueBucket = nextFatigueBucket();
        sinceBreak = 0;
        if (delays[i + 1]?.isBreak) console.log(chalk.magenta('   ☕ fatigue break'));
      }

      if (i < queue.length - 1) await sleep(nextDelay);
    }
  } finally {
    process.off('SIGINT', cleanup);
    process.off('SIGTERM', cleanup);
  }

  console.log(chalk.cyan.bold('\n[Ghost-Commit] done.'));
}
