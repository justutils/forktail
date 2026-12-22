import { highlightLines, isPlain, languageOf, type Colorer, type Token } from './syntax-model';

let engine: Promise<(text: string, language: string) => string> | undefined;

/** Loads the colours for a file, `null` when its language is unknown. The library loads once, on first use. */
export async function loadSyntax(file: string): Promise<Colorer | null> {
  const language = languageOf(file);
  if (!language) return null;
  try {
    engine ??= import('./syntax-languages').then(module => module.run);
    const run = await engine;
    return text => isPlain(text) ? null : highlightLines(run, text, language);
  } catch {
    // Colours are an extra: without the library the code stays plain.
    engine = undefined;
    return null;
  }
}

export function appendTokens(host: Node, tokens: Token[]) {
  for (const { text, kind } of tokens) {
    if (!kind) { host.appendChild(document.createTextNode(text)); continue; }
    const span = document.createElement('span');
    span.className = kind;
    span.textContent = text;
    host.appendChild(span);
  }
}
