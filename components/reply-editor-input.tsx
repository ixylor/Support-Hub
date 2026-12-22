"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { EditorContent, Extension, Mark, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import { DOMParser } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold, Eraser, IndentDecrease, IndentIncrease, Italic, Link2, List, ListOrdered,
  Quote, Redo2, Strikethrough, Underline, Undo2,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  isReplyLink, MAX_REPLY_INDENT, MAX_REPLY_TEXT, replyDocumentToText, type ReplyDocument,
} from "@/lib/mail/reply-document";
import { replyToolbarHeight, type ReplyEditorProps } from "./reply-editor";

function serializeNode({ type, text, attrs, marks, content }: JSONContent): JSONContent {
  return {
    type,
    ...(type === "paragraph" && { attrs: { indent: attrs?.indent ?? 0 } }),
    ...(type === "orderedList" && { attrs: { start: attrs?.start ?? 1 } }),
    ...(type === "text" && {
      text,
      ...(marks?.length && {
        marks: marks.map((mark) => ({
          type: mark.type,
          ...(mark.type === "link" && { attrs: { href: mark.attrs?.href } }),
        })),
      }),
    }),
    ...(content?.length && { content: content.map(serializeNode) }),
  };
}

function editorDocument(json: JSONContent): ReplyDocument {
  return serializeNode(json) as ReplyDocument;
}

const ReplyLink = Mark.create({
  name: "link",
  inclusive: false,
  addAttributes() {
    return { href: { default: null } };
  },
  parseHTML() {
    return [{
      tag: "a[href]",
      getAttrs: (element) => {
        const href = element.getAttribute("href");
        return isReplyLink(href) ? { href } : false;
      },
    }];
  },
  renderHTML({ mark }) {
    return isReplyLink(mark.attrs.href) ? ["a", { href: mark.attrs.href }, 0] : ["span", 0];
  },
});

class ReplyClipboardParser extends DOMParser {
  parseSlice(dom: Node, options?: Parameters<DOMParser["parseSlice"]>[1]) {
    return DOMParser.fromSchema(this.schema).parseSlice(dom, { ...options, preserveWhitespace: "full" });
  }
}

const ReplyEditing = Extension.create({
  name: "replyEditing",
  addGlobalAttributes() {
    return [{
      types: ["paragraph"],
      attributes: {
        indent: {
          default: 0,
          parseHTML: (element) => {
            const dataIndent = element.getAttribute("data-indent");
            const margin = /^(\d+(?:\.\d+)?)px$/.exec(element.style.marginLeft)?.[1];
            const indent = dataIndent === null ? Math.round(Number(margin ?? 0) / 24) : Number(dataIndent);
            return Number.isInteger(indent) && indent >= 0 && indent <= MAX_REPLY_INDENT ? indent : 0;
          },
          renderHTML: ({ indent }) => indent ? { "data-indent": indent, style: "margin-left:" + indent * 24 + "px" } : {},
        },
      },
    }];
  },
  addKeyboardShortcuts() {
    return {
      Tab: () => this.editor.isActive("listItem") && this.editor.commands.sinkListItem("listItem"),
      "Shift-Tab": () => this.editor.isActive("listItem") && this.editor.commands.liftListItem("listItem"),
      "Mod-\\": () => clearFormatting(this.editor),
    };
  },
  addProseMirrorPlugins() {
    const { schema } = this.editor;
    return [new Plugin({
      props: {
        clipboardParser: new ReplyClipboardParser(schema, []),
        transformPastedHTML(html) {
          const template = document.createElement("template");
          template.innerHTML = html;
          for (const node of template.content.querySelectorAll("ol[type]")) node.removeAttribute("type");
          return template.innerHTML;
        },
      },
      filterTransaction(transaction, state) {
        if (!transaction.docChanged) return true;
        const length = replyDocumentToText(editorDocument(transaction.doc.toJSON())).length;
        return length <= MAX_REPLY_TEXT || length < replyDocumentToText(editorDocument(state.doc.toJSON())).length;
      },
    })];
  },
});

const extensions = [
  StarterKit.configure({
    code: false, codeBlock: false, heading: false, horizontalRule: false,
    link: false, trailingNode: false,
  }),
  ReplyLink,
  ReplyEditing,
];

