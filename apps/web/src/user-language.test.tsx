// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { readUserLanguage, setUserLanguage, useUserLanguage } from "./user-language.js";
import { FailureLocaleContext } from "@tutti/ui";
import { UserLanguageSelect } from "./ui/user-language-select.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => {
  vi.restoreAllMocks();
  setUserLanguage("system");
  localStorage.clear();
});

it("follows system language and storage changes without touching project state", async () => {
  const languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(["zh-CN"]);
  const element = document.createElement("div");
  const root = createRoot(element);
  function Preference() {
    const value = useUserLanguage();
    return (
      <span>
        {value.preference}:{value.locale}
      </span>
    );
  }
  await act(() => Promise.resolve(root.render(<Preference />)));
  expect(element.textContent).toBe("system:zh-Hans");
  await act(() => Promise.resolve(setUserLanguage("en")));
  expect(readUserLanguage()).toBe("en");
  expect(localStorage.getItem("tenso.user-language")).toBe("en");
  expect(element.textContent).toBe("en:en");
  await act(() => {
    localStorage.setItem("tenso.user-language", "system");
    window.dispatchEvent(new Event("storage"));
    return Promise.resolve();
  });
  expect(element.textContent).toBe("system:zh-Hans");
  await act(() => {
    languages.mockReturnValue(["en-US"]);
    window.dispatchEvent(new Event("languagechange"));
    return Promise.resolve();
  });
  expect(element.textContent).toBe("system:en");
  await act(() => Promise.resolve(root.unmount()));
});

it("keeps an explicit selection when browser storage writes fail", () => {
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("storage full");
  });
  setUserLanguage("zh-Hans");
  expect(readUserLanguage()).toBe("zh-Hans");
  write.mockRestore();
  setUserLanguage("en");
  expect(readUserLanguage()).toBe("en");
});

it("uses the native preference and only sends the allowlisted language action", async () => {
  const request = vi.fn().mockResolvedValue({});
  const fetch = vi.spyOn(globalThis, "fetch");
  Object.defineProperty(window, "tensoDesktop", {
    configurable: true,
    value: {
      capabilities: ["language_preference"],
      languagePreference: "zh-Hans",
      request,
    },
  });
  try {
    expect(readUserLanguage()).toBe("zh-Hans");
    setUserLanguage("en");
    await Promise.resolve();
    expect(request.mock.calls).toEqual([[{ action: "set_language", preference: "en" }]]);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(window, "tensoDesktop");
  }
});

it.each([
  ["zh-CN", "zh-Hans"],
  ["zh-TW", "zh-Hans"],
  ["en-US", "en"],
  ["fr-FR", "en"],
])("login offers only Chinese/English and resolves %s to %s", async (systemLanguage, expected) => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue([systemLanguage]);
  const element = document.createElement("div");
  const root = createRoot(element);
  function LoginLanguage() {
    const { locale } = useUserLanguage();
    return (
      <FailureLocaleContext.Provider value={locale}>
        <UserLanguageSelect showSystem={false} />
      </FailureLocaleContext.Provider>
    );
  }
  try {
    await act(() => Promise.resolve(root.render(<LoginLanguage />)));
    const select = element.querySelector("select")!;
    expect([...select.options].map((option) => option.value)).toEqual(["zh-Hans", "en"]);
    expect(select.value).toBe(expected);
    await act(() => {
      select.value = expected === "en" ? "zh-Hans" : "en";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return Promise.resolve();
    });
    expect(readUserLanguage()).toBe(expected === "en" ? "zh-Hans" : "en");
  } finally {
    await act(() => Promise.resolve(root.unmount()));
  }
});
