import { Skeleton } from "@/components/ui/skeleton";

function LoadingShell({
  label = "Loading workspace",
  children,
}: {
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="animate-in fade-in-0 duration-200">
      <span className="sr-only">{label}…</span>
      {children}
    </div>
  );
}

function PageHeadingSkeleton({ wide = false }: { wide?: boolean }) {
  return (
    <div className="space-y-2">
      <Skeleton className="h-3 w-16" />
      <Skeleton className={wide ? "h-9 w-64" : "h-8 w-40"} />
      <Skeleton className="h-4 w-72 max-w-full" />
    </div>
  );
}

export function DashboardLoadingSkeleton() {
  return (
    <LoadingShell label="Loading dashboard">
      <div className="mx-auto w-full max-w-6xl space-y-8">
        <section className="relative overflow-hidden rounded-2xl border bg-card px-5 py-8 sm:px-8 sm:py-10">
          <Skeleton className="mb-5 h-5 w-28" />
          <Skeleton className="h-10 w-full max-w-2xl" />
          <Skeleton className="mt-3 h-5 w-full max-w-xl" />
          <Skeleton className="mt-2 h-5 w-4/5 max-w-lg" />
        </section>
        <Skeleton className="h-20 w-full rounded-xl" />
        <section className="space-y-4">
          <div className="space-y-2">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-4 w-56" />
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="rounded-xl border bg-card p-5">
                <div className="mb-8 flex items-center justify-between">
                  <Skeleton className="size-10 rounded-lg" />
                  <Skeleton className="size-4 rounded-full" />
                </div>
                <Skeleton className="h-5 w-32" />
                <Skeleton className="mt-2 h-4 w-full" />
              </div>
            ))}
          </div>
        </section>
      </div>
    </LoadingShell>
  );
}

export function TicketDetailLoadingSkeleton() {
  return (
    <LoadingShell label="Loading ticket">
      <div className="grid gap-3 border-b px-4 py-4 md:px-8">
        <div className="flex gap-2">
          <Skeleton className="h-9 w-24 rounded-lg" />
          <Skeleton className="h-9 w-32 rounded-lg" />
        </div>
        <Skeleton className="h-8 w-full max-w-md" />
        <Skeleton className="h-8 w-32 rounded-lg" />
      </div>
      <div className="grid gap-4 px-4 py-5 md:px-8">
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="grid gap-2">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-28" />
          </div>
        </div>
        <Skeleton className="h-4 w-full max-w-xl" />
        <Skeleton className="h-4 w-3/4 max-w-md" />
      </div>
    </LoadingShell>
  );
}

export function SettingsLoadingSkeleton() {
  return (
    <LoadingShell label="Loading settings">
      <div className="mx-auto w-full max-w-3xl space-y-8">
        <PageHeadingSkeleton wide />
        <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6">
          <div className="space-y-2">
            <Skeleton className="h-6 w-36" />
            <Skeleton className="h-4 w-full max-w-lg" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="space-y-2">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-10 w-full" />
              </div>
            ))}
          </div>
          <Skeleton className="h-10 w-28" />
        </section>
        <section className="rounded-xl border bg-card p-5 sm:p-6">
          <Skeleton className="h-6 w-44" />
          <div className="mt-5 space-y-3">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}
          </div>
        </section>
      </div>
    </LoadingShell>
  );
}

export function SetupLoadingSkeleton() {
  return (
    <LoadingShell label="Loading setup checklist">
      <div className="mx-auto w-full max-w-3xl space-y-6">
        <PageHeadingSkeleton wide />
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="flex items-start justify-between gap-4 border-b p-5 sm:p-6">
            <div className="space-y-2">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-4 w-48" />
            </div>
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <div className="divide-y">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="flex items-center gap-4 p-5">
                <Skeleton className="size-10 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-4 w-full max-w-md" />
                </div>
                <Skeleton className="hidden h-4 w-24 sm:block" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </LoadingShell>
  );
}
