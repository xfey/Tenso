import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { useUiText } from "../failure-notice.js";
import {
  ChartColumnBig,
  Check,
  ChevronRight,
  FileText,
  LoaderCircle,
  ListChecks,
  MessagesSquare,
  MonitorPlay,
  Play,
  Send,
  Settings,
  Sparkles,
  SquareDashed,
  Workflow,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { ScratchpadIcon } from "../workspace/scratchpad-icon.js";

import {
  artifactScrollAt,
  clamp,
  executionStageAt,
  FILM_TIMINGS,
  progressBetween,
} from "./homepage-motion-timeline.js";

export type HomepageMotionAssets = {
  logoSrc: string;
  tuttiAvatarSrc: string;
  scoreSrc: string;
  humanAvatars: {
    fey: string;
    avery: string;
    jun: string;
  };
};

function revealStyle(progress: number): CSSProperties {
  return {
    "--reveal": progress,
  } as CSSProperties;
}

function mixHex(from: string, to: string, progress: number): string {
  const valueAt = (value: string, offset: number) =>
    Number.parseInt(value.slice(offset, offset + 2), 16);
  const channel = (offset: number) =>
    Math.round(valueAt(from, offset) + (valueAt(to, offset) - valueAt(from, offset)) * progress)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

function scoreCadenceProgress(time: number): number {
  const progress = clamp(
    (time - FILM_TIMINGS.runEnd) / (FILM_TIMINGS.executionComplete - FILM_TIMINGS.runEnd),
  );
  return progress + progress * progress - progress * progress * progress;
}

type HumanAvatarKind = "fey" | "avery" | "jun";

type RevealProps = {
  progress: number;
  children: ReactNode;
  className?: string;
};

function Reveal({ progress, children, className = "" }: RevealProps) {
  return (
    <div className={`scene-reveal ${className}`} style={revealStyle(progress)}>
      {children}
    </div>
  );
}

type SceneMessageProps = {
  progress: number;
  author: string;
  avatar: HumanAvatarKind | "tutti";
  tone: "green" | "blue" | "yellow";
  timestamp: string;
  online?: boolean;
  assets: HomepageMotionAssets;
  children: ReactNode;
};

function SceneMessage({
  progress,
  author,
  avatar,
  tone,
  timestamp,
  online = false,
  assets,
  children,
}: SceneMessageProps) {
  return (
    <article className="scene-message" style={revealStyle(progress)}>
      <span
        className={`scene-avatar is-${tone} ${avatar === "tutti" ? "is-tutti" : ""} ${online ? "is-online" : ""}`}
        aria-hidden="true"
      >
        {avatar === "tutti" ? (
          <img className="scene-avatar-image" src={assets.tuttiAvatarSrc} alt="" />
        ) : (
          <img className="scene-avatar-image" src={assets.humanAvatars[avatar]} alt="" />
        )}
      </span>
      <div className="scene-message-copy">
        <header>
          <strong>{author}</strong>
          <span>{timestamp}</span>
        </header>
        <p>{children}</p>
      </div>
    </article>
  );
}

export function SceneSidebar({ time, assets }: { time: number; assets: HomepageMotionAssets }) {
  const t = useUiText();

  const artifactLive = time >= FILM_TIMINGS.artifactLive;
  const artifactActive = time >= FILM_TIMINGS.artifactClick;
  const running = time >= FILM_TIMINGS.runEnd && time < FILM_TIMINGS.executionComplete;
  const statusProgress = progressBetween(time, FILM_TIMINGS.runEnd, 19.2);
  const liveProgress = progressBetween(time, FILM_TIMINGS.artifactLive, 30.92);

  return (
    <aside className="scene-sidebar">
      <button className="scene-brand" type="button" aria-label="Tenso" tabIndex={-1}>
        <img src={assets.logoSrc} alt="" />
      </button>
      <div className="scene-nav-stack">
        <nav className="scene-nav" aria-label={t("Workspace pages")}>
          <button
            className={!artifactActive ? "is-active" : ""}
            type="button"
            aria-label={t("Chat")}
            tabIndex={-1}
          >
            <MessagesSquare aria-hidden="true" />
          </button>
          <button type="button" aria-label={t("Worklist")} tabIndex={-1}>
            <ListChecks aria-hidden="true" />
          </button>
          <button
            className={artifactActive ? "is-active" : ""}
            type="button"
            aria-label={t("Artifacts")}
            tabIndex={-1}
          >
            <MonitorPlay aria-hidden="true" />
            {artifactLive ? (
              <span className="scene-live-pill" style={revealStyle(liveProgress)}>
                {t("Live")}
              </span>
            ) : null}
          </button>
          <button type="button" aria-label={t("References")} tabIndex={-1}>
            <FileText aria-hidden="true" />
          </button>
          <button type="button" aria-label={t("Skills")} tabIndex={-1}>
            <Sparkles aria-hidden="true" />
          </button>
          <button type="button" aria-label={t("Timeline")} tabIndex={-1}>
            <ChartColumnBig aria-hidden="true" />
          </button>
        </nav>
        {running ? (
          <button
            className="scene-status-entry is-running"
            style={revealStyle(statusProgress)}
            type="button"
            aria-label={t("Task running")}
            tabIndex={-1}
          >
            <LoaderCircle aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <button className="scene-settings" type="button" aria-label={t("Settings")} tabIndex={-1}>
        <Settings aria-hidden="true" />
      </button>
    </aside>
  );
}

export function ChatScene({ time, assets }: { time: number; assets: HomepageMotionAssets }) {
  const t = useUiText();

  const resultProgress = progressBetween(time, 30.35, 30.92);

  return (
    <section className="scene-panel scene-chat-panel">
      <header className="scene-panel-header">
        <span className="scene-icon-tile">
          <MessagesSquare aria-hidden="true" />
        </span>
        <div>
          <h2>{t("Morrow Studio")}</h2>
          <p>{t("Ceramics storefront")}</p>
        </div>
        <span className="scene-members" aria-hidden="true">
          <i className="is-green">
            <img className="scene-avatar-image" src={assets.humanAvatars.fey} alt="" />
          </i>
          <i className="is-blue">
            <img className="scene-avatar-image" src={assets.humanAvatars.avery} alt="" />
          </i>
          <i className="is-yellow">
            <img className="scene-avatar-image" src={assets.humanAvatars.jun} alt="" />
          </i>
        </span>
      </header>

      <div className="scene-chat-stream">
        <SceneMessage
          progress={progressBetween(time, 1.35, 2.05)}
          author="Fey"
          avatar="fey"
          tone="green"
          timestamp="10:12"
          online
          assets={assets}
        >
          {t("🏺 Let's build an online shop for our ceramics studio.")}
        </SceneMessage>
        <SceneMessage
          progress={progressBetween(time, 2.65, 3.35)}
          author="Avery"
          avatar="avery"
          tone="blue"
          timestamp="10:13"
          online
          assets={assets}
        >
          {t("✨ Keep it warm, minimal, and editorial.")}
        </SceneMessage>
        <SceneMessage
          progress={progressBetween(time, 3.95, 4.65)}
          author="Jun"
          avatar="jun"
          tone="yellow"
          timestamp="10:14"
          online
          assets={assets}
        >
          {t("🎨 Let people preview every piece in different glazes.")}
        </SceneMessage>
        <SceneMessage
          progress={progressBetween(time, 5.25, 5.95)}
          author="Tenso"
          avatar="tutti"
          tone="green"
          timestamp="10:15"
          assets={assets}
        >
          {t("Got it — I'll put it together. ✨")}
        </SceneMessage>

        <article className="scene-task-result" style={revealStyle(resultProgress)}>
          <span className="scene-task-result-rail" aria-hidden="true" />
          <span className="scene-task-result-icon" aria-hidden="true">
            <Check />
          </span>
          <div>
            <span>{t("Task completed")}</span>
            <strong>{t("Build ceramics storefront")}</strong>
            <small>{t("Storefront")}</small>
            <p>{t("Warm editorial shopping and glaze previews are ready in Artifacts.")}</p>
          </div>
          <ChevronRight className="scene-task-result-chevron" aria-hidden="true" />
        </article>
      </div>

      <div className="scene-composer" aria-hidden="true">
        <span>{t("Write a message")}</span>
        <Send />
      </div>
    </section>
  );
}

type ScratchpadRowProps = {
  progress: number;
  icon: ReactNode;
  children: ReactNode;
};

function ScratchpadRow({ progress, icon, children }: ScratchpadRowProps) {
  return (
    <div className="scene-scratchpad-row" style={revealStyle(progress)}>
      <span aria-hidden="true">{icon}</span>
      <p>{children}</p>
    </div>
  );
}

export function ScratchpadScene({ time }: { time: number }) {
  const t = useUiText();

  const collapseProgress = progressBetween(time, FILM_TIMINGS.runEnd, 19.18);
  const scratchpadStyle = {
    "--scratchpad-collapse": collapseProgress,
  } as CSSProperties;

  return (
    <section className="scene-panel scene-scratchpad-panel" style={scratchpadStyle}>
      <header className="scene-panel-header">
        <span className="scene-icon-tile">
          <ScratchpadIcon aria-hidden="true" />
        </span>
        <h2>{t("Scratchpad")}</h2>
      </header>
      <div className="scene-scratchpad-body">
        <Reveal progress={progressBetween(time, 8.95, 10)} className="scene-scratchpad-intro">
          <h3>{t("Ceramics storefront")}</h3>
          <p>
            {t(
              "A warm, editorial storefront for a small-batch studio, centered on tactile product discovery.",
            )}
          </p>
        </Reveal>
        <Reveal progress={progressBetween(time, 9.85, 10.65)} className="scene-scratchpad-label">
          {t("Confirmed")}
        </Reveal>
        <ScratchpadRow progress={progressBetween(time, 10.4, 11.25)} icon={<Check />}>
          {t("Product-first editorial layout with generous space")}
        </ScratchpadRow>
        <ScratchpadRow progress={progressBetween(time, 11.2, 12.05)} icon={<Check />}>
          {t("Warm neutrals with quiet serif headlines")}
        </ScratchpadRow>
        <ScratchpadRow progress={progressBetween(time, 12, 12.85)} icon={<Check />}>
          {t("Keep the collection small, curated, and story-led")}
        </ScratchpadRow>
        <Reveal progress={progressBetween(time, 12.75, 13.55)} className="scene-scratchpad-label">
          {t("Requested feature")}
        </Reveal>
        <ScratchpadRow progress={progressBetween(time, 13.3, 14.2)} icon={<SquareDashed />}>
          {t("Preview every piece in clay, sage, and ink glazes")}
        </ScratchpadRow>
      </div>
      <footer
        className="scene-scratchpad-footer"
        style={revealStyle(progressBetween(time, 15.7, 16.8))}
      >
        <span className="scene-writing-mark">
          <strong>{t("Updated")}</strong>
          <span>{t("just now")}</span>
        </span>
        <button className="scene-run-button" type="button" tabIndex={-1}>
          <Play aria-hidden="true" />
          <span>{t("Run")}</span>
        </button>
      </footer>
    </section>
  );
}

function elapsedLabel(time: number, stageStart: number, t: UiTranslator = englishText): string {
  const acceleratedSeconds = Math.max(0, Math.floor(((time - stageStart) * 50) / 5) * 5);
  const minutes = Math.floor(acceleratedSeconds / 60);
  const seconds = acceleratedSeconds % 60;
  return t("{0}m{1}s", { "0": minutes, "1": seconds.toString().padStart(2, "0") });
}

export function ExecutionScene({ time, scoreSrc }: { time: number; scoreSrc: string }) {
  const t = useUiText();

  const revealProgress = progressBetween(time, 18.92, 19.2);
  const stage = executionStageAt(time, t);
  const complete = stage.id === "complete";
  const stageStart = {
    prepare: FILM_TIMINGS.runEnd,
    implement: FILM_TIMINGS.executionPrepareEnd,
    validate: FILM_TIMINGS.executionImplementEnd,
    update: FILM_TIMINGS.executionValidateEnd,
    complete: FILM_TIMINGS.executionComplete,
  }[stage.id];
  const stageReveal = progressBetween(time, stageStart, stageStart + 0.32);
  const scoreProgress = scoreCadenceProgress(time);
  const executionStyle = {
    "--reveal": revealProgress,
    "--stage-reveal": stageReveal,
  } as CSSProperties;

  return (
    <div className="scene-execution" style={executionStyle}>
      <article
        className={`homepage-motion-panel homepage-motion-execution-panel homepage-motion-execution-card is-score-${complete ? "complete" : "running"}`}
      >
        <header className="homepage-motion-panel-header">
          <div className="homepage-motion-panel-title">
            <span className="scene-icon-tile" aria-hidden="true">
              <Workflow />
            </span>
            <h3>{t("Tenso is working on")}</h3>
          </div>
        </header>
        <div className="homepage-motion-execution-body">
          <div
            className={`homepage-motion-execution-step homepage-motion-execution-stage is-${complete ? "complete" : "running"} has-marker`}
          >
            <span
              className={`homepage-motion-execution-marker ${complete ? "is-done" : "is-running"}`}
              aria-hidden="true"
            >
              {complete ? <Check /> : <LoaderCircle />}
            </span>
            <span
              className="homepage-motion-execution-step-content homepage-motion-execution-stage-copy"
              key={stage.id}
            >
              <span className="homepage-motion-execution-step-title">
                <span className="homepage-motion-execution-step-label">{stage.label}</span>
                {complete ? null : (
                  <span className="homepage-motion-execution-step-elapsed">
                    {` (${elapsedLabel(time, stageStart, t)})`}
                  </span>
                )}
              </span>
            </span>
          </div>
          <div
            className={`homepage-motion-running-score ${complete ? "is-complete" : ""}`}
            role="img"
            aria-label={t("Ode to Joy score phrase")}
          >
            <div
              className="homepage-motion-score-passage"
              style={
                {
                  "--score-translate-x": `${-395.3 * scoreProgress}px`,
                } as CSSProperties
              }
              aria-hidden="true"
            >
              <img src={scoreSrc} alt="" draggable={false} />
            </div>
          </div>
        </div>
      </article>
    </div>
  );
}

type CeramicObjectProps = {
  color: string;
  variant?: "vase" | "cup" | "bowl";
  className?: string;
};

function CeramicObject({ color, variant = "vase", className = "" }: CeramicObjectProps) {
  const style = { "--ceramic-color": color } as CSSProperties;

  if (variant === "cup") {
    return (
      <svg
        className={`ceramic-object is-cup ${className}`}
        viewBox="0 0 260 260"
        style={style}
        aria-hidden="true"
      >
        <path
          className="ceramic-main"
          d="M54 64h132l-9 126c-2 26-20 42-46 42h-22c-26 0-44-16-46-42Z"
        />
        <path className="ceramic-outline" d="M186 92h18c34 0 34 72 1 76h-27" />
        <ellipse className="ceramic-rim" cx="120" cy="64" rx="66" ry="13" />
        <path className="ceramic-highlight" d="M78 90c5 62 4 91 20 114" />
      </svg>
    );
  }

  if (variant === "bowl") {
    return (
      <svg
        className={`ceramic-object is-bowl ${className}`}
        viewBox="0 0 300 220"
        style={style}
        aria-hidden="true"
      >
        <ellipse className="ceramic-rim" cx="150" cy="55" rx="116" ry="24" />
        <path
          className="ceramic-main"
          d="M34 55c8 82 45 132 116 132S258 137 266 55c-42 25-190 25-232 0Z"
        />
        <path className="ceramic-highlight" d="M72 82c18 45 40 70 70 82" />
        <path className="ceramic-base" d="M112 185h76" />
      </svg>
    );
  }

  return (
    <svg
      className={`ceramic-object is-vase ${className}`}
      viewBox="0 0 320 420"
      style={style}
      aria-hidden="true"
    >
      <path
        className="ceramic-main"
        d="M116 56c7 38-17 61-36 96-31 56-28 157 5 199 33 42 117 42 150 0 33-42 36-143 5-199-19-35-43-58-36-96Z"
      />
      <ellipse className="ceramic-rim" cx="160" cy="56" rx="44" ry="12" />
      <ellipse className="ceramic-base" cx="160" cy="365" rx="66" ry="13" />
      <path className="ceramic-highlight" d="M108 153c-25 64-23 145 1 185" />
    </svg>
  );
}

export function ArtifactScene({ time }: { time: number }) {
  const t = useUiText();

  const revealProgress = progressBetween(time, FILM_TIMINGS.artifactClick, 33.25);
  const clayProgress = progressBetween(time, 34.25, 34.52);
  const sageProgress = progressBetween(time, 34.88, 35.15);
  const inkProgress = progressBetween(time, 35.55, 35.82);
  const scrollProgress = artifactScrollAt(time);
  let glazeColor = mixHex("#d9cbb4", "#c56f4f", clayProgress);
  if (time >= 34.88) glazeColor = mixHex("#c56f4f", "#6f9275", sageProgress);
  if (time >= 35.55) glazeColor = mixHex("#6f9275", "#243a46", inkProgress);
  const activeGlaze =
    time >= 35.55 ? "ink" : time >= 34.88 ? "sage" : time >= 34.25 ? "clay" : null;
  const pageStyle = {
    "--artifact-scroll": scrollProgress,
  } as CSSProperties;

  return (
    <section className="scene-panel scene-artifact-panel" style={revealStyle(revealProgress)}>
      <header className="scene-panel-header">
        <span className="scene-icon-tile">
          <MonitorPlay aria-hidden="true" />
        </span>
        <h2>{t("Artifacts")}</h2>
        <span className="scene-ready-tag">{t("Ready")}</span>
      </header>
      <div className="scene-artifact-canvas">
        <div className="artifact-page-frame" style={pageStyle}>
          <div className="artifact-page-nav">
            <strong>{t("Morrow")}</strong>
            <span>{t("Objects · Journal · Studio")}</span>
          </div>

          <section className="artifact-hero">
            <div className="artifact-hero-copy">
              <span className="artifact-eyebrow">{t("Hand-finished in small batches")}</span>
              <h3>{t("Objects for slower days.")}</h3>
              <p>{t("Quiet forms, warm glazes, and useful pieces made to live with.")}</p>
              <button type="button" tabIndex={-1}>
                {t("Explore the collection")}
              </button>
            </div>
            <div className="artifact-hero-object">
              <CeramicObject color={glazeColor} />
              <div className="artifact-glaze-picker" aria-label={t("Glaze preview")}>
                <span>{t("Glaze")}</span>
                <i className={activeGlaze === "clay" ? "is-active is-clay" : "is-clay"} />
                <i className={activeGlaze === "sage" ? "is-active is-sage" : "is-sage"} />
                <i className={activeGlaze === "ink" ? "is-active is-ink" : "is-ink"} />
              </div>
            </div>
          </section>

          <section className="artifact-collection">
            <header>
              <span>{t("Selected pieces")}</span>
              <p>{t("Everyday forms shaped for the rituals around them.")}</p>
            </header>
            <div className="artifact-product-grid">
              <article>
                <CeramicObject color="#b9785f" variant="cup" />
                <div>
                  <strong>{t("Low cup")}</strong>
                  <span>{t("Rust glaze")}</span>
                </div>
              </article>
              <article>
                <CeramicObject color="#819283" variant="vase" />
                <div>
                  <strong>{t("Field vase")}</strong>
                  <span>{t("Sage glaze")}</span>
                </div>
              </article>
              <article>
                <CeramicObject color="#d5c7af" variant="bowl" />
                <div>
                  <strong>{t("Gather bowl")}</strong>
                  <span>{t("Flax glaze")}</span>
                </div>
              </article>
            </div>
          </section>

          <section className="artifact-studio">
            <span>{t("Made by hand · Meant for every day")}</span>
            <h3>{t("Useful things can still feel special.")}</h3>
            <p>{t("We make a small number of considered objects, slowly and close to home.")}</p>
            <button type="button" tabIndex={-1}>
              {t("Visit the studio")}
            </button>
          </section>

          <footer className="artifact-page-footer">
            <strong>{t("Morrow Ceramics")}</strong>
            <span className="artifact-built-with">{t("Built with Tenso.")}</span>
            <span>{t("Small batch · Est. 2026")}</span>
          </footer>
        </div>
      </div>
    </section>
  );
}
