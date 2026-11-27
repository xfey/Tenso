import { Avatar } from "@tutti/ui";
import { AudioLines } from "lucide-react";
import type { AccountAvatarProjection } from "@tutti/shared/domain";

import { tuttiAvatarUrl } from "./brand-assets.js";

const DEFAULT_DEV_RELAY_BASE_URL = "http://127.0.0.1:4370";

export type AccountAvatarProps = {
  avatar: AccountAvatarProjection;
  label: string;
  plain?: boolean;
  online?: boolean;
};

function accountAvatarImageBaseUrl(): string {
  const configured: unknown = import.meta.env.VITE_TUTTI_RELAY_URL;
  if (typeof configured === "string" && configured.trim() !== "") {
    return configured;
  }

  if (typeof window !== "undefined" && window.location.port !== "4372") {
    return window.location.origin;
  }

  return DEFAULT_DEV_RELAY_BASE_URL;
}

function resolveAccountAvatarImageUrl(imageUrl: string): string {
  try {
    return new URL(imageUrl, accountAvatarImageBaseUrl()).toString();
  } catch {
    return imageUrl;
  }
}

export function AccountAvatar({
  avatar,
  label,
  plain = false,
  online = false,
}: AccountAvatarProps) {
  return (
    <Avatar
      label={label}
      tone={avatar.color}
      plain={plain}
      online={online}
      initials={avatar.initials}
      {...(avatar.kind === "image"
        ? { imageUrl: resolveAccountAvatarImageUrl(avatar.image_url) }
        : {})}
    />
  );
}

export function TuttiAvatar({ label = "Tenso" }: { label?: string }) {
  return (
    <Avatar
      label={label}
      tone="green"
      className="is-system"
      imageUrl={tuttiAvatarUrl}
      icon={<AudioLines aria-hidden="true" />}
    />
  );
}
