"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { ResponsiveDialog } from "@/components/dashboard/responsive-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TagsInput } from "./tags-input";

export function ArticleDialog({ knownTags }: { knownTags: string[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<"write" | "upload" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setTitle("");
    setBody("");
    setTags([]);
    setError(null);
  }

  async function readFile(file?: File) {
    if (!file) return;
    setError(null);
    if (!/\.(md|txt)$/i.test(file.name) || file.size > 128 * 1024) {
      setError("Choose a text or Markdown file up to 128 KB.");
      return;
    }
    try {
      setBody(await file.text());
      setTitle(file.name.replace(/\.[^.]+$/, ""));
    } catch {
      setError("Could not read the file.");
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/kb/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, body, tags }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.status !== 201) {
        throw new Error(payload.error ?? "Failed to save article.");
      }
      reset();
      setMode(null);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button>Add article <ChevronDown /></Button>} />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => { reset(); setMode("write"); }}>Write article</DropdownMenuItem>
          <DropdownMenuItem onClick={() => { reset(); setMode("upload"); }}>Upload file</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ResponsiveDialog title={mode === "upload" ? "Upload file" : "Write article"} open={mode !== null}
        onOpenChange={(next) => { if (!next && !submitting) setMode(null); }}>
        {mode === "upload" ? <div className="grid gap-1">
          <Label htmlFor="article-file">Text or Markdown file</Label>
          <Input id="article-file" type="file" accept=".txt,.md" onChange={(event) => void readFile(event.target.files?.[0])} />
        </div> : null}
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="article-title">Title</Label>
            <Input id="article-title" value={title} onChange={(event) => setTitle(event.target.value)} />
          </div>

          <TagsInput value={tags} onChange={setTags} knownTags={knownTags} />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="article-body">Body</Label>
            <Textarea
              id="article-body"
              className="min-h-40"
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <DialogFooter>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving..." : "Save article"}
            </Button>
          </DialogFooter>
        </form>
      </ResponsiveDialog>
    </>
  );
}
