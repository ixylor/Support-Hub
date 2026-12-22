import Link from "next/link";
import { headers } from "next/headers";
import { ImeldLogo } from "@/components/brand/imeld-logo";
import { SupportIllustration } from "@/components/brand/illustrations";
import { auth } from "@/lib/auth/server";
import { REQUEST_UNAVAILABLE } from "@/lib/public-requests/fields";
import { getWebFormMailbox } from "@/lib/public-requests/mailbox";
import { createRequestToken } from "@/lib/public-requests/timing";
import { SupportRequestForm } from "./support-request-form";

function WhatHelps({ className }: { className: string }) {
  return (
    <aside className={className}>
      <h2 className="mb-2 font-heading text-lg font-bold">What helps us</h2>
      <ul className="flex max-w-[46ch] list-disc flex-col gap-1.5 pl-5 leading-relaxed">
        <li>The email you use to sign in to Imeld</li>
        <li>What you were doing when it happened</li>
        <li>Your browser. We support Chrome, Edge and Safari, but not Firefox.</li>
      </ul>
    </aside>
  );
}

export default async function Home() {
  const requestHeaders = await headers();
  const [session, mailbox] = await Promise.all([
    auth.api.getSession({ headers: requestHeaders }),
    getWebFormMailbox(),
  ]);

  return (
    <main className="support-form grid min-h-svh min-w-0 min-[821px]:grid-cols-[minmax(0,3fr)_minmax(0,4fr)]">
      <section className="evergreen-rail min-w-0 bg-sidebar px-[clamp(20px,4.5vw,64px)] pt-8 pb-6 text-sidebar-foreground min-[821px]:pb-12">
        <ImeldLogo className="h-8 w-auto" />
        <h1 className="mt-[clamp(28px,7vh,64px)] mb-4 max-w-[10ch] text-[clamp(38px,4.6vw,60px)] leading-none font-black tracking-[-0.035em]">
          Tell us what went wrong
        </h1>
        <p className="max-w-[40ch] text-lg leading-relaxed text-sidebar-muted">
          We reply by email. You can also write to <a href="mailto:support@imeld.ai" className="text-sidebar-foreground underline">support@imeld.ai</a>, which is the best way to send screenshots.
        </p>
        <SupportIllustration className="my-8 hidden w-full max-w-[460px] min-[821px]:block" />
        <WhatHelps className="hidden min-[821px]:block [&_ul]:text-sidebar-muted" />
      </section>
      <div className="min-w-0 px-[clamp(20px,5vw,72px)] pt-5 pb-12">
        <div className="mb-5 flex justify-end">
          <Link href={session ? "/dashboard" : "/login"} className="inline-flex min-h-11 items-center text-[15px] font-medium text-primary underline">
            {session ? "Go to dashboard" : "Team sign in"}
          </Link>
        </div>
        {mailbox ? <SupportRequestForm token={createRequestToken()} /> : <p role="status">{REQUEST_UNAVAILABLE}</p>}
        <WhatHelps className="mt-10 border-t pt-5 min-[821px]:hidden [&_ul]:text-muted-foreground" />
      </div>
    </main>
  );
}
