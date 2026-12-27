import { useLingui } from "@lingui/react/macro";
import { type LinkProps, useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronDown, Library, Search } from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { tabOf } from "../../app/router/tabs";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { PaneHeading } from "../../components/journiv/PaneHeading";
import { JournalDot } from "../../components/journiv/JournalBadge";
import { ListViewSwitch } from "../../components/journiv/ListViewSwitch";
import { IconButton } from "../../components/ui/icon-button";
import { SearchInput } from "../../components/ui/search-input";
import { groupJournals } from "../../lib/journalOrder";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { NavigationButton } from "../shell/NavigationButton";
import {
  isEntityScope,
  type MomentScope,
  type scopeSearchFrom,
} from "./momentScope";
import "./phoneListHeader.css";

type ListSearch = {
  q?: string;
  view?: "calendar" | "media";
  month?: string;
} & Parameters<typeof scopeSearchFrom>[0];

/**
 * The one row above the timeline, calendar and media lists on a phone: what is
 * shown, search, and the three views (DESIGN.md, "Phones"). Wider screens have
 * the sidebar for choosing a journal, and more room.
 *
 * Search belongs to the timeline. From the calendar or the photos it opens
 * there.
 */
export function PhoneListHeader({
  scope,
  search,
  field,
}: {
  scope: MomentScope;
  search: ListSearch;
  /** The search text while it is typed. Absent where nothing is searched. */
  field?: { value: string; onChange: (value: string) => void };
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const fieldRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(takeSearchRequest);
  const searching = Boolean(field) && (opened || Boolean(field?.value));

  const toggleSearch = () => {
    if (!field) {
      requestSearch();
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          view: undefined,
          month: undefined,
          date: undefined,
        }),
        replace: true,
      });
      return;
    }
    if (searching) {
      field.onChange("");
      setOpened(false);
      return;
    }
    // Focused within the tap, or iOS keeps the keyboard closed.
    flushSync(() => setOpened(true));
    fieldRef.current?.querySelector("input")?.focus();
  };

  return (
    <header className="jv-phone-header">
      <div className="jv-phone-header__row">
        <div className="jv-phone-header__title">
          <NavigationButton />
          <PaneHeading className="jv-phone-header__heading">
            {isEntityScope(scope) ? (
              <span className="jv-phone-header__name">
                {scope.glyph}
                <span className="jv-truncate">{scope.title}</span>
              </span>
            ) : (
              <JournalChoice scope={scope} search={search} />
            )}
          </PaneHeading>
        </div>
        <div className="jv-phone-header__tools">
          <IconButton
            label={searching ? t`Close search` : t`Search`}
            aria-expanded={field ? searching : undefined}
            onClick={toggleSearch}
          >
            <Search aria-hidden="true" size={21} />
          </IconButton>
          <ListViewSwitch raised />
        </div>
      </div>
      {field && searching && (
        <div ref={fieldRef}>
          <SearchInput
            label={scope.searchLabel}
            placeholder={t`Search`}
            type="search"
            enterKeyHint="search"
            autoFocus={opened}
            value={field.value}
            onChange={(event) => field.onChange(event.target.value)}
            onKeyDown={(event) => {
              // The results are there already: just make room for them.
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onClear={() => {
              setOpened(true);
              field.onChange("");
              fieldRef.current?.querySelector("input")?.focus();
            }}
          />
        </div>
      )}
    </header>
  );
}

/** Asked for from another view: the timeline that opens shows its field. */
let searchRequested = false;
function requestSearch() {
  searchRequested = true;
  window.setTimeout(() => {
    searchRequested = false;
  }, 1000);
}
function takeSearchRequest() {
  return searchRequested;
}

function JournalChoice({
  scope,
  search,
}: {
  scope: MomentScope;
  search: ListSearch;
}) {
  const { t } = useLingui();
  const { history } = useRouter();
  const { journals } = useJournalLookup();
  const { active } = groupJournals(journals);
  const { q = "", view, month } = search;
  const link = (journalId?: string): LinkProps => ({
    to: journalId ? "/journals/$journalId" : "/timeline",
    params: journalId ? { journalId } : undefined,
    search: { q, view, month },
    // A choice, not another page: Back does not undo it one by one.
    replace: true,
    state: { tab: tabOf(history, history.location) },
  });
  const actions: AppMenuAction[] = [
    {
      kind: "link",
      id: "all",
      label: t`All journals`,
      icon: Library,
      selected: scope.kind === "all",
      link: link(),
    },
    ...active.map(
      (journal): AppMenuAction => ({
        kind: "link",
        id: journal.id,
        label: journal.title,
        mark: <JournalDot journal={journal} size={16} />,
        selected: scope.id === journal.id,
        link: link(journal.id),
      }),
    ),
  ];
  return (
    <AppAdaptiveMenu
      label={t`Choose a journal`}
      align="start"
      actions={actions}
      trigger={
        <button
          type="button"
          className="jv-phone-header__name jv-phone-header__choice"
        >
          {scope.glyph}
          <span className="jv-truncate">{scope.title}</span>
          <ChevronDown aria-hidden="true" size={18} />
        </button>
      }
    />
  );
}
