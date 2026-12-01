import { invoke } from '@tauri-apps/api/core';
import { confirmCloud, type Assistant } from './assistant-picker';
import { aiProfile } from './ai-profiles';

/** Asks `assistant` for a commit message for the staged changes. Null when the user cancels. */
export async function suggestCommitMessage(repo: string, assistant: Assistant) {
  if (!confirmCloud(assistant, 'Il diff delle modifiche nello staging')) return null;
  const profile = aiProfile(assistant.id, 'fast');
  return invoke<string>('suggest_commit_message', { path: repo, provider: assistant.id, model: profile.model, effort: profile.effort });
}
