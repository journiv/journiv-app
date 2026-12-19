import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChevronLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { type CSSProperties, useId, useState } from "react";
import { formatNumber } from "../../app/i18n/i18n";
import {
  AppAdaptiveDialog,
  useOverlayAutoFocus,
} from "../../components/journiv/AppAdaptiveDialog";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { EntityGlyph } from "../../components/journiv/EntityGlyph";
import { Button } from "../../components/ui/button";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../components/ui/field";
import { IconButton } from "../../components/ui/icon-button";
import { Input } from "../../components/ui/input";
import {
  argbFromHex,
  colorFromArgb,
  ENTITY_COLOR_PRESETS,
} from "../../lib/color";
import { JOURNAL_ICONS } from "../../lib/journalIcons";

/** The subset of any Library group response this dialog needs. People,
 *  Activities, Goals and Moods all pass a shape wider than this. */
export type LibraryGroup = {
  id: string;
  name: string;
  color_value?: number | null;
  icon?: string | null;
};

/** The appearance-only body every Library group create/update accepts. */
export type LibraryGroupCreateInput = {
  name: string;
  color_value: number | null;
  icon: string | null;
};

type View =
  | { kind: "list" }
  | { kind: "form"; group?: LibraryGroup }
  | { kind: "delete"; group: LibraryGroup };

/**
 * The words the dialog uses for what a group holds. Whole sentences, one set
 * per kind, because other languages change more than the noun.
 */
export type GroupItemCopy = {
  count: (count: number) => string;
  manageIntro: MessageDescriptor;
  empty: MessageDescriptor;
  formIntro: MessageDescriptor;
  deleteNote: MessageDescriptor;
};

export const PEOPLE_GROUP_COPY: GroupItemCopy = {
  count: (count) =>
    plural(count, {
      one: `${formatNumber(count)} person`,
      other: `${formatNumber(count)} people`,
    }),
  manageIntro: msg`Rename, recolour or remove a group. Deleting a group never removes its people.`,
  empty: msg`No groups yet. Create one to organise your people.`,
  formIntro: msg`A group is a way to file the people in your journal together.`,
  deleteNote: msg`People stay in your Library and are removed only from this group.`,
};

/**
 * One dialog, three views: the group list (rename / recolour / delete each,
 * plus New group), the appearance form, and a delete confirmation. Views swap
 * in place — no stacked large modals (docs/features/journals.md). Entity assignment is not
 * edited here: People and Moods own many-to-many membership in their own forms
 * and group menus, while an Activity / Goal chooses its single optional group
 * in its own form.
 */
