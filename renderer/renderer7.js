// ---------- AI code completion and AI code recommendations in the editor ----------
// Both only work when the AI assistant is installed and its setting is on. They are separate: completion is grey text after the
// cursor (press Tab to take it), recommendations are one entry in the suggestion list.
const AI_WAIT = { inline: 400, rec: 500 }; // wait for a pause in typing before asking the AI
let aiErrorShown = false;

function aiContext(model, position) {
  const off = model.getOffsetAt(position);
  const a = model.getPositionAt(Math.max(0, off - 3000));
  const b = model.getPositionAt(off + 800);
  const prefix = model.getValueInRange({ startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: position.lineNumber, endColumn: position.column });
  const suffix = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: position.column, endLineNumber: b.lineNumber, endColumn: b.column });
  return { prefix, suffix };
}

async function askAi(model, position, token, mode) {
  await new Promise((r) => setTimeout(r, AI_WAIT[mode]));
  if (token.isCancellationRequested) return '';
  const { prefix, suffix } = aiContext(model, position);
  if (prefix.trim().length < 2) return '';
  const r = await api.aiComplete({ prefix, suffix, mode });
  if (r.error && !aiErrorShown && r.error !== 'busy') { aiErrorShown = true; setStatus('The AI assistant could not answer: ' + r.error); }
  return token.isCancellationRequested ? '' : r.text || '';
}

function registerAiProviders() {
  monaco.languages.registerInlineCompletionsProvider('*', {
    async provideInlineCompletions(model, position, _context, token) {
      if (!aiCompletion) return { items: [] };
      const text = await askAi(model, position, token, 'inline');
      if (!text) return { items: [] };
      return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
    },
    freeInlineCompletions() {},
    disposeInlineCompletions() {},
  });

  monaco.languages.registerCompletionItemProvider('*', {
    async provideCompletionItems(model, position, _ctx, token) {
      if (!aiRecs) return { suggestions: [] };
      const text = (await askAi(model, position, token, 'rec')).trim();
      if (!text) return { suggestions: [] };
      return {
        suggestions: [{
          label: { label: text.length > 60 ? text.slice(0, 60) + '…' : text, description: 'AI' },
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: text,
          filterText: text,
          sortText: '00000',
          range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
        }],
      };
    },
  });
}
