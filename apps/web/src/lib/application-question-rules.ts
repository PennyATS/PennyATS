import type { ApplicationQuestion } from "@pennyats/db";
import { isUuid, checkResume, resumeMaxBytes, resumeSizeLabel } from "./validation";

export const QUESTION_TYPES = {
  short_text: "Short text", long_text: "Long text", yes_no: "Yes or no",
  single_select: "Single select", multi_select: "Multi select", file: "File",
} as const;
export const MAX_QUESTIONS = 20;

export function validateQuestions(input: unknown): { questions: ApplicationQuestion[]; error?: never } | { error: string; questions?: never } {
  if (!Array.isArray(input) || input.length > MAX_QUESTIONS) return { error: `Use at most ${MAX_QUESTIONS} questions.` };
  const ids = new Set<string>();
  const questions: ApplicationQuestion[] = [];
  for (const q of input) {
    if (!q || typeof q !== "object" || !isUuid(q.id) || ids.has(q.id)
      || !Object.hasOwn(QUESTION_TYPES, q.type) || typeof q.label !== "string" || !q.label.trim() || q.label.length > 300
      || typeof q.help_text !== "string" || q.help_text.length > 1000 || typeof q.required !== "boolean") {
      return { error: "Check question labels, types, and choices. Labels allow 300 characters and help text 1,000." };
    }
    const select = q.type === "single_select" || q.type === "multi_select";
    let options: string[] = [];
    if (select) {
      if (!Array.isArray(q.options) || q.options.some((o: unknown) => typeof o !== "string")) {
        return { error: "Check question labels, types, and choices. Labels allow 300 characters and help text 1,000." };
      }
      options = (q.options as string[]).map((o) => o.trim()).filter(Boolean);
      if (options.length < 2 || options.length > 30 || options.some((o) => o.length > 200) || new Set(options).size !== options.length) {
        return { error: "Select questions need 2–30 different choices (up to 200 characters each)." };
      }
    }
    ids.add(q.id);
    questions.push({ id: q.id, type: q.type, label: q.label.trim(), help_text: q.help_text.trim(), required: q.required, options });
  }
  return { questions };
}

export type ParsedAnswer = { question: ApplicationQuestion; values: string[]; file?: File };
export function parseApplicationAnswers(questions: ApplicationQuestion[], form: FormData):
  { answers: ParsedAnswer[]; error?: never; fieldErrors?: never } | { error: string; fieldErrors: Record<string, string>; answers?: never } {
  const answers: ParsedAnswer[] = [];
  const fieldErrors: Record<string, string> = {};
  const resume = form.get("resume");
  let bytes = resume instanceof File ? resume.size : 0;
  for (const question of questions) {
    const entries = form.getAll(`question_${question.id}`);
    let values: string[] = [];
    let file: File | undefined;
    let error: string | undefined;
    if (question.type === "file") {
      file = entries.find((e): e is File => e instanceof File && e.size > 0);
      if (entries.length > 1 || entries.some((e) => typeof e === "string")) error = "Choose one file.";
      if (file) { bytes += file.size; error = checkResume(file.name, file.size)?.replace(/^Resume\b/, "File") ?? error; }
    } else {
      if (entries.some((e) => typeof e !== "string")) error = "Enter a text answer.";
      values = entries.filter((e): e is string => typeof e === "string").map((e) => e.trim()).filter(Boolean);
      if (question.type !== "multi_select" && entries.length > 1) error = "Enter one answer.";
      if (values.some((v) => v.length > (question.type === "short_text" ? 500 : 10000))) error = "This answer is too long.";
      const choices = question.type === "yes_no" ? ["Yes", "No"] : question.options;
      if (["yes_no", "single_select", "multi_select"].includes(question.type)
        && (values.some((v) => !choices.includes(v)) || new Set(values).size !== values.length || values.length > 30)) error = "Choose from the listed options.";
    }
    if (question.required && !file && !values.length) error = "Please answer this question.";
    if (error) fieldErrors[question.id] = error;
    if (file || values.length) answers.push({ question, values, file });
  }
  if (bytes > resumeMaxBytes()) return { error: `Keep all uploaded files together under ${resumeSizeLabel()}, including your resume.`, fieldErrors };
  if (Object.keys(fieldErrors).length) return { error: "Please check the highlighted application questions.", fieldErrors };
  return { answers };
}
