import { useUiText } from "../failure-notice.js";
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from "react";
import { ChevronDown, FolderOpen, Monitor, Search } from "lucide-react";
import { ProjectListStatusIcon, type ProjectListStatus } from "./project-status-icon.js";

export function ProjectStudio({
  brand,
  account,
  actions,
  toolbar,
  children,
  rail,
}: {
  brand: ReactNode;
  account: ReactNode;
  actions: ReactNode;
  toolbar: Omit<ComponentProps<typeof StudioToolbar>, "panelId">;
  children: ReactNode;
  rail: ReactNode;
}) {
  const t = useUiText();

  const panelId = useId();
  const computer = toolbar.connected && toolbar.local;
  return (
    <div className="project-studio">
      <header className="studio-header">
        {brand}
        <div className="studio-account">{account}</div>
      </header>
      <main className="studio-main" aria-label={t("Project Center")}>
        <header className="studio-heading">
          <div>
            <p className="studio-eyebrow">{t("One place to begin")}</p>
            <h1>
              {t("Projects")}
              <span>.</span>
            </h1>
          </div>
          <div className="studio-heading-actions">{actions}</div>
        </header>
        <div className={`studio-grid${computer ? " is-computer-scope" : ""}`}>
          <section className="studio-projects" aria-label={t("Projects")}>
            <StudioToolbar {...toolbar} panelId={panelId} />
            <div
              id={panelId}
              role={toolbar.connected ? "tabpanel" : "region"}
              aria-labelledby={
                toolbar.connected ? `${panelId}-${computer ? "computer" : "account"}` : undefined
              }
              aria-label={toolbar.connected ? undefined : t("Your projects")}
              tabIndex={toolbar.connected ? 0 : undefined}
              className="studio-project-panel"
            >
              {children}
            </div>
          </section>
          {rail}
        </div>
      </main>
    </div>
  );
}

export function StudioToolbar({
  local,
  onLocalChange,
  search,
  onSearchChange,
  connected,
  panelId,
}: {
  local: boolean;
  onLocalChange: (local: boolean) => void;
  search: string;
  onSearchChange: (value: string) => void;
  connected: boolean;
  panelId: string;
}) {
  const t = useUiText();

  return (
    <div className="studio-toolbar">
      {connected ? (
        <div
          className="studio-filters"
          role="tablist"
          aria-label={t("Project scope")}
          onKeyDown={(event) => {
            const next =
              event.key === "Home"
                ? false
                : event.key === "End"
                  ? true
                  : event.key === "ArrowLeft" || event.key === "ArrowRight"
                    ? !local
                    : null;
            if (next === null) return;
            event.preventDefault();
            onLocalChange(next);
            const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            tabs[Number(next)]?.focus();
          }}
        >
          {[false, true].map((computer) => (
            <button
              key={String(computer)}
              type="button"
              role="tab"
              id={`${panelId}-${computer ? "computer" : "account"}`}
              aria-controls={panelId}
              aria-selected={local === computer}
              tabIndex={local === computer ? 0 : -1}
              onClick={() => onLocalChange(computer)}
            >
              {computer ? <Monitor aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
              {computer ? t("This computer") : t("Your projects")}
            </button>
          ))}
        </div>
      ) : null}
      <label className="studio-search">
        <Search aria-hidden="true" />
        <input
          type="search"
          aria-label={t("Find a project")}
          placeholder={t("Find a project")}
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
        />
      </label>
    </div>
  );
}

export function StudioUnavailableProjects({
  label,
  count,
  open,
  onOpenChange,
  children,
}: {
  label?: string;
  count: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const t = useUiText();
  label ??= t("Currently unavailable");

  const id = useId();
  return (
    <div className="studio-unavailable">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
      >
        <ChevronDown aria-hidden="true" />
        {label} <span>({count})</span>
      </button>
      <div id={id}>{open ? children : null}</div>
    </div>
  );
}

export function StudioComputerActions({ children }: { children: ReactNode }) {
  return <div className="studio-computer-controls">{children}</div>;
}

export function StudioProjectRow({
  title,
  status,
  meta,
  local,
  selected,
  onSelect,
  action,
  children,
}: {
  title: string;
  status: ProjectListStatus;
  meta: string;
  local: boolean;
  selected: boolean;
  onSelect: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  const t = useUiText();

  const detailsId = useId();
  const item = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    // Reveal only on expansion, never on projection refresh or content updates.
    const frame = requestAnimationFrame(() => {
      const element = item.current;
      if (!element) return;
      const bounds = element.getBoundingClientRect();
      if (bounds.top >= 16 && bounds.bottom <= window.innerHeight - 16) return;
      element.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [selected]);
  return (
    <div ref={item} className={`studio-project-item${selected ? " is-selected" : ""}`}>
      <div className="studio-project-row">
        <button
          type="button"
          className="studio-project-select"
          onClick={onSelect}
          aria-expanded={selected}
          aria-controls={detailsId}
          aria-label={t("Details for {0}", { "0": title })}
        >
          <span className="studio-monogram" aria-hidden="true">
            {Array.from(title)[0]}
          </span>
          <span className="studio-project-copy">
            <strong>{title}</strong>
            <span>
              {meta}
              {local ? (
                <span className="studio-local-label">
                  <Monitor aria-hidden="true" />
                  {t("This computer")}
                </span>
              ) : null}
            </span>
          </span>
          <ChevronDown className="studio-project-chevron" aria-hidden="true" />
        </button>
        <span className="studio-project-status">
          <ProjectListStatusIcon status={status} />
        </span>
        <div className="studio-row-actions">{action}</div>
      </div>
      <div id={detailsId} hidden={!selected}>
        {selected ? children : null}
      </div>
    </div>
  );
}

export function StudioProjectDetails({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const t = useUiText();

  return (
    <section className="studio-details" aria-label={t("Selected project: {0}", { "0": title })}>
      <div className="studio-detail-copy">{children}</div>
      <div className="studio-detail-actions">{actions}</div>
    </section>
  );
}

export function StudioComputerRail({
  state,
  version,
  children,
}: {
  state: "connected" | "disconnected" | "lost";
  version?: string;
  children: ReactNode;
}) {
  const t = useUiText();

  return (
    <aside className="studio-computer" aria-label={t("This computer")}>
      <header>
        <h2>{t("This computer")}</h2>
        <span className={`studio-connection ${state === "connected" ? "is-connected" : ""}`}>
          {state === "connected"
            ? t("Connected")
            : state === "lost"
              ? t("Connection lost")
              : t("Not connected")}
        </span>
      </header>
      <div className="studio-computer-drawing" aria-hidden="true">
        <div>
          <span>&gt; tenso</span>
          <small>
            {state === "connected" ? t("Connected to your projects.") : t("Ready to connect.")}
          </small>
          <span>_</span>
        </div>
      </div>
      <h3>
        {state === "connected" ? (
          <>
            {t("Your computer.")}
            <br />
            <em>{t("Your workspace.")}</em>
          </>
        ) : (
          <>
            {t("Bring your")}
            <br />
            <em>{t("projects closer.")}</em>
          </>
        )}
      </h3>
      <p>
        {state === "connected"
          ? t("Manage local projects without leaving this page.")
          : state === "lost"
            ? t("Reconnect to manage local projects. Your hosts may still be running.")
            : t("Connect Tenso on this computer to manage your local projects here.")}
      </p>
      <div className="studio-computer-actions">{children}</div>
      {version ? <small className="studio-version">Tenso {version}</small> : null}
    </aside>
  );
}
