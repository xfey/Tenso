import { useUiText } from "../failure-notice.js";
import { useRef, useState, type ComponentPropsWithoutRef, type FormEvent } from "react";
import { AtSign, File as FileIcon, Image as ImageIcon } from "lucide-react";

import { cn } from "../../utils/index.js";
import { FileUploadAction } from "./file-upload-action.js";
import { MentionInput, type MentionOption } from "./mention.js";
import { ComposerSendButton } from "./composer-send-button.js";

export type ComposerProps = ComponentPropsWithoutRef<"form"> & {
  value: string;
  pending?: boolean;
  uploadPending?: boolean;
  placeholder?: string;
  mentionOptions?: MentionOption[];
  onValueChange: (value: string) => void;
  onComposerSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onFileUpload?: (file: globalThis.File) => void;
};

export function Composer({
  value,
  pending = false,
  uploadPending = false,
  placeholder,
  mentionOptions,
  onValueChange,
  onComposerSubmit,
  onFileUpload,
  className,
  ...props
}: ComposerProps) {
  const t = useUiText();
  placeholder ??= t("Write a message");

  const [mentionRequestKey, setMentionRequestKey] = useState(0);
  const inputShellRef = useRef<HTMLDivElement>(null);

  return (
    <form
      className={cn("composer", className)}
      aria-label={t("Message composer")}
      onSubmit={onComposerSubmit}
      {...props}
    >
      <div className="composer-input-shell" ref={inputShellRef}>
        <MentionInput
          aria-label={t("Message")}
          placeholder={placeholder}
          value={value}
          multiline
          maxRows={8}
          submitOnEnter
          mentionRequestKey={mentionRequestKey}
          menuPortalTargetRef={inputShellRef}
          {...(mentionOptions === undefined ? {} : { mentionOptions })}
          onValueChange={onValueChange}
        />
        <div className="composer-tools" aria-label={t("Message tools")}>
          <button
            className="composer-tool-button composer-mention-button"
            type="button"
            aria-label={t("Mention people")}
            title={t("Mention people")}
            onClick={() => setMentionRequestKey((key) => key + 1)}
          >
            <AtSign aria-hidden="true" />
          </button>
          <FileUploadAction
            variant="bare"
            className="composer-tool-button composer-upload-button"
            label={t("Upload image")}
            pendingLabel={t("Uploading image")}
            pending={uploadPending}
            accept="image/*"
            icon={<ImageIcon aria-hidden="true" />}
            iconOnly
            onFileUpload={onFileUpload}
          />
          <FileUploadAction
            variant="bare"
            className="composer-tool-button composer-upload-button"
            label={t("Upload file")}
            pendingLabel={t("Uploading file")}
            pending={uploadPending}
            icon={<FileIcon aria-hidden="true" />}
            iconOnly
            onFileUpload={onFileUpload}
          />
          <ComposerSendButton
            disabled={value.trim() === "" || pending}
            label={pending ? t("Sending message") : t("Send message")}
          />
        </div>
      </div>
    </form>
  );
}
