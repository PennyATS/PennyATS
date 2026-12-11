import type { ApplicationQuestion } from "@pennyats/db";

export function ApplicationQuestionFields({ questions, errors, maxSizeLabel = "5 MB" }: { questions: ApplicationQuestion[]; errors?: Record<string, string>; maxSizeLabel?: string }) {
  if (!questions.length) return null;
  return <fieldset className="space-y-4 border-0 p-0">
    <legend className="mb-2 text-sm font-semibold">Application questions</legend>
    {questions.map((q) => {
      const name = `question_${q.id}`;
      const helpText = [q.help_text, q.type === "file" ? `PDF, DOC, DOCX, TXT or RTF. All files, including your resume, must total ${maxSizeLabel} or less.` : ""].filter(Boolean).join(" ");
      const describedBy = [helpText ? `${name}_help` : "", errors?.[q.id] ? `${name}_error` : ""].filter(Boolean).join(" ") || undefined;
      const props = { id: name, name, className: "input", required: q.required,
        "aria-invalid": Boolean(errors?.[q.id]), "aria-describedby": describedBy };
      return <div key={q.id}>
        {q.type !== "multi_select" && <label className="label" htmlFor={name}>{q.label}{q.required ? " *" : ""}</label>}
        {q.type === "short_text" && <input {...props} maxLength={500} />}
        {q.type === "long_text" && <textarea {...props} rows={4} maxLength={10000} />}
        {(q.type === "single_select" || q.type === "yes_no") && <select {...props} defaultValue="">
          <option value="">Choose an answer</option>
          {(q.type === "yes_no" ? ["Yes", "No"] : q.options).map((v) => <option key={v}>{v}</option>)}
        </select>}
        {q.type === "multi_select" && <fieldset aria-describedby={props["aria-describedby"]} aria-invalid={props["aria-invalid"]} className="space-y-2">
          <legend className="label">{q.label}{q.required ? " *" : ""}</legend>
          {q.options.map((v) => <label key={v} className="flex items-start gap-2 text-sm"><input type="checkbox" name={name} value={v} />{v}</label>)}
        </fieldset>}
        {q.type === "file" && <input {...props} type="file" accept=".pdf,.doc,.docx,.txt,.rtf" />}
        {helpText && <p id={`${name}_help`} className="muted mt-1 text-sm">{helpText}</p>}
        {errors?.[q.id] && <p id={`${name}_error`} className="error mt-1 text-sm">{errors[q.id]}</p>}
      </div>;
    })}
  </fieldset>;
}
