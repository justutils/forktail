import { faBitbucket, faGithub, faGitlab } from '@fortawesome/free-brands-svg-icons';
import {
  createElement, Bot, FileDiff, GitFork, LayoutList, Network, PanelLeft, Plus,
  Ellipsis, FolderGit2, Sparkles, Terminal, X,
} from 'lucide';

const glyphs = {
  history: GitFork,
  work: FileDiff,
  terminal: Terminal,
  delivery: Network,
  sidebar: PanelLeft,
  minimal: LayoutList,
  plus: Plus,
  more: Ellipsis,
  close: X,
  git: FolderGit2,
  codex: Bot,
  claude: Sparkles,
} as const;
type Icon = keyof typeof glyphs;

export function icon(name: Icon) {
  const svg = createElement(glyphs[name]);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ui-icon', 'icon-' + name);
  return svg;
}

export function decorateIcons() {
  for (const element of document.querySelectorAll<HTMLElement>('[data-icon]')) {
    const name = element.dataset.icon as Icon;
    if (Object.prototype.hasOwnProperty.call(glyphs, name)) element.prepend(icon(name));
  }
}

const providerMarks = { GitHub: faGithub, Bitbucket: faBitbucket, GitLab: faGitlab } as const;

export function providerLogo(provider: string) {
  const mark = providerMarks[provider as keyof typeof providerMarks];
  if (!mark) return icon('git');

  const ns = 'http://www.w3.org/2000/svg';
  const [width, height, , , paths] = mark.icon;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.classList.add('ui-icon', 'provider-logo');
  for (const path of typeof paths === 'string' ? [paths] : paths) {
    const node = document.createElementNS(ns, 'path');
    node.setAttribute('d', path);
    svg.append(node);
  }
  return svg;
}
