import type { it } from './it.ts';
import { collab } from './en/collab.ts';
import { common } from './en/common.ts';
import { errors } from './en/errors.ts';
import { history } from './en/history.ts';
import { misc } from './en/misc.ts';
import { shell } from './en/shell.ts';

export const en: Record<keyof typeof it, string> = { ...common, ...errors, ...shell, ...history, ...collab, ...misc };
