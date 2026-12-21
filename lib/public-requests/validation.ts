import { CATEGORY_HINTS, REQUEST_LIMITS, type RequestErrors } from "./fields";

function plainText(value: unknown, multiline = false): string {
  if (typeof value !== "string") return "";
  const text = multiline ? value.replace(/\r\n?/g, "\n") : value;
  return text.replace(/\p{Cc}/gu, (char) => multiline && char === "\n" ? "\n" : "").trim();
}

export function validateRequest(input: Record<string, unknown>) {
  const name = plainText(input.name);
  const email = plainText(input.email).toLowerCase();
  const organisation = plainText(input.organisation);
  const subject = plainText(input.subject);
  const description = plainText(input.description, true);
  const hint = plainText(input.category);
  const category = CATEGORY_HINTS.find((option) => option === hint);
  const errors: RequestErrors = {};

  if (!name || name.length > REQUEST_LIMITS.name) errors.name = "Enter a name of up to 150 characters.";
  const [local, domain] = email.split("@");
  if (email.length > REQUEST_LIMITS.email || !local || local.length > 64 || !domain ||
    !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(email)) {
    errors.email = "Enter a valid work email address.";
  }
  if (organisation.length > REQUEST_LIMITS.organisation ||
    (input.organisation != null && typeof input.organisation !== "string")) {
    errors.organisation = "Enter an organisation of up to 200 characters.";
  }
  if (!subject || subject.length > REQUEST_LIMITS.subject) errors.subject = "Enter a subject of up to 150 characters.";
  if (description.length < 20 || description.length > REQUEST_LIMITS.description) {
    errors.description = "Describe the issue in 20 to 5000 characters.";
  }
  if (!category) return { ok: false as const, errors: { ...errors, category: "Choose a category." } };
  if (Object.keys(errors).length) return { ok: false as const, errors };
  return { ok: true as const, request: { name, email, organisation, subject, description, category } };
}

export type PublicRequest = Extract<ReturnType<typeof validateRequest>, { ok: true }>["request"];
