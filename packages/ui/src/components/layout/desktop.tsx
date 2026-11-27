import { useUiText } from "../failure-notice.js";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { createPortal } from "react-dom";
import { Globe2, LoaderCircle, PanelLeft, Settings } from "lucide-react";
import { IconButton, QuietButton } from "../button.js";

const DesktopLayoutContext = createContext(false);
const BrowserWorkspaceContext = createContext(false);
const NarrowBrowserWorkspaceContext = createContext(false);
const DesktopSlotsContext = createContext<{
  title: HTMLDivElement | null;
  actions: HTMLDivElement | null;
  navigation: HTMLDivElement | null;
  setNavigation: (element: HTMLDivElement | null) => void;
  closeNavigation: () => void;
} | null>(null);

/** The current project's navigation stays beside its row, including unread state. */
export function DesktopProjectNavigation() {
  const slots = useContext(DesktopSlotsContext);
  return <div className="desktop-project-children" ref={slots?.setNavigation} />;
}
export const useCloseDesktopNavigation = () => useContext(DesktopSlotsContext)?.closeNavigation;
export const useDesktopLayout = () => useContext(DesktopLayoutContext);
export const useBrowserWorkspaceLayout = () => useContext(BrowserWorkspaceContext);
export const useNarrowBrowserWorkspace = () => useContext(NarrowBrowserWorkspaceContext);

/** Presentation only. Native capabilities, account and project authority stay in the app. */
export function DesktopShell(props: {
  navigation: ReactNode;
  projects: ReactNode;
  footer: ReactNode;
  title: ReactNode;
  children: ReactNode;
  onOpenBrowser?: (() => void) | undefined;
  inviteAction?: ReactNode;
  onOpenApp?: (() => void) | undefined;
  onWindowDrag?: (() => void) | undefined;
  presentation?: "native" | "browser";
  brand?: ReactNode;
  navigationKey?: string;
}) {
  const t = useUiText();

  const browser = props.presentation === "browser";
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(
    () =>
      browser && typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches,
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => setMobileOpen(false), [props.navigationKey]);
  useEffect(() => {
    if (!browser) return;
    const media = window.matchMedia("(max-width: 700px)");
    const close = () => {
      setNarrow(media.matches);
      if (!media.matches) setMobileOpen(false);
    };
    close();
    media.addEventListener("change", close);
    return () => media.removeEventListener("change", close);
  }, [browser]);
  const [title, setTitle] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [navigation, setNavigation] = useState<HTMLDivElement | null>(null);
  const drag = (event: MouseEvent) => {
    if (event.button !== 0 || !event.isTrusted || !(event.target instanceof Element)) return;
    if (
      event.target.closest(
        'button, a, input, textarea, select, summary, [contenteditable="true"], [role="button"]',
      )
    )
      return;
    props.onWindowDrag?.();
  };
  const toggle = (
    <IconButton
      type="button"
      appearance="plain"
      onClick={() => setCollapsed(!collapsed)}
      label={collapsed ? t("Show sidebar") : t("Hide sidebar")}
      aria-expanded={!collapsed}
      icon={<PanelLeft aria-hidden="true" />}
    />
  );
  return (
    <DesktopLayoutContext.Provider value>
      <BrowserWorkspaceContext.Provider value={browser}>
        <NarrowBrowserWorkspaceContext.Provider value={browser && narrow}>
          <DesktopSlotsContext.Provider
            value={{
              title,
              actions,
              navigation,
              setNavigation,
              closeNavigation: () => setMobileOpen(false),
            }}
          >
            <div
              className={`desktop-shell${browser ? " is-browser" : ""}${collapsed ? " is-collapsed" : ""}`}
            >
              {!narrow ? (
                <aside
                  className="desktop-sidebar"
                  aria-label={t("App navigation")}
                  onMouseDown={drag}
                >
                  <div className="desktop-sidebar-toolbar">
                    {browser && props.brand ? (
                      <div className="desktop-sidebar-brand">{props.brand}</div>
                    ) : null}
                    {toggle}
                  </div>
                  <nav className="desktop-project-navigation" aria-label={t("Projects")}>
                    {props.navigation}
                    {props.projects}
                  </nav>
                  <div className="desktop-sidebar-footer">{props.footer}</div>
                </aside>
              ) : null}
              <main className="desktop-main">
                <header className="desktop-toolbar" onMouseDown={drag}>
                  {browser ? (
                    <IconButton
                      className="desktop-mobile-navigation-trigger"
                      type="button"
                      appearance="plain"
                      label={t("Show sidebar")}
                      aria-expanded={mobileOpen}
                      onClick={(event) => {
                        mobileTrigger.current = event.currentTarget;
                        setMobileOpen(true);
                      }}
                      icon={<PanelLeft aria-hidden="true" />}
                    />
                  ) : null}
                  {collapsed && !narrow ? (
                    <div className="desktop-sidebar-restore">{toggle}</div>
                  ) : null}
                  <div className="desktop-toolbar-heading">
                    <span className="desktop-toolbar-fallback">{props.title}</span>
                    <div className="desktop-toolbar-context" ref={setTitle} />
                  </div>
                  <div className="desktop-toolbar-actions">
                    <div className="desktop-toolbar-context-actions" ref={setActions} />
                    {props.inviteAction}
                    {props.onOpenApp ? (
                      <QuietButton onClick={props.onOpenApp}>{t("Open in App")}</QuietButton>
                    ) : null}
                    {props.onOpenBrowser ? (
                      <IconButton
                        type="button"
                        appearance="plain"
                        onClick={props.onOpenBrowser}
                        label={t("Open in browser")}
                        icon={<Globe2 aria-hidden="true" />}
                      />
                    ) : null}
                  </div>
                </header>
                <div className="desktop-content">{props.children}</div>
              </main>
              {browser && narrow ? (
                <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
                  <Dialog.Portal>
                    <Dialog.Overlay className="desktop-mobile-navigation-overlay" />
                    <Dialog.Content
                      className="desktop-mobile-navigation desktop-shell is-browser"
                      aria-describedby={undefined}
                      onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        mobileTrigger.current?.focus();
                      }}
                    >
                      <Dialog.Title className="visually-hidden">{t("Projects")}</Dialog.Title>
                      <aside className="desktop-sidebar">
                        <div className="desktop-sidebar-toolbar">
                          {props.brand ? (
                            <div className="desktop-sidebar-brand">{props.brand}</div>
                          ) : null}
                          <IconButton
                            appearance="plain"
                            label={t("Hide sidebar")}
                            icon={<PanelLeft />}
                            onClick={() => setMobileOpen(false)}
                          />
                        </div>
                        <nav className="desktop-project-navigation" aria-label={t("Projects")}>
                          {props.navigation}
                          {props.projects}
                        </nav>
                        <div className="desktop-sidebar-footer">{props.footer}</div>
                      </aside>
                    </Dialog.Content>
                  </Dialog.Portal>
                </Dialog.Root>
              ) : null}
            </div>
          </DesktopSlotsContext.Provider>
        </NarrowBrowserWorkspaceContext.Provider>
      </BrowserWorkspaceContext.Provider>
    </DesktopLayoutContext.Provider>
  );
}

