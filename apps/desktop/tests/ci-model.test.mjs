import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusKind, combinedKind, stages, duration, formatDuration, parseLog } from '../src/ci-model.ts';

test('provider statuses map to common kinds', () => {
  assert.equal(statusKind('success'), 'success');
  assert.equal(statusKind('SUCCESSFUL'), 'success');
  assert.equal(statusKind('in_progress'), 'running');
  assert.equal(statusKind('waiting_for_resource'), 'pending');
  assert.equal(statusKind('FAILED'), 'failed');
  assert.equal(combinedKind(['success', 'running']), 'running');
  assert.equal(combinedKind(['success', 'skipped']), 'success');
  assert.equal(combinedKind(['manual']), 'manual');
});

test('jobs are grouped into stages in execution order', () => {
  const job = (id, stage, status) => ({ id, name: 'j' + id, stage, status, commit: '', branch: '', web_url: null });
  const result = stages([job('9', 'deploy', 'manual'), job('5', 'post-build', 'pending'), job('2', 'build', 'success'), job('3', 'build', 'running')]);
  assert.deepEqual(result.map(stage => stage.name), ['build', 'post-build', 'deploy']);
  assert.equal(result[0].kind, 'running');
  assert.equal(result[0].done, 1);
  assert.deepEqual(result[0].jobs.map(item => item.id), ['2', '3']);
  assert.deepEqual(stages([job('1', '', 'success')]).map(stage => stage.name), ['Job']);
});

test('durations span from the first start to the last end', () => {
  const items = [
    { status: 'success', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T10:01:00Z' },
    { status: 'success', started_at: '2026-01-01T10:00:30Z', finished_at: '2026-01-01T10:02:29Z' },
  ];
  assert.equal(formatDuration(duration(items)), '2m 29s');
  assert.equal(duration([{ status: 'running', started_at: '2026-01-01T10:00:00Z' }], Date.parse('2026-01-01T10:00:09Z')), 9000);
  assert.equal(formatDuration(duration([{ status: 'pending' }])), '');
});

test('logs keep timestamps and ANSI colours and drop GitLab section markers', () => {
  const raw = '2026-01-01T09:12:31.0000000Z \x1b[32;1mRunning with gitlab-runner\x1b[0;m\n'
    + 'section_start:1700000000:get_sources\r\x1b[0K\x1b[36;1mGetting source\x1b[0m\n'
    + 'progress 10%\rprogress 100%';
  const [first, second, third] = parseLog(raw);
  assert.equal(first.time, '09:12:31.000');
  assert.deepEqual(first.spans, [{ text: 'Running with gitlab-runner', color: 'green', bold: true }]);
  assert.deepEqual(second.spans, [{ text: 'Getting source', color: 'cyan', bold: true }]);
  assert.deepEqual(third.spans, [{ text: 'progress 100%' }]);
});

// Provider states are translated; an unknown one is shown as the provider sends it.
import { providerStateLabel } from '../src/ci-model.ts';
import { t } from '../src/i18n/index.ts';
assert.equal(providerStateLabel('OPENED'), t('provider.state.open'));
assert.equal(providerStateLabel('removed'), t('provider.state.removed'));
assert.equal(providerStateLabel('success'), t('ci.status.success'));
assert.equal(providerStateLabel('something_new'), 'something_new');
