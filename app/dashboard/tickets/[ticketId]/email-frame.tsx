"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { emailDocument, EMAIL_STYLE, type PictureAction, type PictureResult } from "@/lib/mail/email-html";

type LinkBox = { href: string; label: string; left: number; top: number; width: number; height: number; first: boolean };

type Position = Pick<LinkBox, "left" | "top" | "width" | "height">;

export function EmailFrame({ markup, title, actions, pictures, retry }: {
  markup: string;
  title: string;
  actions: PictureAction[];
  pictures: ReadonlyMap<string, PictureResult>;
  retry: (id: string) => void;
}) {
  const measure = useRef<HTMLDivElement>(null);
  const pictureTrigger = useRef<HTMLButtonElement | null>(null);
  const [selected, setSelected] = useState<PictureAction | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [layout, setLayout] = useState({ height: 56, links: [] as LinkBox[], buttons: [] as { index: number; style: Position }[] });
  const picture = selected ? pictures.get(selected.id) : undefined;

  useLayoutEffect(() => {
    const host = measure.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = EMAIL_STYLE;
    const content = document.createElement("div");
    content.className = "email-body";
    content.innerHTML = markup;
    shadow.replaceChildren(style, content);

    // An opaque sandbox exposes neither document measurements nor popups.
    // Measure the same sanitized layout and place parent-owned links over it.
    function update() {
      const bounds = content.getBoundingClientRect();
      const position = (rect: DOMRect): Position => ({
        left: rect.left - bounds.left, top: rect.top - bounds.top,
        width: rect.width, height: rect.height,
      });
      const links = Array.from(content.querySelectorAll("a[href]")).flatMap((anchor) =>
        Array.from(anchor.getClientRects()).map((rect, index) => ({
          href: anchor.getAttribute("href")!,
          label: anchor.textContent?.trim() || anchor.querySelector("img")?.alt || "Open email link",
          ...position(rect), first: index === 0,
        })).filter((box) => box.width > 0 && box.height > 0)
      );
      const buttons = Array.from(content.querySelectorAll<HTMLElement>("[data-picture-action]")).flatMap((element) => {
        const style = position(element.getBoundingClientRect());
        return style.width > 0 && style.height > 0 ? [{ index: Number(element.dataset.pictureAction), style }] : [];
      });
      setLayout({ height: Math.ceil(bounds.height) + 1, links, buttons });
    }
    const observer = new ResizeObserver(update);
    observer.observe(content);
    content.addEventListener("load", update, true);
    content.addEventListener("error", update, true);
    update();
    return () => {
      observer.disconnect();
      content.removeEventListener("load", update, true);
      content.removeEventListener("error", update, true);
      shadow.replaceChildren();
    };
  }, [markup]);

  return (
    <div className="relative max-w-[72ch] overflow-hidden rounded-md border bg-white">
      <div ref={measure} aria-hidden="true" inert className="pointer-events-none invisible absolute inset-x-0 top-0" />
      <iframe title={title} sandbox="" srcDoc={emailDocument(markup)} tabIndex={-1}
        className="block w-full border-0" style={{ height: layout.height }} />
      {layout.links.map(({ href, label, first, ...style }, index) => (
        <a key={index} href={href} target="_blank" rel="noopener noreferrer" title={label}
          aria-label={label} aria-hidden={!first || undefined} tabIndex={first ? 0 : -1}
          className="absolute focus-visible:outline-2 focus-visible:outline-blue-700" style={style} />
      ))}
      {layout.buttons.map(({ index, style }) => {
        const action = actions.find(({ slot }) => slot === index);
        if (!action) return null;
        const label = action.kind === "open" ? `Open ${action.label} full size` : action.label;
        const result = pictures.get(action.id);
        return <button key={index} type="button" aria-label={label}
          title={result?.kind === "failed" ? result.reason : label}
          className="absolute cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-700" style={style}
          onClick={(event) => {
            if (action.kind === "retry") retry(action.id);
            else {
              pictureTrigger.current = event.currentTarget;
              setSelected(action);
              setDialogOpen(true);
            }
          }} />;
      })}
      <Dialog open={dialogOpen && picture?.kind === "ready"} onOpenChange={setDialogOpen}>
        {selected && picture?.kind === "ready" && (
          <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-[90vw]" finalFocus={pictureTrigger}>
            <DialogTitle className="pr-12">{selected.label}</DialogTitle>
            {/* eslint-disable-next-line @next/next/no-img-element -- verified in-memory email picture */}
            <img src={picture.dataUrl} alt={selected.label} className="max-w-none" />
            <a href={picture.dataUrl} download className="w-fit underline">Download picture</a>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
