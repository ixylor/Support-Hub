import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getTicketWithMessages: vi.fn(),
  runAgent: vi.fn(),
  getMailTransport: vi.fn(),
  select: vi.fn(),
  insert: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));

vi.mock("@/lib/tickets/queries", () => ({
  getTicketWithMessages: mocks.getTicketWithMessages,
}));

vi.mock("@/lib/workflow/run-agent", () => ({
  runAgent: mocks.runAgent,
}));

vi.mock("@/lib/ai/chat", () => ({ azureChatClient: vi.fn() }));
vi.mock("@/lib/mail/transports", () => ({ getMailTransport: mocks.getMailTransport }));
vi.mock("@/lib/db/client", () => ({ db: { select: mocks.select, insert: mocks.insert } }));

function context(ticketId = "ticket-1") {
  return { params: Promise.resolve({ ticketId }) };
}

describe("POST /api/tickets/[ticketId]/reply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user-1", role: "agent" } });
    mocks.getTicketWithMessages.mockResolvedValue({
      id: "ticket-1",
      subject: "Cannot sign in",
      requesterEmail: "customer@example.test",
      messages: [{ direction: "inbound", body: "I cannot sign in." }],
    });
  });

  it("returns the structured manual writer body so the draft editor receives it", async () => {
    mocks.runAgent.mockResolvedValue({ body: "Use the password reset link." });

    const response = await POST(
      new Request("http://localhost/api/tickets/ticket-1/reply", {
        method: "POST",
        body: JSON.stringify({ action: "draft" }),
      }),
      context()
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ body: "Use the password reset link." });
    expect(mocks.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "manual_writer",
        schemaName: "manual_reply_draft",
        schema: expect.objectContaining({
          required: ["body"],
          additionalProperties: false,
        }),
        userPrompt: expect.stringContaining("{\"body\":\"the complete email reply\"}"),
      })
    );
  });

  it("does not return an empty draft when the structured response has no body", async () => {
    mocks.runAgent.mockResolvedValue({ response: "Use the password reset link." });

    const response = await POST(
      new Request("http://localhost/api/tickets/ticket-1/reply", {
        method: "POST",
        body: JSON.stringify({ action: "draft" }),
      }),
      context()
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "The draft agent returned no email body. Try drafting again.",
    });
  });

  it.each(["sent", "drafted"])("records a %s reply from the mailbox that received the ticket", async (delivery) => {
    const send = vi.fn().mockResolvedValue({ providerMessageId: "outlook-id", messageIdHeader: null, delivery });
    mocks.getMailTransport.mockResolvedValue({ send });
    mocks.select
      .mockReturnValueOnce({ from: () => ({ innerJoin: () => ({ where: async () => [{
        subject: "Cannot sign in",
        requesterEmail: "customer@example.test",
        providerThreadId: "thread",
        mailboxConnectionId: "personal-mailbox-id",
        mailboxAddress: "personal@example.test",
      }] }) }) })
      .mockReturnValueOnce({ from: () => ({ where: () => ({ orderBy: async () => [{
        direction: "inbound", providerMessageId: "received", messageIdHeader: "<original@example.test>",
      }] }) }) });
    const values = vi.fn().mockReturnValue({ returning: async () => [{ id: "reply-id" }] });
    mocks.insert.mockReturnValue({ values });

    const response = await POST(new Request("http://localhost/api/tickets/ticket-1/reply", {
      method: "POST", body: JSON.stringify({ body: "Use the password reset link." }),
    }), context());

    expect(await response.json()).toEqual({ ok: true, messageId: "reply-id", delivery });
    expect(mocks.getMailTransport).toHaveBeenCalledExactlyOnceWith("personal-mailbox-id");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ replyToProviderMessageId: "received", threadId: "thread" }));
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      senderEmail: "personal@example.test", providerMessageId: "outlook-id", delivery,
    }));
  });
});
