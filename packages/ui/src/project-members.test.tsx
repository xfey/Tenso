// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createRelayAccountRef, createRelayProjectRef } from "@tutti/shared/ids";
import type { ProjectAccess, ProjectAccessChange } from "@tutti/shared/schemas/api";
import { FailureLocaleContext, ProjectMembers } from "./index.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const owner: ProjectAccess["self"] = {
  account_ref: createRelayAccountRef(),
  display_name: "Shawn",
  role: "owner",
  state: "active",
  version: 2,
};
const member: ProjectAccess["self"] = {
  account_ref: createRelayAccountRef(),
  display_name: "Shawn",
  role: "member",
  state: "active",
  version: 3,
};
const removed: ProjectAccess["self"] = {
  account_ref: createRelayAccountRef(),
  display_name: "Lin",
  role: "member",
  state: "removed",
  version: 4,
};
const access: ProjectAccess = {
  relay_project_ref: createRelayProjectRef(),
  display_name: "Notes",
  surface: "standalone",
  self: owner,
  members: [owner, member],
  removed_members: [removed],
};

it("identifies the current member by account and preserves explicit owner removal confirmation", async () => {
  const element = document.createElement("div"),
    root = createRoot(element),
    confirm = vi.fn();
  function Controller() {
    const [selection, select] = useState<ProjectAccessChange | null>(null);
    return (
      <FailureLocaleContext.Provider value="zh-Hans">
        <ProjectMembers
          access={access}
          selection={selection}
          pending={false}
          onSelect={select}
          onConfirm={() => {
            confirm(selection);
          }}
        />
      </FailureLocaleContext.Provider>
    );
  }
  try {
    await act(() => Promise.resolve(root.render(<Controller />)));
    const people = element.querySelectorAll(".project-members-list[aria-label='成员'] > li");
    expect(people[0]?.textContent).toContain("Shawn（你）（所有者）");
    expect(people[1]?.textContent).not.toContain("（你）");
    expect(people[1]?.textContent).not.toContain("（成员）");
    expect(people[0]?.querySelector("button")).toBeNull();
    await act(() =>
      Promise.resolve(people[1]?.querySelector<HTMLButtonElement>("button")?.click()),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(element.querySelector(".desktop-access-confirmation")).not.toBeNull();
    await act(() =>
      Promise.resolve(
        element
          .querySelector<HTMLButtonElement>(".desktop-access-confirmation .action-button")
          ?.click(),
      ),
    );
    expect(confirm).toHaveBeenCalledWith({
      action: "remove",
      account_ref: member.account_ref,
      expected_version: 3,
    });
  } finally {
    await act(() => Promise.resolve(root.unmount()));
  }
});

it("keeps member leave available while hiding owner-only management and disabling pending actions", async () => {
  const element = document.createElement("div"),
    root = createRoot(element),
    select = vi.fn();
  const render = (pending: boolean) =>
    root.render(
      <ProjectMembers
        access={{ ...access, self: member }}
        selection={null}
        pending={pending}
        onSelect={select}
        onConfirm={vi.fn()}
      />,
    );
  try {
    await act(() => Promise.resolve(render(false)));
    expect(element.textContent).not.toContain("Removed members");
    expect(element.querySelectorAll(".project-member button")).toHaveLength(0);
    const leave = element.querySelector<HTMLButtonElement>(".desktop-setting-row.is-button")!;
    await act(() => Promise.resolve(leave.click()));
    expect(select).toHaveBeenCalledWith({
      action: "leave",
      account_ref: member.account_ref,
      expected_version: 3,
    });
    select.mockClear();
    await act(() => Promise.resolve(render(true)));
    expect(leave.disabled).toBe(true);
    await act(() => Promise.resolve(leave.click()));
    expect(select).not.toHaveBeenCalled();
  } finally {
    await act(() => Promise.resolve(root.unmount()));
  }
});
