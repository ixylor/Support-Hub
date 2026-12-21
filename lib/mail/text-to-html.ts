const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function linkify(escaped: string): string {
  return escaped.replace(/\bhttps?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s])+/gi, (match) => {
    let url = match.replace(/[.,!?:]+$/, "");
    if (url.endsWith(";") && !url.endsWith("&amp;")) url = url.slice(0, -1);
    let excessClosingParens = url.split(")").length - url.split("(").length;
    while (excessClosingParens > 0 && url.endsWith(")")) {
      url = url.slice(0, -1);
      excessClosingParens -= 1;
    }
    if (!URL.canParse(url)) return match;
    return '<a href="' + url + '">' + url + "</a>" + match.slice(url.length);
  });
}

export function textToEmailHtml(text: string): string {
  const escaped = text.replace(/\r\n?/g, "\n").replace(/[&<>"']/g, (character) => entities[character]);
  const blocks: string[] = [];
  let tag: "p" | "ol" | "ul" = "p";
  let lines: string[] = [];

  function flush() {
    if (!lines.length) return;
    blocks.push(tag === "p"
      ? '<p style="margin:0 0 12px">' + lines.join("<br>") + "</p>"
      : "<" + tag + ">" + lines.map((line) => "<li>" + line + "</li>").join("") + "</" + tag + ">");
    lines = [];
  }

  for (const line of escaped.split("\n")) {
    if (!line.trim()) {
      flush();
      continue;
    }
    const ordered = /^\s*\d+[.)][ \t]+/.exec(line);
    const unordered = /^\s*[-*•][ \t]+/.exec(line);
    const nextTag = ordered ? "ol" : unordered ? "ul" : "p";
    if (tag !== nextTag) flush();
    tag = nextTag;
    lines.push(linkify(line.slice((ordered ?? unordered)?.[0].length ?? 0)));
  }
  flush();
  return '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.5">' + blocks.join("") + "</div>";
}
