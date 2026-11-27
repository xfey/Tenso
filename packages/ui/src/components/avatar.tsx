import { useEffect, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";

import type { AccountAvatarColor } from "@tutti/shared/domain";

import { cn } from "../utils/index.js";

export type AvatarProps = ComponentPropsWithoutRef<"span"> & {
  label: string;
  imageUrl?: string;
  initials?: string;
  icon?: ReactNode;
  tone?: AccountAvatarColor;
  online?: boolean;
  plain?: boolean;
  count?: number;
};

export function Avatar({
  label,
  imageUrl,
  initials,
  icon,
  tone = "neutral",
  online = false,
  plain = false,
  count,
  className,
  ...props
}: AvatarProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const countLabel = count === undefined ? undefined : `+${count}`;
  const showImage = imageUrl !== undefined && !imageFailed;

  useEffect(() => {
    setImageFailed(false);
  }, [imageUrl]);

  return (
    <span
      aria-label={label}
      title={props.title ?? label}
      className={cn(
        "avatar",
        plain ? "avatar-tone-plain" : `avatar-tone-${tone}`,
        online ? "is-online" : undefined,
        count !== undefined ? "is-count" : undefined,
        className,
      )}
      {...props}
    >
      {countLabel ??
        (!showImage ? (
          (icon ?? <span className="avatar-initials">{initials ?? "?"}</span>)
        ) : (
          <img
            className="avatar-image"
            src={imageUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => {
              setImageFailed(true);
            }}
          />
        ))}
    </span>
  );
}

export type AvatarStackProps = ComponentPropsWithoutRef<"div"> & {
  children: ReactNode;
};

export function AvatarStack({ children, className, ...props }: AvatarStackProps) {
  return (
    <div className={cn("avatar-stack", className)} {...props}>
      {children}
    </div>
  );
}
