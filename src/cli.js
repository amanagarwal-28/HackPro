#!/usr/bin/env node
import path from 'node:path';
import { access } from 'node:fs/promises';
import chalk from 'chalk';
import { buildCommitQueue } from './analyzer.js';
import { execute } from './executor.js';

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const [k, ...rest] = a.slice(2).split('=');
    const v = rest.length ? rest.join('=') : true;
    out[k] = v;
  }
  return out;
}

function help() {
  console.log(`
${chalk.bold('ghost-commit')} — drip-feed a finished codebase into a git repo with human-like timing

${chalk.bold('Usage:')}
  npx ghost-commit --source=<dir> --target=<repo> [options]

${chalk.bold('Required:')}
  --source=<path>        directory containing the completed code
  --target=<path>        existing git repo that will receive the commits

${chalk.bold('Options:')}
  --branch=<name>        branch to commit/push on (default: current HEAD)
  --remote=<name>        remote name (default: origin)
  --push=true|false      push after each commit (default: true)
  --dry-run=true         plan only — no file writes, no git ops
  --speed=<number>       delay multiplier (default: 1 — use 0.01 for fast test)
  --resume=true          resume from .ghostcommit-state.json if present
  --max-files=<n>        max files per commit cluster (default: 3)
  --start-time=<time>    backdate commits from this time e.g. "9:00am" or "14:30"
  --author=<str>         override commit author e.g. "Jane Doe <jane@example.com>"
  --help                 show this message

${chalk.bold('Examples:')}
  ${chalk.cyan('# dry run — see plan and ETA')}
  npx ghost-commit --source=./my-app --target=./my-repo --dry-run=true

  ${chalk.cyan('# fast test (runs in seconds)')}
  npx ghost-commit --source=./my-app --target=./my-repo --push=false --speed=0.01

  ${chalk.cyan('# real run')}
  npx ghost-commit --source=./my-app --target=./my-repo --branch=main
`);
}

async function dirExists(p) {
  try { await access(p); return true; }
  catch { return false; }
}

// Accepts: "9:00am", "14:30", "2026-04-24T09:00:00", "now" / omitted → current time
function parseStartTime(str) {
  if (!str || str === 'now') return null; // null = use real current time
  const timeOnly = str.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (timeOnly) {
    const [, h, m, mer] = timeOnly;
    let hours = parseInt(h, 10);
    const mins = parseInt(m, 10);
    if (mer) {
      if (mer.toLowerCase() === 'pm' && hours !== 12) hours += 12;
      if (mer.toLowerCase() === 'am' && hours === 12) hours = 0;
    }
    const d = new Date();
    d.setHours(hours, mins, 0, 0);
    return d;
  }
  const d = new Date(str);
  if (!isNaN(d.getTime())) return d;
  throw new Error(`cannot parse --start-time="${str}". use "9:00am", "14:30", or ISO format`);
}

// Validate --author="Name <email>"
function parseAuthor(str) {
  if (!str) return null;
  if (!/^.+\s+<.+@.+>$/.test(str.trim())) {
    throw new Error(`--author must be in format "Name <email@example.com>"`);
  }
  return str.trim();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) { help(); process.exit(0); }

  if (!args.source || !args.target) {
    console.error(chalk.red('error: --source and --target are required\n'));
    help();
    process.exit(1);
  }

  const sourceDir = path.resolve(args.source);
  const targetDir = path.resolve(args.target);

  if (!await dirExists(sourceDir)) {
    console.error(chalk.red(`error: source not found: ${sourceDir}`));
    process.exit(1);
  }
  if (!await dirExists(targetDir)) {
    console.error(chalk.red(`error: target not found: ${targetDir}`));
    process.exit(1);
  }
  if (sourceDir === targetDir) {
    console.error(chalk.red('error: source and target must be different directories'));
    process.exit(1);
  }

  const maxFiles = args['max-files'] ? parseInt(args['max-files'], 10) : 3;
  if (isNaN(maxFiles) || maxFiles < 1) {
    console.error(chalk.red('error: --max-files must be a positive integer'));
    process.exit(1);
  }

  const speed = args.speed ? parseFloat(args.speed) : 1;
  if (isNaN(speed) || speed <= 0) {
    console.error(chalk.red('error: --speed must be a positive number'));
    process.exit(1);
  }

  let startTime = null;
  try { startTime = parseStartTime(args['start-time']); }
  catch (e) { console.error(chalk.red(`error: ${e.message}`)); process.exit(1); }

  let author = null;
  try { author = parseAuthor(args['author']); }
  catch (e) { console.error(chalk.red(`error: ${e.message}`)); process.exit(1); }

  console.log(chalk.cyan.bold('\n[Ghost-Commit] scanning...'));
  const queue = await buildCommitQueue(sourceDir, targetDir, { maxFilesPerCluster: maxFiles });

  if (queue.length === 0) {
    console.log(chalk.yellow('nothing to commit — source matches target.'));
    process.exit(0);
  }

  console.log(chalk.cyan(`\n[Ghost-Commit] planned ${queue.length} commits:\n`));
  for (const c of queue) {
    const names = c.files.map((f) => f.file).join(', ');
    console.log(chalk.gray(`  P${c.priority} [${c.kind}] ${c.totalLines} LOC — ${names}`));
  }
  console.log();

  await execute({
    sourceDir,
    targetDir,
    queue,
    push: args.push !== 'false',
    remote: args.remote || 'origin',
    branch: args.branch || null,
    dryRun: args['dry-run'] === 'true' || args['dry-run'] === true,
    speedMultiplier: speed,
    resume: args.resume === 'true' || args.resume === true,
    startTime,
    author,
  });
}

main().catch((err) => {
  console.error(chalk.red(`\nfatal: ${err.message}`));
  process.exit(1);
});