function changeIndent(editor: Editor, amount: number, apply = false) {
  if (editor.isActive("listItem")) {
    const commands = apply ? editor.commands : editor.can();
    return amount > 0 ? commands.sinkListItem("listItem") : commands.liftListItem("listItem");
  }
  const { state } = editor;
  const { from, to } = state.selection;
  const transaction = state.tr;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== "paragraph") return;
    const indent = Math.max(0, Math.min(MAX_REPLY_INDENT, node.attrs.indent + amount));
    if (indent !== node.attrs.indent) transaction.setNodeMarkup(pos, undefined, { ...node.attrs, indent });
  });
  if (apply && transaction.docChanged) editor.view.dispatch(transaction);
  return transaction.docChanged;
}

function clearFormatting(editor: Editor) {
  return editor.chain().unsetAllMarks().clearNodes().resetAttributes("paragraph", "indent").run();
}

const toolbarItems = [
  { label: "Bold", icon: Bold, active: "bold", run: (e: Editor) => e.commands.toggleBold() },
  { label: "Italic", icon: Italic, active: "italic", run: (e: Editor) => e.commands.toggleItalic() },
  { label: "Underline", icon: Underline, active: "underline", run: (e: Editor) => e.commands.toggleUnderline() },
  { label: "Strikethrough", icon: Strikethrough, active: "strike", run: (e: Editor) => e.commands.toggleStrike() },
  { label: "Bulleted list", icon: List, active: "bulletList", separator: true, run: (e: Editor) => e.commands.toggleBulletList() },
  { label: "Numbered list", icon: ListOrdered, active: "orderedList", run: (e: Editor) => e.commands.toggleOrderedList() },
  { label: "Indent", icon: IndentIncrease, can: (e: Editor) => changeIndent(e, 1), run: (e: Editor) => changeIndent(e, 1, true) },
  { label: "Outdent", icon: IndentDecrease, can: (e: Editor) => changeIndent(e, -1), run: (e: Editor) => changeIndent(e, -1, true) },
  { label: "Quote", icon: Quote, active: "blockquote", run: (e: Editor) => e.commands.toggleBlockquote() },
  { label: "Link", icon: Link2, active: "link" },
  { label: "Clear formatting", icon: Eraser, run: clearFormatting },
  { label: "Undo", icon: Undo2, separator: true, can: (e: Editor) => e.can().undo(), run: (e: Editor) => e.commands.undo() },
  { label: "Redo", icon: Redo2, can: (e: Editor) => e.can().redo(), run: (e: Editor) => e.commands.redo() },
];

function moveToolbarFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement) || !event.target.hasAttribute("data-reply-tool")) return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-reply-tool]"));
  const index = controls.indexOf(event.target);
  const available = controls.flatMap((button, position) => (
    button.disabled || button.getAttribute("aria-disabled") === "true" ? [] : [position]
  ));
  let next: number | undefined;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowUp": next = available.findLast((position) => position < index) ?? available.at(-1); break;
    case "ArrowRight":
    case "ArrowDown": next = available.find((position) => position > index) ?? available[0]; break;
    case "Home": next = available[0]; break;
    case "End": next = available.at(-1); break;
    default: return;
  }
  if (next !== undefined) {
    event.preventDefault();
    controls[next].focus();
  }
}

function LinkFields({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [url, setUrl] = useState<string>(editor.getAttributes("link").href ?? "");
  const [invalid, setInvalid] = useState(false);
  return (
    <PopoverContent align="end" className="max-w-[calc(100vw-2rem)]">
      <PopoverTitle>Link</PopoverTitle>
      <form className="flex flex-col gap-3" onSubmit={(event) => {
        event.preventDefault();
        const href = url.trim();
        if (!isReplyLink(href)) { setInvalid(true); return; }
        if (editor.state.selection.empty && !editor.isActive("link")) {
          editor.commands.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] });
        } else {
          editor.chain().extendMarkRange("link").setMark("link", { href }).run();
        }
        onClose();
      }}>
        <Field data-invalid={invalid ? true : undefined}>
          <FieldLabel>
            Link address
            <Input value={url} aria-invalid={invalid} onChange={(event) => { setUrl(event.target.value); setInvalid(false); }} />
          </FieldLabel>
          {invalid && <FieldError>Enter an http, https, or mailto address.</FieldError>}
        </Field>
        <div className="flex gap-2">
          <Button size="sm" type="submit">Apply</Button>
          {editor.isActive("link") && <Button size="sm" variant="outline" type="button" onClick={() => {
            editor.chain().extendMarkRange("link").unsetMark("link").run();
            onClose();
          }}>Remove link</Button>}
        </div>
      </form>
    </PopoverContent>
  );
}

