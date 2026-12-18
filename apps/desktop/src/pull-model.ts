// Pull request summary types and merge requirements. No DOM, so node can test them.

import { statusKind, statusLabels } from './ci-model.ts';
import { decodeMessage } from './i18n/core.ts';
import { backendText, t } from './i18n/index.ts';

export type PullProvider = 'git_hub' | 'bitbucket' | 'git_lab';
export type PullContext = {
  path: string;
  remote: string;
  pull: string;
  sha: string;
  provider: PullProvider | 'demo';
  target?: string;
};

export function pullTerms(provider?: PullContext['provider']) {
  return provider === 'git_lab'
    ? { name: 'merge request', label: 'Merge request', short: 'MR', marker: '!' }
    : { name: 'pull request', label: 'Pull request', short: 'PR', marker: '#' };
}

export type PullPermissions = {
  can_comment?: boolean | null;
  can_approve?: boolean | null;
  can_request_changes?: boolean | null;
  can_merge?: boolean | null;
};
export type PullAction = 'comment' | 'approve' | 'request_changes' | 'merge';

export type Person = { name: string; state: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEWED' | 'PENDING' };
export type Overview = {
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  author: string;
  source: string;
  target: string;
  commits: number | null;
  additions: number | null;
  deletions: number | null;
  created_at: string;
  description: string;
  review: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  required_approvals: number | null;
  reviewers: Person[];
  assignees: string[];
  labels: { name: string; color: string }[];
  milestone: string | null;
  permissions?: PullPermissions | null;
};
export type Check = { name: string; state: string; required: boolean; blocking: boolean };
export type MergePreview = { blockers: string[]; warning: string | null; checks: Check[] };
/** One line of the merge status card. */
export type Requirement = { kind: 'ok' | 'bad' | 'warn'; title: string; detail?: string };

/** Codes the backend gives to the merge blockers the requirements below recognise. */
const draftBlockers = ['pull_still_draft', 'gitlab_mr_still_draft'];
const branchRulesBlocker = 'merge_blocked_by_branch_rules';
const blockerCode = (reason: string) => decodeMessage(reason)?.code;

/**
 * Merge requirements in the order GitHub shows them: reviews, checks, then whatever else blocks the merge.
 * Pure, so it can be tested without a DOM.
 */
export function requirements(overview: Overview, preview: MergePreview, provider?: PullContext['provider']): { blocked: boolean; items: Requirement[] } {
  const items: Requirement[] = [];
  if (overview.review === 'REVIEW_REQUIRED') {
    items.push({
      kind: provider === 'git_lab' ? 'warn' : 'bad', title: t('pull.req.review.title'),
      detail: overview.required_approvals
        ? t('pull.req.review.approvals', { count: overview.required_approvals })
        : t('pull.req.review.missing'),
    });
  } else if (overview.review === 'CHANGES_REQUESTED') {
    items.push({ kind: provider === 'git_lab' ? 'warn' : 'bad', title: t('pull.req.changes.title'), detail: t('pull.req.changes.detail') });
  } else if (overview.review === 'APPROVED') {
    items.push({ kind: 'ok', title: t('pull.req.approved') });
  }
  if (provider === 'git_lab' && overview.state === 'draft' && !preview.blockers.some(reason => draftBlockers.includes(blockerCode(reason) ?? ''))) {
    items.push({ kind: 'bad', title: t('pull.req.draft') });
  }

  if (provider === 'git_lab') {
    for (const check of preview.checks) {
      const state = statusKind(check.state);
      items.push({
        kind: check.blocking ? 'bad' : state === 'success' ? 'ok' : 'warn',
        title: backendText(check.name),
        detail: statusLabels[state],
      });
    }
  } else {
    const blocking = preview.checks.filter(check => check.blocking);
    const pending = preview.checks.filter(check => !check.blocking && ['running', 'pending'].includes(statusKind(check.state)));
    if (blocking.length) {
      items.push({
        kind: 'bad', title: t('pull.req.checks.blocking', { count: blocking.length }),
        detail: blocking.map(check => backendText(check.name)).join(', '),
      });
    } else if (pending.length) {
      items.push({ kind: 'warn', title: t('pull.req.checks.pending', { count: pending.length }), detail: pending.map(check => backendText(check.name)).join(', ') });
    } else if (preview.checks.length) {
      items.push({ kind: 'ok', title: t('pull.req.checks.passed', { count: preview.checks.length }) });
    }
  }

  // The generic branch-rules message is only a fallback: skip it when something above already explains the block.
  const explained = items.some(item => item.kind === 'bad');
  for (const reason of preview.blockers) {
    if (explained && blockerCode(reason) === branchRulesBlocker) continue;
    items.push({ kind: 'bad', title: backendText(reason).replace(/\.$/, '') });
  }
  if (preview.warning) items.push({ kind: 'warn', title: backendText(preview.warning).replace(/\.$/, '') });
  return { blocked: items.some(item => item.kind === 'bad'), items };
}
