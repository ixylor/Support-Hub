import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LoginPage from "./page";

const { useSearchParams, signInWithGoogle } = vi.hoisted(() => ({
  useSearchParams: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams,
}));

vi.mock("@/lib/auth/client", () => ({
  signIn: { social: signInWithGoogle },
}));

describe("login page", () => {
  beforeEach(() => {
    useSearchParams.mockReturnValue(new URLSearchParams());
    signInWithGoogle.mockClear();
  });

  it("tells a Google user without an account to ask an admin", () => {
    useSearchParams.mockReturnValue(new URLSearchParams({ error: "signup_disabled" }));
    render(<LoginPage />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No account exists for this Google address. Ask an admin to add you.",
    );
  });

  it("shows a generic message for other errors without showing the query value", () => {
    useSearchParams.mockReturnValue(new URLSearchParams({ error: "unknown-oauth-error" }));
    render(<LoginPage />);

    expect(screen.getByRole("alert")).toHaveTextContent("Unable to sign in with Google.");
    expect(screen.queryByText(/unknown-oauth-error/)).toBeNull();
  });

  it("asks Google sign-in to return errors to the login page", () => {
    render(<LoginPage />);

    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(signInWithGoogle).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/dashboard",
      errorCallbackURL: "/login",
    });
  });
});
