"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ImeldLogo } from "@/components/brand/imeld-logo";
import { SignInIllustration } from "@/components/brand/illustrations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { parseTicketNumber, ticketNumberPath } from "@/lib/tickets/reference";
import { signIn } from "@/lib/auth/client";

function GoogleSignInError() {
  const code = useSearchParams().get("error");
  if (code === null) return null;

  return (
    <p role="alert" className="text-sm text-destructive">
      {code === "signup_disabled"
        ? "No account exists for this Google address. Ask an admin to add you."
        : "Unable to sign in with Google."}
    </p>
  );
}

function LoginForm() {
  const number = parseTicketNumber(useSearchParams().get("ticket") ?? "");
  const destination = number === null ? "/dashboard" : ticketNumberPath(number);
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function handleEmailSignIn(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const result = await signIn.email({ email, password });
    if (result.error) {
      setError(result.error.message ?? "Unable to sign in.");
      return;
    }

    router.push(destination);
  }

  return (
    <main className="support-form grid min-h-svh content-start min-[821px]:grid-cols-[minmax(0,3fr)_minmax(0,4fr)] min-[821px]:content-stretch">
      <div className="evergreen-rail bg-sidebar px-[clamp(20px,4.5vw,64px)] py-8 text-sidebar-foreground">
        <ImeldLogo className="h-8 w-auto" />
        <h1 className="mt-[clamp(28px,7vh,64px)] text-[clamp(38px,4.6vw,60px)] leading-none font-black tracking-tight">Welcome back</h1>
        <p className="mt-4 text-lg text-sidebar-muted">Sign in to your support workspace.</p>
        <SignInIllustration className="my-8 hidden w-full max-w-[460px] min-[821px]:block" />
      </div>
      <div className="mx-auto flex w-full max-w-md flex-col gap-5 self-start px-5 py-10 min-[821px]:pt-[clamp(6rem,22vh,13rem)]">
        <form onSubmit={handleEmailSignIn} className="support-request">
          <FieldGroup className="gap-5">
            <Field className="gap-1.5">
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
            </Field>
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <Button type="submit" size="lg">Sign in</Button>
          </FieldGroup>
        </form>
        <Suspense fallback={null}>
          <GoogleSignInError />
        </Suspense>
        <Button type="button" variant="outline" size="lg" onClick={() => signIn.social({ provider: "google", callbackURL: destination, errorCallbackURL: number === null ? "/login" : "/login?ticket=" + number })}>
          Continue with Google
        </Button>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense fallback={null}><LoginForm /></Suspense>;
}
