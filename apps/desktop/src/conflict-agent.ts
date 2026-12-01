import { confirmCloud, type Assistant } from './assistant-picker';
import { runAgentTask } from './terminal';
import { aiProfile } from './ai-profiles';

/** Instruction given to the agent: resolve the markers, never finish or abort the operation. */
export function conflictPrompt(operation: string, files: string[]) {
  return [
    `Nel repository corrente c'è un ${operation} in corso con conflitti in questi file: ${files.join(', ')}.`,
    'Risolvi i conflitti: per ogni blocco tra <<<<<<< e >>>>>>> capisci l’intento di entrambe le versioni',
    '(puoi guardare i commit dei due lati con git log e git show) e scrivi un risultato che le combini correttamente,',
    'rimuovendo tutti i marcatori di conflitto.',
    'Non eseguire git add, git commit, git merge --continue, git rebase --continue, git cherry-pick --continue,',
    'né comandi che annullano l’operazione: la revisione e la conferma le faccio io nell’app.',
    'Se il progetto ha test veloci che coprono questi file, eseguili.',
    'Alla fine riassumi, file per file, cosa hai deciso e perché.',
  ].join(' ');
}

/** Starts `agent` on the conflicted files. Returns null if the user cancels, otherwise whether a new session started. */
export function delegateConflicts(worktree: string, operation: string, files: string[], agent: Assistant) {
  if (agent.id === 'ollama') throw new Error('Ollama non può modificare i file: scegli Claude Code o Codex.');
  if (!confirmCloud(agent, 'Il contenuto dei file in conflitto')) return null;
  return runAgentTask(worktree, agent.id, conflictPrompt(operation, files), aiProfile(agent.id, 'balanced'));
}
