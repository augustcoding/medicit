import { config } from './config.js';
import { LLMClient } from './llm.js';
import { searchPubMed } from './pubmed.js';
import { createChatRunner } from './chat-core.js';

const runner = createChatRunner({
  config,
  createClient: () => new LLMClient(),
  searchPubMed,
});

export const runChat = runner.runChat;
export const clearAnswerCache = runner.clearAnswerCache;
