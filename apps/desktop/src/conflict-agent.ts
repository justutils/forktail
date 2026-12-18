import { confirmCloud, type Assistant } from './assistant-picker';
import { runAgentTask } from './terminal';
import { aiProfile } from './ai-profiles';
import { t } from './i18n';

/** Instruction given to the agent: resolve the markers, never finish or abort the operation. */
export function conflictPrompt(operation: string, files: string[]) {
  return t('conflictAgent.prompt', { operation, files: files.join(', ') });
}

/** Starts `agent` on the conflicted files. Returns null if the user cancels, otherwise whether a new session started. */
export function delegateConflicts(worktree: string, operation: string, files: string[], agent: Assistant) {
  if (agent.id === 'ollama') throw new Error(t('conflictAgent.ollama'));
  if (!confirmCloud(agent, t('assistant.cloud.conflictFiles'))) return null;
  return runAgentTask(worktree, agent.id, conflictPrompt(operation, files), aiProfile(agent.id, 'balanced'));
}
