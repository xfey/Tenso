import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode, Ref, UIEventHandler } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { File as FileIcon, Image as ImageIcon, MessagesSquare } from "lucide-react";

import { cn } from "../../utils/index.js";
import { IconTile } from "../panel.js";
import { FileDropUploadZone } from "./file-drop-upload-zone.js";
import { renderMentionChildren } from "./mention.js";

export type GroupChatIconProps = ComponentPropsWithoutRef<typeof MessagesSquare>;

export function GroupChatIcon(props: GroupChatIconProps) {
  return <MessagesSquare {...props} />;
}

export type ChatMessageProps = ComponentPropsWithoutRef<"article"> & {
  avatar: ReactNode;
  author: string;
  time?: string;
  requestStatus?: string;
  children: ReactNode;
  system?: boolean;
};

export function ChatMessage({
  avatar,
  author,
  time,
  requestStatus,
  children,
  system = false,
  className,
  ...props
}: ChatMessageProps) {
  return (
    <article className={cn("message", system ? "is-system" : undefined, className)} {...props}>
      <div className="message-byline">
        {avatar}
        <div className="message-meta">
          <span className="message-author">{author}</span>
          {time === undefined ? null : <span className="message-time">{time}</span>}
          {requestStatus === undefined ? null : (
            <span className="message-time message-request-status" role="status">
              {requestStatus}
            </span>
          )}
        </div>
      </div>
      <div className="message-content">
        <div className="message-card">{children}</div>
      </div>
    </article>
  );
}

export type MarkdownMessageContentProps = ComponentPropsWithoutRef<"div"> & {
  children: string;
  /** Documents never load embedded remote images. */
  document?: boolean;
};

export function MarkdownMessageContent({
  children,
  document = false,
  className,
  ...props
}: MarkdownMessageContentProps) {
  return (
    <div className={cn("message-markdown", className)} {...props}>
      <ReactMarkdown components={document ? documentMarkdownComponents : markdownMentionComponents}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

function MarkdownParagraph({ children }: { children?: ReactNode }) {
  return <p>{renderMentionChildren(children)}</p>;
}

function MarkdownListItem({ children }: { children?: ReactNode }) {
  return <li>{renderMentionChildren(children)}</li>;
}

function MarkdownStrong({ children }: { children?: ReactNode }) {
  return <strong>{renderMentionChildren(children)}</strong>;
}

function MarkdownEmphasis({ children }: { children?: ReactNode }) {
  return <em>{renderMentionChildren(children)}</em>;
}

function MarkdownHeading1({ children }: { children?: ReactNode }) {
  return <h1>{renderMentionChildren(children)}</h1>;
}

function MarkdownHeading2({ children }: { children?: ReactNode }) {
  return <h2>{renderMentionChildren(children)}</h2>;
}

function MarkdownHeading3({ children }: { children?: ReactNode }) {
  return <h3>{renderMentionChildren(children)}</h3>;
}

function MarkdownHeading4({ children }: { children?: ReactNode }) {
  return <h4>{renderMentionChildren(children)}</h4>;
}

function MarkdownHeading5({ children }: { children?: ReactNode }) {
  return <h5>{renderMentionChildren(children)}</h5>;
}

function MarkdownHeading6({ children }: { children?: ReactNode }) {
  return <h6>{renderMentionChildren(children)}</h6>;
}

const documentMarkdownComponents: Components = {
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};

const markdownMentionComponents = {
  p: MarkdownParagraph,
  li: MarkdownListItem,
  strong: MarkdownStrong,
  em: MarkdownEmphasis,
  h1: MarkdownHeading1,
  h2: MarkdownHeading2,
  h3: MarkdownHeading3,
  h4: MarkdownHeading4,
  h5: MarkdownHeading5,
  h6: MarkdownHeading6,
};

export type ReferenceMessageAttachmentProps = ComponentPropsWithoutRef<"button"> & {
  name: string;
  category: "file" | "image";
  imageUrl?: string;
};

export function ReferenceMessageAttachment({
  name,
  category,
  imageUrl,
  className,
  "aria-label": ariaLabel,
  ...props
}: ReferenceMessageAttachmentProps) {
  const t = useUiText();

  const isImage = category === "image" && imageUrl !== undefined;
  const attachmentLabel =
    ariaLabel ?? t("Open {0} {1}", { "0": category === "image" ? "image" : "file", "1": name });

  return (
    <button
      type="button"
      aria-label={attachmentLabel}
      className={cn(
        "reference-message-card",
        category === "image" ? "is-image" : "is-file",
        className,
      )}
      {...props}
    >
      {isImage ? (
        <img
          className="reference-message-image"
          src={imageUrl}
          alt={name}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <>
          <span className="reference-message-icon" aria-hidden="true">
            {category === "image" ? <ImageIcon /> : <FileIcon />}
          </span>
          <span className="reference-message-main">
            <strong>{name}</strong>
          </span>
        </>
      )}
    </button>
  );
}

export type ChatPanelProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  children: ReactNode;
  composer?: ReactNode;
  empty?: ReactNode;
  title?: ReactNode;
  presentation?: "panel" | "conversation";
  subtitle?: ReactNode;
  actions?: ReactNode;
  streamRef?: Ref<HTMLDivElement>;
  streamOverlay?: ReactNode;
  onStreamScroll?: UIEventHandler<HTMLDivElement>;
  dropUploadPending?: boolean;
  onDropFiles?: (files: globalThis.File[]) => void;
};

export function ChatPanel({
  children,
  composer,
  empty,
  title,
  presentation = "panel",
  subtitle,
  actions,
  streamRef,
  streamOverlay,
  onStreamScroll,
  dropUploadPending = false,
  onDropFiles,
  className,
  ...props
}: ChatPanelProps) {
  const t = useUiText();
  title ??= t("Chat");

  return (
    <FileDropUploadZone
      className={cn(
        "panel chat-panel chat-primary",
        presentation === "conversation" && "is-conversation",
        className,
      )}
      aria-label={t("Group chat")}
      dropLabel={t("Drop references to upload")}
      pending={dropUploadPending}
      onFilesUpload={onDropFiles}
      {...props}
    >
      {presentation === "panel" ? (
        <div className="panel-header">
          <div className="panel-title">
            <IconTile icon={<GroupChatIcon aria-hidden="true" />} />
            <div className="panel-title-copy">
              <h3>{title}</h3>
              {subtitle === undefined ? null : <div className="panel-subtitle">{subtitle}</div>}
            </div>
          </div>
          {actions === undefined ? null : <div className="panel-actions">{actions}</div>}
        </div>
      ) : null}
      <div className="chat-stream-frame">
        <div className="chat-stream" ref={streamRef} onScroll={onStreamScroll}>
          {children ?? empty}
        </div>
        {streamOverlay === undefined ? null : (
          <div className="chat-stream-overlay">{streamOverlay}</div>
        )}
      </div>
      {composer}
    </FileDropUploadZone>
  );
}
