"use client";

import { useEffect, useState } from "react";
import type { ApplicationQuestion } from "@pennyats/db";
import { ActionForm, SubmitButton, type FormAction } from "@/components/form";
import { MAX_QUESTIONS, QUESTION_TYPES } from "@/lib/application-question-rules";

export function QuestionEditor({ questions, action, sources }: {
  questions: ApplicationQuestion[]; action: FormAction; sources: { id: string; title: string }[];
}) {
  const [items, setItems] = useState(questions);
  const questionsKey = JSON.stringify(questions);
  useEffect(() => {
    setItems(questions);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionsKey]);
  function patch(index: number, changes: Partial<ApplicationQuestion>) {
    setItems(items.map((q, i) => i === index ? { ...q, ...changes } : q));
  }
  function move(index: number, direction: number) {
    const next = [...items];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    setItems(next);
  }
  return <section className="card mt-6" aria-labelledby="questions-title">
    <div className="card-header">
      <h2 id="questions-title" className="card-title">Application questions</h2>
      <p className="card-note">Ask up to {MAX_QUESTIONS} questions. Answers are for human review and never rank or reject applicants. Avoid sensitive demographic questions; use the separate voluntary survey for those.</p>
    </div>
    <ActionForm action={action}>
      <input type="hidden" name="questions" value={JSON.stringify(items)} />
      <ol className="space-y-4">
        {items.map((q, i) => <li key={q.id} className="inset space-y-3 p-4">
          <h3 className="font-medium">Question {i + 1}</h3>
          <label className="label">Label<input className="input" value={q.label} required maxLength={300} onChange={(e) => patch(i, { label: e.target.value })} /></label>
          <label className="label">Type<select className="input" value={q.type} onChange={(e) => {
            const type = e.target.value as ApplicationQuestion["type"];
            patch(i, type === "single_select" || type === "multi_select" ? { type } : { type, options: [] });
          }}>
            {Object.entries(QUESTION_TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label className="label">Help text<textarea className="input" rows={2} maxLength={1000} value={q.help_text} onChange={(e) => patch(i, { help_text: e.target.value })} /></label>
          {(q.type === "single_select" || q.type === "multi_select") && <label className="label">Choices (one per line)<textarea className="input" rows={4} maxLength={6030} value={q.options.join("\n")} onChange={(e) => patch(i, { options: e.target.value.split("\n") })} /></label>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={q.required} onChange={(e) => patch(i, { required: e.target.checked })} />Required</label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary" disabled={i === 0} title={i === 0 ? "Already first" : "Move up"} aria-label={`Move question ${i + 1} up`} onClick={() => move(i, -1)}>Move up</button>
            <button type="button" className="btn btn-secondary" disabled={i === items.length - 1} title={i === items.length - 1 ? "Already last" : "Move down"} aria-label={`Move question ${i + 1} down`} onClick={() => move(i, 1)}>Move down</button>
            <button type="button" className="btn btn-secondary" onClick={() => setItems(items.filter((_, n) => n !== i))}>Remove question {i + 1}</button>
          </div>
        </li>)}
      </ol>
      {!items.length && <p className="muted text-sm">No custom questions yet.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary" disabled={items.length >= MAX_QUESTIONS} title={items.length >= MAX_QUESTIONS ? "Maximum questions reached" : "Add question"} onClick={() => setItems([...items, { id: crypto.randomUUID(), type: "short_text", label: "", help_text: "", required: false, options: [] }])}>Add question</button>
        <SubmitButton>Save questions</SubmitButton>
      </div>
    </ActionForm>
    {sources.length > 0 && <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
      <p className="muted mb-2 text-sm">Copying replaces this job&apos;s questions. Previously submitted answers stay unchanged.</p>
      <ActionForm action={action}>
        <label className="label" htmlFor="source-job">Copy questions from</label>
        <select id="source-job" name="sourceJobId" className="input" required defaultValue=""><option value="">Choose a job</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
        <SubmitButton variant="secondary">Copy questions</SubmitButton>
      </ActionForm>
    </div>}
  </section>;
}
