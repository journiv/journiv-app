import {
  acceptInvitationApiV1InvitationsMembershipIdAcceptPost,
  acceptTransferApiV1JournalsJournalIdTransferAcceptPost,
  archiveJournalApiV1JournalsJournalIdArchivePost,
  archivePersonApiV1PeoplePersonIdDelete,
  batchSignMediaApiV1MediaBatchSignPost,
  bulkAddTagsToMomentApiV1MomentsMomentIdTagsPost,
  cancelExportJobApiV1ExportJobIdCancelPost,
  cancelImportJobApiV1ImportJobIdCancelPost,
  cancelSyncRunApiV1SyncTargetsTargetIdCancelPost,
  cancelTransferApiV1JournalsJournalIdTransferDelete,
  changeCoOwnerRoleApiV1PlusSharingJournalsJournalIdMembersMemberUserIdPatch,
  changeMemberRoleApiV1JournalsJournalIdMembersUserIdPatch,
  changePasswordApiV1AuthChangePasswordPost,
  connectApiV1IntegrationsConnectPost,
  createActivityApiV1ActivitiesPost,
  createActivityGroupApiV1ActivityGroupsPost,
  createDraftEntryApiV1EntriesDraftPost,
  createExportApiV1ExportPost,
  createGoalApiV1GoalsPost,
  createGoalCategoryApiV1GoalCategoriesPost,
  createJournalApiV1JournalsPost,
  createMomentApiV1MomentsPost,
  createMoodApiV1MoodsPost,
  createMoodGroupApiV1MoodsGroupsPost,
  createPersonApiV1PeoplePost,
  createPersonGroupApiV1PeopleGroupsPost,
  createSyncTargetApiV1SyncTargetsPost,
  createTagApiV1TagsPost,
  createUserApiV1AdminUsersPost,
  declineInvitationApiV1InvitationsMembershipIdDeclinePost,
  declineTransferApiV1JournalsJournalIdTransferDeclinePost,
  deleteActivityApiV1ActivitiesActivityIdDelete,
  deleteActivityGroupApiV1ActivityGroupsGroupIdDelete,
  deleteCurrentUserApiV1UsersMeDelete,
  deleteEntryApiV1EntriesEntryIdDelete,
  deleteExportJobApiV1ExportJobIdDelete,
  deleteGoalCategoryApiV1GoalCategoriesCategoryIdDelete,
  deleteGoalPermanentlyApiV1GoalsGoalIdDelete,
  deleteImportJobApiV1ImportJobIdDelete,
  deleteJournalApiV1JournalsJournalIdDelete,
  deleteMediaApiV1MediaMediaIdDelete,
  deleteMomentApiV1MomentsMomentIdDelete,
  deleteMoodApiV1MoodsMoodIdDelete,
  deleteMoodGroupApiV1MoodsGroupsGroupIdDelete,
  deletePersonGroupApiV1PeopleGroupsGroupIdDelete,
  deleteSyncTargetApiV1SyncTargetsTargetIdDelete,
  deleteTagApiV1TagsTagIdDelete,
  deleteUnusedTagsApiV1TagsUnusedDelete,
  deleteUserApiV1AdminUsersUserIdDelete,
  disconnectApiV1IntegrationsProviderDisconnectDelete,
  downloadEntryPdfApiV1EntriesEntryIdPdfGet,
  fetchWeatherApiV1WeatherFetchPost,
  forceVersionCheckApiV1InstanceVersionCheckPost,
  getActivitiesApiV1ActivitiesGet,
  getActivityGroupsApiV1ActivityGroupsGet,
  getAllMoodsApiV1MoodsGet,
  getAtlasMapApiV1PlusAtlasMapGet,
  getAtlasPlaceDetailApiV1PlusAtlasPlacesPlaceKeyGet,
  getAtlasPlacesApiV1PlusAtlasPlacesGet,
  getCurrentUserInfoApiV1UsersMeGet,
  getCurrentUserSettingsApiV1UsersMeSettingsGet,
  getDailyPromptApiV1PromptsDailyGet,
  getDeletionImpactApiV1UsersMeDeletionImpactGet,
  getEntryApiV1EntriesEntryIdGet,
  getExportStatusApiV1ExportJobIdGet,
  getGoalCategoriesApiV1GoalCategoriesGet,
  getGoalLogsApiV1GoalsGoalIdLogsGet,
  getGoalsApiV1GoalsGet,
  getImmichPeopleSuggestionsApiV1MomentsMomentIdPeopleSuggestionsImmichPost,
  getImportJobStatusApiV1MediaImportJobsJobIdGet,
  getImportStatusApiV1ImportJobIdGet,
  getInstanceConfigApiV1InstanceConfigGet,
  getJournalActivityApiV1PlusSharingJournalsJournalIdActivityGet,
  getJournalAnalyticsApiV1AnalyticsJournalsGet,
  getJournalDeletionImpactApiV1JournalsJournalIdDeletionImpactGet,
  getLicenseInfoApiV1InstanceLicenseInfoGet,
  getMediaLibraryApiV1MediaGet,
  getMomentApiV1MomentsMomentIdGet,
  getMemoryDaysApiV1MomentsMemoriesDaysGet,
  getMomentCalendarApiV1MomentsCalendarGet,
  getMomentMediaApiV1MomentsMomentIdMediaGet,
  getMemoriesApiV1MomentsMemoriesGet,
  getMomentsApiV1MomentsGet,
  getMomentsByTagApiV1TagsTagIdMomentsGet,
  getMoodGroupsApiV1MoodsGroupsGet,
  getMoodStatisticsApiV1MoodsAnalyticsStatisticsGet,
  getMoodStreakApiV1MoodsAnalyticsStreakGet,
  getPeopleApiV1PeopleGet,
  getPersonGroupsApiV1PeopleGroupsGet,
  getProductivityMetricsApiV1AnalyticsProductivityGet,
  getPromptApiV1PromptsPromptIdGet,
  getPromptStatisticsApiV1PromptsAnalyticsStatisticsGet,
  getRandomPromptApiV1PromptsRandomGet,
  getStatusApiV1IntegrationsProviderStatusGet,
  getSupportedFormatsApiV1MediaFormatsGet,
  getSyncStatusApiV1SyncTargetsTargetIdStatusGet,
  getSystemPromptsApiV1PromptsGet,
  getTagAnalyticsApiV1TagsAnalyticsGet,
  getTagDetailAnalyticsApiV1TagsTagIdAnalyticsGet,
  getUserDraftsApiV1EntriesDraftsGet,
  getUserJournalsApiV1JournalsGet,
  getUserTagsApiV1TagsGet,
  getVersionCheckEnabledApiV1InstanceVersionCheckEnabledGet,
  getVersionInfoApiV1InstanceVersionInfoGet,
  getWritingPatternsApiV1AnalyticsWritingPatternsGet,
  getWritingStreakApiV1AnalyticsWritingStreakGet,
  importFromImmichAsyncApiV1MediaImportFromImmichAsyncPost,
  importImmichPeopleApiV1IntegrationsImmichPeopleImportPost,
  inviteCoOwnerApiV1PlusSharingJournalsJournalIdMembersPost,
  inviteMemberApiV1JournalsJournalIdMembersPost,
  leaveJournalApiV1JournalsJournalIdMembersMeDelete,
  listAssetsApiV1IntegrationsProviderAssetsGet,
  listExportsApiV1ExportGet,
  listImmichPeopleApiV1IntegrationsImmichPeopleGet,
  listImportsApiV1ImportGet,
  listMembersApiV1JournalsJournalIdMembersGet,
  listMyInvitationsApiV1InvitationsGet,
  listSyncRunsApiV1SyncTargetsTargetIdRunsGet,
  listSyncTargetsApiV1SyncTargetsGet,
  listUsersApiV1AdminUsersGet,
  loginApiV1AuthLoginPost,
  mergePeopleApiV1PeopleSourceIdMergeTargetIdPost,
  mergeTagsApiV1TagsSourceIdMergeTargetIdPost,
  oidcExchangeApiV1AuthOidcExchangePost,
  proposeTransferApiV1JournalsJournalIdTransferPost,
  rebuildVaultApiV1SyncTargetsTargetIdRebuildPost,
  registerApiV1AuthRegisterPost,
  registerLicenseApiV1InstanceLicenseRegisterPost,
  removeMemberApiV1JournalsJournalIdMembersUserIdDelete,
  removePersonProfileImageApiV1PeoplePersonIdProfileImageDelete,
  removeTagFromMomentApiV1MomentsMomentIdTagsTagIdDelete,
  reorderActivitiesApiV1ActivitiesReorderPut,
  reorderJournalsApiV1JournalsReorderPut,
  replaceMomentPeopleApiV1MomentsMomentIdPeoplePut,
  reverseGeocodeApiV1LocationReversePost,
  searchLocationApiV1LocationSearchPost,
  searchPeopleApiV1UsersSearchGet,
  searchTagsApiV1TagsSearchGet,
  signExportUrlApiV1ExportJobIdSignGet,
  signMediaUrlApiV1MediaMediaIdSignGet,
  stopSharingApiV1JournalsJournalIdUnsharePost,
  syncNowApiV1SyncTargetsTargetIdSyncPost,
  toggleFavoriteApiV1JournalsJournalIdFavoritePost,
  triggerSyncApiV1IntegrationsProviderSyncPost,
  unarchiveJournalApiV1JournalsJournalIdUnarchivePost,
  revokeAllSessionsApiV1AuthRevokeAllPost,
  updateActivityApiV1ActivitiesActivityIdPut,
  updateActivityGroupApiV1ActivityGroupsGroupIdPut,
  updateCurrentUserApiV1UsersMePut,
  updateCurrentUserSettingsApiV1UsersMeSettingsPut,
  updateEntryApiV1EntriesEntryIdPut,
  updateMyMembershipApiV1JournalsJournalIdMembersMePatch,
  updateGoalApiV1GoalsGoalIdPut,
  updateGoalCategoryApiV1GoalCategoriesCategoryIdPut,
  updateJournalApiV1JournalsJournalIdPut,
  updateMomentApiV1MomentsMomentIdPut,
  updateMoodApiV1MoodsMoodIdPut,
  updateMoodGroupApiV1MoodsGroupsGroupIdPut,
  updatePersonApiV1PeoplePersonIdPut,
  updatePersonGroupApiV1PeopleGroupsGroupIdPut,
  updateSettingsApiV1IntegrationsProviderSettingsPut,
  updateSyncTargetApiV1SyncTargetsTargetIdPatch,
  updateTagApiV1TagsTagIdPut,
  updateUserApiV1AdminUsersUserIdPatch,
  updateVersionCheckEnabledApiV1InstanceVersionCheckEnabledPut,
  uploadImportApiV1ImportUploadPost,
  uploadPersonProfileImageApiV1PeoplePersonIdProfileImagePost,
  verifyVaultApiV1SyncTargetsTargetIdVerifyPost,
} from "../generated/sdk.gen";
import type {
  ActivityCreate,
  ActivityGroupCreate,
  ActivityGroupUpdate,
  ActivityReorderRequest,
  ActivityUpdate,
  AdminUserCreate,
  AdminUserListResponse,
  AdminUserUpdate,
  EntryDraftCreate,
  EntryUpdate,
  ExportJobCreateRequest,
  GetAtlasMapApiV1PlusAtlasMapGetData,
  GetAtlasPlaceDetailApiV1PlusAtlasPlacesPlaceKeyGetData,
  GetAtlasPlacesApiV1PlusAtlasPlacesGetData,
  GetMediaLibraryApiV1MediaGetData,
  GetMemoryDaysApiV1MomentsMemoriesDaysGetData,
  GetMomentCalendarApiV1MomentsCalendarGetData,
  GetMemoriesApiV1MomentsMemoriesGetData,
  GetMomentsApiV1MomentsGetData,
  GetSystemPromptsApiV1PromptsGetData,
  GoalCategoryCreate,
  GoalCategoryUpdate,
  GoalCreate,
  GoalUpdate,
  ImmichImportRequest,
  ImmichPeopleImportRequest,
  ImportMode,
  IntegrationSettingsUpdateRequest,
  JournalCreate,
  JournalReorderRequest,
  JournalUpdate,
  LicenseRegisterRequest,
  ListAssetsApiV1IntegrationsProviderAssetsGetData,
  MediaBatchSignItem,
  MomentCreate,
  MomentUpdate,
  MoodCreate,
  MoodGroupCreate,
  MoodGroupUpdate,
  MoodUpdate,
  PersonCreate,
  PersonGroupCreate,
  PersonGroupUpdate,
  PersonUpdate,
  PromptResponse,
  SyncTargetCreateRequest,
  SyncTargetUpdateRequest,
  TagCreate,
  TagUpdate,
  UserCreate,
  UserSettingsUpdate,
  UserUpdate,
  VersionCheckEnabledUpdate,
  WeatherFetchRequest,
} from "../generated/types.gen";
import { changePasswordInApp, signInInApp } from "../../platform/authBridge";
import { isNativeApp } from "../../platform/env";
import { attemptRefresh, sessionStore, settleLogouts } from "../auth/session";
import { configureApiClient } from "./config";
import { ApiError } from "./errors";

