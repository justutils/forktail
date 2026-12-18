import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requirements } from '../src/pull-model.ts';
import { t } from '../src/i18n/index.ts';

const base = { review: null, required_approvals: null };
// The backend codes its messages; the model decodes them with the app language.
const coded = code => '\u001fi18n:' + JSON.stringify({ code, params: {} });
const preview = (extra = {}) => ({ blockers: [], warning: null, checks: [], ...extra });

test('a pull request waiting for a review is blocked and says how many approvals are needed', () => {
  const result = requirements({ ...base, review: 'REVIEW_REQUIRED', required_approvals: 1 }, preview({ blockers: [coded('merge_blocked_by_branch_rules')] }));
  assert.equal(result.blocked, true);
  assert.equal(result.items[0].title, t('pull.req.review.title'));
  assert.equal(result.items[0].detail, t('pull.req.review.approvals', { count: 1 }));
  // The generic branch rules message is hidden once the review explains the block.
  assert.equal(result.items.length, 1);
});

test('the generic block message stays when nothing else explains it', () => {
  const result = requirements(base, preview({ blockers: [coded('merge_blocked_by_branch_rules')] }));
  assert.equal(result.blocked, true);
  assert.equal(result.items.length, 1);
});

test('failing required checks are listed and block the merge', () => {
  const checks = [
    { name: 'build', state: 'FAILURE', required: true, blocking: true },
    { name: 'lint', state: 'SUCCESS', required: false, blocking: false },
  ];
  const result = requirements(base, preview({ checks }));
  assert.equal(result.blocked, true);
  assert.equal(result.items[0].title, t('pull.req.checks.blocking', { count: 1 }));
  assert.equal(result.items[0].detail, 'build');
});

test('approved with passing checks is ready; running checks only wait', () => {
  const ok = requirements({ ...base, review: 'APPROVED' }, preview({ checks: [{ name: 'build', state: 'SUCCESS', required: true, blocking: false }] }));
  assert.equal(ok.blocked, false);
  assert.deepEqual(ok.items.map(item => item.kind), ['ok', 'ok']);
  const waiting = requirements(base, preview({ checks: [{ name: 'build', state: 'IN_PROGRESS', required: true, blocking: false }] }));
  assert.equal(waiting.blocked, false);
  assert.equal(waiting.items[0].kind, 'warn');
});
