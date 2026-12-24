# Frontend documentation router

Read this after `AGENTS.md`. **Do not recursively read this documentation tree.**
Load only the documents relevant to the task, then inspect the implementation
and nearby tests.

| If the task touches… | Read… |
| --- | --- |
| any UI | [`../DESIGN.md`](../DESIGN.md) |
| Moment classification, metadata, time, per-Moment location labels, Calendar, or media list modes | [`domain/moments.md`](domain/moments.md) |
| routing, placement, API/client, query/cache, generated OpenAPI, or unit testing | [`architecture/frontend.md`](architecture/frontend.md) |
| interface text, translations, Lingui, `src/locales/`, the Language setting | [`architecture/i18n.md`](architecture/i18n.md) |
| visual references or browser tests | [`../e2e/README.md`](../e2e/README.md) |
| Reader or signed media URLs | [`features/reader.md`](features/reader.md) |
| Editor, drafts, attachments, voice notes (audio recording), metadata editing, or Quill | [`features/editor.md`](features/editor.md) |
| Drafts: the `/drafts` list, deleting or resuming an unfinished entry | [`features/drafts.md`](features/drafts.md) |
| Quick Log: the lightweight capture sheet, `useShell().openQuickLog`, `seedNote` | [`features/quicklog.md`](features/quicklog.md) |
| Timeline | [`features/timeline.md`](features/timeline.md) and `domain/moments.md` |
| Journals | [`features/journals.md`](features/journals.md) |
| Shared journals: invitations, members, roles, `permissions`, authors, co-editing, `SHARING_ENABLED`, Plus sharing extras | [`features/sharing.md`](features/sharing.md) |
| Settings or integrations | [`features/settings.md`](features/settings.md) |
| Library: People, Tags, Goals, Moods, Activities, or Immich people | [`features/library.md`](features/library.md) |
| Insights: writing/mood analytics, streaks, the `/insights` workspace | [`features/insights.md`](features/insights.md) |
| Prompts: the `/library/prompts` library, the editor prompt picker, `prompt_id` | [`features/prompts.md`](features/prompts.md) |
| Atlas: the `/atlas` Map + Places surface, `/atlas/places/$placeKey`, map markers/clustering, `/api/v1/plus/atlas/*`, basemap provider config | [`features/atlas.md`](features/atlas.md) |
| personalization/theme import | [`features/personalization.md`](features/personalization.md) |
| login, signup, or OIDC | [`features/authentication.md`](features/authentication.md) |
| the mobile app: `src/platform/`, server address, `dist-native/`, its script rules | [`features/mobile-app.md`](features/mobile-app.md) |
| installability, service worker, offline, app updates | [`features/pwa.md`](features/pwa.md) |
| an unresolved issue | the relevant document's **Known gaps**, then [`known-gaps.md`](known-gaps.md) only if cross-cutting |

## Ownership

| Information | Canonical location |
| --- | --- |
| Global visual/interaction design | `DESIGN.md` |
| Engineering architecture | `architecture/` |
| Shared domain semantics | `domain/` |
| Feature behaviour | `features/` |
| E2E harness rules | [`../e2e/README.md`](../e2e/README.md) |
| Feature-specific gaps | that feature document |
| Cross-cutting blockers | `known-gaps.md` |

Do not add a feature-specific rule to `DESIGN.md`; link to the feature contract
instead. Do not add a document for code that is self-evident and has no durable
contract.
