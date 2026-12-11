import { requireUser } from "@/lib/auth";
import { loadJob } from "@/lib/loaders";
import { addCandidateAction } from "../../../candidates/actions";
import { AddCandidateForm } from "./add-candidate-form";

export default async function AddCandidatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser("candidates.create");
  const { job } = await loadJob(user, id);

  return (
    <>
      <h2 className="mb-1 text-xl font-semibold tracking-tight">Add candidate</h2>
      <p className="muted mb-6 text-sm">
        If someone with this email already exists, they&apos;re added to this job instead of duplicated.
      </p>
      <AddCandidateForm action={addCandidateAction.bind(null, job.id)} jobTitle={job.title} />
    </>
  );
}
