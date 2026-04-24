import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const PRIORITY_RULES = [
  { p: 1, test: (f) => /^(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.gitignore|\.env\.example|tsconfig.*\.json|jsconfig\.json|vite\.config\.[jt]s|next\.config\.[jt]s|webpack\.config\.[jt]s|rollup\.config\.[jt]s|\.eslintrc.*|\.prettierrc.*|Dockerfile|docker-compose\.ya?ml)$/i.test(path.basename(f)) },
  { p: 2, test: (f) => /(^|\/)(utils?|lib|helpers|schemas?|models?|db|prisma|migrations|api\/.*route|server\/(routes|controllers|services))/i.test(f) },
  { p: 3, test: (f) => /(^|\/)(components?\/(common|shared|ui)|ui\/|shared\/)/i.test(f) },
  { p: 4, test: (f) => /(^|\/)(pages|app|features|views|screens|routes|containers)\//i.test(f) },
  { p: 5, test: (f) => /\.(md|mdx)$/i.test(f) || /^readme/i.test(path.basename(f)) },
];

const IGNORE = /(^|\/)(node_modules|\.git|dist|build|\.next|\.turbo|\.cache|coverage|\.vercel|out)(\/|$)/;

async function walk(root, rel = '') {
  const out = [];
  let entries;
  try {
    entries = await readdir(path.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const r = rel ? path.posix.join(rel, e.name) : e.name;
    if (IGNORE.test('/' + r)) continue;
    if (e.isDirectory()) out.push(...(await walk(root, r)));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

function priorityOf(file) {
  for (const r of PRIORITY_RULES) if (r.test(file)) return r.p;
  return 4;
}

async function hashFile(p) {
  try {
    const buf = await readFile(p);
    return createHash('sha1').update(buf).digest('hex');
  } catch {
    return null;
  }
}

async function loc(p) {
  try {
    const buf = await readFile(p, 'utf8');
    return buf.split('\n').length;
  } catch {
    return 0;
  }
}

export async function buildCommitQueue(sourceDir, targetDir, { maxFilesPerCluster = 3 } = {}) {
  const srcFiles = await walk(sourceDir);
  const tgtFiles = new Set(await walk(targetDir));

  const diffs = [];
  for (const f of srcFiles) {
    const srcP = path.join(sourceDir, f);
    const tgtP = path.join(targetDir, f);
    const [sh, th] = await Promise.all([
      hashFile(srcP),
      tgtFiles.has(f) ? hashFile(tgtP) : Promise.resolve(null),
    ]);
    if (sh && sh === th) continue;
    const lines = await loc(srcP);
    diffs.push({
      file: f,
      priority: priorityOf(f),
      dir: path.posix.dirname(f),
      kind: th == null ? 'add' : 'edit',
      lines,
    });
  }

  diffs.sort(
    (a, b) =>
      a.priority - b.priority ||
      a.dir.localeCompare(b.dir) ||
      a.file.localeCompare(b.file)
  );

  const queue = [];
  let cur = null;
  for (const d of diffs) {
    const canMerge =
      cur &&
      cur.dir === d.dir &&
      cur.priority === d.priority &&
      cur.kind === d.kind &&
      cur.files.length < maxFilesPerCluster;
    if (!canMerge) {
      cur = {
        priority: d.priority,
        dir: d.dir,
        kind: d.kind,
        files: [],
        totalLines: 0,
      };
      queue.push(cur);
    }
    cur.files.push(d);
    cur.totalLines += d.lines;
  }
  return queue;
}
