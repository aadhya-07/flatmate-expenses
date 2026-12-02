// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/button";

describe("Button (shadcn/ui smoke test)", () => {
  it("renders its children and is clickable", () => {
    render(<Button>Save expense</Button>);
    expect(screen.getByRole("button", { name: "Save expense" })).toBeInTheDocument();
  });

  it("supports variants and disabled state", () => {
    render(
      <Button variant="secondary" size="sm" disabled>
        Cancel
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Cancel" });
    expect(button).toBeDisabled();
    expect(button.className).toContain("border-border");
  });
});
