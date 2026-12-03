import { ActionForm, SubmitButton, type FormAction } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { reasonGroupsText } from "@/lib/org-lists";
import { getOrgLists } from "@/lib/org-lists-data";
import { saveListAction, saveReasonsAction } from "./actions";

function ListForm({ id, title, help, value, rows, action, button }: { id: string; title: string; help: string; value: string; rows: number; action: FormAction; button: string }) {
  return (
    <section aria-labelledby={`${id}-title`} className="mt-8 max-w-2xl">
      <h2 id={`${id}-title`} className="text-lg font-semibold">{title}</h2>
      <p id={`${id}-help`} className="muted mt-1 text-sm">{help}</p>
      <ActionForm action={action} resetKey={value} className="card mt-3 space-y-3">
        <label className="sr-only" htmlFor={id}>{title}</label>
        <textarea id={id} name="value" rows={rows} defaultValue={value} className="input font-mono text-sm" aria-describedby={`${id}-help`} />
        <SubmitButton>{button}</SubmitButton>
      </ActionForm>
    </section>
  );
}

export default async function OrganizationSettingsPage() {
  await requireUser("settings.manage");
  const lists = await getOrgLists();
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Organization</h1>
      <p className="muted mt-1 max-w-2xl text-sm">Lists used across the workspace. One item per line. Changes apply right away and don&apos;t rewrite past records.</p>
      <ListForm
        id="rejection-reasons"
        title="Rejection reasons"
        help={'Offered when someone rejects a candidate, and grouped in reports. Start a line with "#" to begin a group. Removing a reason keeps it on past rejections.'}
        value={reasonGroupsText(lists.rejectionReasons)}
        rows={14}
        action={saveReasonsAction}
        button="Save rejection reasons"
      />
      <ListForm
        id="default-stages"
        title="Default pipeline stages"
        help="The stages a new job starts with, in order. Each job's stages can still be changed on its own settings page. Existing jobs are not changed."
        value={lists.defaultStages.join("\n")}
        rows={7}
        action={saveListAction.bind(null, "defaultStages")}
        button="Save default stages"
      />
      <ListForm
        id="departments"
        title="Departments"
        help="Suggested in the job form's Department field. Leave empty to type freely."
        value={lists.departments.join("\n")}
        rows={6}
        action={saveListAction.bind(null, "departments")}
        button="Save departments"
      />
      <ListForm
        id="locations"
        title="Locations"
        help="Suggested in the job form's Location field, for example Remote (US) or Berlin. Leave empty to type freely."
        value={lists.locations.join("\n")}
        rows={6}
        action={saveListAction.bind(null, "locations")}
        button="Save locations"
      />
    </>
  );
}
