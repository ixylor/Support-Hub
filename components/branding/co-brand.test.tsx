// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { CoBrand } from "./co-brand";

it("shows both marks with an accessible co-brand label", () => {
  const brand = render(<CoBrand />).getByRole("img", { name: "Support by Imeld" });
  expect(brand).toHaveTextContent("Support Hub");
  expect(brand.querySelector("svg[aria-label='Imeld']")).toBeInTheDocument();
  expect(screen.getByText("×")).toHaveAttribute("aria-hidden", "true");
});
