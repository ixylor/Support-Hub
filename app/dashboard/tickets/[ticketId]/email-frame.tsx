"use client";

import { useEffect, useRef, useState } from "react";
import { emailDocument, EMAIL_STYLE } from "@/lib/mail/email-html";

type LinkBox = { href: string; label: string; left: number; top: number; width: number; height: number; first: boolean };

export function EmailFrame({ markup, title }: { markup: string; title: string }) {
  const measure = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ height: 56, links: [] as LinkBox[] });

  useEffect(() => {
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
      const links = Array.from(content.querySelectorAll("a[href]")).flatMap((anchor) =>
        Array.from(anchor.getClientRects()).map((rect, index) => ({
          href: anchor.getAttribute("href")!,
          label: anchor.textContent?.trim() || anchor.querySelector("img")?.alt || "Open email link",
          left: rect.left - bounds.left, top: rect.top - bounds.top,
          width: rect.width, height: rect.height, first: index === 0,
        })).filter((box) => box.width > 0 && box.height > 0)
      );
      setLayout({ height: Math.ceil(bounds.height) + 1, links });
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
    </div>
  );
}
