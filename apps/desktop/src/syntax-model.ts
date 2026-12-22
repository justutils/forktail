// Syntax colours as plain data: languages, limits, tokens and patch lines. No DOM.
import type { Segment } from './conflict-model.ts';
import type { Piece } from './text-diff.ts';

/** `kind` holds the CSS classes of the token, empty for plain text. */
export type Token = { text: string; kind: string };
/** Tokens of each line of a text, or `null` when it stays plain. */
export type Colorer = (text: string) => Token[][] | null;

const extensions = new Map(Object.entries({
  typescript: 'ts tsx mts cts',
  javascript: 'js jsx mjs cjs',
  json: 'json jsonc json5 webmanifest',
  rust: 'rs',
  css: 'css',
  scss: 'scss',
  less: 'less',
  xml: 'html htm xhtml xml svg vue svelte xsd xsl plist csproj',
  python: 'py pyi pyw',
  php: 'php phtml',
  markdown: 'md markdown mdx',
  java: 'java',
  kotlin: 'kt kts',
  c: 'c h',
  cpp: 'cc cpp cxx hh hpp hxx ino',
  csharp: 'cs csx',
  go: 'go',
  yaml: 'yml yaml',
  bash: 'sh bash zsh ksh',
  sql: 'sql',
  ini: 'ini toml conf cfg properties editorconfig service desktop',
  diff: 'diff patch',
  ruby: 'rb rake gemspec',
  swift: 'swift',
  dockerfile: 'dockerfile',
  makefile: 'mk mak',
  lua: 'lua',
  perl: 'pl pm',
  powershell: 'ps1 psm1 psd1',
}).flatMap(([language, list]) => list.split(' ').map((extension): [string, string] => [extension, language])));

const names = new Map(Object.entries({
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile',
  gemfile: 'ruby', rakefile: 'ruby', pkgbuild: 'bash',
  '.bashrc': 'bash', '.bash_profile': 'bash', '.profile': 'bash', '.zshrc': 'bash', '.env': 'bash',
  '.gitconfig': 'ini', '.gitmodules': 'ini', '.npmrc': 'ini', '.editorconfig': 'ini',
}));

export function languageOf(file: string): string | null {
  const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase();
  const known = names.get(name) ?? names.get(name.replace(/^(dockerfile|makefile)\..*$/, '$1'));
  if (known) return known;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? extensions.get(name.slice(dot + 1)) ?? null : null;
}

const maxLength = 512 * 1024;
const maxLines = 8000;
const maxLineLength = 2000;

/** Texts too large to colour without slowing the window down. */
export function isPlain(text: string) {
  if (text.length > maxLength) return true;
  const lines = text.split('\n');
  // A final newline does not start another line.
  return lines.length - (text.endsWith('\n') ? 1 : 0) > maxLines || lines.some(line => line.length > maxLineLength);
}

const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': '\'' };

/** Splits highlighted HTML into lines of tokens; `null` if the colours would change the text or fail. */
export function highlightLines(run: (text: string, language: string) => string, text: string, language: string): Token[][] | null {
  let html: string;
  try { html = run(text, language); } catch { return null; }
  const lines: Token[][] = [[]];
  const open: string[] = [];
  for (const [part, start] of html.matchAll(/<span class="([^"]*)">|<\/span>|[^<]+/g)) {
    if (start !== undefined) open.push(start);
    else if (part === '</span>') open.pop();
    else {
      const plain = part.replace(/&(?:amp|lt|gt|quot|#x27);/g, entity => entities[entity]);
      plain.split('\n').forEach((piece, index) => {
        if (index) lines.push([]);
        if (piece) lines[lines.length - 1].push({ text: piece, kind: open[open.length - 1] ?? '' });
      });
    }
  }
  const same = lines.map(line => line.map(token => token.text).join('')).join('\n') === text;
  return same ? lines : null;
}

/** Cuts the tokens of a line at the borders of its changed words. */
export function mergePieces(tokens: Token[], pieces: Piece[]): { changed: boolean; tokens: Token[] }[] {
  let index = 0;
  let offset = 0;
  return pieces.map(piece => {
    const part: Token[] = [];
    let left = piece.text.length;
    while (left > 0 && index < tokens.length) {
      const text = tokens[index].text.slice(offset, offset + left);
      part.push({ text, kind: tokens[index].kind });
      left -= text.length;
      offset += text.length;
      if (offset === tokens[index].text.length) { index++; offset = 0; }
    }
    return { changed: piece.changed, tokens: part };
  });
}

export type PatchLine = {
  text: string;
  kind: 'meta' | 'hunk' | 'added' | 'removed' | 'context' | 'note';
  /** Number of the hunk and file of a line of code; absent on every other line. */
  hunk?: number;
  file?: string;
};

function headerPath(line: string) {
  const path = line.slice(4).replace(/\t$/, '').replace(/^"(.*)"$/, '$1');
  return path === '/dev/null' ? null : path.replace(/^[ab]\//, '');
}

/** Reads a unified diff. `file` names the code when the patch has no file headers, as those of the providers. */
export function parsePatch(patch: string, file: string): PatchLine[] {
  let name = file;
  let hunk = -1;
  // Lines the current hunk still has on each side: inside it, `--- x` is a removed line and not a header.
  let before = 0;
  let after = 0;
  return patch.split('\n').map((text): PatchLine => {
    if (before > 0 || after > 0) {
      const sign = text[0] ?? ' ';
      if (sign === '\\') return { text, kind: 'note' };
      if (sign === '+' || sign === '-' || sign === ' ') {
        if (sign !== '+') before--;
        if (sign !== '-') after--;
        return { text, kind: sign === '+' ? 'added' : sign === '-' ? 'removed' : 'context', hunk, file: name };
      }
      before = after = 0;
    }
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text);
    if (header) {
      hunk++;
      before = Number(header[1] ?? 1);
      after = Number(header[2] ?? 1);
      return { text, kind: 'hunk' };
    }
    if (/^(diff --(git|cc|combined) |index |--- |\+\+\+ )/.test(text)) {
      if (/^(---|\+\+\+) /.test(text)) name = headerPath(text) ?? name;
      return { text, kind: 'meta' };
    }
    return { text, kind: text.startsWith('@@') ? 'hunk' : text[0] === '+' ? 'added' : text[0] === '-' ? 'removed' : text[0] === '\\' ? 'note' : 'context' };
  });
}

/** Colours the code of one hunk, without the leading sign: the old side and the new side are read separately. */
export function colorHunk(lines: PatchLine[], color: Colorer): Token[][] | null {
  const side = (skipped: 'added' | 'removed') => {
    const kept = lines.filter(line => line.kind !== skipped);
    const colored = kept.length ? color(kept.map(line => line.text.slice(1)).join('\n')) : [];
    return colored && new Map(kept.map((line, index) => [line, colored[index]]));
  };
  const before = side('added');
  const after = side('removed');
  if (!before || !after) return null;
  return lines.map(line => (line.kind === 'removed' ? before : after).get(line)!);
}

/** Colours both versions of a conflict file; each result has the lines of every segment. */
export function colorSides(segments: Segment[], color: Colorer): { current: Token[][][]; incoming: Token[][][] } | null {
  const side = (name: 'current' | 'incoming') => {
    const parts = segments.map(segment => segment.kind === 'text' ? segment.lines : segment[name]);
    const colored = color(parts.reduce<string[]>((all, part) => all.concat(part), []).join('\n'));
    let start = 0;
    return colored && parts.map(part => colored.slice(start, start += part.length));
  };
  const current = side('current');
  const incoming = side('incoming');
  return current && incoming && { current, incoming };
}
