import Link from "next/link";
import { loadCareersBrandingView } from "@/lib/careers-branding";

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const branding = await loadCareersBrandingView();
  return (
    <div
      className="careers-public mx-auto max-w-2xl px-4 py-6 sm:px-6 md:py-12"
      style={{ ["--accent" as string]: branding.accent }}
    >
      <a href="#careers-main" className="careers-skip">
        Skip to content
      </a>
      <header className="mb-8">
        <Link href="/careers" className="inline-flex items-center gap-3 text-lg font-semibold tracking-tight">
          {branding.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- branding logo from storage API
            <img src={branding.logoUrl} alt="" className="max-h-10 max-w-[10rem] object-contain" />
          ) : null}
          <span>{branding.companyName}</span>
        </Link>
      </header>
      <main id="careers-main">{children}</main>
    </div>
  );
}
