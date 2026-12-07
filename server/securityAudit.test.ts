import { describe, expect, it } from "vitest";
import { AUDIT_POLICIES, diffRecords, redact } from "./securityAudit";

describe("security audit redaction", () => {
  it("never keeps passwords, tokens, file contents or CSV bodies", () => {
    const safe = JSON.stringify(
      redact({
        password: "hunter2-very-secret",
        currentPassword: "old-secret",
        newPassword: "new-secret",
        token: "QR-abcdefghijklmnop",
        sessionToken: "s3ss10n",
        dataBase64: "JVBERi0xLjQgc2VjcmV0",
        photo: {
          name: "proof.png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo",
        },
        photos: [{ name: "a.png", dataUrl: "data:image/png;base64,AAAA" }],
        fileUrl: "data:application/pdf;base64,JVBERi0=",
        csv: "Asset ID,Name\nA-1,Laptop\nA-2,Phone",
        nested: { apiKey: "k-123", note: "kept" },
        name: "Office laptop",
      })
    );
    for (const secret of [
      "hunter2",
      "old-secret",
      "new-secret",
      "QR-abcdefgh",
      "s3ss10n",
      "JVBERi0",
      "iVBORw0KGgo",
      "AAAA",
      "k-123",
      "A-1,Laptop",
    ])
      expect(safe).not.toContain(secret);
    expect(JSON.parse(safe)).toMatchObject({
      name: "Office laptop",
      nested: { note: "kept" },
      photo: "[photo proof.png, content omitted]",
      photos: "[1 photo(s), content omitted]",
      csv: "[CSV content omitted, 3 lines]",
    });
  });

  it("truncates long text", () => {
    expect((redact("x".repeat(1000)) as string).length).toBeLessThanOrEqual(
      201
    );
  });
});

describe("security audit field changes", () => {
  it("lists only changed fields with before and after values", () => {
    const changes = diffRecords(
      {
        id: 1,
        name: "Laptop",
        status: "available",
        locationName: "HQ",
        updatedAt: new Date(1),
        lastActivityAt: new Date(1),
      },
      {
        id: 1,
        name: "Laptop",
        status: "checked_out",
        locationName: null,
        updatedAt: new Date(2),
        lastActivityAt: new Date(2),
      }
    );
    expect(changes).toEqual([
      { field: "Status", before: "available", after: "checked_out" },
      { field: "Location Name", before: "HQ", after: null },
    ]);
  });

  it("shows only that a sensitive field changed", () => {
    expect(
      diffRecords(
        { passwordHash: "$argon2id$old", isActive: 1 },
        { passwordHash: "$argon2id$new", isActive: 0 }
      )
    ).toEqual([
      { field: "Password", before: "[hidden]", after: "[changed]" },
      { field: "Is Active", before: "1", after: "0" },
    ]);
  });

  it("covers every required kind of event", () => {
    const actions = new Set(
      Object.values(AUDIT_POLICIES).flatMap(policy =>
        typeof policy.action === "string"
          ? [policy.action]
          : [
              policy.action({ action: "checkout" }),
              policy.action({ action: "damage" }),
            ]
      )
    );
    for (const action of [
      "login",
      "logout",
      "asset_created",
      "asset_updated",
      "asset_checked_out",
      "asset_checked_in",
      "asset_transferred",
      "physical_verification_submitted",
      "photo_uploaded",
      "document_uploaded",
      "report_exported",
      "employee_registered",
      "account_status_changed",
      "asset_permission_changed",
      "password_reset",
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
  });
});
