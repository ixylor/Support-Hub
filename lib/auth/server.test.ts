import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as createUser } from "@/app/api/users/route";
import { seedCredentialAccount } from "@/e2e/helpers/credential-account";
import { db } from "@/lib/db/client";
import { createTestUser } from "@/lib/test-helpers/users";
import { user } from "./schema";
import { auth } from "./server";

const origin = "https://support.imeld.ai";
const headers = new Headers({ host: new URL(origin).host });
const password = "correct-horse-battery-staple";

function newCredentials() {
  return { email: `test-${crypto.randomUUID()}@example.com`, password, name: "Test Agent" };
}

describe("auth server", () => {
  afterEach(() => vi.restoreAllMocks());

  it("refuses public email sign-up without creating a user", async () => {
    const body = newCredentials();
    await expect(auth.api.signUpEmail({ headers, body })).rejects.toMatchObject({
      body: { code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" },
    });
    expect(await db.select().from(user).where(eq(user.email, body.email))).toHaveLength(0);
  });

  it("signs in an existing credential account", async () => {
    const credentials = newCredentials();
    const { id } = await seedCredentialAccount(credentials);
    const result = await auth.api.signInEmail({
      headers,
      body: { email: credentials.email, password },
    });

    expect(result.user.id).toBe(id);
    expect(result.token).toBeTruthy();
  });

  it("lets an admin create a default agent through the Users route who can then sign in", async () => {
    const admin = newCredentials();
    await seedCredentialAccount({ ...admin, role: "admin" });
    const adminSignIn = await auth.api.signInEmail({
      headers,
      body: { email: admin.email, password },
      asResponse: true,
    });
    expect(adminSignIn.status).toBe(200);
    const cookie = adminSignIn.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();

    const credentials = newCredentials();
    const createRequest = {
      method: "POST",
      headers: { host: new URL(origin).host, origin, cookie: cookie!, "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    };
    const directResponse = await auth.handler(new Request(`${origin}/api/auth/admin/create-user`, createRequest));
    expect(directResponse.status).toBe(404);

    const response = await createUser(new Request(`${origin}/api/users`, createRequest));
    expect(response.status).toBe(201);
    const created = await response.json();
    expect(created.user).toMatchObject({ email: credentials.email, role: "agent" });

    const result = await auth.api.signInEmail({
      headers,
      body: { email: credentials.email, password },
    });
    expect(result.user.id).toBe(created.user.id);
    expect(result.token).toBeTruthy();
  });

  it("redirects an unregistered Google address to login even when sign-up is requested", async () => {
    const { email, name } = newCredentials();
    const google = (await auth.$context).socialProviders.find((provider) => provider.id === "google")!;
    vi.spyOn(google, "createAuthorizationURL").mockImplementation(async ({ state }) => {
      const url = new URL("https://accounts.google.com/");
      url.searchParams.set("state", state);
      return url;
    });
    vi.spyOn(google, "validateAuthorizationCode").mockResolvedValue({});
    vi.spyOn(google, "getUserInfo").mockResolvedValue({
      user: { name, email, emailVerified: true },
      data: { sub: crypto.randomUUID() },
    });

    const start = await auth.api.signInSocial({
      headers,
      body: {
        provider: "google", callbackURL: "/dashboard", errorCallbackURL: "/login", requestSignUp: true,
      },
      asResponse: true,
    });
    expect(start.status).toBe(200);
    const { url } = await start.json();
    const state = new URL(url).searchParams.get("state");
    const cookie = start.headers.get("set-cookie")?.split(";")[0];
    expect(state).toBeTruthy();
    expect(cookie).toBeTruthy();

    const callback = new URL("/api/auth/callback/google", origin);
    callback.searchParams.set("code", "test-code");
    callback.searchParams.set("state", state!);
    const result = await auth.handler(new Request(callback, { headers: { cookie: cookie! } }));
    expect(result.status).toBe(302);
    expect(result.headers.get("location")).toBe("/login?error=signup_disabled");
    expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(0);
  });

  it.each([false, true])("handles direct Google sign-in when an account exists: %s", async (existing) => {
    const id = existing ? await createTestUser("agent") : crypto.randomUUID();
    const email = `${id}@example.test`;
    const google = (await auth.$context).socialProviders.find((provider) => provider.id === "google")!;
    const originalIdToken = google.idToken;
    google.idToken = { verify: async () => true };
    vi.spyOn(google, "getUserInfo").mockResolvedValue({
      user: { name: "Google User", email, emailVerified: true },
      data: { sub: id },
    });

    try {
      const result = auth.api.signInSocial({
        headers,
        body: { provider: "google", idToken: { token: "test-token" }, requestSignUp: true },
      });
      if (existing) {
        await expect(result).resolves.toMatchObject({ user: { id }, token: expect.any(String) });
      } else {
        await expect(result).rejects.toMatchObject({ body: { code: "OAUTH_LINK_ERROR", message: "signup disabled" } });
        expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(0);
      }
    } finally {
      google.idToken = originalIdToken;
    }
  });
});
