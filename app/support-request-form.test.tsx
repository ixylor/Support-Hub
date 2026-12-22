import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CATEGORY_HINTS } from "@/lib/public-requests/fields";
import { SupportRequestForm } from "./support-request-form";

afterEach(() => vi.unstubAllGlobals());

it("requires a single category and submits its original value", async () => {
  const fetchRequest = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reference: "A123" }) });
  vi.stubGlobal("fetch", fetchRequest);
  render(<SupportRequestForm token="request-token" />);

  const form = screen.getByRole("button", { name: "Submit issue" }).closest("form")!;
  const radios = screen.getAllByRole("radio");
  expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([...CATEGORY_HINTS]);
  expect(radios[0]).toBeRequired();

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Hannah Weiss" } });
  fireEvent.change(screen.getByLabelText("Work email"), { target: { value: "hannah@example.test" } });
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Audio issue" } });
  fireEvent.change(screen.getByLabelText("Describe the issue"), { target: { value: "The avatar has no sound in any scenario." } });
  expect(form.checkValidity()).toBe(false);

  fireEvent.click(radios[0]);
  fireEvent.click(radios[1]);
  expect(radios[0]).not.toBeChecked();
  expect(radios[1]).toBeChecked();
  expect(form.checkValidity()).toBe(true);
  fireEvent.submit(form);

  const heading = await screen.findByRole("heading", { name: "We have your message" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(JSON.parse(fetchRequest.mock.calls[0][1].body)).toMatchObject({ category: CATEGORY_HINTS[1], token: "request-token" });
});

it("associates a category validation error with the radio choices", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: false,
    json: async () => ({ error: "Check the form.", fields: { category: "Choose a category." } }),
  }));
  render(<SupportRequestForm token="request-token" />);
  const radio = screen.getByRole("radio", { name: CATEGORY_HINTS[0] });
  fireEvent.click(radio);
  fireEvent.submit(radio.closest("form")!);
  await screen.findByText("Choose a category.");
  expect(radio).toHaveAttribute("aria-invalid", "true");
  expect(radio).toHaveAccessibleDescription("Choose a category.");
});
