"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const REFRESH_INTERVAL_MS = 15_000;

export function LiveTicketRefresh() {
  const router = useRouter();

  useEffect(() => {
    const refreshWhenVisible = () => {
      const editing = document.querySelector(
        '[data-pause-ticket-refresh], [data-slot="popover-content"][data-open], [data-slot="dialog-content"][data-open], [data-slot="sheet-content"][data-open], [data-slot="alert-dialog-content"][data-open], [data-slot="select-content"][data-open]'
      );
      if (document.visibilityState === "visible" && !editing) router.refresh();
    };

    const interval = window.setInterval(refreshWhenVisible, REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", refreshWhenVisible);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [router]);

  return null;
}

