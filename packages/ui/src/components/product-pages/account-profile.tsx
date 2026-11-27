import { useRef, type ReactNode } from "react";
import { Camera, Settings, Wallet, LogOut, RefreshCw } from "lucide-react";
import { useUiText } from "../failure-notice.js";
import { ActionButton, QuietButton } from "../button.js";
import { OverflowMenu } from "../overflow-menu.js";
import { ProductEntryDialog } from "./index.js";
import { useCloseDesktopNavigation } from "../layout/desktop.js";

export function AccountSidebarActions(props: {
  name: string;
  avatar: ReactNode;
  pending: boolean;
  update?: { label: string; disabled: boolean; onClick: () => void } | null;
  onBalance: () => void;
  onSettings: () => void;
  onSignOut: () => void;
}) {
  const t = useUiText();
  const closeNavigation = useCloseDesktopNavigation();
  return (
    <div className="account-sidebar-actions">
      <OverflowMenu
        className="account-sidebar-menu"
        placement="top-start"
        label={t("Account: {0}", { "0": props.name })}
        trigger={
          <>
            {props.avatar}
            <span className="account-sidebar-name">{props.name}</span>
          </>
        }
      >
        {(close) => {
          const select = (action: () => void) => {
            close();
            closeNavigation?.();
            action();
          };
          return (
            <>
              {props.update ? (
                <button
                  type="button"
                  disabled={props.update.disabled}
                  onClick={() => select(props.update!.onClick)}
                >
                  <RefreshCw aria-hidden="true" />
                  {props.update.label}
                </button>
              ) : null}
              <button type="button" onClick={() => select(props.onBalance)}>
                <Wallet aria-hidden="true" />
                {t("Balance")}
              </button>
              <button type="button" onClick={() => select(props.onSettings)}>
                <Settings aria-hidden="true" />
                {t("Settings")}
              </button>
              <button
                type="button"
                disabled={props.pending}
                onClick={() => select(props.onSignOut)}
              >
                <LogOut aria-hidden="true" />
                {t("Sign out")}
              </button>
            </>
          );
        }}
      </OverflowMenu>
    </div>
  );
}
export function AccountProfileHeader(props: {
  avatar: ReactNode;
  name: string;
  email: string;
  onAvatar: () => void;
  onName: () => void;
  disabled?: boolean;
}) {
  const t = useUiText();
  return (
    <div className="account-profile-header">
      <button
        type="button"
        className="account-profile-avatar"
        aria-label={t("Change avatar")}
        onClick={props.onAvatar}
        disabled={props.disabled}
      >
        {props.avatar}
        <span className="account-avatar-edit">
          <Camera />
        </span>
      </button>
      <div className="account-profile-identity">
        <button
          type="button"
          className="account-profile-name"
          onClick={props.onName}
          disabled={props.disabled}
          title={t("Edit nickname")}
        >
          {props.name}
        </button>
        <span>{props.email}</span>
      </div>
      <QuietButton onClick={props.onName} disabled={props.disabled}>
        {t("Edit profile")}
      </QuietButton>
    </div>
  );
}
export type AvatarCrop = { zoom: number; x: number; y: number };
export function AvatarCropDialog(props: {
  open: boolean;
  image: string;
  width: number;
  height: number;
  crop: AvatarCrop;
  pending: boolean;
  error?: ReactNode;
  onCrop: (crop: AvatarCrop) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const t = useUiText(),
    drag = useRef<{ x: number; y: number; crop: AvatarCrop } | null>(null);
  const size = 240,
    scale = Math.max(size / props.width, size / props.height) * props.crop.zoom;
  const overflowX = Math.max(0, (props.width * scale - size) / 2),
    overflowY = Math.max(0, (props.height * scale - size) / 2);
  return (
    <ProductEntryDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onClose();
      }}
      title={t("Adjust avatar")}
      closeDisabled={props.pending}
      className="account-avatar-dialog"
    >
      <div className="account-avatar-content">
        <div
          className="account-avatar-crop"
          role="img"
          aria-label={t("Avatar preview")}
          style={{
            backgroundImage: `url(${JSON.stringify(props.image)})`,
            backgroundSize: `${props.width * scale}px ${props.height * scale}px`,
            backgroundPosition: `${(size - props.width * scale) / 2 + props.crop.x * overflowX}px ${(size - props.height * scale) / 2 + props.crop.y * overflowY}px`,
          }}
          onPointerDown={(event) => {
            if (props.pending) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, y: event.clientY, crop: props.crop };
          }}
          onPointerMove={(event) => {
            const d = drag.current;
            if (!d) return;
            props.onCrop({
              ...props.crop,
              x: Math.max(-1, Math.min(1, d.crop.x + (event.clientX - d.x) / (overflowX || 1))),
              y: Math.max(-1, Math.min(1, d.crop.y + (event.clientY - d.y) / (overflowY || 1))),
            });
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
        />
        <label className="account-avatar-zoom">
          {t("Zoom")}
          <input
            aria-label={t("Zoom")}
            type="range"
            min="1"
            max="3"
            step="0.01"
            value={props.crop.zoom}
            disabled={props.pending}
            onChange={(event) => props.onCrop({ ...props.crop, zoom: Number(event.target.value) })}
          />
        </label>
        <div className="account-avatar-position">
          <label>
            {t("Horizontal")}
            <input
              aria-label={t("Horizontal position")}
              type="range"
              min="-1"
              max="1"
              step="0.01"
              value={props.crop.x}
              disabled={props.pending}
              onChange={(e) => props.onCrop({ ...props.crop, x: Number(e.target.value) })}
            />
          </label>
          <label>
            {t("Vertical")}
            <input
              aria-label={t("Vertical position")}
              type="range"
              min="-1"
              max="1"
              step="0.01"
              value={props.crop.y}
              disabled={props.pending}
              onChange={(e) => props.onCrop({ ...props.crop, y: Number(e.target.value) })}
            />
          </label>
        </div>
        {props.error}
        <div className="account-inline-actions">
          <QuietButton disabled={props.pending} onClick={props.onClose}>
            {t("Cancel")}
          </QuietButton>
          <ActionButton disabled={props.pending} onClick={props.onSave}>
            {t(props.pending ? "Saving…" : "Save")}
          </ActionButton>
        </div>
      </div>
    </ProductEntryDialog>
  );
}
