import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMicrosoftAccessToken, microsoftGraphProvider, verifyMicrosoftMailbox } from "./microsoft-graph";

const mailbox = "support+test@example.com";
const mailboxUrl = "https://graph.microsoft.com/v1.0/users/support%2Btest%40example.com";
const messageUrl = `${mailboxUrl}/mailFolders/inbox/messages`;
const startCursor = "2026-12-01T00:00:00Z";

function message(id: string, time = "2026-12-01T00:01:00Z") {
  return {
    id, conversationId: "thread", from: { emailAddress: { address: "customer@example.com" } },
    subject: "Support", receivedDateTime: time, body: { content: "Hello\r\n\r\nWorld  ", contentType: "text" },
    internetMessageHeaders: [{ name: "Message-ID", value: "<m@example.com>" }],
  };
}

describe("Microsoft Graph application mailbox", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses tenant application credentials, shares an in-flight token, and refreshes before expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const credentials = { tenantId: "test-tenant", clientId: "app-id", clientSecret: "app-secret" };
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "first-token", expires_in: 3600 }));
    expect(await Promise.all([getMicrosoftAccessToken(credentials), getMicrosoftAccessToken(credentials)]))
      .toEqual(["first-token", "first-token"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://login.microsoftonline.com/test-tenant/oauth2/v2.0/token");
    expect(init?.method).toBe("POST");
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
      grant_type: "client_credentials", scope: "https://graph.microsoft.com/.default",
      client_id: "app-id", client_secret: "app-secret",
    });
    vi.setSystemTime(Date.now() + 3_299_000);
    expect(await getMicrosoftAccessToken(credentials)).toBe("first-token");
    vi.setSystemTime(Date.now() + 1_000);
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "second-token", expires_in: 3600 }));
    expect(await getMicrosoftAccessToken(credentials)).toBe("second-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces Microsoft token and Graph errors without echoing credentials", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({
        error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret app-secret",
      }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({
        error: { code: "ErrorAccessDenied", message: "Access to this inbox is denied (test-token)" },
      }, { status: 403 }));
    await expect(getMicrosoftAccessToken({ tenantId: "denied", clientId: "app-id", clientSecret: "app-secret" }))
      .rejects.toThrow("invalid_client AADSTS7000215: Invalid client secret [redacted]");
    await expect(verifyMicrosoftMailbox("test-token", mailbox))
      .rejects.toThrow("ErrorAccessDenied: Access to this inbox is denied ([redacted])");
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(`${mailboxUrl}/mailFolders/inbox?$select=id`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
  });

  it("follows nextLink, maps headers and attachments, and advances to the last returned message", async () => {
    const nextLink = `${messageUrl}?$skip=1`;
    const lastTimestamp = "2026-12-01T00:02:00Z";
    const html = "<p>Hi&nbsp;there</p><p>Second paragraph.</p>";
    fetchMock
      .mockResolvedValueOnce(Response.json({ value: [message("first")], "@odata.nextLink": nextLink }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: "file-id", name: "guide.pdf", contentType: "application/pdf", size: 42 }] }))
      .mockResolvedValueOnce(Response.json({ value: [{
        ...message("second", lastTimestamp), body: { contentType: "html", content: html },
      }] }))
      .mockResolvedValueOnce(Response.json({ value: [] }));
    const result = await microsoftGraphProvider.getNewMessages("test-token", startCursor, mailbox);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toMatchObject({
      bodyText: "Hello\n\nWorld  ",
      bodyHtml: null,
      senderEmail: "customer@example.com",
      messageIdHeader: "<m@example.com>",
      attachments: [{ id: "file-id", filename: "guide.pdf", contentType: "application/pdf", sizeBytes: 42 }],
    });
    expect(result.messages[1]).toMatchObject({ bodyHtml: html, bodyText: "Hi there\nSecond paragraph." });
    expect(JSON.parse(result.nextCursor)).toEqual({ receivedAt: lastTimestamp, processedIds: ["second"] });
    expect(fetchMock.mock.calls[0][0]).toEqual(expect.stringContaining(`${messageUrl}?`));
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("prefer"))
      .toBe('outlook.body-content-type="html", IdType="ImmutableId"');
    expect(fetchMock.mock.calls[1][0]).toBe(`${mailboxUrl}/messages/first/attachments?$select=id,name,contentType,size`);
    expect(fetchMock.mock.calls[2][0]).toBe(nextLink);
  });

  it("caps the batch and resumes without losing messages that share its boundary timestamp", async () => {
    const items = Array.from({ length: 201 }, (_, index) => message(String(index)));
    fetchMock.mockImplementation(async (url) => String(url).startsWith(messageUrl)
      ? Response.json({ value: items })
      : Response.json({ value: [] }));
    const first = await microsoftGraphProvider.getNewMessages("test-token", startCursor, mailbox);
    expect(first.messages).toHaveLength(200);
    expect(first.messages.at(-1)?.providerMessageId).toBe("199");

    const second = await microsoftGraphProvider.getNewMessages("test-token", first.nextCursor, mailbox);
    expect(second.messages.map((item) => item.providerMessageId)).toEqual(["200"]);
    expect(String(fetchMock.mock.calls[201][0])).toContain("receivedDateTime%20ge");
  });

  it("downloads using the encoded mailbox, message, and attachment IDs", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ contentBytes: Buffer.from("contents").toString("base64") }));
    const file = await microsoftGraphProvider.downloadAttachment("test-token", "message/id", {
      id: "file/id", filename: "guide.pdf", contentType: "application/pdf",
    }, mailbox);
    expect(file.toString()).toBe("contents");
    expect(fetchMock.mock.calls[0][0]).toBe(`${mailboxUrl}/messages/message%2Fid/attachments/file%2Fid`);
  });

  it("selects file attachment content IDs and downloads inline bytes with the stored message ID", async () => {
    const base = `${mailboxUrl}/messages/sent%2Fid/attachments`;
    const next = `${base}?$skip=1`;
    fetchMock.mockResolvedValueOnce(Response.json({
      value: [{ id: "other", name: "image.png", contentType: "image/png" }], "@odata.nextLink": next,
    })).mockResolvedValueOnce(Response.json({ value: [
      { id: "file/id", name: "image.png", contentType: "image/png", contentId: "<Picture@Example.Test>", size: 32 },
    ] })).mockResolvedValueOnce(new Response("raw bytes"));
    const pictures = await microsoftGraphProvider.listInlineAttachments("test-token", "sent/id", mailbox);
    expect(pictures).toEqual([{ id: "file/id", filename: "image.png", contentType: "image/png",
      contentId: "<Picture@Example.Test>", sizeBytes: 32 }]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${base}?$select=id,name,contentType,size,microsoft.graph.fileAttachment/contentId`);
    expect(fetchMock.mock.calls[1][0]).toBe(next);
    const bytes = await microsoftGraphProvider.downloadAttachment("test-token", "sent/id", pictures[0], mailbox, { maxBytes: 32 });
    expect(bytes.toString()).toBe("raw bytes");
    expect(fetchMock.mock.calls[2][0]).toBe(`${base}/file%2Fid/$value`);
    expect(new Headers(fetchMock.mock.calls[2][1]?.headers).get("prefer")).toBe('IdType="ImmutableId"');
  });

  it("rejects pagination URLs outside the mailbox inbox", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ value: [], "@odata.nextLink": "https://other.example.com/" }));
    await expect(microsoftGraphProvider.getNewMessages("test-token", startCursor, mailbox)).rejects.toThrow("pagination URL");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
