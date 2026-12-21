"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RiMoreLine } from "@remixicon/react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ResponsiveList } from "@/components/dashboard/responsive-list";
import { PageHeader } from "@/components/dashboard/page-header";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LocalTime } from "../tickets/local-time";
import { RowActions as ActionsMenu } from "@/components/dashboard/row-actions";
import { SearchBox } from "./search-box";
import { ArticleDialog } from "./article-dialog";

interface EntryView {
  id: string;
  title: string;
  sourceType: string;
  tags: string[];
  status: string;
  errorMessage: string | null;
  chunkCount: number;
  updatedAt: string;
}

const STALE_THRESHOLD_MS = 15 * 60 * 1000;

const STATUS_VARIANTS: Record<string, "default" | "secondary" | "destructive"> = {
  ready: "default",
  pending: "secondary",
  processing: "secondary",
  failed: "destructive",
};

const STATUS_LABELS: Record<string, string> = {
  ready: "Ready",
  pending: "Pending",
  processing: "Processing",
  failed: "Failed",
};

function isStale(entry: EntryView): boolean {
  if (entry.status !== "processing") return false;
  return Date.now() - new Date(entry.updatedAt).getTime() > STALE_THRESHOLD_MS;
}

interface ViewContentState {
  open: boolean;
  loading: boolean;
  error: string | null;
  content: string | null;
}

const CLOSED_VIEW_CONTENT: ViewContentState = {
  open: false,
  loading: false,
  error: null,
  content: null,
};

// Base UI unmounts the menu popup when an item is clicked, so this dialog is
// rendered as a sibling of the menu and opened imperatively — nesting it in
// the menu content would tear it down at the moment it opens.
function ViewContentDialog({
  title,
  state,
  onOpenChange,
}: {
  title: string;
  state: ViewContentState;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ResponsiveDialog title={title} open={state.open} onOpenChange={onOpenChange}>
        {state.loading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : state.error ? (
          <p className="text-sm text-destructive">{state.error}</p>
        ) : (
          <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-sm">{state.content}</pre>
        )}
    </ResponsiveDialog>
  );
}

function RowActions({ entry }: { entry: EntryView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<ViewContentState>(CLOSED_VIEW_CONTENT);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const canRetry = entry.status === "failed" || isStale(entry);

  async function handleView() {
    setView({ open: true, loading: true, error: null, content: null });
    try {
      const response = await fetch(`/api/kb/entries/${entry.id}`);
      const payload = (await response.json()) as { content?: string; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Failed to load.");
      setView((prev) => ({ ...prev, loading: false, content: payload.content ?? "" }));
    } catch (err) {
      setView((prev) => ({ ...prev, loading: false, error: (err as Error).message }));
    }
  }

  async function handleRetry() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/kb/entries/${entry.id}/retry`, { method: "POST" });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Retry failed.");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/kb/entries/${entry.id}`, { method: "DELETE" });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Delete failed.");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" aria-label="Actions" disabled={busy}>
              <RiMoreLine />
            </Button>
          }
        />
        <DropdownMenuContent>
          {canRetry ? <DropdownMenuItem onClick={handleRetry}>Retry</DropdownMenuItem> : null}
          <DropdownMenuItem onClick={handleView}>View text</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ViewContentDialog
        title={entry.title}
        state={view}
        onOpenChange={(open) => setView((prev) => (open ? { ...prev, open } : CLOSED_VIEW_CONTENT))}
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete &ldquo;{entry.title}&rdquo;?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently removes the article and its indexed chunks. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={handleDelete} disabled={busy}>
            Delete article
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Toolbar({ canCreate, knownTags }: { canCreate: boolean; knownTags: string[] }) {
  if (canCreate) {
    return (
      <div className="flex gap-2">
        <ArticleDialog knownTags={knownTags} />
      </div>
    );
  }

  return (
    <div className="flex gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <span>
              <Button disabled>Add article</Button>
            </span>
          }
        />
        <TooltipContent>Configure a model provider before adding articles.</TooltipContent>
      </Tooltip>
    </div>
  );
}

export function DocumentList({
  entries,
  knownTags,
  canCreate,
}: {
  entries: EntryView[];
  knownTags: string[];
  canCreate: boolean;
}) {
  const [testing, setTesting] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Knowledge base" description="Manage the articles used to draft customer replies." action={
        <div className="flex items-center gap-2">
          <Toolbar canCreate={canCreate} knownTags={knownTags} />
          <ActionsMenu label="Knowledge base actions">
            <DropdownMenuItem onClick={() => setTesting(true)}>Test retrieval</DropdownMenuItem>
          </ActionsMenu>
        </div>
      } />
      <ResponsiveDialog title="Test retrieval" description="Check which articles match a customer question."
        open={testing} onOpenChange={setTesting}><SearchBox knownTags={knownTags} /></ResponsiveDialog>
      {!canCreate ? <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">Configure a model provider to add and index articles.</p> : null}

      {entries.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No articles yet</EmptyTitle>
            <EmptyDescription>
              Write a text article to start building the knowledge base.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ResponsiveList actions columns={[{ name: "Title", width: "28%" }, { name: "Tags" }, { name: "Status", width: "20%" }, { name: "Chunks", width: "12%" }, { name: "Updated", width: "20%" }]}
          rows={entries.map((entry) => {
            const title = <span title={entry.errorMessage || entry.title}>{entry.title}</span>;
            const tags = entry.tags.join(", ");
            const status = isStale(entry) ? "Processing (stalled)" : STATUS_LABELS[entry.status] ?? entry.status;
            return {
              id: entry.id, title, meta: <>{status}{tags ? " · " + tags : ""}</>,
              cells: [title, <span key="tags" title={tags}>{tags}</span>,
                <Badge key="status" variant={STATUS_VARIANTS[entry.status] ?? "secondary"}>{status}</Badge>,
                entry.chunkCount, <LocalTime key="updated" at={new Date(entry.updatedAt)} />],
              actions: <RowActions entry={entry} />,
            };
          })}
        />
      )}
    </div>
  );
}
