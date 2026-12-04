// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LoginPage from "./LoginPage";
import { safeReturnTo } from "@/const";

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), error: null as null | { message: string } }));
vi.mock("@/lib/trpc", () => ({ trpc: { auth: { login: { useMutation: () => ({ mutate: mocks.mutate, isPending: false, error: mocks.error }) } } } }));
afterEach(() => { cleanup(); mocks.mutate.mockReset(); mocks.error = null; });

describe("local employee login", () => {
  it("submits Employee ID/password and preserves the existing brand panel", () => {
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText("Employee ID"), { target: { value: "EMP001" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Temporary secret password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(mocks.mutate).toHaveBeenCalledWith({ employeeId: "EMP001", password: "Temporary secret password" });
    expect(screen.getAllByAltText("CKA Birla Group | IIMS").length).toBe(1);
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeTruthy();
    expect(screen.getAllByText("IIMS (CKA Birla Group)").length).toBeGreaterThan(0);
    expect(screen.queryByText("Continue with Google")).toBeNull();
  });
  it("shows rejected login feedback without exposing a password", () => {
    mocks.error = { message: "Invalid Employee ID or password, or account unavailable." };
    render(<LoginPage />);
    expect(screen.getByRole("alert").textContent).toBe(mocks.error.message);
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("password");
  });
  it("keeps the existing field limits and required checks", () => {
    render(<LoginPage />);
    const id = screen.getByLabelText("Employee ID");
    const password = screen.getByLabelText("Password");
    expect(id.hasAttribute("required")).toBe(true);
    expect(password.hasAttribute("required")).toBe(true);
    expect(id.getAttribute("maxLength")).toBe("80");
    expect(password.getAttribute("maxLength")).toBe("128");
    expect(id.getAttribute("autoComplete")).toBe("username");
    expect(password.getAttribute("autoComplete")).toBe("current-password");
  });
  it("shows and hides the password without submitting the form", () => {
    render(<LoginPage />);
    const password = screen.getByLabelText("Password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password.getAttribute("type")).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password.getAttribute("type")).toBe("password");
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it("preserves local QR return paths and rejects external redirects", () => {
    expect(safeReturnTo("/asset/QR-EXISTING?scan=1")).toBe("/asset/QR-EXISTING?scan=1");
    for (const path of ["https://attacker.example", "//attacker.example", "/\\attacker.example", "/login?returnTo=//attacker.example", null]) expect(safeReturnTo(path)).toBe("/");
  });
});
