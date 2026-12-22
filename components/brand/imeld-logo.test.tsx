import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ImeldLogo } from "./imeld-logo";

describe("Imeld logo", () => {
  it("renders the complete wordmark with an accessible name", () => {
    render(<ImeldLogo />);
    expect(screen.getByRole("img", { name: "Imeld" })).toHaveAttribute("viewBox", "0 0 407 110");
  });

  it("lets the layout choose the rendered size", () => {
    render(<ImeldLogo className="h-8 w-auto" />);
    expect(screen.getByRole("img", { name: "Imeld" })).toHaveClass("h-8", "w-auto");
  });

  it("shows only the circle in mark mode and keeps its accessible name", () => {
    render(<ImeldLogo mark />);
    expect(screen.getByRole("img", { name: "Imeld" })).toHaveAttribute("viewBox", "297 0 110 110");
  });

  it("renders both letters inside the orange mark in white", () => {
    const { container } = render(<ImeldLogo mark />);
    expect(container.querySelectorAll('path[fill="#FFFFFF"]')).toHaveLength(2);
  });
});
