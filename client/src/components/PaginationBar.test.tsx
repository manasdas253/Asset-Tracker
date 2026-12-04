// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PaginationBar, clampToPages, rangeText, readPageSize, savePageSize, totalPages } from "./PaginationBar";

afterEach(cleanup);

describe("pagination helpers", () => {
  it("counts pages and keeps the page in range", () => {
    expect(totalPages(0, 25)).toBe(1);
    expect(totalPages(5037, 25)).toBe(202);
    expect(totalPages(50, 25)).toBe(2);
    expect(clampToPages(0, 4)).toBe(1);
    expect(clampToPages(9, 4)).toBe(4);
    expect(clampToPages(Number.NaN, 4)).toBe(1);
  });
  it("describes the visible range with Indian digit grouping", () => {
    expect(rangeText(1, 25, 5037)).toBe("Showing 1–25 of 5,037");
    expect(rangeText(202, 25, 5037)).toBe("Showing 5,026–5,037 of 5,037");
    expect(rangeText(1, 25, 0)).toBe("Showing 0 of 0");
  });
  it("remembers only valid page sizes", () => {
    window.localStorage.clear();
    expect(readPageSize("k", 25)).toBe(25);
    savePageSize("k", 50);
    expect(readPageSize("k", 25)).toBe(50);
    window.localStorage.setItem("k", "7");
    expect(readPageSize("k", 25)).toBe(25);
  });
});

describe("PaginationBar", () => {
  it("navigates and changes page size", () => {
    const onPage = vi.fn();
    const onSize = vi.fn();
    render(<PaginationBar label="Demo" itemLabel="events" page={2} pageSize={10} total={35} onPageChange={onPage} onPageSizeChange={onSize} />);
    expect(screen.getByTestId("Demo-range").textContent).toBe("Showing 11–20 of 35 events");
    fireEvent.click(screen.getByRole("button", { name: "Demo: next page" }));
    fireEvent.click(screen.getByRole("button", { name: "Demo: previous page" }));
    fireEvent.click(screen.getByRole("button", { name: "Demo: first page" }));
    fireEvent.click(screen.getByRole("button", { name: "Demo: last page" }));
    expect(onPage.mock.calls.map(call => call[0])).toEqual([3, 1, 1, 4]);
    fireEvent.change(screen.getByLabelText("Demo: rows per page"), { target: { value: "100" } });
    expect(onSize).toHaveBeenCalledWith(100);
    expect(screen.getByLabelText("Demo: go to page").querySelectorAll("option")).toHaveLength(4);
  });
  it("disables buttons at the ends", () => {
    render(<PaginationBar label="Demo" itemLabel="events" page={1} pageSize={10} total={5} onPageChange={() => {}} onPageSizeChange={() => {}} />);
    for (const name of ["first", "previous", "next", "last"]) expect((screen.getByRole("button", { name: `Demo: ${name} page` }) as HTMLButtonElement).disabled).toBe(true);
  });
});
