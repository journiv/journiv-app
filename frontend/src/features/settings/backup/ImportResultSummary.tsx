import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { JobStatus } from "../../../api/generated/types.gen";
import { formatNumber } from "../../../app/i18n/i18n";

type ResultData = { [key: string]: unknown } | undefined;

/** A whole plural message per kind; `n` is the count, formatted. */
type CountText = (count: number, n: string) => string;

const CREATED_FIELDS: Array<[key: string, text: CountText]> = [
  [
    "entries_created",
    (count, n) => plural(count, { one: `${n} entry`, other: `${n} entries` }),
  ],
  [
    "journals_created",
    (count, n) =>
      plural(count, { one: `${n} journal`, other: `${n} journals` }),
  ],
  [
    "moments_created",
    (count, n) => plural(count, { one: `${n} moment`, other: `${n} moments` }),
  ],
  [
    "media_files_imported",
    (count, n) =>
      plural(count, { one: `${n} media file`, other: `${n} media files` }),
  ],
  [
    "tags_created",
    (count, n) => plural(count, { one: `${n} tag`, other: `${n} tags` }),
  ],
  [
    "people_created",
    (count, n) => plural(count, { one: `${n} person`, other: `${n} people` }),
  ],
  [
    "moods_created",
    (count, n) => plural(count, { one: `${n} mood`, other: `${n} moods` }),
  ],
  [
    "activities_created",
    (count, n) =>
      plural(count, { one: `${n} activity`, other: `${n} activities` }),
  ],
  [
    "goals_created",
    (count, n) => plural(count, { one: `${n} goal`, other: `${n} goals` }),
  ],
];

const SKIPPED_FIELDS: Array<[key: string, text: CountText]> = [
  [
    "entries_skipped",
    (count, n) =>
      plural(count, {
        one: `${n} entry skipped`,
        other: `${n} entries skipped`,
      }),
  ],
  [
    "media_files_skipped",
    (count, n) =>
      plural(count, {
        one: `${n} media file skipped`,
        other: `${n} media files skipped`,
      }),
  ],
];

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function line(data: ResultData, fields: typeof CREATED_FIELDS): string[] {
  return fields
    .map(([key, text]) => {
      const n = num(data?.[key]);
      if (n <= 0) return null;
      return text(n, formatNumber(n));
    })
    .filter((v): v is string => v !== null);
}

/**
 * The settled state of an import job: the created/skipped breakdown from
 * `result_data` and, behind a disclosure, every non-fatal warning the run
 * produced (grouped counts first, then the individual messages).
 */
export function ImportResultSummary({
  status,
  resultData,
  warnings,
  processed,
  total,
}: {
  status: JobStatus;
  resultData: ResultData;
  warnings: string[] | undefined;
  processed: number;
  total: number;
}) {
  const { t } = useLingui();
  const created = line(resultData, CREATED_FIELDS);
  const skipped = line(resultData, SKIPPED_FIELDS);
  const categories = (resultData?.warning_categories ?? {}) as Record<
    string,
    unknown
  >;
  const categoryEntries = Object.entries(categories).filter(
    ([, count]) => num(count) > 0,
  );
  const uniqueMessages = [...new Set(warnings ?? [])];
  const warningCount =
    uniqueMessages.length ||
    categoryEntries.reduce((sum, [, count]) => sum + num(count), 0);

  return (
    <div className="jv-backup-result" role="status">
      <p className="jv-backup-result__headline">
        {status === "partial"
          ? t`Import finished — some items were skipped.`
          : t`Import complete.`}
      </p>

      {created.length > 0 ? (
        <ul className="jv-backup-result__stats">
          {created.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : (
        <p className="jv-caption">
          <Trans>
            {formatNumber(processed)} of {formatNumber(total)} items processed.
          </Trans>
        </p>
      )}

      {skipped.length > 0 ? (
        <p className="jv-backup-result__warn">{skipped.join(" · ")}</p>
      ) : null}

      {warningCount > 0 ? (
        <details className="jv-backup-warnings">
          <summary>
            {plural(warningCount, {
              one: `View ${formatNumber(warningCount)} warning`,
              other: `View ${formatNumber(warningCount)} warnings`,
            })}
          </summary>
          {categoryEntries.length > 0 ? (
            <ul className="jv-backup-warnings__categories">
              {categoryEntries.map(([label, count]) => (
                <li key={label}>
                  {label} — {formatNumber(num(count))}
                </li>
              ))}
            </ul>
          ) : null}
          {uniqueMessages.length > 0 ? (
            <ul className="jv-backup-warnings__messages">
              {uniqueMessages.slice(0, 100).map((message) => (
                <li key={message}>{message}</li>
              ))}
              {uniqueMessages.length > 100 ? (
                <li className="jv-caption">
                  <Trans>
                    … and {formatNumber(uniqueMessages.length - 100)} more.
                  </Trans>
                </li>
              ) : null}
            </ul>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}
