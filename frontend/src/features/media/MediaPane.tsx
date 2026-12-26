import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import {
  FileQuestion,
  ImageOff,
  Images,
  Music,
  Play,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaLibraryItem } from "../../api/generated/types.gen";
import { mediaLibraryQuery } from "../../api/query/options";
import { PaneHeading } from "../../components/journiv/PaneHeading";
import {
  describeMedia,
  mediaOrigin,
} from "../../components/journiv/mediaDescription";
import { ListViewSwitch } from "../../components/journiv/ListViewSwitch";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { cx } from "../../lib/cx";
import { usePhone } from "../../lib/usePhone";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { resolveMediaUrl } from "../../lib/mediaUrl";
import { useHasSharedJournals } from "../sharing/useHasSharedJournals";
import { NavigationButton } from "../shell/NavigationButton";
import {
  isEntityScope,
  ScopeClearLink,
  scopeSearchFrom,
  useMomentScope,
} from "../timeline/momentScope";
import { PhoneListHeader } from "../timeline/PhoneListHeader";
import { groupMediaByMonth } from "./mediaGroups";
import "./media.css";

const SKELETON_KEYS = Array.from({ length: 12 }, (_, i) => `sk-${i}`);

export function MediaPane() {
  const { t } = useLingui();
  const params = useParams({ strict: false }) as {
    journalId?: string;
    momentId?: string;
  };
  const search = useSearch({ strict: false }) as { q?: string } & Parameters<
    typeof scopeSearchFrom
  >[0];
  // The same scope as the list beside it: a journal, or a person / tag /
  // activity / mood / goal carried in the URL (docs/domain/moments.md).
  const scope = useMomentScope();
  const phone = usePhone();
  const scopeSearch = scopeSearchFrom(search);
  const data = useInfiniteQuery(mediaLibraryQuery(scope.filters));
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    "media",
    data.isLoading,
  );
  const items = data.data?.pages.flatMap((page) => page.items) ?? [];
  const groups = groupMediaByMonth(items);

  // A signed thumbnail can expire between the response and the <img> load, or
  // its file can be gone. The first failure per item forces one refetch to
  // re-sign it; if the item still fails it is marked broken. Never a retry loop,
  // never a dead image on screen.
  //
  // The refetch can hand back the *same* URL (signatures are stamped in whole
  // seconds), and an <img> whose src did not change never fires a second error.
  // So an item is also marked broken once the refetch has settled with its URL
  // unchanged. Broken is remembered per URL: a different URL gets a fresh try.
  const firstFailure = useRef(
    new Map<string, { src: string; loadedAt: number; failures: number }>(),
  );
  const [broken, setBroken] = useState<Record<string, string>>({});
  const markBroken = useCallback((id: string, src: string) => {
    setBroken((current) =>
      current[id] === src ? current : { ...current, [id]: src },
    );
  }, []);
  const { refetch } = data;
  const {
    isFetching,
    dataUpdatedAt: loadedAt,
    errorUpdateCount: failures,
  } = data;
  const onThumbError = useCallback(
    (id: string, src: string) => {
      if (firstFailure.current.get(id)?.src === src) {
        markBroken(id, src);
        return;
      }
      firstFailure.current.set(id, { src, loadedAt, failures });
      void refetch();
    },
    [refetch, loadedAt, failures, markBroken],
  );
  useEffect(() => {
    if (isFetching) return;
    for (const [id, first] of firstFailure.current) {
      // Only once a refetch begun after the failure has settled.
      if (loadedAt === first.loadedAt && failures === first.failures) continue;
      const current = items.find((item) => item.id === id);
      if (current?.signed_thumbnail_url === first.src)
        markBroken(id, first.src);
    }
  }, [isFetching, loadedAt, failures, items, markBroken]);

  const shared = useHasSharedJournals();

  return (
    <section className="jv-shell__list" aria-label={t`Media`}>
      {phone ? (
        <PhoneListHeader scope={scope} search={search} />
      ) : (
        <PageBar
          className="jv-page-bar--compact-only"
          leading={<NavigationButton />}
          title={<span className="jv-label jv-truncate">{scope.title}</span>}
        />
      )}

      <header
        className={cx("jv-list-header", phone && "jv-list-header--below")}
      >
        {!phone && (
          <>
            {isEntityScope(scope) && <ScopeClearLink view="media" />}
            <div className="jv-list-header__row">
              <PaneHeading className="jv-display jv-list-header__title">
                {isEntityScope(scope) && scope.glyph}
                <span className="jv-truncate">
                  {isEntityScope(scope) ? scope.title : t`Media`}
                </span>
              </PaneHeading>
              <ListViewSwitch className="jv-list-header__switch" />
            </div>
          </>
        )}
        {shared && (
          <p className="jv-caption jv-media-grid__own">
            <Trans>
              Only photos and videos from your own moments. Other people’s are
              in their entries on the timeline.
            </Trans>
          </p>
        )}
      </header>

      <div className="jv-media-grid__scroll" ref={scrollRef}>
        {data.isLoading && <MediaGridSkeleton />}

        {data.isError && (
          <StatusView
            role="alert"
            tone="danger"
            icon={<TriangleAlert size={20} />}
            title={t`Media could not be loaded`}
            description={t`Check your connection and try again.`}
            action={
              <Button variant="secondary" onClick={() => data.refetch()}>
                <Trans>Try again</Trans>
              </Button>
            }
          />
        )}

        {!data.isLoading && !data.isError && !items.length && (
          <StatusView
            icon={<Images size={20} />}
            title={t`No photos yet`}
            description={
              params.journalId
                ? t`Photos and videos added to this journal's entries will appear here.`
                : isEntityScope(scope)
                  ? t`Photos and videos added to ${scope.title} moments will appear here.`
                  : t`Photos and videos you add to entries will appear here.`
            }
          />
        )}

        {groups.map((group) => (
          <div className="jv-media-grid__group" key={group.key}>
            <h2 className="jv-media-grid__month">{group.label}</h2>
            <div className="jv-media-grid__tiles">
              {group.items.map((item) => (
                <MediaTile
                  key={item.id}
                  item={item}
                  journalId={params.journalId}
                  selected={item.moment_id === params.momentId}
                  q={search.q ?? ""}
                  scopeSearch={scopeSearch}
                  broken={broken[item.id] === item.signed_thumbnail_url}
                  onThumbError={onThumbError}
                />
              ))}
            </div>
          </div>
        ))}

        {data.hasNextPage && (
          <div className="jv-media-grid__more">
            <Button
              variant="secondary"
              onClick={() => data.fetchNextPage()}
              disabled={data.isFetchingNextPage}
            >
              {data.isFetchingNextPage ? t`Loading…` : t`Load more`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function MediaTile({
  item,
  journalId,
  selected,
  q,
  scopeSearch,
  broken,
  onThumbError,
}: {
  item: MediaLibraryItem;
  journalId?: string;
  selected: boolean;
  q: string;
  scopeSearch: Record<string, string>;
  broken: boolean;
  onThumbError: (id: string, src: string) => void;
}) {
  const className = cx("jv-media-tile", selected && "is-selected");
  const linkProps = journalId
    ? {
        to: "/journals/$journalId/$momentId" as const,
        params: { journalId, momentId: item.moment_id },
        search: { q, ...scopeSearch, view: "media" as const },
      }
    : {
        to: "/timeline/$momentId" as const,
        params: { momentId: item.moment_id },
        search: { q, ...scopeSearch, view: "media" as const },
      };

  const label = describeMedia(item, mediaOrigin(item));

  let inner: React.ReactNode;
  if (item.media_type === "audio") {
    inner = (
      <span className="jv-media-tile__glyph">
        <Music aria-hidden="true" size={20} />
      </span>
    );
  } else if (broken || !item.signed_thumbnail_url) {
    inner = (
      <span className="jv-media-tile__glyph">
        {item.media_type === "image" || item.media_type === "video" ? (
          <ImageOff aria-hidden="true" size={20} />
        ) : (
          <FileQuestion aria-hidden="true" size={20} />
        )}
      </span>
    );
  } else {
    inner = (
      <>
        <img
          src={resolveMediaUrl(item.signed_thumbnail_url)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => onThumbError(item.id, item.signed_thumbnail_url ?? "")}
        />
        {item.media_type === "video" && (
          <span className="jv-media-tile__badge" aria-hidden="true">
            <Play size={14} />
          </span>
        )}
      </>
    );
  }

  return (
    <Link
      {...linkProps}
      className={className}
      aria-label={label}
      aria-current={selected ? "page" : undefined}
    >
      {inner}
    </Link>
  );
}

function MediaGridSkeleton() {
  const { t } = useLingui();
  return (
    <div
      className="jv-media-grid__group"
      role="status"
      aria-label={t`Loading media`}
    >
      <div className="jv-media-grid__month">
        <Skeleton height="0.8rem" width="7rem" />
      </div>
      <div className="jv-media-grid__tiles">
        {SKELETON_KEYS.map((key) => (
          <Skeleton key={key} className="jv-media-tile" />
        ))}
      </div>
    </div>
  );
}
