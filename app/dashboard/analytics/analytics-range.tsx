"use client";

import { useRouter } from "next/navigation";

export function AnalyticsRange({ value }: { value: string }) {
  const router = useRouter();
  return (
    <select aria-label="Date range" value={value} className="min-h-11 rounded-md border bg-background px-3 text-sm"
      onChange={(event) => router.push("/dashboard/analytics?range=" + event.target.value, { scroll: false })}>
      <option value="all">All time</option>
      <option value="7">Past 7 days</option>
      <option value="30">Past 30 days</option>
      <option value="90">Past 90 days</option>
    </select>
  );
}