const options = () => ({
  client: configureApiClient(),
  throwOnError: true as const,
});
const pwaAuthHeaders = { "X-Journiv-Client": "pwa" as const };
const data = <T>(result: Promise<{ data: T }>) =>
  result.then((response) => response.data);

export function filenameFromContentDisposition(value: string | null) {
  if (!value) return undefined;
  // RFC 8187 encodes extended parameters as `charset'language'value`; the
  // language tag is optional, so accept both `UTF-8''...` and `UTF-8'en'...`.
  const encoded = value.match(
    /filename\*=UTF-8'(?:[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*)?'([^;]+)/i,
  )?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall through to the ASCII filename when a proxy corrupts the extended
      // parameter. The browser download remains usable either way.
    }
  }
  return value.match(/filename="?([^";]+)"?/i)?.[1];
}

export type DownloadedPdf = {
  blob: Blob;
  filename?: string;
};

/** The shell sends this request, so `authenticatedFetch` can't renew an expired
 *  access token for it. */
async function changePasswordWithRetryInApp(current: string, next: string) {
  const send = () =>
    changePasswordInApp(sessionStore.getAccessToken() ?? "", current, next);
  const userId = sessionStore.getUserId();
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    // Signed out meanwhile: refreshing could bring that session back.
    if (!userId || sessionStore.getUserId() !== userId) throw error;
    const result = await attemptRefresh();
    if (result !== "restored" || sessionStore.getUserId() !== userId)
      throw error;
    return send();
  }
}

