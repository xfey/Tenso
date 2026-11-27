import { describe, expect, it, vi } from "vitest";
import { ExternalReferenceAccess, ReferenceAuthorizationRequiredError } from "./service.js";

const source = {
  source_ref: `external_ref_${"a".repeat(32)}`,
  kind: "feishu_docx" as const,
  name: "Fixture",
  created_at: new Date().toISOString(),
};
const invocation = () => ({
  reference_invocation_ref: crypto.randomUUID(),
  expires_at: new Date(Date.now() + 60000).toISOString(),
});
function fixture() {
  const list = vi.fn().mockResolvedValue([]);
  const resolve = vi.fn().mockResolvedValue(source);
  const service = new ExternalReferenceAccess({
    list,
    resolve,
    createCache: () => {
      throw new Error("no download in resolve");
    },
    read: vi.fn(),
    recordRead: vi.fn(),
  });
  return { service, list, resolve };
}
describe("invocation-scoped lazy material resolution", () => {
  it("single-flights explicit resolution, admits only its source and isolates the next invocation", async () => {
    const f = fixture(),
      run = invocation();
    expect(await f.service.list(run)).toEqual([]);
    const [first, second] = await Promise.all([
      f.service.resolve(run, "observed-link"),
      f.service.resolve(run, "observed-link"),
    ]);
    expect(first).toEqual(second);
    expect(f.resolve).toHaveBeenCalledTimes(1);
    expect(await f.service.list(run)).toEqual([source]);
    expect(await f.service.list(invocation())).toEqual([]);
    expect(f.list).toHaveBeenCalledTimes(2);
  });
  it("never admits unauthorized material and allows a later explicit retry", async () => {
    const f = fixture(),
      run = invocation();
    f.resolve.mockRejectedValueOnce(
      new ReferenceAuthorizationRequiredError({
        kind: "authorization_required",
        authorization: {
          authorization_ref: `ref_auth_${"a".repeat(32)}`,
          profile: "docx",
          status: "pending",
          expires_at: run.expires_at,
        },
      }),
    );
    await expect(f.service.resolve(run, "link")).rejects.toThrow(
      "reference_authorization_required",
    );
    expect(await f.service.list(run)).toEqual([]);
    expect(await f.service.resolve(run, "link")).toEqual(source);
  });
  it("rejects expired invocations before and after asynchronous resolution and bounds admissions", async () => {
    const f = fixture();
    await expect(
      f.service.resolve({ ...invocation(), expires_at: new Date(0).toISOString() }, "link"),
    ).rejects.toThrow("reference_invocation_expired");
    expect(f.resolve).not.toHaveBeenCalled();
    const run = invocation();
    for (let i = 0; i < 32; i++) await f.service.resolve(run, `link-${i}`);
    await expect(f.service.resolve(run, "link-33")).rejects.toThrow(
      "reference_resolution_limit_reached",
    );
    const clock = vi.spyOn(Date, "now");
    try {
      const next = invocation();
      f.resolve.mockImplementationOnce(() => {
        clock.mockReturnValue(Date.parse(next.expires_at) + 1);
        return Promise.resolve(source);
      });
      await expect(f.service.resolve(next, "later-link")).rejects.toThrow(
        "reference_invocation_expired",
      );
    } finally {
      clock.mockRestore();
    }
  });
});
