// <details> elements used as dropdown menus stay open until their own summary is
// clicked. Close them like real menus: on a click outside, on Escape, and when
// another dropdown opens.

const dropdowns = [
  'details.project-menu',
  'details.agent-session-menu',
  'details.minimal-menu',
  'details.branch-menu',
  'details.dropdown',
  '.repository-controls details',
].map(selector => selector + '[open]').join(', ');

function openDropdowns() {
  return [...document.querySelectorAll<HTMLDetailsElement>(dropdowns)];
}

export function setupDropdowns() {
  document.addEventListener('pointerdown', event => {
    const target = event.target as Node;
    for (const menu of openDropdowns()) {
      if (!menu.contains(target)) menu.open = false;
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = openDropdowns();
    if (!open.length) return;
    event.preventDefault();
    for (const menu of open) menu.open = false;
    open[open.length - 1].querySelector('summary')?.focus();
  });
  // Choosing an entry inside a dropdown closes it too.
  document.addEventListener('click', event => {
    const entry = (event.target as HTMLElement).closest('button');
    const menu = entry?.closest<HTMLDetailsElement>(dropdowns);
    if (entry && menu && !entry.closest('summary') && !entry.closest('form')) menu.open = false;
  });
}
