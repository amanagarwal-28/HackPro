import simpleGit from 'simple-git';
import { copyFile, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import chalk from 'chalk';
import { computeDelay, nextFatigueBucket } from './timing.js';
import { buildMessage } from './messages.js';
import { ensureOnline, waitForOnline, handleConflict, preflightRepo } from './safety.js';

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
}) {
  const git = simpleGit(targetDir);

  if (!dryRun) await preflightRepo(git);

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

  const startAt = Date.now();
  const totalMs = delays.slice(startIndex).reduce((a, b) => a + b.delay, 0);
  const etaDone = new Date(startAt + totalMs);

  console.log(chalk.cyan.bold(`\n[Ghost-Commit] ${totalCommits - startIndex} commits to run`));
  console.log(chalk.gray(`branch: ${branch}  remote: ${remote}  push: ${push}  dryRun: ${dryRun}`));
  console.log(chalk.gray(`ETA: ${etaDone.toLocaleString()} (~${fmtDuration(totalMs)})\n`));

  for (let i = startIndex; i < queue.length; i++) {
    const cluster = queue[i];

    if (!dryRun) {
      for (const f of cluster.files) {
        const src = path.join(sourceDir, f.file);
        const dst = path.join(targetDir, f.file);
        await mkdir(path.dirname(dst), { recursive: true });
        await copyFile(src, dst);
      }
      await git.add(cluster.files.map((f) => f.file));
    }

    const msg = buildMessage(cluster);

    if (!dryRun) {
      try {
        await git.commit(msg);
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
          if (!back) {
            console.log(chalk.yellow('… still offline, skipping push this cycle'));
          }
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

    console.log(
      chalk.green(`✓ [${i + 1}/${totalCommits}]`),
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
      if (delays[i + 1]?.isBreak) console.log(chalk.magenta('   ☕ fatigue break queued'));
    }

    if (i < queue.length - 1) await sleep(nextDelay);
  }

  console.log(chalk.cyan.bold('\n[Ghost-Commit] done.'));
}
