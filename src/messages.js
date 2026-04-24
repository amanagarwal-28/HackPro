const TYPE_BY_DIR = [
  [/\/?components?\//i, 'ui', 'implement'],
  [/\/?ui\//i, 'ui', 'add'],
  [/\/?api\//i, 'feat', 'add endpoint logic for'],
  [/\/?server\/(routes|controllers|services)\//i, 'feat', 'wire'],
  [/\/?routes?\//i, 'feat', 'wire route for'],
  [/\/?(utils|lib|helpers)\//i, 'chore', 'add util'],
  [/\/?(schemas?|models?|prisma|db|migrations)\//i, 'feat', 'define schema for'],
  [/\/?(pages|app|views|screens|features|containers)\//i, 'feat', 'implement'],
  [/\.(test|spec)\.[jt]sx?$/i, 'test', 'cover'],
  [/\.(md|mdx)$/i, 'docs', 'update'],
];

const CONFIG_PATTERN = /^(package\.json|tsconfig.*\.json|jsconfig\.json|\.eslintrc|\.prettierrc|\.gitignore|\.env\.example|vite\.config|next\.config|webpack\.config|Dockerfile)/i;

function stripExt(name) {
  return name.replace(
    /\.(tsx?|jsx?|mjs|cjs|vue|svelte|py|go|rs|md|mdx|json|ya?ml|css|scss)$/i,
    ''
  );
}

export function buildMessage(cluster) {
  const first = cluster.files[0].file;
  const base = stripExt(first.split('/').pop());

  if (CONFIG_PATTERN.test(first.split('/').pop())) {
    const verb = cluster.kind === 'edit' ? 'tweak' : 'add';
    return `chore: ${verb} ${base} config`;
  }

  const rule = TYPE_BY_DIR.find(([re]) => re.test('/' + first));
  const [type, verbRaw] = rule ? [rule[1], rule[2]] : ['chore', 'update'];

  const verb =
    cluster.kind === 'edit'
      ? verbRaw.replace(/^(add|implement|define|wire)\b/, (m) =>
          ({ add: 'refine', implement: 'polish', define: 'adjust', wire: 'tidy' }[m] || 'update')
        )
      : verbRaw;

  const suffix =
    cluster.files.length > 1
      ? `${base} + ${cluster.files.length - 1} related`
      : base;

  return `${type}: ${verb} ${suffix}`;
}
