# Public careers page

PennyATS serves open, non-confidential jobs at `/careers` and each role at `/careers/{slug}` with an apply form. No candidate account is required.

The most common question is where that page should live. This guide covers three setups, each exercised by an automated test (see [What is tested](#what-is-tested)):

| Setup | Candidates see | Staff sign in at | Use it when |
| --- | --- | --- | --- |
| [A. Path on your main site](#a-careers-on-your-main-site-acmecomcareers) | `acme.com/careers` | `ats.acme.com` | You control a proxy in front of `acme.com` and want careers to rank under your main domain. |
| [B. Careers subdomain](#b-careers-on-its-own-subdomain-careersacmecom) | `careers.acme.com/careers` | `ats.acme.com` | Your main site cannot forward a path to another server (see [limits](#limits-of-site-builders)). |
| [C. One hostname](#c-one-hostname) | `ats.acme.com/careers` | `ats.acme.com` | You want the simplest setup, or you are evaluating. |

## The two addresses

PennyATS has two settings:

- **`APP_URL`** is the staff origin: where people sign in. Invite links, password reset links, notifications, the Google Calendar callback, and the Secure flag on the login cookie use it.
- **`PUBLIC_CAREERS_URL`** is the public origin: where candidates see careers pages. JobPosting data, canonical tags, the sitemap, and every link a candidate opens (scheduling and availability links, email confirmation links) use it.

If you leave `PUBLIC_CAREERS_URL` unset it is the same as `APP_URL`, and PennyATS behaves as a single-origin install (setup C). Both must be origins only: `https://ats.acme.com`, not `https://ats.acme.com/app` and not `https://acme.com/careers`. PennyATS adds the paths itself. A bad value stops startup with a message that says which setting is wrong. Plain `http://` works but is flagged on the [domain check page](#domain-check-page); use `https://` in production.

When the two origins differ, PennyATS enforces the split by host:

- The **public origin** answers only `/careers/**`, `robots.txt`, the careers JavaScript and CSS, and the health probes. Everything else (`/login`, `/jobs`, `/admin`, `/api/v1/*`, settings) is `404`, even if your proxy forwards it. A request whose host is not one of your two origins is treated as public, so a proxy mistake fails closed. The consequence: with two origins, open the signed-in app only at `APP_URL`. Reaching it by IP address or `localhost` gives the public rules (the health probes `/api/live`, `/api/health`, and `/api/ready` still answer).
- A request counts as public if either its `Host` or its `X-Forwarded-Host` header names the public host. A client cannot talk its way onto staff pages by adding a header.
- Writes (the apply form and the other careers `POST`s) are refused with `403` unless their `Origin` header is the public origin, so another site cannot post to your careers page.
- The staff session cookie is host-only (no `Domain`), is never read on the public origin, and the careers pages and apply form set no cookies on the public origin.
- The **staff origin** sends `X-Robots-Tag: noindex` and a `robots.txt` that disallows everything. The public origin allows `/careers` and lists open, non-confidential jobs in `/careers/sitemap.xml`.
- Candidate token pages (scheduling and availability links, email confirmation) are served under `/careers/book/…`, `/careers/availability/…`, and `/careers/verify-email/…` when the origins differ, so forwarding `/careers*` is enough. Links already sent from a single-origin install keep working on the staff origin.

## A. Careers on your main site (`acme.com/careers`)

You need: your main site's reverse proxy (or CDN rule) in front of `acme.com`, and a second hostname for the ATS.

1. **DNS.** Point `ats.acme.com` (an `A` or `AAAA` record, or a `CNAME`) at the server that runs PennyATS, with TLS from your proxy or host. `acme.com` keeps pointing at your main site.
2. **Settings** in the repo-root `.env` (Docker Compose passes them through):

   ```
   APP_URL=https://ats.acme.com
   PUBLIC_CAREERS_URL=https://acme.com
   ```

3. **Forward `/careers*` from `acme.com` to PennyATS** and nothing else. The proxy must send four things to PennyATS: the visitor's `Host` (or the same name in `X-Forwarded-Host`), `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For` (rate limits on the apply form use it). It must also allow request bodies at least as large as the resume limit, plus a little. Set the body limit to 8 MB.

   Caddy, tested:

   ```caddy tested
   handle /careers* {
     reverse_proxy 127.0.0.1:3000
   }
   ```

   Caddy sets `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For` for you and has no body limit by default.

   Nginx, tested:

   ```nginx tested
   client_max_body_size 8m;

   location /careers {
     proxy_pass http://127.0.0.1:3000;
     proxy_http_version 1.1;
     proxy_set_header Host $http_host;
     proxy_set_header X-Forwarded-Host $http_host;
     proxy_set_header X-Forwarded-Proto $scheme;
     proxy_set_header X-Forwarded-For $remote_addr;
   }
   ```

   Nginx's default body limit is 1 MB, which would reject any apply with a resume; that is why `client_max_body_size` is there. The `location /careers` prefix also matches `/careers-assets`, which is intended (next step). Overwrite `X-Forwarded-Host` as shown instead of passing the visitor's own value through.

4. **If `acme.com` is itself a Next.js site**, its `/_next` and `/api` routes would collide with PennyATS's if both served pages from the same host. Build PennyATS with `CAREERS_ASSET_PREFIX=/careers-assets` (a Docker build argument in the Compose file, or an environment variable for `pnpm build`). Its JavaScript and CSS then load from `/careers-assets/_next/static/…`, which your `/careers*` rule already forwards, and your own `/_next` and `/api` are untouched. The prefix is fixed at build time. If your main site is not a Next.js app you can skip this step.
5. **Search engines.** Your main site owns `acme.com/robots.txt`. Add this line to it so crawlers find the job list:

   ```
   Sitemap: https://acme.com/careers/sitemap.xml
   ```

6. Open **Settings → Domain** on `https://ats.acme.com` and fix anything it flags.

The branding logo is served at `/careers/branding/logo`, so it is forwarded with the rest.

## B. Careers on its own subdomain (`careers.acme.com`)

Use this when your main site cannot forward a path. Candidates see `https://careers.acme.com/careers` (opening `https://careers.acme.com/` redirects there).

1. **DNS.** Point `careers.acme.com` and `ats.acme.com` at the server that runs PennyATS.
2. **Settings:**

   ```
   APP_URL=https://ats.acme.com
   PUBLIC_CAREERS_URL=https://careers.acme.com
   ```

3. **Proxy both hostnames to PennyATS, keeping the visitor's `Host`.** You can forward every path: PennyATS answers `404` for anything that is not careers on `careers.acme.com`.

   Caddy:

   ```caddy
   careers.acme.com, ats.acme.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

   Caddy keeps the visitor's `Host` header by default. With another proxy, make sure `Host` (or `X-Forwarded-Host`) carries the name the visitor used.

No asset prefix is needed: the careers host is only PennyATS.

## C. One hostname

Set only `APP_URL=https://ats.acme.com`. Careers is at `https://ats.acme.com/careers`, links and the sign-in page share that host, and there is nothing else to configure. This is how earlier versions of PennyATS behaved and it is unchanged. Link to `/careers` from your company site.

`robots.txt` allows `/careers` and disallows everything else, and `/careers/sitemap.xml` lists open jobs.

## Domain check page

**Settings → Domain** (admins) shows both origins, the asset prefix, the links PennyATS will generate (including a sample JobPosting URL), and the headers your proxy actually sends for the page you are viewing: `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For`. It warns about plain `http` origins, opening the app on a hostname that is not `APP_URL`, a missing `X-Forwarded-Proto` or `X-Forwarded-For`, and a missing asset prefix. Open it through your staff address after any proxy change.

## Email from your domain

Invites, password resets, and candidate emails are sent through the SMTP server in **Settings → Email** using `SMTP_FROM`. Messages sent as `jobs@acme.com` should pass the checks receiving servers apply to your domain:

- **SPF.** A `TXT` record on `acme.com` that includes your email provider, for example `v=spf1 include:_spf.your-provider.example ~all`. Use the exact include your provider gives you, and keep one SPF record per domain.
- **DKIM.** Your provider gives you one or more `CNAME` or `TXT` records to publish; once they verify, it signs outgoing mail.
- **DMARC.** A `TXT` record at `_dmarc.acme.com`. Start with `v=DMARC1; p=none; rua=mailto:dmarc@acme.com` to collect reports, then move to `quarantine` once legitimate mail passes.

These are DNS settings at your provider; PennyATS does not check them.

## What to restrict at the proxy

- Forward `/careers*` only (setup A). PennyATS would answer `404` for the rest, but the main site should never depend on that.
- Keep Postgres, and the app's own port, off the public internet. Only the proxy should reach `127.0.0.1:3000`.
- Overwrite `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For` rather than appending to what the visitor sent, unless the proxy sits behind another trusted one.
- Do not cache `POST` requests to `/careers/*`.

PennyATS sets `Strict-Transport-Security` when the origin that answered is `https`, with `includeSubDomains` on the staff origin only, and a `Content-Security-Policy` with `frame-ancestors 'none'` (careers pages cannot be embedded in an iframe). The apply form is limited to 5 applications per hour per address, and the apply-start counter to 60 per hour. Limits are counted in memory per server process.

## Limits of site builders

Setup A needs a place in front of `acme.com` where you can send one path to a different server. Some website builders host only their own pages and have no such rule. If yours has none, use setup B, or put a proxy (a CDN you control, or your own server) in front of the site and use setup A. This guide was tested with Caddy and Nginx as that proxy; it was not tested against any particular CDN or builder.

## Not tested

These are not described here because no test covers them: Cloudflare rules or Workers, Vercel rewrites, other CDNs and hosted proxies, running two copies of PennyATS against one database for two hostnames, and embedding careers in an iframe (not supported: iframes hurt SEO and are blocked by `frame-ancestors`). The self-booking page (`/careers/book/…`, which needs a connected Google Calendar) and the email-confirmation page (`/careers/verify-email/…`) are served by the same rewrite as the availability page that is tested, and their link builders have unit tests, but they are not opened through the proxy in a browser. Email delivery itself (SPF, DKIM, DMARC) is DNS configuration at your provider and is not checked by any test.

## What is tested

`apps/web/tests/integration/origins.spec.ts` runs a stub main site (Caddy, and Nginx in CI) at `acme.test` that forwards only `/careers*`, with the staff app at `ats.acme.test`. It checks that a candidate can browse, open a job, and apply; that JobPosting data, canonical tags, and the sitemap use the public origin; that careers JavaScript loads from the asset prefix while the stub site keeps its own `/_next` and `/api`; that `/login`, `/jobs`, `/admin`, and `/api/v1/*` are `404` on the public origin, including with spoofed or missing forwarding headers and through a proxy that forwards every path; that cross-site `POST`s get `403`; that invites and password resets point at the staff origin and the staff cookie is host-only and ignored on the public origin; and that a scheduling link uses the public origin and opens through the proxy. The proxy snippets above are checked against the fixtures those tests run (`docs-careers.test.ts`). Setup B relies on the same host rules: the tests send the public and staff `Host` values straight to the app, as a proxy that keeps the visitor's `Host` does. Single-origin installs are covered by the rest of the integration suite, which runs with `APP_URL` alone.

Run it with `pnpm test:integration origins.spec.ts` (needs Caddy on the path, or `CADDY_BIN`; set `NGINX_BIN` and `ORIGINS_PROXIES=caddy,nginx` to include Nginx).

## Branding

Admins set company name, accent color, and an optional logo under **Admin → Careers branding** (#25). The accent is checked for WCAG AA contrast (4.5:1) both as link text on white and as a button background with white text; colors that fail are rejected. The logo is stored with other uploads and served at `/careers/branding/logo`.

## JobPosting structured data

Each public job page emits [schema.org `JobPosting`](https://schema.org/JobPosting) JSON-LD (title, description, `datePosted`, hiring organization, location or remote signals, employment type, and public pay when shown), with the job's `url` on the public origin, and a canonical link to the same address. Google can use it for [job search rich results](https://developers.google.com/search/docs/appearance/structured-data/job-posting). After deploy, paste a live job URL into [Google's Rich Results Test](https://search.google.com/test/rich-results) to validate.

The company name comes from Careers branding / Email settings (the same value used in email templates). If unset, it falls back to the product name.

## Apply completion funnel

Each public job page records anonymous counts: **views** (page load), **starts** (first focus on the apply form), and **submits** (successful application). No candidate details are stored. Admins and recruiters see the funnel on **Reports** (table `apply`, also available through the API and MCP).

## Where applicants came from

Add `?source=linkedin` (or `utm_source`, or `ref`) to any job link and the application is recorded with the source "Careers page (linkedin)", so **Reports → Sources** separates channels. Values are cut to 40 plain lowercase characters. A link without one records "Careers page".

## Mobile and accessibility

The public careers layout is mobile-first: full-width job cards, 16px inputs (so iOS does not zoom on focus), at least 44px-tall controls, a skip link into the main content, labeled fields with a required-field hint, fieldsets for details and resume, and a focused error alert when validation fails. An axe audit with the WCAG 2.2 AA rule tags runs on the list and apply pages at phone and desktop widths in the integration suite (`careers-source-a11y.spec.ts`); Playwright also covers phone and desktop apply flows in `apps/web/tests/integration/zz-careers-apply.spec.ts`. For a WCAG 2.2 AA pass on a deployment, run [axe DevTools](https://www.deque.com/axe/devtools/) or [WAVE](https://wave.webaim.org/) against `/careers` and a job apply page after you set company branding and a privacy notice.

## Checklist

1. Choose a setup above and set `APP_URL` (and `PUBLIC_CAREERS_URL` for A or B) to `https://` origins with no path.
2. Open **Settings → Domain** and clear every warning.
3. Open a job (status Open, not confidential) and confirm `/careers/{slug}` loads on the public origin, and that `/login` there is a `404` (A and B).
4. Validate JobPosting JSON-LD with the Rich Results Test.
5. Confirm the apply form posts successfully, with a resume near the size limit.
6. After a few test applies, confirm **Reports → Careers apply funnel** shows views, starts, and submits.
7. Spot-check the apply form on a phone and with a keyboard (Tab order, skip link, error focus).

## Custom application questions

In **Jobs > Edit job > Application questions**, add short text, long text, yes/no, single-select, multi-select or file questions. Set the label, help text, required flag and order. Copying from an accessible job replaces the current definitions; review them before publishing. Submitted answers keep a snapshot, so editing or removing a question does not rewrite history.

The server validates required questions and allowed choices. Short answers allow 500 characters, long answers 10,000; jobs allow 20 questions. File answers use the resume extension/content validation, scanner and encrypted private storage. All uploaded files together, including the resume, are limited to 5 MB (the demo has its smaller upload limit). Rejected or unused files are removed. Downloads require access to the answer's application/job and use attachment/no-sniff headers.

Answers appear under each application on the candidate profile, in candidate privacy exports, and in application/candidate detail reads through REST and MCP. Workspace format 1.2 includes question definitions and answer snapshots; file bytes are backed up separately, like resumes. Deleting a candidate cascades to answer rows and removes referenced files; merging candidates preserves both answer sets. Storage garbage collection retains referenced attachments.

Questions never rank or reject applicants. No AI key or SMTP setup is needed. Do not use these recruiter-visible questions for voluntary demographic collection; use the separate EEO survey.
