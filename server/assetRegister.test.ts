import { describe, expect, it } from "vitest";
import { DEFAULT_REGISTER_STATE, nextSort, pageWindow, parseRegisterState, serializeRegisterState } from "../shared/assetRegister";
import { mergeFilterValues } from "../shared/assetRegister";

describe("asset register URL state", () => {
  it("falls back to safe defaults for missing or invalid values", () => {
    expect(parseRegisterState("")).toEqual(DEFAULT_REGISTER_STATE);
    const state = parseRegisterState("?page=-3&size=7&sort=password&dir=sideways");
    expect(state).toMatchObject({ page: 1, pageSize: 25, sortBy: "updatedAt", sortDir: "desc" });
  });

  it("round-trips a filtered, sorted view and keeps links short", () => {
    const state = { ...DEFAULT_REGISTER_STATE, search: "dell", status: "available", location: "Hyderabad HQ", page: 3, pageSize: 100, sortBy: "assetId" as const, sortDir: "asc" as const };
    const query = serializeRegisterState(state);
    expect(parseRegisterState(query)).toEqual(state);
    expect(serializeRegisterState(DEFAULT_REGISTER_STATE)).toBe("");
  });

  it("keeps dashboard tile links working", () => {
    expect(parseRegisterState("?status=group:in_use").status).toBe("group:in_use");
  });

  it("uses the remembered page size when the URL has none", () => {
    expect(parseRegisterState("", 50).pageSize).toBe(50);
  });
});

describe("sorting and paging helpers", () => {
  it("flips the direction on the same column and starts a new column ascending", () => {
    expect(nextSort({ sortBy: "name", sortDir: "asc" }, "name")).toEqual({ sortBy: "name", sortDir: "desc" });
    expect(nextSort({ sortBy: "name", sortDir: "desc" }, "status")).toEqual({ sortBy: "status", sortDir: "asc" });
    expect(nextSort({ sortBy: "name", sortDir: "asc" }, "updatedAt")).toEqual({ sortBy: "updatedAt", sortDir: "desc" });
  });

  it("shows every page when there are few, and gaps when there are many", () => {
    expect(pageWindow(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(1, 202)).toEqual([1, 2, null, 202]);
    expect(pageWindow(100, 202)).toEqual([1, null, 99, 100, 101, null, 202]);
    expect(pageWindow(202, 202)).toEqual([1, null, 201, 202]);
  });
});

describe("register filter values", () => {
  it("merges asset values with the catalog: trimmed, no blanks, no case duplicates, sorted", () => {
    expect(mergeFilterValues(["IT", " Finance ", null, "", "it", "Sales"], ["Finance", "HR", undefined])).toEqual(["Finance", "HR", "IT", "Sales"]);
  });
  it("orders numbers naturally", () => {
    expect(mergeFilterValues(["Floor 10", "Floor 2", "Floor 1"])).toEqual(["Floor 1", "Floor 2", "Floor 10"]);
  });
});

