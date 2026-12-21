import { NextRequest } from "next/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mailboxConnections } from "@/lib/db/schema";
import { getAccessToken } from "@/lib/mailbox/access-token";
import { connectMicrosoftMailbox, getMailboxConnection, listMailboxConnections } from "@/lib/mailbox/connection";
import { MICROSOFT_SIGN_IN_EXPIRED } from "@/lib/mailbox/errors";
import { decryptSecret } from "@/lib/secrets/crypto";
import { createTestUser } from "@/lib/test-helpers/users";
import { PATCH } from "./[id]/route";
import { GET as callback } from "./callback/route";
import { GET as connect } from "./connect/route";
import { POST as addMailbox } from "./route";

const mocks = vi.hoisted(() => ({ session: vi.fn(), getSecret: vi.fn(), getSecrets: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/secrets/store", () => ({ getSecret: mocks.getSecret, getSecrets: mocks.getSecrets }));

const origin = "https://support-hub.example.test";
const endpoint = `${origin}/api/integrations/mailbox`;
const accountAddress = "signed-in-agent@delegated-mailbox.example.test";
const sharedAddress = "support@delegated-mailbox.example.test";
const verifierCookie = "mailbox_oauth_state";
const clientId = "test-client";
const clientSecret = "test-client-secret";
const tenant = "test-tenant";
const tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
const fetchMock = vi.fn();

function callbackRequest(params: Record<string, string>, account = "") {
  const url = new URL(`${endpoint}/callback`);
  url.search = new URLSearchParams({ state: "state", ...params }).toString();
  return new NextRequest(url, {
    headers: { cookie: `${verifierCookie}=${encodeURIComponent(`microsoft:state:verifier:${encodeURIComponent(account)}`)}` },
  });
}

function callbackError(response: Response) {
  expect(response.status).toBe(307);
  const location = new URL(response.headers.get("location")!);
  expect(location.pathname).toBe("/dashboard/settings/integrations");
  expect(response.headers.get("set-cookie")).toContain(`${verifierCookie}=;`);
  return location.searchParams.get("error");
}

function sharedRequest() {
  return new Request(endpoint, {
    method: "POST",
    body: JSON.stringify({ provider: "microsoft", authMode: "delegated", mailboxAddress: sharedAddress }),
  });
}

describe("Microsoft delegated mailbox integration", () => {
  let userId: string;
  const secretValues = new Map([
    ["mailbox_oauth_microsoft_client_id", clientId],
    ["mailbox_oauth_microsoft_client_secret", clientSecret],
    ["mailbox_oauth_microsoft_tenant_id", tenant],
  ]);

  beforeAll(async () => {
    userId = await createTestUser();
  });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    mocks.session.mockResolvedValue({ user: { id: userId, role: "admin" } });
    mocks.getSecret.mockImplementation(async (key: string) => secretValues.get(key) ?? null);
    mocks.getSecrets.mockResolvedValue(secretValues);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await db.delete(mailboxConnections).where(eq(mailboxConnections.connectedByUserId, userId));
  });

  async function signInAccount() {
    await connectMicrosoftMailbox({
      mailboxAddress: accountAddress, refreshToken: "initial-refresh", connectedByUserId: userId,
    });
    return (await listMailboxConnections()).find((row) => row.mailboxAddress === accountAddress)!;
  }

  it.each([tenant, "organizations"])("authorizes against %s with the delegated scopes and a state cookie", async (authority) => {
    if (authority === "organizations") mocks.getSecret.mockResolvedValueOnce(clientId).mockResolvedValueOnce(null);
    const response = await connect(new Request(`${endpoint}/connect?provider=microsoft`));
    const url = new URL(response.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${authority}/oauth2/v2.0/authorize`);
    expect(url.searchParams.get("redirect_uri")).toBe(`${endpoint}/callback`);
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "offline_access", "openid", "profile", "email", "User.Read",
      "Mail.ReadWrite", "Mail.ReadWrite.Shared", "Mail.Send", "Mail.Send.Shared",
    ]);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(response.cookies.get(verifierCookie)?.value.split(":")[1]).toBe(url.searchParams.get("state"));
  });

  it.each([
    ["access_denied", undefined, "Sign-in was cancelled or access was denied."],
    ["consent_required", "  Need admin approval  \r\nAdditional details", "Need admin approval"],
  ])("redirects Microsoft callback errors (%s) to settings", async (error, description, expected) => {
    const response = await callback(callbackRequest({ error, ...(description ? { error_description: description } : {}) }));
    expect(callbackError(response)).toBe(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an error callback with mismatched state", async () => {
    const response = await callback(callbackRequest({ state: "other", error: "access_denied" }));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redirects a failed token exchange with the first line and redacts credentials", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      error: "invalid_client", error_description: `  Need admin approval for ${clientSecret}  \nMore details`,
    }, { status: 400 }));
    expect(callbackError(await callback(callbackRequest({ code: "test-code" })))).toBe("Need admin approval for [redacted]");
  });

  it("creates a draft-mode connection from /me and falls back to the user principal name", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "token", refresh_token: "refresh" }))
      .mockResolvedValueOnce(Response.json({ mail: null, userPrincipalName: accountAddress }));
    const before = Date.now();
    expect(callbackError(await callback(callbackRequest({ code: "test-code" })))).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe(tokenUrl);
    expect(fetchMock.mock.calls[0][1].body.get("redirect_uri")).toBe(`${endpoint}/callback`);
    expect(fetchMock.mock.calls[1][0]).toBe("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName");
    const [row] = (await listMailboxConnections()).filter((connection) => connection.connectedByUserId === userId);
    expect(row).toMatchObject({ mailboxAddress: accountAddress, authMode: "delegated", sendMode: "draft", status: "active" });
    expect(Date.parse(row.syncCursor!)).toBeGreaterThanOrEqual(before);
    expect(decryptSecret(row.encryptedRefreshToken!)).toBe("refresh");
  });

  it("verifies shared access, persists refresh rotation, and reauthorizes the account and its shared mailbox", async () => {
    const account = await signInAccount();
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "token", refresh_token: "rotated-refresh" }))
      .mockResolvedValueOnce(Response.json({ id: "inbox" }));
    const response = await addMailbox(sharedRequest());
    expect(response.status).toBe(201);
    expect(fetchMock.mock.calls[0][1].body.get("refresh_token")).toBe("initial-refresh");
    expect(fetchMock.mock.calls[1][0]).toBe(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sharedAddress)}/mailFolders/inbox?$select=id`,
    );
    expect(fetchMock.mock.calls[1][1].headers.get("Authorization")).toBe("Bearer token");
    const { id } = await response.json();
    const shared = (await getMailboxConnection(id))!;
    const rotated = (await getMailboxConnection(account.id))!;
    expect(shared).toMatchObject({ delegatedVia: accountAddress, sendMode: "draft", authMode: "delegated" });
    expect(decryptSecret(rotated.encryptedRefreshToken!)).toBe("rotated-refresh");
    expect(decryptSecret(shared.encryptedRefreshToken!)).toBe("rotated-refresh");
    expect(shared.encryptedRefreshToken).not.toBe(rotated.encryptedRefreshToken);

    fetchMock.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(getAccessToken(shared)).rejects.toThrow(MICROSOFT_SIGN_IN_EXPIRED);
    expect(await getMailboxConnection(shared.id)).toMatchObject({ status: "error", lastError: MICROSOFT_SIGN_IN_EXPIRED });

    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "new-token", refresh_token: "reauthorized" }))
      .mockResolvedValueOnce(Response.json({ mail: accountAddress, userPrincipalName: "different@example.test" }));
    expect(callbackError(await callback(callbackRequest({ code: "new-code" }, accountAddress)))).toBeNull();
    for (const id of [account.id, shared.id]) {
      const row = (await getMailboxConnection(id))!;
      expect(row).toMatchObject({ status: "active", lastError: null, sendMode: "draft" });
      expect(decryptSecret(row.encryptedRefreshToken!)).toBe("reauthorized");
    }
  });

  it("marks an interaction-required sign-in expired", async () => {
    const account = await signInAccount();
    fetchMock.mockResolvedValueOnce(Response.json({ error: "interaction_required" }, { status: 400 }));
    await expect(getAccessToken(account)).rejects.toThrow(MICROSOFT_SIGN_IN_EXPIRED);
    expect(await getMailboxConnection(account.id)).toMatchObject({ status: "error", lastError: MICROSOFT_SIGN_IN_EXPIRED });
  });

  it("surfaces access denied without creating a shared connection", async () => {
    await signInAccount();
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "token" }))
      .mockResolvedValueOnce(Response.json({ error: { code: "ErrorAccessDenied", message: "You need Full Access to this mailbox." } }, { status: 403 }));
    const response = await addMailbox(sharedRequest());
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: expect.stringContaining("ErrorAccessDenied: You need Full Access to this mailbox.") });
    expect((await listMailboxConnections()).filter((connection) => connection.connectedByUserId === userId)).toHaveLength(1);
  });

  it("only allows admins to update a mailbox's replies mode", async () => {
    const account = await signInAccount();
    const request = () => new Request(`${endpoint}/${account.id}`, {
      method: "PATCH", body: JSON.stringify({ sendMode: "send" }),
    });
    const context = { params: Promise.resolve({ id: account.id }) };
    mocks.session.mockResolvedValueOnce({ user: { id: userId, role: "agent" } });
    expect((await PATCH(request(), context)).status).toBe(403);
    expect((await getMailboxConnection(account.id))?.sendMode).toBe("draft");
    expect((await PATCH(request(), context)).status).toBe(200);
    expect((await getMailboxConnection(account.id))?.sendMode).toBe("send");
  });
});
