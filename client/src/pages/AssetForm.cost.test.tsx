// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mutate = vi.fn();
vi.mock("@/lib/trpc", () => ({ trpc: { asset: { create: { useMutation: () => ({ mutate, isPending: false }) } } } }));
vi.mock("wouter", () => ({ Link: ({ href, children }: any) => <a href={href}>{children}</a>, useLocation: () => ["/assets/new", vi.fn()], useRoute: () => [false, null] }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/components/AssetPhotosDocuments", () => ({ AssetPhotosDocuments: () => null, PhotoPicker: () => null }));
vi.mock("@/components/QrExportButton", () => ({ QrExportButton: () => null }));

import { AssetForm } from "./AssetPages";

const cost = () => screen.getByLabelText(/Purchase cost \(INR ₹\)/) as HTMLInputElement;
function fillRequired() {
  fireEvent.change(screen.getAllByPlaceholderText("e.g. Latitude 7440")[0], { target: { value: "Laptop" } });
  fireEvent.change(screen.getByLabelText("Asset ID"), { target: { value: "IIMS-LAP-0001" } });
  fireEvent.change(screen.getByLabelText(/^Location/), { target: { value: "HQ" } });
}
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save & generate QR/ }));

beforeEach(() => mutate.mockClear());
afterEach(() => cleanup());

describe("Register an asset: Purchase Cost (INR ₹)", () => {
  it("marks the field required and shows no error before the user has touched it", () => {
    render(<AssetForm />);
    expect(screen.getByText("Purchase cost (INR ₹)").parentElement?.textContent).toContain("*");
    expect(cost().getAttribute("aria-required")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["", "Purchase Cost (INR ₹) is required."],
    ["0", "Purchase Cost (INR ₹) must be greater than ₹0."],
    ["-500", "Purchase Cost (INR ₹) must be greater than ₹0."],
    ["abc", "Purchase Cost (INR ₹) must be a number greater than ₹0, e.g. 500 or 18,000."],
    ["0.004", "Purchase Cost (INR ₹) must be at least ₹0.01; this amount would be saved as ₹0.00."],
  ])("blocks saving %j and shows the error beside the field", (value, message) => {
    render(<AssetForm />);
    fillRequired();
    fireEvent.change(cost(), { target: { value } });
    save();
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(cost().getAttribute("aria-invalid")).toBe("true");
  });

  it("shows the error when the field is left, and clears it once the amount is fixed", () => {
    render(<AssetForm />);
    fireEvent.blur(cost());
    expect(screen.getByRole("alert").textContent).toBe("Purchase Cost (INR ₹) is required.");
    fireEvent.change(cost(), { target: { value: "18,000" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["0.01", "500", "18,000", "1,50,000.50"])("saves a valid amount %j", value => {
    render(<AssetForm />);
    fillRequired();
    fireEvent.change(cost(), { target: { value } });
    save();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toMatchObject({ assetId: "IIMS-LAP-0001", purchaseCost: value });
  });
});

describe("Register an asset: Location", () => {
  const location = () => screen.getByLabelText(/^Location/) as HTMLInputElement;
  const locationAlert = () => document.getElementById("register-location-error");

  it("marks Location required and shows no error before it has been touched", () => {
    render(<AssetForm />);
    expect(screen.getByText("Location").parentElement?.textContent).toContain("*");
    expect(location().getAttribute("aria-required")).toBe("true");
    expect(locationAlert()).toBeNull();
  });

  it.each(["", "   "])("blocks saving a blank Location %j and shows “Location is required” beside the field", value => {
    render(<AssetForm />);
    fillRequired();
    fireEvent.change(cost(), { target: { value: "500" } });
    fireEvent.change(location(), { target: { value } });
    save();
    expect(mutate).not.toHaveBeenCalled();
    expect(locationAlert()?.textContent).toBe("Location is required");
    expect(location().getAttribute("aria-invalid")).toBe("true");
  });

  it("shows the error when the field is left blank, and clears it once a Location is typed", () => {
    render(<AssetForm />);
    fireEvent.blur(location());
    expect(locationAlert()?.textContent).toBe("Location is required");
    fireEvent.change(location(), { target: { value: "Pune Office" } });
    expect(locationAlert()).toBeNull();
  });

  it("saves when Location is filled", () => {
    render(<AssetForm />);
    fillRequired();
    fireEvent.change(cost(), { target: { value: "500" } });
    save();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toMatchObject({ locationName: "HQ" });
  });
});
