import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { journalAnalyticsQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { formatDateShort } from "../../lib/datetime";
import { SectionCard } from "./SectionCard";

export function JournalsTab() {
  const { t } = useLingui();
  const journals = useQuery(journalAnalyticsQuery());

  return (
    <div className="jv-insights__panel">
      <SectionCard
        title={t`Per journal`}
        query={journals}
        isEmpty={(data) => data.journals.length === 0}
        emptyMessage={t`No journals yet.`}
      >
        {(data) => (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Trans>Journal</Trans>
                </TableHead>
                <TableHead className="text-right">
                  <Trans>Entries</Trans>
                </TableHead>
                <TableHead className="jv-insights__words text-right">
                  <Trans>Words</Trans>
                </TableHead>
                <TableHead className="text-right">
                  <Trans>Last entry</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.journals.map((journal) => (
                <TableRow key={journal.journal_id}>
                  <TableCell>
                    <Link
                      className="jv-insights__journal-link"
                      to="/journals/$journalId"
                      params={{ journalId: journal.journal_id }}
                      search={{ q: "" }}
                    >
                      {journal.title}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatNumber(journal.entry_count)}
                  </TableCell>
                  <TableCell className="jv-insights__words text-right tabular-nums">
                    {formatNumber(journal.total_words)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {journal.last_entry
                      ? formatDateShort(journal.last_entry)
                      : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SectionCard>
    </div>
  );
}
