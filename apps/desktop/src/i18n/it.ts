// Italian catalog: the reference for the others. One file per area in `it/`; add a key there and
// the same key in `en/` (tsc fails until you do). Keys are `area.thing`, backend errors `error.<code>`.
import { collab } from './it/collab.ts';
import { common } from './it/common.ts';
import { errors } from './it/errors.ts';
import { history } from './it/history.ts';
import { misc } from './it/misc.ts';
import { shell } from './it/shell.ts';

export const it = { ...common, ...errors, ...shell, ...history, ...collab, ...misc } as const;
