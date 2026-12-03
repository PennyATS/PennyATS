"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, type FormAction } from "@/components/form";
import type { Permission } from "@/lib/permissions";
import { describeAccess, PERMISSION_GROUP_LIST, PERMISSION_INFO, ROLE_DESCRIPTION_MAX, ROLE_NAME_MAX } from "@/lib/role-rules";

/**
 * The custom role form (#99): name, description, and permissions as grouped checkboxes, with a
 * live "what can this role see" preview. Permissions the editor does not hold are shown but
 * disabled, so nobody can hand out more access than they have (the server checks it again).
 */
export function RoleEditor({
  action,
  initial,
  grantable,
  submitLabel,
}: {
  action: FormAction;
  initial: { name: string; description: string; permissions: readonly Permission[] };
  grantable: readonly Permission[];
  submitLabel: string;
}) {
  const [selected, setSelected] = useState<Set<Permission>>(() => new Set(initial.permissions));
  const toggle = (p: Permission, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(p);
      else next.delete(p);
      return next;
    });
  const preview = describeAccess([...selected]);

  return (
    <ActionForm action={action} resetKey={JSON.stringify(initial)} className="grid max-w-5xl gap-6 lg:grid-cols-[1fr_18rem]">
      <div className="space-y-5">
        <div>
          <label className="label" htmlFor="role-name">Name</label>
          <input id="role-name" name="name" className="input" required maxLength={ROLE_NAME_MAX} defaultValue={initial.name} />
        </div>
        <div>
          <label className="label" htmlFor="role-description">Description</label>
          <textarea id="role-description" name="description" className="input" rows={2} maxLength={ROLE_DESCRIPTION_MAX} defaultValue={initial.description} />
        </div>
        {PERMISSION_GROUP_LIST.map(([group, perms]) => (
          <fieldset key={group} className="card space-y-2">
            <legend className="px-1 text-sm font-semibold">{group}</legend>
            {perms.map((p) => {
              const allowed = grantable.includes(p) || initial.permissions.includes(p);
              return (
                <label key={p} className={`flex items-start gap-2 text-sm ${allowed ? "" : "opacity-60"}`}>
                  <input
                    type="checkbox"
                    name="permissions"
                    value={p}
                    className="mt-1"
                    checked={selected.has(p)}
                    disabled={!allowed}
                    onChange={(e) => toggle(p, e.target.checked)}
                  />
                  <span>
                    <span className="font-medium">{PERMISSION_INFO[p].label}</span>
                    <span className="muted block">
                      {PERMISSION_INFO[p].help}
                      {!allowed && " You don't have this permission, so you can't grant it."}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        ))}
        <SubmitButton>{submitLabel}</SubmitButton>
      </div>
      <aside aria-live="polite" className="card h-fit space-y-2 text-sm lg:sticky lg:top-4">
        <h2 className="font-semibold">What this role can see and do</h2>
        <ul className="list-disc space-y-1 pl-4">
          {preview.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="muted text-xs">{selected.size} permission{selected.size === 1 ? "" : "s"}. Changes apply to everyone in the role on their next page load.</p>
      </aside>
    </ActionForm>
  );
}
