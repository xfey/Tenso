import { useEffect, useRef, useState } from "react";
import type { GetMeResponse } from "@tutti/api-client";
import { relayProjectRouteSegment, type RelayProjectRef } from "@tutti/shared/ids";
import { Folder } from "lucide-react";
import {
  AccountProfileHeader,
  AvatarCropDialog,
  type AvatarCrop,
  DesktopSettingsContent,
  DesktopSettingsSection,
  DesktopSettingAction,
  DesktopSettingsDisclosure,
  ActionButton,
  QuietButton,
  InputShell,
  ProductEntryDialog,
  ActionFailureNotice,
  useUiText,
} from "@tutti/ui";
import { AccountAvatar } from "../ui/avatar.js";
import { AccountSecurityView } from "../ui/pages/AccountAccessView.js";
import { creditBalanceText } from "../ui/mappers/managed-account.js";
import { actionFailureDetails } from "../action-errors.js";
import { useAccountProfile } from "./account-profile.js";
import type { useAccountManagement } from "./account-management.js";
import { navigate } from "./shared.js";

export function AccountPage(props: {
  account: GetMeResponse["account"];
  management: ReturnType<typeof useAccountManagement>;
  pending: boolean;
  onSignOut: () => void;
}) {
  const t = useUiText(),
    file = useRef<HTMLInputElement>(null);
  const state = useAccountProfile(props.account.account_ref),
    data = state.profile.data;
  const [edit, setEdit] = useState(false),
    [name, setName] = useState("");
  const [image, setImage] = useState<{ url: string; width: number; height: number } | null>(null);
  const [crop, setCrop] = useState<AvatarCrop>({ zoom: 1, x: 0, y: 0 });
  const [imageError, setImageError] = useState(false),
    [loading, setLoading] = useState(false);
  const busy = state.change.isPending || loading;
  useEffect(
    () => () => {
      if (image) URL.revokeObjectURL(image.url);
    },
    [image],
  );
  const displayName = data?.display_name ?? props.account.display_name;
  async function chooseImage(selected: File) {
    setImageError(false);
    setLoading(true);
    try {
      if (
        selected.size > 20 * 1024 * 1024 ||
        !/^image\/(png|jpeg|webp|avif|heic|heif)$/u.test(selected.type)
      )
        throw new Error();
      const bitmap = await createImageBitmap(selected);
      try {
        if (bitmap.width * bitmap.height > 32_000_000) throw new Error();
        const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error())), "image/png"),
        );
        setImage({ url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height });
        setCrop({ zoom: 1, x: 0, y: 0 });
      } finally {
        bitmap.close();
      }
    } catch {
      setImageError(true);
    } finally {
      setLoading(false);
    }
  }
  async function saveAvatar() {
    if (!image || !data || busy) return;
    setLoading(true);
    setImageError(false);
    try {
      const source = new Image();
      source.src = image.url;
      await source.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const scale = Math.max(256 / image.width, 256 / image.height) * crop.zoom;
      const width = image.width * scale,
        height = image.height * scale;
      canvas
        .getContext("2d")!
        .drawImage(
          source,
          (256 - width) / 2 + (crop.x * (width - 256)) / 2,
          (256 - height) / 2 + (crop.y * (height - 256)) / 2,
          width,
          height,
        );
      await state.change.mutateAsync({
        action: "avatar",
        expected_version: data.version,
        image_base64: canvas.toDataURL("image/png").split(",")[1]!,
      });
      setImage(null);
      setEdit(false);
    } catch {
      setImageError(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <DesktopSettingsContent aria-label={t("Account")}>
      <AccountProfileHeader
        name={displayName}
        email={props.account.email}
        avatar={<AccountAvatar avatar={data?.avatar ?? props.account.avatar} label={displayName} />}
        onName={() => {
          setName(displayName);
          setEdit(true);
        }}
        onAvatar={() => {
          setName(displayName);
          setEdit(true);
        }}
      />
      {state.profile.error ? (
        <ActionFailureNotice {...actionFailureDetails(state.profile.error)} />
      ) : null}
      <DesktopSettingsSection title={t("Pending invitations")}>
        {state.invitations.error ? (
          <ActionFailureNotice {...actionFailureDetails(state.invitations.error)} />
        ) : state.invitations.isPending ? (
          <p className="desktop-setting-note">{t("Loading…")}</p>
        ) : state.invitations.data?.invitations.length ? (
          <ul className="account-invitation-list">
            {state.invitations.data.invitations.map((invite) => (
              <li className="account-invitation-row" key={invite.invitation_ref}>
                <Folder aria-hidden="true" />
                <div className="account-invitation-details">
                  <span>{invite.project_name}</span>
                  <small>{t("Invited by {0}", { "0": invite.inviter_name })}</small>
                </div>
                <div className="account-inline-actions">
                  <QuietButton
                    disabled={state.invitation.isPending}
                    onClick={() =>
                      state.invitation.mutate({
                        action: "ignore",
                        invitation_ref: invite.invitation_ref,
                      })
                    }
                  >
                    {t("Ignore")}
                  </QuietButton>
                  <ActionButton
                    disabled={state.invitation.isPending}
                    onClick={() =>
                      state.invitation.mutate(
                        { action: "accept", invitation_ref: invite.invitation_ref },
                        {
                          onSuccess: (result) => {
                            if (result.kind === "joined")
                              navigate(
                                `/projects?open=${relayProjectRouteSegment(result.project_ref as RelayProjectRef)}`,
                              );
                          },
                        },
                      )
                    }
                  >
                    {t("Join")}
                  </ActionButton>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="desktop-setting-note">{t("No pending invitations")}</p>
        )}
        {state.invitation.error ? (
          <ActionFailureNotice {...actionFailureDetails(state.invitation.error)} />
        ) : null}
      </DesktopSettingsSection>
      <DesktopSettingsSection title={t("Account")}>
        <DesktopSettingAction
          label={t("Tenso credit")}
          value={
            props.management.usage?.state === "ready"
              ? `${creditBalanceText(props.management.usage, t.locale)} Credits`
              : t(
                  props.management.usageError
                    ? "Unavailable"
                    : props.management.usage?.state === "not_initialized"
                      ? "No Tenso credit yet"
                      : "Loading…",
                )
          }
          onClick={() => navigate("/projects?panel=credits")}
        />
        <DesktopSettingsDisclosure title={t("Security")} value={t("Devices & sessions")}>
          {props.management.overviewError ? (
            <ActionFailureNotice {...props.management.overviewError} />
          ) : props.management.overview ? (
            <AccountSecurityView
              overview={props.management.overview}
              pending={props.pending}
              onSelect={props.management.selectRevoke}
            />
          ) : (
            <p>{t("Loading…")}</p>
          )}
        </DesktopSettingsDisclosure>
        <DesktopSettingAction
          label={t("Sign out")}
          disabled={props.pending}
          onClick={props.onSignOut}
        />
      </DesktopSettingsSection>
      <ProductEntryDialog
        open={edit && !image}
        onOpenChange={(open) => {
          if (!busy) setEdit(open);
        }}
        title={t("Edit profile")}
        closeDisabled={busy}
      >
        <form
          className="account-profile-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (data)
              void state.change
                .mutateAsync({
                  action: "name",
                  expected_version: data.version,
                  display_name: name.trim(),
                })
                .then(() => setEdit(false))
                .catch(() => {});
          }}
        >
          <label>
            {t("Nickname")}
            <InputShell
              autoComplete="nickname"
              value={name}
              maxLength={80}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <DesktopSettingAction
            label={t("Change avatar")}
            disabled={busy || !data?.can_upload_avatar}
            onClick={() => file.current?.click()}
          />
          {data?.avatar.kind === "image" ? (
            <DesktopSettingAction
              label={t("Remove avatar")}
              disabled={busy}
              onClick={() =>
                state.change.mutate({ action: "remove_avatar", expected_version: data.version })
              }
            />
          ) : null}
          {!data?.can_upload_avatar ? (
            <p className="desktop-setting-note">
              {t("Avatar uploads are temporarily unavailable.")}
            </p>
          ) : null}
          {imageError ? (
            <p role="alert" className="desktop-setting-note">
              {t("Choose a JPG, PNG or WebP image under 20 MB.")}
            </p>
          ) : null}
          {state.change.error ? (
            <ActionFailureNotice {...actionFailureDetails(state.change.error)} />
          ) : null}
          <div className="account-inline-actions">
            <QuietButton disabled={busy} type="button" onClick={() => setEdit(false)}>
              {t("Cancel")}
            </QuietButton>
            <ActionButton disabled={busy || !data || !name.trim()} type="submit">
              {t(busy ? "Saving…" : "Save")}
            </ActionButton>
          </div>
        </form>
      </ProductEntryDialog>
      <input
        hidden
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/avif"
        onChange={(event) => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (selected) void chooseImage(selected);
        }}
      />
      {image ? (
        <AvatarCropDialog
          open
          image={image.url}
          width={image.width}
          height={image.height}
          crop={crop}
          onCrop={setCrop}
          pending={busy}
          onClose={() => setImage(null)}
          onSave={() => void saveAvatar()}
          error={
            imageError ? (
              <p role="alert">{t("Could not save your avatar. Please try again.")}</p>
            ) : undefined
          }
        />
      ) : null}
    </DesktopSettingsContent>
  );
}
