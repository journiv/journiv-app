import type { Client } from "@/api/generated/client";
import {
  bulkAddTagsToMomentApiV1MomentsMomentIdTagsPost,
  createDraftEntryApiV1EntriesDraftPost,
  createJournalApiV1JournalsPost,
  createMomentApiV1MomentsPost,
  getAllMoodsApiV1MoodsGet,
} from "@/api/generated";
import type {
  EntryResponse,
  JournalResponse,
  MomentResponse,
  MoodResponse,
} from "@/api/generated/types.gen";
import { FROZEN_NOW } from "./determinism";

/** The timezone the whole suite runs in. Matches `playwright.config.ts`, so a
 *  moment created here lands on the day the browser renders. */
export const TEST_TIMEZONE = "America/Los_Angeles";

function unwrap<T>(
  result: { data?: T; error?: unknown; response?: Response },
  what: string,
): T {
  if (result.error !== undefined || result.data === undefined)
    throw new Error(
      `[e2e] Test setup failed: ${what} returned HTTP ${result.response?.status}. ` +
        `Setup uses the API precisely so this failure is unambiguous — the ` +
        `feature under test is probably fine.`,
    );
  return result.data;
}

/** Creates the state a test needs, over the API.
 *
 *  The rule this exists to enforce: build prerequisites through the API, and use
 *  the browser only for the behaviour you are actually asserting. A test about
 *  editing an entry should not spend thirty seconds clicking one into existence.
 *
 *  There is no cleanup here on purpose. The worker's whole account is deleted at
 *  teardown, and that cascade removes everything below it — so nothing has to be
 *  registered, tracked, or remembered.
 */
export class DataFactory {
  /** Shared by every test of a worker, as its account is. */
  private static made = 0;

  constructor(
    private readonly client: Client,
    /** Prefix derived from the running test, so data is traceable in a failure
     *  screenshot and two tests in one worker never collide by name. */
    private readonly prefix: string,
  ) {}

  label(name: string): string {
    return `${this.prefix} ${name}`;
  }

  async journal(
    options: { title?: string; description?: string } = {},
  ): Promise<JournalResponse> {
    const result = await createJournalApiV1JournalsPost({
      client: this.client,
      body: {
        title: options.title ?? this.label("Journal"),
        description: options.description ?? null,
      },
    });
    return unwrap(result, "POST /api/v1/journals");
  }

  async moment(options: {
    journalId: string;
    title?: string;
    /** Plain body text. Quill stores a delta; this wraps the common case. */
    body?: string;
    /** Defaults to the suite's frozen clock so the moment lands on "today", each
     *  a second after the one before: the timeline draws only the rows near the
     *  screen, and the newest is at its top. */
    loggedAt?: Date;
    /** Log a primary mood on the moment. The backend requires the primary mood
     *  to also be in the moment's mood set, so this sets both. */
    primaryMoodId?: string;
  }): Promise<MomentResponse> {
    const body = options.body ?? this.label("body text");
    const result = await createMomentApiV1MomentsPost({
      client: this.client,
      body: {
        logged_at_utc: (
          options.loggedAt ??
          new Date(FROZEN_NOW.getTime() + 1000 * DataFactory.made++)
        ).toISOString(),
        logged_timezone: TEST_TIMEZONE,
        ...(options.primaryMoodId
          ? {
              primary_mood_id: options.primaryMoodId,
              mood_activity: [{ mood_id: options.primaryMoodId }],
            }
          : {}),
        entry: {
          journal_id: options.journalId,
          title: options.title ?? this.label("Entry"),
          content_delta: { ops: [{ insert: `${body}\n` }] },
        },
      },
    });
    return unwrap(result, "POST /api/v1/moments");
  }

  /** A draft Entry on its own Moment, as the editor makes one. */
  async draft(options: {
    journalId: string;
    title?: string;
    body?: string;
  }): Promise<EntryResponse> {
    const moment = unwrap(
      await createMomentApiV1MomentsPost({
        client: this.client,
        body: {
          logged_at_utc: FROZEN_NOW.toISOString(),
          logged_timezone: TEST_TIMEZONE,
        },
      }),
      "POST /api/v1/moments",
    );
    const result = await createDraftEntryApiV1EntriesDraftPost({
      client: this.client,
      body: {
        journal_id: options.journalId,
        moment_id: moment.id,
        title: options.title ?? this.label("Draft"),
        content_delta: options.body
          ? { ops: [{ insert: `${options.body}\n` }] }
          : null,
      },
    });
    return unwrap(result, "POST /api/v1/entries/draft");
  }

  /** The user's mood set (seeded on account creation). */
  async moods(): Promise<MoodResponse[]> {
    const result = await getAllMoodsApiV1MoodsGet({ client: this.client });
    return unwrap(result, "GET /api/v1/moods/");
  }

  /** Attaches tags to a moment, creating any that do not exist. */
  async tags(momentId: string, names: string[]): Promise<void> {
    const result = await bulkAddTagsToMomentApiV1MomentsMomentIdTagsPost({
      client: this.client,
      path: { moment_id: momentId },
      body: names,
    });
    unwrap(result, `POST /api/v1/moments/${momentId}/tags`);
  }
}
