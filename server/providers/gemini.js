import { createGeminiChatHandler } from './gemini/chat.js';
import { createGeminiTokenHandler } from './gemini/realtime.js';
import { defaultJarvisDir } from './jarvis/dir.js';

/** Mint constrained Live API credentials; the permanent key stays on Node. */
function geminiLiveProxy({
  annotationGuidance,
  realtime = {},
  // As the OpenAI plugin: Jarvis's counts folder, or null (in memory) under
  // the unit tests' guard.
  countsDir = defaultJarvisDir(),
} = {}) {
  function install(middlewares) {
    middlewares.use(
      '/api/gemini/chat',
      // One ledger of calls to the model with the OpenAI route
      // (dailyQuestions.js).
      createGeminiChatHandler({
        countsDir,
        ...realtime,
        annotationGuidance,
      }),
    );
    middlewares.use(
      '/api/gemini/token',
      createGeminiTokenHandler({ ...realtime, annotationGuidance }),
    );
  }
  return {
    name: 'gemini-live-proxy',
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}

export { geminiLiveProxy };
