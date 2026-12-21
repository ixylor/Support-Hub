import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { CoBrand } from "@/components/branding/co-brand";
import { buttonVariants } from "@/components/ui/button";
import { auth } from "@/lib/auth/server";

export default async function Home() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session) redirect("/dashboard");

  return (
    <main className="grid min-h-svh place-items-center px-4 py-8">
      <div className="flex w-full max-w-sm flex-col items-start gap-5">
        <CoBrand />
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold">Imeld support workspace</h1>
          <p className="text-sm text-muted-foreground">Sign in to review tickets and respond to customers.</p>
        </div>
        <Link href="/login" className={buttonVariants({ className: "min-h-11" })}>Sign in</Link>
      </div>
    </main>
  );
}
