import Link from "next/link";
import { ActionForm, Field, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { BRAND } from "@/lib/brand";
import { checkAccentContrast, loadCareersBrandingView } from "@/lib/careers-branding";
import { removeLogoAction, saveBrandingAction, uploadLogoAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function BrandingSettingsPage() {
  await requireUser("settings.manage");
  const branding = await loadCareersBrandingView();
  const contrast = checkAccentContrast(branding.accent);

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold tracking-tight">Careers branding</h1>
      <p className="muted mt-1 text-sm">
        Company name, accent color, and logo for the public{" "}
        <Link href="/careers" className="link">
          careers page
        </Link>
        . The company name is also used in email templates.
      </p>

      <section className="card mt-6 space-y-4 text-sm">
        <h2 className="font-semibold">Name and accent</h2>
        <ActionForm
          action={saveBrandingAction}
          resetKey={`${branding.companyName}:${branding.accent}`}
          className="space-y-3"
        >
          <Field
            label="Company name"
            name="companyName"
            defaultValue={branding.companyName === BRAND.name ? "" : branding.companyName}
            placeholder={BRAND.name}
          />
          <div>
            <label htmlFor="accent" className="label">
              Accent color
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                id="accent"
                name="accent"
                type="color"
                defaultValue={branding.accent}
                className="h-10 w-14 cursor-pointer rounded border border-[var(--border)] bg-[var(--surface)] p-1"
              />
              <span className="font-mono text-sm tabular-nums">{branding.accent}</span>
            </div>
            <p className={`mt-2 text-sm ${contrast.ok ? "muted" : "error"}`}>{contrast.message}</p>
            <p className="muted mt-1 text-xs">
              Checked against white backgrounds and white button text (WCAG AA, 4.5:1).
            </p>
          </div>
          <SubmitButton variant="secondary">Save branding</SubmitButton>
        </ActionForm>
      </section>

      <section className="card mt-6 space-y-4 text-sm">
        <h2 className="font-semibold">Logo</h2>
        <p className="muted">Optional. PNG, JPEG, WebP, or GIF up to 512 KB. Shown at the top of careers pages.</p>
        {branding.logoUrl && (
          <div className="flex flex-wrap items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- logo is served from our API route */}
            <img src={branding.logoUrl} alt="" className="max-h-16 max-w-[12rem] object-contain" />
            <form action={removeLogoAction}>
              <button type="submit" className="btn btn-secondary">
                Remove logo
              </button>
            </form>
          </div>
        )}
        <ActionForm action={uploadLogoAction} className="space-y-3">
          <label className="label" htmlFor="logo">
            Upload logo
          </label>
          <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="input" />
          <SubmitButton variant="secondary">Upload logo</SubmitButton>
        </ActionForm>
      </section>
    </div>
  );
}
