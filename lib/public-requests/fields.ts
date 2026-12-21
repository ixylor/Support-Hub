export const CATEGORY_HINTS = [
  "Access & login",
  "Audio, avatar & connection",
  "Building scenarios",
  "Billing & licences",
  "Other",
] as const;

export const REQUEST_UNAVAILABLE = "Online requests are unavailable right now — please email support@imeld.ai";

export const REQUEST_LIMITS = {
  name: 150,
  email: 254,
  organisation: 200,
  subject: 150,
  description: 5000,
} as const;

export type RequestField = keyof typeof REQUEST_LIMITS | "category";
export type RequestErrors = Partial<Record<RequestField, string>>;