export const api = {
  register: (body: UserCreate) =>
    data(registerApiV1AuthRegisterPost({ ...options(), body })),
  login: async (email: string, password: string) => {
    await settleLogouts();
    if (isNativeApp()) return signInInApp(email, password);
    return data(
      loginApiV1AuthLoginPost({
        ...options(),
        body: { email, password },
        headers: pwaAuthHeaders,
      }),
    );
  },
  oidcExchange: async (ticket: string) => {
    await settleLogouts();
    return data(
      oidcExchangeApiV1AuthOidcExchangePost({
        ...options(),
        body: { ticket },
        headers: pwaAuthHeaders,
      }),
    );
  },
  me: () => data(getCurrentUserInfoApiV1UsersMeGet(options())),
  /** Permanently deletes the signed-in account and all data it owns. */
  /** Deleting an account that owns shared journals answers 409
   *  `owns_shared_journals` unless `confirmSharedJournals` is set. */
  deleteMe: (confirmSharedJournals = false) =>
    data(
      deleteCurrentUserApiV1UsersMeDelete({
        ...options(),
        query: confirmSharedJournals
          ? { confirm_shared_journals: true }
          : undefined,
      }),
    ),
  /**
   * Updates the signed-in user. `name` and `profile_picture_url` are profile
   * edits; `current_password` + `new_password` together are a password change
   * (rejected server-side for OIDC accounts). Nothing else is settable here.
   */
  updateMe: (body: UserUpdate) =>
    data(updateCurrentUserApiV1UsersMePut({ ...options(), body })),
  /**
   * Changes the signed-in user's password and keeps this browser signed in:
   * every other refresh token is revoked, and the response carries a new
   * access token plus a new refresh cookie.
   */
  changePassword: (current_password: string, new_password: string) =>
    isNativeApp()
      ? changePasswordWithRetryInApp(current_password, new_password)
      : data(
          changePasswordApiV1AuthChangePasswordPost({
            ...options(),
            body: { current_password, new_password },
            headers: pwaAuthHeaders,
          }),
        ),
  /** Ends every session of the signed-in account, this one included. Access
   *  tokens already out keep working until they expire (15 minutes by default). */
  revokeAllSessions: () =>
    data(revokeAllSessionsApiV1AuthRevokeAllPost(options())),
  /** Preferences (timezone, theme, …) — separate table from the user row. */
  userSettings: () =>
    data(getCurrentUserSettingsApiV1UsersMeSettingsGet(options())),
  updateUserSettings: (body: UserSettingsUpdate) =>
    data(
      updateCurrentUserSettingsApiV1UsersMeSettingsPut({ ...options(), body }),
    ),
  /** Instance capability flags — drives capability-aware Settings rendering. */
  instanceConfig: () =>
    data(getInstanceConfigApiV1InstanceConfigGet(options())),
  /**
   * The admin list endpoint is offset-paginated but exposes no total. Walk it
   * to completion so search and paging describe the complete account list.
   */
  adminUsers: async () => {
    const pageSize = 200;
    // Hard ceiling so a broken short-page contract can't spin forever.
    const maxPages = 50;
    const users: AdminUserListResponse[] = [];
    for (let page = 0; page < maxPages; page += 1) {
      const batch = await data(
        listUsersApiV1AdminUsersGet({
          ...options(),
          query: { limit: pageSize, offset: page * pageSize },
        }),
      );
      users.push(...batch);
      if (batch.length < pageSize) break;
    }
    return users;
  },
  createAdminUser: (body: AdminUserCreate) =>
    data(createUserApiV1AdminUsersPost({ ...options(), body })),
  updateAdminUser: (user_id: string, body: AdminUserUpdate) =>
    data(
      updateUserApiV1AdminUsersUserIdPatch({
        ...options(),
        path: { user_id },
        body,
      }),
    ),
  /** Answers 409 `owns_shared_journals`, like `deleteMe`. */
  deleteAdminUser: (user_id: string, confirmSharedJournals = false) =>
    data(
      deleteUserApiV1AdminUsersUserIdDelete({
        ...options(),
        path: { user_id },
        query: confirmSharedJournals
          ? { confirm_shared_journals: true }
          : undefined,
      }),
    ),
  /**
   * Every journal, archived included. The frontend keeps one cached list and
   * splits active vs archived client-side, so archiving is instant and the
   * Journals index never needs a second request.
   */
  journals: () =>
    data(
      getUserJournalsApiV1JournalsGet({
        ...options(),
        query: { include_archived: true },
      }),
    ),
  createJournal: (body: JournalCreate) =>
    data(createJournalApiV1JournalsPost({ ...options(), body })),
  updateJournal: (journal_id: string, body: JournalUpdate) =>
    data(
      updateJournalApiV1JournalsJournalIdPut({
        ...options(),
        path: { journal_id },
        body,
      }),
    ),
  /** Toggles favourite on/off; returns the updated journal. */
  toggleJournalFavorite: (journal_id: string) =>
    data(
      toggleFavoriteApiV1JournalsJournalIdFavoritePost({
        ...options(),
        path: { journal_id },
      }),
    ),
  archiveJournal: (journal_id: string) =>
    data(
      archiveJournalApiV1JournalsJournalIdArchivePost({
        ...options(),
        path: { journal_id },
      }),
    ),
  unarchiveJournal: (journal_id: string) =>
    data(
      unarchiveJournalApiV1JournalsJournalIdUnarchivePost({
        ...options(),
        path: { journal_id },
      }),
    ),
  /** Persists new positions for a set of journals. Responds 204. */
  reorderJournals: (body: JournalReorderRequest) =>
    data(reorderJournalsApiV1JournalsReorderPut({ ...options(), body })),
  /** Persists new positions for activities. Responds 204. */
  reorderActivities: (body: ActivityReorderRequest) =>
    data(reorderActivitiesApiV1ActivitiesReorderPut({ ...options(), body })),
  /**
   * Hard-deletes a journal. The backend cascade-deletes every Entry written in
   * it; the parent Moments survive as quick logs. Irreversible — the UI guards
   * this behind a typed confirmation.
   */
  deleteJournal: (journal_id: string) =>
    data(
      deleteJournalApiV1JournalsJournalIdDelete({
        ...options(),
        path: { journal_id },
      }),
    ),
  // --- Shared journals (docs/features/sharing.md) ---------------------------
  /** Active users by name or email, for the "Add people" picker. 2–100 chars. */
  searchPeople: (q: string) =>
    data(searchPeopleApiV1UsersSearchGet({ ...options(), query: { q } })),
  /** The owner first, then members; invitations too for people who can invite. */
  journalMembers: (journal_id: string) =>
    data(
      listMembersApiV1JournalsJournalIdMembersGet({
        ...options(),
        path: { journal_id },
      }),
    ),
  /** Invite as writer or viewer. A co-owner goes through `inviteCoOwner`. */
  inviteMember: (
    journal_id: string,
    user_id: string,
    role: "writer" | "viewer",
  ) =>
    data(
      inviteMemberApiV1JournalsJournalIdMembersPost({
        ...options(),
        path: { journal_id },
        body: { user_id, role },
      }),
    ),
  changeMemberRole: (
    journal_id: string,
    user_id: string,
    role: "writer" | "viewer",
  ) =>
    data(
      changeMemberRoleApiV1JournalsJournalIdMembersUserIdPatch({
        ...options(),
        path: { journal_id, user_id },
        body: { role },
      }),
    ),
  /** Cancel an invitation, or remove a member. Responds 204. */
  removeMember: (journal_id: string, user_id: string) =>
    data(
      removeMemberApiV1JournalsJournalIdMembersUserIdDelete({
        ...options(),
        path: { journal_id, user_id },
      }),
    ),
  leaveJournal: (journal_id: string) =>
    data(
      leaveJournalApiV1JournalsJournalIdMembersMeDelete({
        ...options(),
        path: { journal_id },
      }),
    ),
  setIncludeInTimeline: (journal_id: string, include_in_timeline: boolean) =>
    data(
      updateMyMembershipApiV1JournalsJournalIdMembersMePatch({
        ...options(),
        path: { journal_id },
        body: { include_in_timeline },
      }),
    ),
  stopSharing: (journal_id: string) =>
    data(
      stopSharingApiV1JournalsJournalIdUnsharePost({
        ...options(),
        path: { journal_id },
      }),
    ),
  proposeTransfer: (journal_id: string, user_id: string) =>
    data(
      proposeTransferApiV1JournalsJournalIdTransferPost({
        ...options(),
        path: { journal_id },
        body: { user_id },
      }),
    ),
  cancelTransfer: (journal_id: string) =>
    data(
      cancelTransferApiV1JournalsJournalIdTransferDelete({
        ...options(),
        path: { journal_id },
      }),
    ),
  acceptTransfer: (journal_id: string) =>
    data(
      acceptTransferApiV1JournalsJournalIdTransferAcceptPost({
        ...options(),
        path: { journal_id },
      }),
    ),
  declineTransfer: (journal_id: string) =>
    data(
      declineTransferApiV1JournalsJournalIdTransferDeclinePost({
        ...options(),
        path: { journal_id },
      }),
    ),
  /** Member invitations and ownership offers addressed to the caller. */
  invitations: () => data(listMyInvitationsApiV1InvitationsGet(options())),
  acceptInvitation: (membership_id: string) =>
    data(
      acceptInvitationApiV1InvitationsMembershipIdAcceptPost({
        ...options(),
        path: { membership_id },
      }),
    ),
  declineInvitation: (membership_id: string) =>
    data(
      declineInvitationApiV1InvitationsMembershipIdDeclinePost({
        ...options(),
        path: { membership_id },
      }),
    ),
  journalDeletionImpact: (journal_id: string) =>
    data(
      getJournalDeletionImpactApiV1JournalsJournalIdDeletionImpactGet({
        ...options(),
        path: { journal_id },
      }),
    ),
  accountDeletionImpact: () =>
    data(getDeletionImpactApiV1UsersMeDeletionImpactGet(options())),
  /** Journiv Plus: invite a co-owner (owner only). */
  inviteCoOwner: (journal_id: string, user_id: string) =>
    data(
      inviteCoOwnerApiV1PlusSharingJournalsJournalIdMembersPost({
        ...options(),
        path: { journal_id },
        body: { user_id },
      }),
    ),
  /** Journiv Plus: any role change to or from co-owner (owner only). */
  changeCoOwnerRole: (
    journal_id: string,
    member_user_id: string,
    role: "co_owner" | "writer" | "viewer",
  ) =>
    data(
      changeCoOwnerRoleApiV1PlusSharingJournalsJournalIdMembersMemberUserIdPatch(
        {
          ...options(),
          path: { journal_id, member_user_id },
          body: { role },
        },
      ),
    ),
  /** Journiv Plus: the journal's activity log, newest first. */
  journalActivity: (journal_id: string, cursor?: string) =>
    data(
      getJournalActivityApiV1PlusSharingJournalsJournalIdActivityGet({
        ...options(),
        path: { journal_id },
        query: cursor ? { cursor, limit: 50 } : { limit: 50 },
      }),
    ),
  moods: () => data(getAllMoodsApiV1MoodsGet(options())),
  createMood: (body: MoodCreate) =>
    data(createMoodApiV1MoodsPost({ ...options(), body })),
  updateMood: (mood_id: string, body: MoodUpdate) =>
    data(
      updateMoodApiV1MoodsMoodIdPut({
        ...options(),
        path: { mood_id },
        body,
      }),
    ),
  deleteMood: (mood_id: string) =>
    data(
      deleteMoodApiV1MoodsMoodIdDelete({
        ...options(),
        path: { mood_id },
      }),
    ),
  /** Mood groups with their embedded moods (`GET /moods/groups`). */
  moodGroups: () => data(getMoodGroupsApiV1MoodsGroupsGet(options())),
  createMoodGroup: (body: MoodGroupCreate) =>
    data(createMoodGroupApiV1MoodsGroupsPost({ ...options(), body })),
  updateMoodGroup: (group_id: string, body: MoodGroupUpdate) =>
    data(
      updateMoodGroupApiV1MoodsGroupsGroupIdPut({
        ...options(),
        path: { group_id },
        body,
      }),
    ),
  deleteMoodGroup: (group_id: string) =>
    data(
      deleteMoodGroupApiV1MoodsGroupsGroupIdDelete({
        ...options(),
        path: { group_id },
      }),
    ),
  /** Everyone the user has recorded, for the people picker. */
  people: () =>
    data(
      getPeopleApiV1PeopleGet({
        ...options(),
        query: { limit: 500, sort: "by_name" },
      }),
    ),
  createPerson: (body: PersonCreate) =>
    data(createPersonApiV1PeoplePost({ ...options(), body })),
  updatePerson: (person_id: string, body: PersonUpdate) =>
    data(
      updatePersonApiV1PeoplePersonIdPut({
        ...options(),
        path: { person_id },
        body,
      }),
    ),
  archivePerson: (person_id: string) =>
    data(
      archivePersonApiV1PeoplePersonIdDelete({
        ...options(),
        path: { person_id },
      }),
    ),
  mergePeople: (source_id: string, target_id: string) =>
    data(
      mergePeopleApiV1PeopleSourceIdMergeTargetIdPost({
        ...options(),
        path: { source_id, target_id },
      }),
    ),
  uploadPersonImage: (person_id: string, file: File) =>
    data(
      uploadPersonProfileImageApiV1PeoplePersonIdProfileImagePost({
        ...options(),
        path: { person_id },
        body: { file },
      }),
    ),
  removePersonImage: (person_id: string) =>
    data(
      removePersonProfileImageApiV1PeoplePersonIdProfileImageDelete({
        ...options(),
        path: { person_id },
      }),
    ),
  personGroups: () => data(getPersonGroupsApiV1PeopleGroupsGet(options())),
  createPersonGroup: (body: PersonGroupCreate) =>
    data(createPersonGroupApiV1PeopleGroupsPost({ ...options(), body })),
  updatePersonGroup: (group_id: string, body: PersonGroupUpdate) =>
    data(
      updatePersonGroupApiV1PeopleGroupsGroupIdPut({
        ...options(),
        path: { group_id },
        body,
      }),
    ),
  deletePersonGroup: (group_id: string) =>
    data(
      deletePersonGroupApiV1PeopleGroupsGroupIdDelete({
        ...options(),
        path: { group_id },
      }),
    ),
  tags: async () => {
    const tags = [];
    let offset = 0;
    while (true) {
      const page = await data(
        getUserTagsApiV1TagsGet({
          ...options(),
          query: { limit: 100, offset },
        }),
      );
      tags.push(...page);
      if (page.length < 100) return tags;
      offset += 100;
    }
  },
  createTag: (body: TagCreate) =>
    data(createTagApiV1TagsPost({ ...options(), body })),
  updateTag: (tag_id: string, body: TagUpdate) =>
    data(
      updateTagApiV1TagsTagIdPut({
        ...options(),
        path: { tag_id },
        body,
      }),
    ),
  deleteTag: (tag_id: string) =>
    data(deleteTagApiV1TagsTagIdDelete({ ...options(), path: { tag_id } })),
  /** Delete every tag attached to no moment. Returns `{ deleted }`. */
  deleteUnusedTags: () =>
    data(deleteUnusedTagsApiV1TagsUnusedDelete(options())),
  mergeTags: (source_id: string, target_id: string) =>
    data(
      mergeTagsApiV1TagsSourceIdMergeTargetIdPost({
        ...options(),
        path: { source_id, target_id },
      }),
    ),
  /** Moments carrying one tag — the tag detail preview. */
  tagMoments: (tag_id: string) =>
    data(
      getMomentsByTagApiV1TagsTagIdMomentsGet({
        ...options(),
        path: { tag_id },
        query: { limit: 5, include_media: "thumbnails" },
      }),
    ),
  /**
   * Aggregate tag analytics. Journiv Plus (Supporter+) only — a 403/503 here
   * means "not licensed / not built", handled by the caller as a locked state,
   * never a raw error.
   */
  tagAnalytics: () => data(getTagAnalyticsApiV1TagsAnalyticsGet(options())),
  /** One tag's analytics over `days`. Same Plus gating as `tagAnalytics`. */
  tagDetailAnalytics: (tag_id: string, days: number) =>
    data(
      getTagDetailAnalyticsApiV1TagsTagIdAnalyticsGet({
        ...options(),
        path: { tag_id },
        query: { days },
      }),
    ),
  /**
   * Insights analytics (Insights feature). Unlike tag analytics these are not
   * Plus-gated — every account can read them.
   */
  writingStreak: () =>
    data(getWritingStreakApiV1AnalyticsWritingStreakGet(options())),
  /** Writing activity over the last `days` (1–365). */
  writingPatterns: (days: number) =>
    data(
      getWritingPatternsApiV1AnalyticsWritingPatternsGet({
        ...options(),
        query: { days },
      }),
    ),
  productivityMetrics: () =>
    data(getProductivityMetricsApiV1AnalyticsProductivityGet(options())),
  journalAnalytics: () =>
    data(getJournalAnalyticsApiV1AnalyticsJournalsGet(options())),
  /** Mood statistics for a `YYYY-MM-DD` date window (inclusive). */
  moodStatistics: (start_date: string, end_date: string) =>
    data(
      getMoodStatisticsApiV1MoodsAnalyticsStatisticsGet({
        ...options(),
        query: { start_date, end_date },
      }),
    ),
  moodStreak: () => data(getMoodStreakApiV1MoodsAnalyticsStreakGet(options())),
  /** Current writer's prompt completion analytics. */
  promptAnalytics: () =>
    data(getPromptStatisticsApiV1PromptsAnalyticsStatisticsGet(options())),
  /** Every active activity. The endpoint is paginated, so Library must walk
   *  all pages instead of silently dropping everything after the first page. */
  activities: async () => {
    const activities = [];
    let offset = 0;
    while (true) {
      const page = await data(
        getActivitiesApiV1ActivitiesGet({
          ...options(),
          query: { limit: 200, offset },
        }),
      );
      activities.push(...page);
      if (page.length < 200) return activities;
      offset += 200;
    }
  },
  createActivity: (body: ActivityCreate) =>
    data(createActivityApiV1ActivitiesPost({ ...options(), body })),
  updateActivity: (activity_id: string, body: ActivityUpdate) =>
    data(
      updateActivityApiV1ActivitiesActivityIdPut({
        ...options(),
        path: { activity_id },
        body,
      }),
    ),
  deleteActivity: (activity_id: string) =>
    data(
      deleteActivityApiV1ActivitiesActivityIdDelete({
        ...options(),
        path: { activity_id },
      }),
    ),
  /** Activity groups with their embedded activities (`GET /activity-groups/`). */
  activityGroups: () =>
    data(getActivityGroupsApiV1ActivityGroupsGet(options())),
  createActivityGroup: (body: ActivityGroupCreate) =>
    data(createActivityGroupApiV1ActivityGroupsPost({ ...options(), body })),
  updateActivityGroup: (group_id: string, body: ActivityGroupUpdate) =>
    data(
      updateActivityGroupApiV1ActivityGroupsGroupIdPut({
        ...options(),
        path: { group_id },
        body,
      }),
    ),
  deleteActivityGroup: (group_id: string) =>
    data(
      deleteActivityGroupApiV1ActivityGroupsGroupIdDelete({
        ...options(),
        path: { group_id },
      }),
    ),
  goals: () =>
    data(
      getGoalsApiV1GoalsGet({
        ...options(),
        query: { include_archived: false },
      }),
    ),
  createGoal: (body: GoalCreate) =>
    data(createGoalApiV1GoalsPost({ ...options(), body })),
  /** Historical period roll-up logs for one goal (`GET /goals/{id}/logs`),
   *  newest period first. One record per period the goal has been evaluated in —
   *  not a raw event feed. `limit` is 1–365; the backend default is 12. */
  goalLogs: (goal_id: string, limit = 12) =>
    data(
      getGoalLogsApiV1GoalsGoalIdLogsGet({
        ...options(),
        path: { goal_id },
        query: { limit },
      }),
    ),
  updateGoal: (goal_id: string, body: GoalUpdate) =>
    data(
      updateGoalApiV1GoalsGoalIdPut({
        ...options(),
        path: { goal_id },
        body,
      }),
    ),
  deleteGoal: (goal_id: string) =>
    data(
      deleteGoalPermanentlyApiV1GoalsGoalIdDelete({
        ...options(),
        path: { goal_id },
      }),
    ),
  /** Goal categories (`GET /goal-categories`). Responses do not embed members;
   *  counts are derived from the full Goals response. */
  goalCategories: () =>
    data(getGoalCategoriesApiV1GoalCategoriesGet(options())),
  createGoalCategory: (body: GoalCategoryCreate) =>
    data(createGoalCategoryApiV1GoalCategoriesPost({ ...options(), body })),
  updateGoalCategory: (category_id: string, body: GoalCategoryUpdate) =>
    data(
      updateGoalCategoryApiV1GoalCategoriesCategoryIdPut({
        ...options(),
        path: { category_id },
        body,
      }),
    ),
  deleteGoalCategory: (category_id: string) =>
    data(
      deleteGoalCategoryApiV1GoalCategoriesCategoryIdDelete({
        ...options(),
        path: { category_id },
      }),
    ),
  createExport: (body: ExportJobCreateRequest) =>
    data(createExportApiV1ExportPost({ ...options(), body })),
  exportStatus: (job_id: string) =>
    data(
      getExportStatusApiV1ExportJobIdGet({
        ...options(),
        path: { job_id },
      }),
    ),
  /** Export jobs, newest first, using the paginated envelope. `format=page`
   *  keeps the legacy Flutter client's bare-array default intact. */
  listExports: (
    query: {
      limit?: number;
      cursor_created_at?: string;
      cursor_id?: string;
    } = {},
  ) =>
    data(
      listExportsApiV1ExportGet({
        ...options(),
        query: { limit: 20, format: "page", ...query },
      }),
    ).then((response) => {
      if (Array.isArray(response)) {
        throw new Error("Expected the paginated export history response");
      }
      return response;
    }),
  /** Requests cooperative cancellation of a pending/running export job. */
  cancelExport: (job_id: string) =>
    data(
      cancelExportJobApiV1ExportJobIdCancelPost({
        ...options(),
        path: { job_id },
      }),
    ),
  /** Removes an export job record and its archive file. 409 while it is
   *  running, so callers only offer this for a settled job. */
  deleteExport: (job_id: string) =>
    deleteExportJobApiV1ExportJobIdDelete({
      ...options(),
      path: { job_id },
    }).then(() => undefined),
  /** Short-lived signed download URL. The plain `download_url` on the status
   *  response points at an endpoint that needs the Authorization header, so a
   *  browser-native download can only use this. */
  signExportUrl: (job_id: string) =>
    data(
      signExportUrlApiV1ExportJobIdSignGet({
        ...options(),
        path: { job_id },
      }),
    ),
  uploadImport: (file: File, source_type: string) =>
    data(
      uploadImportApiV1ImportUploadPost({
        ...options(),
        body: { file, source_type },
      }),
    ),
  importStatus: (job_id: string) =>
    data(
      getImportStatusApiV1ImportJobIdGet({
        ...options(),
        path: { job_id },
      }),
    ),
  /** Import jobs, newest first, using the paginated envelope. */
  listImports: (
    query: {
      limit?: number;
      cursor_created_at?: string;
      cursor_id?: string;
    } = {},
  ) =>
    data(
      listImportsApiV1ImportGet({
        ...options(),
        query: { limit: 20, format: "page", ...query },
      }),
    ).then((response) => {
      if (Array.isArray(response)) {
        throw new Error("Expected the paginated import history response");
      }
      return response;
    }),
  /** Requests cooperative cancellation of a pending/running import job. */
  cancelImport: (job_id: string) =>
    data(
      cancelImportJobApiV1ImportJobIdCancelPost({
        ...options(),
        path: { job_id },
      }),
    ),
  /** Removes an import job record (not the data it imported). 409 while it is
   *  running, so callers only offer this for a settled job. */
  deleteImport: (job_id: string) =>
    deleteImportJobApiV1ImportJobIdDelete({
      ...options(),
      path: { job_id },
    }).then(() => undefined),
  /** The caller's Markdown Sync target(s) — at most one, per the backend's
   *  one-target-per-user constraint. An empty array means Markdown Sync has
   *  never been set up for this account. */
  syncTargets: () => data(listSyncTargetsApiV1SyncTargetsGet(options())),
  createSyncTarget: (body: SyncTargetCreateRequest) =>
    data(createSyncTargetApiV1SyncTargetsPost({ ...options(), body })),
  updateSyncTarget: (target_id: string, body: SyncTargetUpdateRequest) =>
    data(
      updateSyncTargetApiV1SyncTargetsTargetIdPatch({
        ...options(),
        path: { target_id },
        body,
      }),
    ),
  /** Removes the target's configuration. `delete_files` also removes every
   *  file Journiv tracked at its destination; omitted, the vault is left in
   *  place (untracked, but not deleted). */
  deleteSyncTarget: (target_id: string, delete_files = false) =>
    deleteSyncTargetApiV1SyncTargetsTargetIdDelete({
      ...options(),
      path: { target_id },
      query: { delete_files },
    }).then(() => undefined),
  syncNow: (target_id: string) =>
    data(
      syncNowApiV1SyncTargetsTargetIdSyncPost({
        ...options(),
        path: { target_id },
      }),
    ),
  rebuildVault: (target_id: string) =>
    data(
      rebuildVaultApiV1SyncTargetsTargetIdRebuildPost({
        ...options(),
        path: { target_id },
      }),
    ),
  /** Content-hashes every tracked file and re-renders exactly the mismatches. */
  verifyVault: (target_id: string) =>
    data(
      verifyVaultApiV1SyncTargetsTargetIdVerifyPost({
        ...options(),
        path: { target_id },
      }),
    ),
  cancelSyncRun: (target_id: string) =>
    data(
      cancelSyncRunApiV1SyncTargetsTargetIdCancelPost({
        ...options(),
        path: { target_id },
      }),
    ),
  syncStatus: (target_id: string) =>
    data(
      getSyncStatusApiV1SyncTargetsTargetIdStatusGet({
        ...options(),
        path: { target_id },
      }),
    ),
  /** Recent runs for a target, newest first. No keyset pagination yet — the
   *  backend caps this at `limit` (default 20, max 100). */
  syncRuns: (target_id: string, limit = 20) =>
    data(
      listSyncRunsApiV1SyncTargetsTargetIdRunsGet({
        ...options(),
        path: { target_id },
        query: { limit },
      }),
    ),
  versionInfo: () => data(getVersionInfoApiV1InstanceVersionInfoGet(options())),
  forceVersionCheck: () =>
    data(forceVersionCheckApiV1InstanceVersionCheckPost(options())),
  versionCheckEnabled: () =>
    data(getVersionCheckEnabledApiV1InstanceVersionCheckEnabledGet(options())),
  updateVersionCheckEnabled: (body: VersionCheckEnabledUpdate) =>
    data(
      updateVersionCheckEnabledApiV1InstanceVersionCheckEnabledPut({
        ...options(),
        body,
      }),
    ),
  licenseInfo: () => data(getLicenseInfoApiV1InstanceLicenseInfoGet(options())),
  registerLicense: (body: LicenseRegisterRequest) =>
    data(
      registerLicenseApiV1InstanceLicenseRegisterPost({ ...options(), body }),
    ),
  integrationStatus: () =>
    data(
      getStatusApiV1IntegrationsProviderStatusGet({
        ...options(),
        path: { provider: "immich" },
      }),
    ),
  connectImmich: (
    credentials: Record<string, unknown>,
    import_mode?: ImportMode,
  ) =>
    data(
      connectApiV1IntegrationsConnectPost({
        ...options(),
        body: {
          provider: "immich",
          credentials,
          ...(import_mode ? { import_mode } : {}),
        },
      }),
    ),
  updateImmich: (body: IntegrationSettingsUpdateRequest) =>
    data(
      updateSettingsApiV1IntegrationsProviderSettingsPut({
        ...options(),
        path: { provider: "immich" },
        body,
      }),
    ),
  disconnectImmich: () =>
    data(
      disconnectApiV1IntegrationsProviderDisconnectDelete({
        ...options(),
        path: { provider: "immich" },
      }),
    ),
  /** Manually re-run the provider sync (metadata cache refresh). */
  syncImmich: () =>
    data(
      triggerSyncApiV1IntegrationsProviderSyncPost({
        ...options(),
        path: { provider: "immich" },
      }),
    ),
  /**
   * One page of the connected Immich library, newest first. Supports optional
   * UTC `taken_after` / `taken_before` bounds to filter live by capture date.
   */
  immichAssets: (
    query: NonNullable<
      ListAssetsApiV1IntegrationsProviderAssetsGetData["query"]
    >,
  ) =>
    data(
      listAssetsApiV1IntegrationsProviderAssetsGet({
        ...options(),
        path: { provider: "immich" },
        query,
      }),
    ),
  /**
   * Starts a background job that attaches the chosen Immich assets to `moment_id`.
   * Link-only vs copy is decided server-side by the integration's import mode.
   * Returns placeholder media rows the editor swaps its upload placeholders for.
   */
  importFromImmich: (body: ImmichImportRequest) =>
    data(
      importFromImmichAsyncApiV1MediaImportFromImmichAsyncPost({
        ...options(),
        body,
      }),
    ),
  /** Status of an Immich import job — poll while `pending`/`running`. */
  immichImportJob: (job_id: string) =>
    data(
      getImportJobStatusApiV1MediaImportJobsJobIdGet({
        ...options(),
        path: { job_id },
      }),
    ),
  /**
   * One page of the connected Immich instance's detected people, newest first.
   * Unlike the asset list this endpoint takes a real `search` term. Each row
   * carries `mapped_person` when it is already linked to a Journiv person and
   * `sync_enabled` when its faces feed moment suggestions.
   */
  immichPeople: (query: { page: number; limit: number; search?: string }) =>
    data(
      listImmichPeopleApiV1IntegrationsImmichPeopleGet({
        ...options(),
        query,
      }),
    ),
  /**
   * Creates or links Journiv people from selected Immich people. Partial
   * success: the response's `results[]` carry a `person` or an `error` each —
   * the call does not fail as a whole when one item does.
   */
  importImmichPeople: (body: ImmichPeopleImportRequest) =>
    data(
      importImmichPeopleApiV1IntegrationsImmichPeopleImportPost({
        ...options(),
        body,
      }),
    ),
  /**
   * People the Immich face index matches to this moment's Immich media and who
   * are sync-enabled but not yet on the moment. POST with no body; read-shaped,
   * so it is consumed as a query. Never writes — the editor only suggests.
   */
  immichPeopleSuggestions: (moment_id: string) =>
    data(
      getImmichPeopleSuggestionsApiV1MomentsMomentIdPeopleSuggestionsImmichPost(
        {
          ...options(),
          path: { moment_id },
        },
      ),
    ),
  /** Tag name suggestions for the tag picker. */
  searchTags: (q: string) =>
    data(searchTagsApiV1TagsSearchGet({ ...options(), query: { q } })),
  /** Adds tags to a Moment by name; returns the Moment's full tag set. */
  addMomentTags: (moment_id: string, names: string[]) =>
    data(
      bulkAddTagsToMomentApiV1MomentsMomentIdTagsPost({
        ...options(),
        path: { moment_id },
        body: names,
      }),
    ),
  removeMomentTag: (moment_id: string, tag_id: string) =>
    data(
      removeTagFromMomentApiV1MomentsMomentIdTagsTagIdDelete({
        ...options(),
        path: { moment_id, tag_id },
      }),
    ),
  /** Replaces the Moment's people with `person_ids`; returns the new set. */
  setMomentPeople: (moment_id: string, person_ids: string[]) =>
    data(
      replaceMomentPeopleApiV1MomentsMomentIdPeoplePut({
        ...options(),
        path: { moment_id },
        body: { person_ids },
      }),
    ),
  /** Geocodes a free-text place query. */
  searchLocation: (query: string) =>
    data(
      searchLocationApiV1LocationSearchPost({ ...options(), body: { query } }),
    ),
  /** Turns device coordinates into a named place. */
  reverseGeocode: (latitude: number, longitude: number) =>
    data(
      reverseGeocodeApiV1LocationReversePost({
        ...options(),
        body: { latitude, longitude },
      }),
    ),
  /** Fetches weather for a coordinate and time. May report the service is off. */
  fetchWeather: (body: WeatherFetchRequest) =>
    data(fetchWeatherApiV1WeatherFetchPost({ ...options(), body })),
  moments: (query: NonNullable<GetMomentsApiV1MomentsGetData["query"]>) =>
    data(getMomentsApiV1MomentsGet({ ...options(), query })),
  memories: (
    query: NonNullable<GetMemoriesApiV1MomentsMemoriesGetData["query"]>,
  ) => data(getMemoriesApiV1MomentsMemoriesGet({ ...options(), query })),
  /** The coming days that have an entry from an earlier year. */
  memoryDays: (
    query: NonNullable<
      GetMemoryDaysApiV1MomentsMemoriesDaysGetData["query"]
    > = {},
  ) => data(getMemoryDaysApiV1MomentsMemoriesDaysGet({ ...options(), query })),
  /** Per-day moment counts, primary mood and a thumbnail — the calendar grid. */
  momentCalendar: (
    query: NonNullable<GetMomentCalendarApiV1MomentsCalendarGetData["query"]>,
  ) => data(getMomentCalendarApiV1MomentsCalendarGet({ ...options(), query })),
  /** Flat, paginated media across every moment — the Media grid. */
  mediaLibrary: (
    query: NonNullable<GetMediaLibraryApiV1MediaGetData["query"]>,
  ) => data(getMediaLibraryApiV1MediaGet({ ...options(), query })),
  /**
   * Atlas (Map) — a Journiv Plus surface (`/api/v1/plus/atlas/*`). A `403`
   * `plus_tier_required` means the instance has no paid licence; the caller
   * renders the locked state rather than surfacing a raw error.
   */
  atlasMap: (
    query: NonNullable<GetAtlasMapApiV1PlusAtlasMapGetData["query"]> = {},
  ) => data(getAtlasMapApiV1PlusAtlasMapGet({ ...options(), query })),
  atlasPlaces: (
    query: NonNullable<GetAtlasPlacesApiV1PlusAtlasPlacesGetData["query"]> = {},
  ) => data(getAtlasPlacesApiV1PlusAtlasPlacesGet({ ...options(), query })),
  atlasPlaceDetail: (
    place_key: string,
    query: NonNullable<
      GetAtlasPlaceDetailApiV1PlusAtlasPlacesPlaceKeyGetData["query"]
    > = {},
  ) =>
    data(
      getAtlasPlaceDetailApiV1PlusAtlasPlacesPlaceKeyGet({
        ...options(),
        path: { place_key },
        query,
      }),
    ),
  /**
   * Short-lived signed URLs for a batch of media (≤100). Atlas asks for the
   * `thumbnail` variant for its representative images; a per-item `errors[]`
   * entry (or an expired URL) makes the caller fall back to a plain marker.
   */
  batchSignMedia: (items: MediaBatchSignItem[]) =>
    data(
      batchSignMediaApiV1MediaBatchSignPost({ ...options(), body: { items } }),
    ),
  moment: (moment_id: string) =>
    data(
      getMomentApiV1MomentsMomentIdGet({ ...options(), path: { moment_id } }),
    ),
  /** Authoritative accepted extensions, so the picker cannot invent its own. */
  mediaFormats: () => data(getSupportedFormatsApiV1MediaFormatsGet(options())),
  /** Active system prompts in one deterministic offset page. */
  prompts: (query: NonNullable<GetSystemPromptsApiV1PromptsGetData["query"]>) =>
    data(
      getSystemPromptsApiV1PromptsGet({
        ...options(),
        query,
      }),
    ),
  /**
   * Today's rotating prompt for the signed-in user. The backend returns 204
   * once the user has journaled from it today (or when there are no prompts),
   * which arrives here as `null` rather than an error.
   *
   * The generated client resolves an empty 204 body to `{}`, not `undefined`
   * — `response.data ?? null` would keep that empty object, so the daily
   * card rendered as if a prompt with no text/category had loaded. Check the
   * actual HTTP status instead.
   */
  dailyPrompt: (): Promise<PromptResponse | null> =>
    getDailyPromptApiV1PromptsDailyGet(options()).then((result) =>
      result.response.status === 204 ? null : (result.data as PromptResponse),
    ),
  /** A random active prompt, optionally scoped. 404 (none available) surfaces
   *  as an `ApiError` the caller handles — the Shuffle control, not a screen. */
  randomPrompt: (query?: { category?: string; difficulty_level?: number }) =>
    data(
      getRandomPromptApiV1PromptsRandomGet({
        ...options(),
        query: { ...(query ?? {}) },
      }),
    ),
  /** One prompt by id. The editor reads it to render the "written from" banner
   *  for an entry that already carries a `prompt_id`. */
  prompt: (prompt_id: string) =>
    data(
      getPromptApiV1PromptsPromptIdGet({
        ...options(),
        path: { prompt_id },
      }),
    ),
  momentMedia: (moment_id: string) =>
    data(
      getMomentMediaApiV1MomentsMomentIdMediaGet({
        ...options(),
        path: { moment_id },
      }),
    ),
  /** Title and text of an entry. A member editing someone else's entry
   *  (co-editing) must use this, with `expected_updated_at`; the moment route
   *  is the author's. */
  updateEntry: (entry_id: string, body: EntryUpdate) =>
    data(
      updateEntryApiV1EntriesEntryIdPut({
        ...options(),
        path: { entry_id },
        body,
      }),
    ),
  entry: (entry_id: string) =>
    data(getEntryApiV1EntriesEntryIdGet({ ...options(), path: { entry_id } })),
  /** Sets favourite on/off for an individual entry idempotently; returns the updated entry. */
  setEntryFavorite: (entry_id: string, is_favorite: boolean) =>
    data(
      updateEntryApiV1EntriesEntryIdPut({
        ...options(),
        path: { entry_id },
        body: { is_favorite },
      }),
    ),
  /**
   * Creates the server-side draft that owns uploaded media before an Entry is
   * finalised. Draft Entries are excluded from the Timeline by
   * `_apply_draft_filter`, so an abandoned one is invisible rather than junk.
   */
  createDraftEntry: (body: EntryDraftCreate) =>
    data(createDraftEntryApiV1EntriesDraftPost({ ...options(), body })),
  /** Draft Entries, newest change first. A plain array with no total. */
  drafts: (query: { limit: number; offset: number }) =>
    data(getUserDraftsApiV1EntriesDraftsGet({ ...options(), query })),
  deleteMoment: (moment_id: string) =>
    data(
      deleteMomentApiV1MomentsMomentIdDelete({
        ...options(),
        path: { moment_id },
      }),
    ),
  deleteMedia: (media_id: string) =>
    data(
      deleteMediaApiV1MediaMediaIdDelete({ ...options(), path: { media_id } }),
    ),
  deleteEntry: (entry_id: string) =>
    data(
      deleteEntryApiV1EntriesEntryIdDelete({
        ...options(),
        path: { entry_id },
      }),
    ),
  /** Refused with 409 if the entry has been published in the meantime. */
  deleteDraftEntry: (entry_id: string) =>
    data(
      deleteEntryApiV1EntriesEntryIdDelete({
        ...options(),
        path: { entry_id },
        query: { draft_only: true },
      }),
    ),
  /** A fresh address for one photo, video or recording. */
  signMedia: (media_id: string) =>
    data(
      signMediaUrlApiV1MediaMediaIdSignGet({
        ...options(),
        path: { media_id },
      }),
    ),
  /**
   * The OpenAPI success schema currently says `unknown`, though the endpoint
   * streams an authenticated `application/pdf` response. Keep the generated
   * operation and configured client, but explicitly parse that response as a
   * Blob so the caller can start a browser download and retain its filename.
   */
  downloadEntryPdf: async (entry_id: string): Promise<DownloadedPdf> => {
    const result = await downloadEntryPdfApiV1EntriesEntryIdPdfGet({
      ...options(),
      path: { entry_id },
      parseAs: "blob",
    });
    if (!(result.data instanceof Blob)) {
      throw new Error("The PDF download did not return a file.");
    }
    return {
      blob: result.data,
      filename: filenameFromContentDisposition(
        result.response.headers.get("Content-Disposition"),
      ),
    };
  },
  /** With a key, a repeat returns the Moment the first request created. */
  createMoment: (body: MomentCreate, idempotencyKey?: string) =>
    data(
      createMomentApiV1MomentsPost({
        ...options(),
        body,
        ...(idempotencyKey
          ? { headers: { "Idempotency-Key": idempotencyKey } }
          : {}),
      }),
    ),
  updateMoment: (moment_id: string, body: MomentUpdate) =>
    data(
      updateMomentApiV1MomentsMomentIdPut({
        ...options(),
        body,
        path: { moment_id },
      }),
    ),
};