export default function ReplyEditorInput({ label, placeholder, document, readOnly, onChange }: ReplyEditorProps) {
  const [currentTool, setCurrentTool] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  const editor = useEditor({
    extensions,
    content: document,
    editable: !readOnly,
    immediatelyRender: true,
    editorProps: {
      attributes: {
        role: "textbox", "aria-label": label, "aria-multiline": "true", "aria-placeholder": placeholder,
        "aria-readonly": String(readOnly), tabindex: "0",
        class: "flex-1 px-3 py-2 text-base outline-none md:text-sm",
      },
      handleClick: (_view, _pos, event) => {
        if (!(event.target instanceof Element) || !event.target.closest("a")) return false;
        event.preventDefault();
        return true;
      },
      handleKeyDown: (_view, event) => {
        if (!readOnly && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
          setLinkOpen(true);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor }) => onChange(editorDocument(editor.getJSON())),
  });
  useEffect(() => {
    editor?.setEditable(!readOnly, false);
  }, [editor, readOnly]);
  const status = useEditorState({
    editor,
    selector: ({ editor }) => editor && {
      empty: editor.isEmpty,
      items: toolbarItems.map(({ active, can }) => ({
        pressed: active ? editor.isActive(active) : false,
        disabled: can ? !can(editor) : false,
      })),
    },
  });

  if (!editor || !status) return <div aria-hidden="true" className={cn(replyToolbarHeight, "border-b bg-muted")} />;

  const tabStop = status.items[currentTool].disabled ? status.items.findIndex((item) => !item.disabled) : currentTool;
  const toolClass = "h-11 min-w-11 shrink-0 px-0 focus-visible:ring-inset aria-disabled:opacity-50 md:h-8 md:min-w-8";
  return (
    <>
      <TooltipProvider>
        <div role="toolbar" aria-label="Reply formatting" aria-orientation="horizontal" onKeyDown={moveToolbarFocus}
          className={cn(replyToolbarHeight, "flex min-w-0 shrink-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b px-1")}>
          {toolbarItems.map(({ label: name, icon: Icon, active, run, separator }, index) => {
            const { pressed, disabled } = status.items[index];
            const props = {
              type: "button" as const,
              "data-reply-tool": "",
              "aria-label": name,
              "aria-pressed": pressed,
              disabled: readOnly || disabled,
              tabIndex: index === tabStop ? 0 : -1,
              className: toolClass,
              onFocus: () => setCurrentTool(index),
              onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
            };
            return (
              <div key={name} className="flex shrink-0 items-center gap-0.5 self-stretch">
                {separator && <Separator orientation="vertical" className="my-1.5" />}
                <Tooltip>
                  {run ? (
                    <TooltipTrigger render={active
                      ? <Toggle {...props} pressed={pressed} onClick={() => run(editor)}><Icon aria-hidden="true" /></Toggle>
                      : <Button {...props} variant="ghost" focusableWhenDisabled={!readOnly} onClick={() => run(editor)}><Icon aria-hidden="true" /></Button>} />
                  ) : (
                    <Popover open={!readOnly && linkOpen} onOpenChange={setLinkOpen}>
                      <TooltipTrigger render={<PopoverTrigger render={
                        <Toggle {...props} pressed={pressed}><Icon aria-hidden="true" /></Toggle>
                      } />} />
                      {linkOpen && !readOnly && <LinkFields editor={editor} onClose={() => {
                        setLinkOpen(false);
                        editor.commands.focus();
                      }} />}
                    </Popover>
                  )}
                  <TooltipContent>{name}</TooltipContent>
                </Tooltip>
              </div>
            );
          })}
        </div>
      </TooltipProvider>
      <div className="relative min-h-0 flex-1 overflow-y-auto focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/50">
        {status.empty && <span aria-hidden="true" className="pointer-events-none absolute inset-x-3 top-2 text-base text-muted-foreground md:text-sm">{placeholder}</span>}
        <EditorContent editor={editor} className="flex min-h-full flex-col whitespace-pre-wrap break-words [tab-size:4] [&_a]:underline [&_blockquote]:ml-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6" />
      </div>
    </>
  );
}
