"use client";

import { useEffect, useRef, useState } from "react";
import { askAssistant } from "@/app/(app)/assistant/actions";

type Turn = { question: string; answer: string };

const SUGGESTIONS = ["How do I move a candidate?", "Where can I find reports?"];

/** In-memory chat: no transcript is persisted to storage or sent on later turns. */
export function AssistantWidget() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    setTurns([]);
    setQuestion("");
    setError("");
    launcher.current?.focus();
  }

  async function send(value: string) {
    const text = value.trim();
    if (!text || pending) return;
    setPending(true);
    setError("");
    setQuestion("");
    try {
      const result = await askAssistant(text);
      if (result.error) {
        setQuestion(text);
        setError(result.error);
      } else {
        setTurns((current) => [...current.slice(-9), { question: text, answer: result.answer ?? "" }]);
      }
    } catch {
      setQuestion(text);
      setError("The assistant is unavailable. Try again later.");
    } finally {
      setPending(false);
      input.current?.focus();
    }
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 sm:bottom-6 sm:right-6">
      {open && (
        <section aria-label="PennyATS assistant" className="card mb-3 flex h-[min(34rem,calc(100dvh-7rem))] w-[min(26rem,calc(100vw-2rem))] flex-col overflow-hidden shadow-xl">
          <header className="flex items-center justify-between border-b border-current/10 pb-3">
            <div>
              <h2 className="font-semibold">Ask PennyATS</h2>
              <p className="muted text-xs">Product help · read only</p>
            </div>
            <div className="flex gap-2">
              <button type="button" className="text-xs underline" onClick={() => { setTurns([]); setError(""); setQuestion(""); }}>New chat</button>
              <button type="button" aria-label="Close assistant" className="rounded px-2 py-1 text-lg" onClick={close}>×</button>
            </div>
          </header>
          <div aria-live="polite" className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4 text-sm">
            {turns.length === 0 && (
              <div className="space-y-3">
                <p>Ask how to use PennyATS. I can’t see your workspace or candidate records.</p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTIONS.map((suggestion) => <button key={suggestion} type="button" className="rounded border px-2 py-1 text-left text-xs" onClick={() => void send(suggestion)}>{suggestion}</button>)}
                </div>
              </div>
            )}
            {turns.map((turn, index) => (
              <div key={index} className="space-y-2">
                <p className="ml-8 rounded-lg bg-current/10 p-2 whitespace-pre-wrap">{turn.question}</p>
                <p className="whitespace-pre-wrap">{turn.answer}</p>
              </div>
            ))}
            {pending && <p className="muted">Thinking…</p>}
            {error && <p role="alert" className="text-red-600">{error}</p>}
          </div>
          <form onSubmit={(event) => { event.preventDefault(); void send(question); }} className="border-t border-current/10 pt-3">
            <label htmlFor="assistant-question" className="sr-only">Ask a product question</label>
            <textarea id="assistant-question" ref={input} value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={1000} rows={2} placeholder="Ask a product question…" className="w-full resize-none rounded border bg-transparent p-2 text-sm" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(question); } }} />
            <div className="mt-2 flex items-center justify-between gap-2">
              <p className="muted text-xs">Don’t enter candidate details.</p>
              <button type="submit" disabled={pending || !question.trim()} className="rounded bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--accent-contrast)] disabled:opacity-50">Send</button>
            </div>
          </form>
        </section>
      )}
      <button ref={launcher} type="button" aria-expanded={open} aria-label={open ? "Close assistant" : "Open assistant"} onClick={() => { if (open) close(); else setOpen(true); }} className="ml-auto block rounded-full bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-[var(--accent-contrast)] shadow-lg">
        {open ? "Close" : "Ask PennyATS"}
      </button>
    </div>
  );
}
