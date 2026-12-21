export class MailboxAccessError extends Error {}
export class MailboxCredentialsError extends MailboxAccessError {}
export const MICROSOFT_SIGN_IN_EXPIRED = "Microsoft sign-in expired — sign in again";

export class MailboxRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function isMailboxAccessError(error: unknown): boolean {
  return error instanceof MailboxAccessError ||
    (error instanceof MailboxRequestError && (error.status === 401 || error.status === 403));
}