export function GroupsManagerDialog({
  groups,
  initialGroup,
  busy,
  saveFailed,
  deleteFailed,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
  itemCopy = PEOPLE_GROUP_COPY,
  itemCount = (group) =>
    ((group as LibraryGroup & { people?: unknown[] }).people ?? []).length,
}: {
  groups: LibraryGroup[];
  initialGroup?: LibraryGroup;
  busy: boolean;
  saveFailed: boolean;
  deleteFailed: boolean;
  onClose: () => void;
  onCreate: (body: LibraryGroupCreateInput) => Promise<void>;
  onUpdate: (id: string, body: LibraryGroupCreateInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  itemCopy?: GroupItemCopy;
  itemCount?: (group: LibraryGroup) => number;
}) {
  const { t } = useLingui();
  const [view, setView] = useState<View>(
    initialGroup ? { kind: "form", group: initialGroup } : { kind: "list" },
  );

  if (view.kind === "form") {
    return (
      <GroupForm
        group={view.group}
        busy={busy}
        failed={saveFailed}
        intro={t(itemCopy.formIntro)}
        onCancel={() => setView({ kind: "list" })}
        onClose={onClose}
        onSubmit={async (body) => {
          try {
            if (view.group) await onUpdate(view.group.id, body);
            else await onCreate(body);
            setView({ kind: "list" });
          } catch {
            // Mutation state owns the on-screen failure. Stay on the form so
            // the user's name, colour and icon selections survive.
          }
        }}
      />
    );
  }

  if (view.kind === "delete") {
    const group = view.group;
    return (
      <AppConfirmDialog
        open
        // Cancel returns to the group list rather than closing the manager.
        onOpenChange={(open) => !open && setView({ kind: "list" })}
        title={t`Delete ${group.name}?`}
        description={t(itemCopy.deleteNote)}
        confirmLabel={busy ? t`Deleting…` : t`Delete group`}
        destructive
        pending={busy}
        onConfirm={async () => {
          try {
            await onDelete(group.id);
            setView({ kind: "list" });
          } catch {
            // Keep the confirmation visible with its failure message.
          }
        }}
      >
        {deleteFailed && (
          <p className="jv-library__alert" role="alert">
            <Trans>The group could not be deleted. Try again.</Trans>
          </p>
        )}
      </AppConfirmDialog>
    );
  }

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t`Manage groups`}
      description={t(itemCopy.manageIntro)}
      size="md"
      footer={
        <Button variant="secondary" onClick={onClose}>
          <Trans>Done</Trans>
        </Button>
      }
    >
      <div className="jv-groups-manager">
        {groups.length ? (
          <ul className="jv-groups-manager__list">
            {groups.map((group) => (
              <li key={group.id} className="jv-groups-manager__row">
                <EntityGlyph
                  colorValue={group.color_value}
                  icon={group.icon}
                  size={13}
                />
                <span className="jv-groups-manager__name jv-truncate">
                  {group.name}
                </span>
                <span className="jv-groups-manager__count">
                  {itemCopy.count(itemCount(group))}
                </span>
                <span className="jv-groups-manager__row-actions">
                  <IconButton
                    label={t`Edit ${group.name}`}
                    onClick={() => setView({ kind: "form", group })}
                  >
                    <Pencil aria-hidden="true" size={15} />
                  </IconButton>
                  <IconButton
                    label={t`Delete ${group.name}`}
                    onClick={() => setView({ kind: "delete", group })}
                  >
                    <Trash2 aria-hidden="true" size={15} />
                  </IconButton>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="jv-groups-manager__empty">{t(itemCopy.empty)}</p>
        )}
        <Button
          variant="ghost"
          className="jv-groups-manager__add"
          onClick={() => setView({ kind: "form" })}
        >
          <Plus aria-hidden="true" size={16} />
          <Trans>New group</Trans>
        </Button>
      </div>
    </AppAdaptiveDialog>
  );
}

function GroupForm({
  group,
  busy,
  failed,
  intro,
  onCancel,
  onClose,
  onSubmit,
}: {
  group?: LibraryGroup;
  busy: boolean;
  failed: boolean;
  intro: string;
  onCancel: () => void;
  onClose: () => void;
  onSubmit: (body: LibraryGroupCreateInput) => Promise<void>;
}) {
  const { t } = useLingui();
  const autoFocus = useOverlayAutoFocus();
  const editing = Boolean(group);
  const formId = useId();
  const nameId = useId();
  const colorName = useId();
  const iconName = useId();
  const initialColor = colorFromArgb(group?.color_value) ?? "";
  const [name, setName] = useState(group?.name ?? "");
  const [colorHex, setColorHex] = useState(initialColor);
  const [icon, setIcon] = useState(group?.icon ?? "");
  const trimmed = name.trim();
  const dirty = group
    ? trimmed !== group.name ||
      colorHex !== initialColor ||
      icon !== (group.icon ?? "")
    : Boolean(trimmed);
  const tint = (hex: string): CSSProperties =>
    ({ "--entity-accent": hex }) as CSSProperties;

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={editing ? t`Edit ${group?.name}` : t`New group`}
      description={intro}
      size="sm"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={onCancel}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="default"
            disabled={!trimmed || !dirty || busy}
          >
            {busy ? t`Saving…` : editing ? t`Save` : t`Create group`}
          </Button>
        </>
      }
    >
      <Button
        variant="ghost"
        className="jv-groups-manager__back"
        onClick={onCancel}
      >
        <ChevronLeft aria-hidden="true" size={16} />
        <Trans>All groups</Trans>
      </Button>
      <form
        id={formId}
        className="jv-library-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!trimmed || busy) return;
          await onSubmit({
            name: trimmed,
            color_value: colorHex ? argbFromHex(colorHex) : null,
            icon: icon || null,
          });
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>Group name</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              aria-label={t`Group name`}
              value={name}
              maxLength={100}
              autoFocus={autoFocus}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <FieldSet>
            <FieldLegend variant="label">
              <Trans>Colour</Trans>
            </FieldLegend>
            <div className="jv-groups-form__swatches">
              <label className="jv-groups-form__swatch jv-groups-form__swatch--none">
                <input
                  type="radio"
                  name={colorName}
                  className="sr-only"
                  checked={!colorHex}
                  onChange={() => setColorHex("")}
                />
                <span className="sr-only">
                  <Trans>No colour</Trans>
                </span>
              </label>
              {ENTITY_COLOR_PRESETS.map((preset) => (
                <label
                  key={preset.hex}
                  className="jv-groups-form__swatch"
                  style={tint(preset.hex)}
                >
                  <input
                    type="radio"
                    name={colorName}
                    className="sr-only"
                    checked={
                      colorHex.toLowerCase() === preset.hex.toLowerCase()
                    }
                    onChange={() => setColorHex(preset.hex)}
                  />
                  <span className="sr-only">{i18n._(preset.label)}</span>
                </label>
              ))}
            </div>
          </FieldSet>

          <FieldSet>
            <FieldLegend variant="label">
              <Trans>Icon</Trans>
            </FieldLegend>
            <div className="jv-groups-form__icons">
              <label className="jv-groups-form__icon jv-groups-form__icon--none">
                <input
                  type="radio"
                  name={iconName}
                  className="sr-only"
                  checked={!icon}
                  onChange={() => setIcon("")}
                />
                <Trans>None</Trans>
              </label>
              {JOURNAL_ICONS.map(({ key, label, Icon }) => (
                <label
                  key={key}
                  className="jv-groups-form__icon"
                  style={colorHex ? tint(colorHex) : undefined}
                >
                  <input
                    type="radio"
                    name={iconName}
                    className="sr-only"
                    checked={icon === key}
                    onChange={() => setIcon(key)}
                  />
                  <span className="sr-only">{i18n._(label)}</span>
                  <Icon size={17} aria-hidden="true" />
                </label>
              ))}
            </div>
          </FieldSet>
        </FieldGroup>
        {failed && (
          <p className="jv-library__alert" role="alert">
            <Trans>
              The group could not be saved. Your changes are still here.
            </Trans>
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}