export function DesktopSidebarStatus({ label }: { label: string }) {
  return (
    <div className="desktop-sidebar-status" role="status">
      <LoaderCircle aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function DesktopNavItem(props: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  nested?: boolean;
  create?: boolean;
  tone?: "danger";
  expanded?: boolean;
  badge?: string | undefined;
  indicator?: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  const slots = useContext(DesktopSlotsContext);
  return (
    <button
      type="button"
      className={`desktop-nav-item${props.active ? " is-active" : ""}${props.nested ? " is-nested" : ""}${props.create ? " is-create" : ""}${props.tone === "danger" ? " is-danger" : ""}`}
      aria-current={props.active ? "page" : undefined}
      aria-expanded={props.expanded}
      onClick={() => {
        props.onClick();
        if (props.nested) slots?.closeNavigation();
      }}
      disabled={props.disabled}
    >
      {props.icon}
      <span>{props.label}</span>
      {props.badge ? (
        <span className="desktop-nav-badge" aria-label={props.badge} title={props.badge} />
      ) : null}
      {props.indicator}
    </button>
  );
}

/** One label and icon for local management and connected Workspace settings. */
export function DesktopProjectSettingsNavItem(props: { active?: boolean; onClick: () => void }) {
  const t = useUiText();

  return <DesktopNavItem {...props} label={t("Settings")} icon={<Settings />} nested />;
}

/** Controlled secondary views in the existing titlebar; navigation stays in the app. */
export function DesktopViewSwitch(props: {
  label: string;
  value: string;
  items: { value: string; label: string; onSelect?: (() => void) | undefined }[];
}) {
  return (
    <div className="desktop-view-switch" role="group" aria-label={props.label}>
      {props.items.map((item) => (
        <button
          key={item.value}
          type="button"
          aria-pressed={props.value === item.value}
          onClick={props.value === item.value ? undefined : item.onSelect}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function DesktopPage({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="desktop-page">
      <header className="desktop-page-heading">
        <h1>{title}</h1>
        {action}
      </header>
      {children}
    </section>
  );
}

export function DesktopWorkspaceFrame({
  title,
  actions,
  navigation,
  children,
  rail,
}: {
  title: ReactNode;
  actions?: ReactNode;
  navigation: ReactNode;
  children: ReactNode;
  rail?: ReactNode;
}) {
  const slots = useContext(DesktopSlotsContext);
  return (
    <div className={`desktop-workspace${rail ? " has-rail" : ""}`}>
      {slots?.title ? createPortal(title, slots.title) : null}
      {slots?.actions ? createPortal(actions, slots.actions) : null}
      {slots?.navigation ? createPortal(navigation, slots.navigation) : null}
      <div className="desktop-workspace-body">{children}</div>
      {rail}
    </div>
  );
}
