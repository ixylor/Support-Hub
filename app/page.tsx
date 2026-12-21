import Link from "next/link";
import { headers } from "next/headers";
import { ImeldLogo } from "@/components/brand/imeld-logo";
import { auth } from "@/lib/auth/server";
import { REQUEST_UNAVAILABLE } from "@/lib/public-requests/fields";
import { getWebFormMailbox } from "@/lib/public-requests/mailbox";
import { createRequestToken } from "@/lib/public-requests/timing";
import { SupportRequestForm } from "./support-request-form";

export default async function Home() {
  const requestHeaders = await headers();
  const [session, mailbox] = await Promise.all([
    auth.api.getSession({ headers: requestHeaders }),
    getWebFormMailbox(),
  ]);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-12 sm:px-8">
      <header className="flex min-h-20 items-center justify-between gap-4 border-b">
        <ImeldLogo className="h-7 w-auto" />
        <Link href={session ? "/dashboard" : "/login"} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">
          {session ? "Go to dashboard" : "Team sign in"}
        </Link>
      </header>
      <main className="mt-8 grid min-w-0 gap-8 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] md:gap-x-12">
        <div className="space-y-3 md:col-span-2">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Imeld Support</h1>
          <p>Use this page to get help with your Imeld account or report an issue.</p>
          <p>Email us at <a href="mailto:support@imeld.ai" className="font-medium underline underline-offset-4">support@imeld.ai</a> or send your issue below.</p>
        </div>
        <section aria-labelledby="submit-issue" className="min-w-0 rounded-xl border bg-card p-4 sm:p-6">
          <h2 id="submit-issue" className="mb-4 text-xl font-semibold">Submit an issue</h2>
          {mailbox ? <SupportRequestForm token={createRequestToken()} /> : <p role="status">{REQUEST_UNAVAILABLE}</p>}
        </section>
        <aside aria-labelledby="what-helps" className="min-w-0 border-t pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
          <h2 id="what-helps" className="mb-3 text-lg font-semibold">What helps us</h2>
          <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
            <li>The email you use to sign in to Imeld</li>
            <li>Your organisation</li>
            <li>What you were doing when the issue occurred</li>
            <li>Your browser. We support Chrome, Edge, and Safari. Firefox is unsupported.</li>
            <li>Screenshots by email if needed</li>
          </ul>
        </aside>
      </main>
    </div>
  );
}
