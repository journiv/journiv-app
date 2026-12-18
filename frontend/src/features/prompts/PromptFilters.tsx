import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { NativeSelect } from "../../components/ui/native-select";
import { SearchInput } from "../../components/ui/search-input";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { DURATION_BUCKETS, difficultyMeta } from "./promptDisplay";
import type { PromptFilterState } from "./usePromptBrowser";

const ALL = "all";

export type CategoryOption = {
  value: string;
  /** Translate where it is shown. */
  label: MessageDescriptor;
  count: number;
};

/**
 * The prompt browser's filter bar (docs/features/prompts.md): free-text search,
 * a level select, a duration select, and a category chip row with counts.
 *
 * Every filter is sent to `GET /prompts/`, so search and duration apply across
 * every offset page instead of only the results already loaded in the browser.
 */
export function PromptFilters({
  filters,
  onChange,
  categories,
  allCount,
  difficulties,
}: {
  filters: PromptFilterState;
  onChange: (patch: Partial<PromptFilterState>) => void;
  categories: CategoryOption[];
  allCount: number;
  /** Difficulty levels present in the library, ascending. */
  difficulties: number[];
}) {
  const { t } = useLingui();
  const levelId = useId();
  const durationId = useId();

  return (
    <div className="jv-prompt-filters">
      <div className="jv-prompt-filters__row">
        <SearchInput
          label={t`Search prompts`}
          placeholder={t`Search prompts, topics, feelings…`}
          className="jv-prompt-filters__search"
          value={filters.search}
          onChange={(event) => onChange({ search: event.target.value })}
          onClear={() => onChange({ search: "" })}
        />
        <div className="jv-prompt-filters__selects">
          <label className="jv-prompt-filters__select" htmlFor={levelId}>
            <span className="sr-only">
              <Trans>Level</Trans>
            </span>
            <NativeSelect
              id={levelId}
              size="sm"
              value={
                filters.difficulty == null ? ALL : String(filters.difficulty)
              }
              onChange={(event) =>
                onChange({
                  difficulty:
                    event.target.value === ALL
                      ? null
                      : Number(event.target.value),
                })
              }
            >
              <option value={ALL}>{t`All levels`}</option>
              {difficulties.map((level) => (
                <option key={level} value={String(level)}>
                  {difficultyMeta(level)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="jv-prompt-filters__select" htmlFor={durationId}>
            <span className="sr-only">
              <Trans>Duration</Trans>
            </span>
            <NativeSelect
              id={durationId}
              size="sm"
              value={filters.duration ?? ALL}
              onChange={(event) =>
                onChange({
                  duration:
                    event.target.value === ALL ? null : event.target.value,
                })
              }
            >
              <option value={ALL}>{t`All durations`}</option>
              {DURATION_BUCKETS.map((bucket) => (
                <option key={bucket.value} value={bucket.value}>
                  {t(bucket.label)}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
      </div>

      {categories.length > 0 && (
        <ToggleGroup
          className="jv-prompt-filters__categories"
          variant="outline"
          size="sm"
          aria-label={t`Filter by category`}
          value={[filters.category ?? ALL]}
          onValueChange={(values) => {
            const selected = values.at(-1);
            onChange({
              category: selected === ALL ? null : (selected ?? null),
            });
          }}
        >
          <ToggleGroupItem value={ALL}>
            <Trans>
              All <span className="jv-prompt-filters__count">{allCount}</span>
            </Trans>
          </ToggleGroupItem>
          {categories.map((category) => (
            <ToggleGroupItem key={category.value} value={category.value}>
              {t(category.label)}{" "}
              <span className="jv-prompt-filters__count">{category.count}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
    </div>
  );
}
