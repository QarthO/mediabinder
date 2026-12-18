# MediaBinder

A private media library for Google Drive. TanStack Start, React Query, Table, and Virtual, shadcn/Radix, Better Auth, and MySQL. A compact blue workspace inspired by Kiln, with grid/list views, folder multi-select, search, colored inline and bulk tagging, sets, Ctrl+K to search, and Ctrl+B to toggle the sidebar. On Apple devices, use ⌘ instead of Ctrl.

Original images and videos stay in Drive. MediaBinder stores display names, raw filenames, tags, dates, set membership, and social post links in its own database. Sets are flat, and a media item can belong to any number of sets. Posts accept any platform name, an HTTP(S) link, an optional post ID, and a date; both media and sets can have posts.

## Run with Docker

1. Copy `.env.example` to `.env`. Set independent random database passwords and a random `BETTER_AUTH_SECRET` of at least 32 characters (`openssl rand -hex 32`). Use the same application database password in `MYSQL_PASSWORD` and `DATABASE_URL`.
2. Configure [Google sign-in](#google-oauth) and [folder sync](#folder-access-and-invitations).
3. Run `docker compose up -d --build` for production, or `pnpm dev:setup` then `pnpm dev:docker` for development with hot reload (see [Development](docs/development.md#dev-stack)).
4. Open **http://localhost:3100**. The root is the login page; signed-in users go to `/media`. Link one or more folders in Settings. Select **Sync all** to import media.

The first verified Google account becomes the superuser. With public registration closed, new users need a current folder invitation or a folder they own shared with the configured sync address. Drive must confirm the owner and the share. Existing accounts can still sign in. One service account reads shared folders for all users and identical media shares catalog metadata across the instance. There is no public registration or landing page. Claim the first account before exposing a fresh instance to the internet.

MySQL data persists in the `mysql-data` volume. `pnpm dev:docker:down` stops a development stack without deleting its database. For a deployment behind a reverse proxy, set `MEDIABINDER_URL` to the public HTTPS origin and add its exact callback URL in Google Cloud. Keep the app and database on the private Docker network; the default host binding is loopback only.

## Kiln

`kiln.yaml` builds the `Dockerfile`, routes `rien.cloud` to port `3100` with `MEDIABINDER_URL` to match, and declares the MySQL 8.4 database, named `mediabinder` with a `mediabinder` login. Creating an App from this repository in Kiln makes that database, or connects one already on its Relay, and sets the `DB_*` variables. Configure the service account in Hearth along with `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The rest of that section applies too, with `https://rien.cloud/api/auth/callback/google` as the redirect URI.

For notification email, save `RESEND_API_KEY` and `RESEND_FROM` in the App environment before deploying. Use a sender on a verified domain, such as `Library <notifications@example.org>`. Set `RESEND_REPLY_TO` to a single address if replies should go to a different mailbox. With the Kiln CLI, pipe the `NAME=value` lines to `kiln app env set <app-id> --file -`. Keep the key out of `kiln.yaml` and shell history. The next deployment passes these values to the web server and worker.

## Coolify: Dockerfile with separate MySQL

Choose the **Dockerfile** build pack, base directory `/`, Dockerfile `/Dockerfile`, and **Ports Exposes `3100`**. Leave the build target at its default (the final `production` stage), and leave the start command and pre/post-deploy commands empty. Set the application's domain to your public HTTPS URL. If configuring Coolify's health check, use HTTP `GET /api/health` on port `3100`. The image also supplies its own Docker health check. Coolify passes `SOURCE_COMMIT` as a build argument; the Dockerfile uses it so `/api/health` reports the deployed `commit`. Outside Coolify, pass `--build-arg SOURCE_COMMIT=$(git rev-parse HEAD)`.

Create a MySQL 8 service/database with a persistent volume, and make it reachable from the app's Docker network. `DB_HOST` is its internal hostname, not `localhost` and not a `mysql://` URL. The database must exist and its user needs permissions to create/alter tables, indexes and constraints as well as read/write data; the app creates its schema automatically.

Set these **eight runtime environment variables** in Coolify (build-time availability is unnecessary):

```dotenv
MEDIABINDER_URL=https://media.example.com
DB_HOST=your-mysql-internal-hostname
DB_NAME=mediabinder
DB_USER=mediabinder
DB_PASS=your-database-password
BETTER_AUTH_SECRET=your-generated-secret-at-least-32-characters
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-google-client-secret
```

Generate the auth secret with `openssl rand -hex 32` and retain it across deployments. If importing an existing MediaBinder database, retain that database's original secret so encrypted Google tokens remain readable. Enter `DB_PASS` literally; do not URL-encode it. `DB_PORT` defaults to `3306`.

In the Google Web application OAuth client, add the authorized redirect URI **`https://media.example.com/api/auth/callback/google`**. Keep the localhost redirect too if using the same OAuth client for development. The app domain, `MEDIABINDER_URL`, and the redirect URI must agree. Enable the Drive API in that Google project; the Google credentials are separate from Coolify's GitHub App credentials.

The image validates runtime configuration, retries transient MySQL connection failures up to 30 times with a two-second delay (following Kiln’s startup pattern), applies migrations under a database lock, and starts both the web server and Drive worker. Applied application migrations are recorded and skipped on redeployment. It stops the container if either service fails, allowing Coolify to restart it. No separate worker service or app volume is needed; MySQL holds persistent state, and thumbnails use an ephemeral memory cache. No `DATABASE_URL`, `BETTER_AUTH_URL`, `MYSQL_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `PORT`, or `HOST` is required in the standalone app's environment. Existing `DATABASE_URL` and `BETTER_AUTH_URL` deployments remain supported; `DB_*` and `MEDIABINDER_URL` take precedence.

Optional runtime variables:

| Variable                      | Default / purpose                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB_PORT`                     | `3306`; override for a different database port.                                                                                                                                 |
| `DRIVE_WEBHOOK_URL`           | Defaults to `MEDIABINDER_URL` + `/api/drive/webhook` for HTTPS deployments. Optional override for a separate public callback URL. HTTP/local development disables registration. |
| `ALLOW_SIGNUPS`               | Disabled. Verified invitees and eligible folder owners may join. Set `true` to allow any verified Google account.                                                               |
| `DRIVE_WORKER_ENABLED`        | Enabled. Set `false` only when running a separate worker; the repository's Docker Compose setup does this for its web container.                                                |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Unset. Optional OpenTelemetry export; see [Observability](#observability).                                                                                                      |

Configuration references: [Coolify Dockerfile build pack](https://coolify.io/docs/applications/build-packs/dockerfile), [Better Auth Google callback setup](https://better-auth.com/docs/authentication/google).

## Google OAuth

In a Google Cloud project:

1. Enable **Google Drive API**.
2. Configure Google Auth Platform branding and an External audience. For private development, leave it in Testing and add your Google account as a test user.
3. Create a **Web application** OAuth client with redirect URI `http://localhost:3100/api/auth/callback/google` (and your deployment's corresponding HTTPS URI when needed).
4. Put its client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Recreate the web container after changing environment variables.
5. Request only standard Google identity scopes. Use the profile menu to add, switch or sign out of accounts. Up to five sessions can share a browser. The settings button beside the profile opens folder access.

## Folder access and invitations

1. Create a Google service account with the Drive API enabled. Keep its key on the server. Set `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` to a read-only mounted JSON key or `GOOGLE_SERVICE_ACCOUNT_KEY` to raw or base64 JSON in the web and worker environments.
2. Configure the Google Group `sync@rien.cloud` with only the service account as a member. Every member could read all shares. Other deployments should set `GOOGLE_DRIVE_SHARE_GROUP` to their own restricted group or the service account address.
3. Share a My Drive folder with the sync address as **Viewer**. Sign in as its owner or an editor and choose **Settings → Find shared folders**. Select the folder, then **Sync all**. You can also paste a shared folder link for verification. Drive must report your verified Google account as the owner or a writer of the shared folder. Editor access lets an existing account link and sync a folder. It does not grant registration when signups are closed. Drive may hide individual permissions from a Viewer. If it also omits the editor from writer search, MediaBinder cannot verify that editor. An owner can still link the folder and invite viewers. Shared drives and folders with hidden ownership are unsupported.
4. As the Drive owner, choose **Share** beside a verified folder or **Settings → Users → Invite user**. Enter a Google account email. Select folders in the left pane and choose permissions for each. Check the selected folder count before sending. Each folder is saved separately. If some invites fail, retry the remaining folders in the same dialog. The server checks ownership again before creating the grant and a notification in one transaction. Each owner may add up to 30 viewers per hour. Sharing works even if email is disabled or delivery fails.
5. The recipient signs in with the matching verified account to view media in the folder and its subfolders. No secret link is needed. Invitations do not change access in Google Drive. An independently owned copy still carries the existing shared catalog rights. Remove an invitation under **Settings → Users** to stop new requests. Previously downloaded or cached media can remain on the device.

**Settings → Users** lists each invitation by folder. Select a row or its pencil to edit permissions. The trash icon opens a removal confirmation. Custom access shows the closest role and the number of added or removed permissions. The footer counts distinct matching accounts. The user count in **Folders** counts invitations, including people who have not signed in. Media counts use distinct available catalog items. A dash means the user list is private. **Settings → Activity** shows owners and folder admins invitation, permission and removal actions on folders they manage. Both tables search and sort all matching entries and load more rows as you scroll. Unlinking clears that folder’s history.

- Owners and admins start new invitations at **Viewer** (view and download). **Editor** adds every media, tag and set action. **Admin** also grants all access controls. Only owners can assign, change or remove admins. Admins can invite, edit and remove other members.
- **Custom** starts with View. Expand a permission group to see individual controls or use **All** to toggle the group. View stays on for included folders. Without Download, images use rendered previews and direct original requests are denied. Video playback still streams the video to the browser. This cannot prevent capturing playback.
- **Rename** changes the catalog display name. **Add tags**, **Remove tags** and **Create tags** control attaching existing tags, detaching tags and creating new tags on the item. Catalog edits are visible on identical copies.
- **Create sets** creates an owner set with the selected item. **Add to sets** and **Remove from sets** change membership in owner sets represented in that folder. Use the media details panel or select multiple items in the same shared folder. Bulk tag actions require the corresponding permission on every selected item.
- **Invite users** and **Remove invites** allow someone to see the user list and invite view-only users or remove ordinary viewers, respectively. Granting Invite users also grants all media, tag and set actions. Turning off one of those actions clears Invite users and Manage permissions. Older grants keep their original permissions until edited. A Drive editor needs a MediaBinder grant for these controls. Independent Drive links retain their own rights.

Unlinking removes all invitations for that root and retains its curation. Remove the sync address in Drive to stop sharing there. Sync rechecks Drive access. If an owner becomes an editor, the link remains and the former owner’s invitations are revoked. Losing edit access hides files unique to that folder and removes viewer grants. Temporary API failures leave the previous scan intact.

### Activity and delivery

Folder owners see plays or photo views and downloads in **File details**. **Settings → Activity** shows the item, account and time. Media activity stays private to the owner of the folder used for access, even when another owner has the same file. Unlinking the folder clears its activity and associated counts.

A photo counts after more than two continuous seconds visible and uncensored. Videos need over two seconds of visible, uncensored playback. Pauses, buffering and seeking add no time. Revisiting an item or replaying a finished video can count again. The viewer reports these events, so the counts are approximate. Downloads count when the original download starts successfully in MediaBinder. The browser cannot confirm that a file was saved.

Open the sidebar bell for recent activity or **View all notifications** for the inbox. **Settings → Notifications** lets each account choose in-app, email and push delivery for invitations, access removal and new media. An invitation is waiting in the inbox when a verified recipient first signs in. Withdrawing access retires old links and cancels pending invitations. The first successful sync establishes a baseline. Subsequent manual and automatic scans report new files once per folder per scan to the owner and viewers.

- **Email** defaults on for invitations and removals. New media emails are opt-in. Set `RESEND_API_KEY` and `RESEND_FROM` on both web and worker, using a verified sender domain. The worker retries with a stable delivery key. Messages omit folder names and media details. Events created before the sender was configured are not mailed retroactively.
- **Push** requires HTTPS and browser permission. On iPhone or iPad, add MediaBinder to the Home Screen and launch it there. Enable **Push on this device** in notification settings. Enabling it for a different account transfers that browser subscription. Lock-screen alerts are generic and open the inbox under the current session. The service worker does not cache media.
- **Deployment** requires migrations 014 and 015 and the worker. Keep the same strong `BETTER_AUTH_SECRET` and public `MEDIABINDER_URL` on web and worker. Web Push signing and subscription encryption use separate keys derived from that secret. Rotating it requires enabling push again on each device. Allow outbound HTTPS to the browser push services and, when configured, Resend.

### Upgrading an existing library

Back up MySQL and keep the existing `BETTER_AUTH_SECRET`. Configure the sync identity before upgrading and stop older workers during the cutover. Migration 012 hides existing media and queues fresh scans. Owners must share any previously private roots with the sync address. Their media reappears after a successful verification and scan. The worker retires old user Drive grants. Remove obsolete Google Picker keys and Drive scopes from the OAuth app. New Google sign-ins do not store OAuth tokens.

## Sync and previews

- Manual sync runs in the background: the request returns as soon as the scan starts, and a bottom-right toast follows its progress (folders scanned, items found, then items saved). Progress is stored per user in `drive_sync_run`, so it survives reloads and can be watched from any tab; you can close the toast and keep working. Clicking sync while a webhook sync is running joins that run. A run whose process stops mid-sync is reported as interrupted.
- Sync runs on demand and in response to configured webhooks. Opening the workspace reads the existing MySQL catalog without scanning Google Drive. Sync paginates Drive results and walks all linked folders and their subfolders, then reconciles in a transaction. Concurrent syncs for the same account are prevented with a MySQL lock.
- Re-sync updates technical file metadata without overwriting your display names, tags, creation dates, sets, or post links. Media outside the linked folders is hidden from the library, search, tags, and set counts; its metadata remains intact. Unlinking a folder hides its media immediately, except items also present in another linked folder. Re-link and sync to restore it. Overlapping folders never create duplicate media. A failed Drive scan does not mark files unavailable.
- The list supports selection, additive bulk tagging, persistent click/Enter tag popovers, removal, and sorting. Tags receive a saved random color, editable beside each sidebar tag filter. Selection resets when the search or media scope changes, but survives tag edits. Upload timestamps use Radix/shadcn tooltips; file actions download the original or copy the file name.
- Uploaded dates in the list are relative for the first 30 days, then use the browser’s local calendar date. Hover for the full local timestamp, including seconds and timezone.
- “Uploaded to Drive” uses Drive's `createdTime`. “Date created” initially uses image capture metadata when available, otherwise the Drive creation time. You can edit it. Editor date fields display in UTC. Locally created sets have no Drive upload date or underlying Drive file; their raw name records the name they were created with.
- Thumbnail and original endpoints require a session and check ownership or a current folder invitation.
- Eligible photos warm after 180 ms of mouse hover or keyboard focus. TanStack Query shares the request with the detail viewer, with an in-memory limit of six photos, 8 MiB per photo, two concurrent downloads, and one-minute freshness/unused retention. Touch hover, data-saving/slow connections, videos, and larger photos do not trigger speculative downloads. Effect enforces streamed byte limits, cancellation, and concurrency; photo object URLs are revoked when the viewer releases them. Details show the thumbnail immediately while originals load.
- Video originals stream through the server with backpressure, cancellation, and HTTP byte ranges. Playback/seek does not buffer the entire file or save it to disk. There is no transcoding or persistent media cache; browser codec support and Drive bandwidth/quota still apply. The viewer has a thumbnail reel, collapsible details and an original download for unsupported formats. Video-byte caching or transcoding can be added later if needed.

## Routes and folder selection

`/` is login; `/login` redirects there for compatibility. Authenticated routes are `/media`, `/sets`, `/sets/$setId`, `/notifications`, and `/settings`. Images/videos are a media-type filter on `/media`; tags live in a searchable sidebar section. Grid/list choice is stored in a cookie so the server renders the chosen view immediately. Multiple tag selections match any selected tag. Signed-out requests redirect to login. The sidebar folder picker supports multiple linked roots, with an explicit **All Folders** option and a clear button. Folder selection is stored in the URL and restored on reload. Empty selection means all linked folders. Sets can contain media from any linked folder; opening a set clears folder selection so every available member is shown.

## Google Drive webhooks

The optional `worker` Docker service runs automatically with Compose. It watches changes as the sync service account and runs without an active browser session.

To enable notifications after deploying:

1. Set `MEDIABINDER_URL=https://your-domain.example`. The callback automatically uses `/api/drive/webhook` on that origin; no extra webhook variable is needed. Use a publicly reachable HTTPS endpoint with a trusted certificate, routed to the web service. This endpoint validates Google's channel credentials itself and must not be blocked by proxy-level login or a robots.txt disallow rule.
2. Configure the Google OAuth callback for your deployment as described above, then redeploy the app (or recreate Compose services with `docker compose up -d --build`).
3. Link your folders. The worker registers a watch on the sync account’s changes feed for each linked library. It checks renewal schedules and creates replacement channels before Google's maximum seven-day expiration. Old channels are stopped after replacement.

Notifications are authenticated using a random per-channel token (only its hash is stored), channel/resource IDs, expiry, and message numbers. The endpoint commits a coalesced job to MySQL before acknowledging; duplicate notifications are ignored. A worker reconciles the linked folders with the same sync lock used by manual sync. Jobs survive restarts, retry with backoff, and preserve the catalog if a Drive scan fails. Notifications arriving during a sync remain queued for another pass. Registration and renewal queue a full reconciliation to cover the handshake window.

The worker checks its MySQL queue every ten seconds; it **does not poll Google Drive for media changes**. Watch setup and renewal are separate scheduled API calls. The workspace preloads the stored catalog during server rendering and hydrates the same TanStack Query cache in the browser. Catalog data stays fresh for 30 seconds; returning focus to a tab or navigating with stale data refreshes MySQL data in the background without starting a Drive sync. Reloading also reads the catalog. Google notification delivery is not guaranteed; use **Sync folders** for manual reconciliation, including local installations without webhooks.

For HTTP or localhost application URLs, watch registration stays disabled and manual sync still works. `DRIVE_WEBHOOK_URL` can override the derived callback, for example when using an HTTPS tunnel. Registration, early handshakes, forged/duplicate messages, renewal, queue processing, and failure retries are tested locally with simulated Google responses. Actual Google-to-server delivery requires your public domain and has not been tested locally. See [Google's push-notification guide](https://developers.google.com/workspace/drive/api/guides/push).

## Observability

MediaBinder can export OpenTelemetry traces, logs and metrics over OTLP/HTTP (protobuf) to any backend, such as an OpenTelemetry Collector, Grafana Tempo and Loki, or a hosted service. It is configured only through the standard `OTEL_*` variables, all optional. Nothing is exported, and nothing is logged about it, unless an endpoint is set. No collector is deployed by default. The web process reports as service `mediabinder`, the Drive worker as `mediabinder-worker` (in the standalone image it runs inside the same container), and browsers as `mediabinder-browser`. All carry `service.version` and `vcs.ref.head.revision` set to the build commit.

| Variable                                            | Default / purpose                                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                       | Unset (export off). Base URL of the collector, such as `http://collector:4318`; `/v1/traces`, `/v1/logs` and `/v1/metrics` are appended.                                 |
| `OTEL_EXPORTER_OTLP_{TRACES,LOGS,METRICS}_ENDPOINT` | Unset. Per-signal URL, used as given (include the path). `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` from earlier releases keeps working, but is now protobuf rather than JSON. |
| `OTEL_EXPORTER_OTLP_HEADERS`                        | Unset. Comma-separated `key=value` pairs, such as an auth token. Values are URI-decoded, so write `=` inside a value as `%3D`.                                           |
| `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`        | `otlp`. Set `none` to turn one signal off.                                                                                                                               |
| `OTEL_METRICS_EXPORTER`                             | Off. Set `otlp` to export metrics, since some backends reject them.                                                                                                      |
| `OTEL_TRACES_SAMPLER_ARG`                           | `1`. Share of traces kept, from `0` to `1`. Decided once per trace at its first span. Logs are never sampled.                                                            |
| `OTEL_RESOURCE_ATTRIBUTES`                          | Unset. Extra resource attributes, such as `deployment.environment.name=production`.                                                                                      |
| `OTEL_SDK_DISABLED`                                 | `false`. `true` turns all export off.                                                                                                                                    |

Traces and logs are on whenever an endpoint is set; metrics are opt-in with `OTEL_METRICS_EXPORTER=otlp`. A request is one trace: its server span has the Drive, catalog and database work as children. Thumbnails, dozens per library view, are not traced; they are counted and timed as metrics (`mediabinder.thumbnail.requests`, `mediabinder.thumbnail.duration`, by cache hit or miss). Span names are stable (`Library.post`, `Media.get`, `Drive.sync`); they never contain file names, tags or user data. An invalid `OTEL_*` value disables export with one console error instead of stopping the server. Logs still go to the container's stdout as JSON either way.

Errors are exported as error logs, not span events. Each carries `exception.type`, `exception.message` and `exception.stacktrace`, plus a stable `error.fingerprint` (the error type, its message with ids and numbers removed, and the operation) to group occurrences, and `mediabinder.operation`. Expected outcomes, such as a rejected request, a validation error, a cancelled request or a missing thumbnail, are not reported.

### Browser telemetry

When an OTLP endpoint is configured, signed-in browsers also report, as service `mediabinder-browser`: a `Library open` span (navigation start to first library render), a `Library.request` span for each `/api/library` call (with `mediabinder.action`), and error logs for uncaught errors. They are sent as OTLP JSON to the same-origin proxy `/api/telemetry/v1/{traces,logs}`, which accepts signed-in users only, checks the Origin, caps bodies at 256 KiB and 120 requests a minute per user, rewrites the resource so the browser cannot claim another service, and forwards with the server's `OTEL_EXPORTER_OTLP_*` headers. The browser holds no credentials. Without an endpoint the page has no `mediabinder-browser-trace-sample-ratio` meta, loads no telemetry code and makes no requests. The ratio is `OTEL_TRACES_SAMPLER_ARG`; the browser, the proxy and the server's request middleware keep or drop a trace by its ID with the same function, so a browser trace and the server spans it continues (the server adopts a `traceparent` only from a signed-in same-origin request) stay together. Browser telemetry carries only route templates (`/sets/:id`), action names, statuses and counts. Error reports keep the error type, status, stack frames and a fingerprint, never the message, because messages can quote media names or typed text.

## Development and checks

See [docs/development.md](docs/development.md) for commands, the development Docker stack, React Scan, running the MySQL tests and running a local OTLP receiver, and [CONTRIBUTING.md](CONTRIBUTING.md) for pull requests. `pnpm verify` runs the checks CI runs (`static`, `tests`, `database`, `build`).

Development stacks (`MEDIABINDER_ENVIRONMENT=dev`) offer a "Skip login for development" button; production images never honour it. Use T3 Code's browser preview at the URL `pnpm dev:docker` prints. `/api/health` checks the database connection. Back up MySQL before upgrading; versioned application migrations are in `migrations/`, and Better Auth manages its own tables during startup. The multiple-folder migration preserves your existing source and catalog.

## Preview fixtures

The initial browser validation uses only `ExampleMediaFolder`, with eight sample photos from [Lorem Picsum](https://picsum.photos/) and the [MDN CC0 flower video](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4). These are test uploads, not application assets. They are not committed to this repository. Example social links in the preview are metadata fixtures, not published posts.

### Thumbnail loading and diagnostics

Thumbnails use a focused Effect service, and the server side of the app runs on Effect; the client uses TanStack Query. The virtual table eagerly loads its eight overscan rows in each direction. A loading placeholder covers cold requests, and the browser retries failed thumbnail requests once.

Thumbnail responses use a private five-minute browser cache (`Vary: Cookie`) with ETags for revalidation. The web process caches at most 256 thumbnails for fifteen minutes, each capped at 512 KiB, with sixteen concurrent Google loads. Concurrent requests for the same user/file share a lookup; failed loads are not cached. Nothing is written to disk. A cold server restart empties this cache. Drive image replacements can take up to twenty minutes to appear across the two cache layers. Every network request still checks the session, ownership, and current availability before accessing the server cache. Original images and video streams retain `no-store` and byte-range streaming.

Each thumbnail response includes `Server-Timing` for duration and cache reuse. Effect emits JSON error logs in the web container, without tokens, signed URLs, file names, or user IDs. Inspect them with `docker compose logs web`. Spans and error logs can be exported as described under [Observability](#observability).

### Production OAuth and request handling

Set Google Auth Platform's homepage to your `MEDIABINDER_URL` and privacy-policy URL to `/privacy` on that origin. Deploy the privacy page before switching Audience to **In production**, then check the sign-in flow with the deployed callback.

Library JSON requests and Google Drive JSON/watch requests use Effect HttpClient with a 30-second timeout, cancellation and tagged errors. Mutations are not automatically retried. Video proxy requests retain the incoming request signal for the entire streamed response. Drive request counts and durations are exported as metrics (`mediabinder.drive.api.requests`), not as a span per request.

The login button uses Google's unmodified pre-approved asset; see `public/google-signin-NOTICE.txt` for its source.

### Shared catalog and inbox

Migration 004 separates Drive copies from catalog metadata. Sync requests Google's `sha256Checksum`: byte-identical images/videos share one catalog entry across the entire instance, regardless of filename, folder, or user. No original file download is needed to compute a hash. When a checksum is unavailable, only the same Drive file ID is matched; similar-looking or re-encoded media is not deduplicated.

Each user sees one row per accessible catalog entry, with a copy count when multiple Drive files match. Folder filtering includes all of that user's linked sources for the entry. Previews use an available copy in an owned or invited folder. The following catalog collaboration rules apply to independently linked copies. Tags, tag colors, display names, dates, set memberships and post links are shared; another user's inaccessible media and private folder IDs are not returned. Sets become visible to collaborators through shared members, and their counts/covers include only accessible members. Empty sets remain visible to their creator. Any collaborator with access to a shared set can edit or delete it.

Existing metadata is backfilled before syncing. On consolidation, the earliest cataloged entry wins conflicting names/dates (ID breaks ties); tags, memberships and posts are combined. Superseded catalog records retain their previous metadata for recovery in the database. Checksum consolidation occurs on the next sync, not during the SQL migration. A Drive file whose checksum changes gets a separate catalog entry, leaving the old content's curation intact.

Use **All content / Uncataloged / Cataloged** beside the media-type filter. Renaming, editing media metadata, tagging, adding/removing set membership or linking a post marks a media entry cataloged. That status persists even if a tag or membership is later removed, and is shared with duplicates and collaborators. Existing tags, non-default names, memberships and media posts are recognized during migration; historical date-only edits cannot be inferred reliably.

Catalog writes and merge transactions share one database lock to prevent edits being lost during consolidation. Google scans happen outside that lock, and failed scans preserve the existing catalog.

`src/lib/shared-catalog.mysql.test.ts` covers deduplication, shared curation, access isolation and history preservation; run it as described in [docs/development.md](docs/development.md#running-the-mysql-tests).

### Checking UI responsiveness

React Scan and the render audit are described in [docs/development.md](docs/development.md#react-scan); the commit checklist is in [AGENTS.md](AGENTS.md#ui-performance-before-committing).

Search keeps keystrokes local and applies results after a 150 ms pause (Enter
applies immediately). Lists and grids mount only a viewport of cards/rows.
Compact tags and sets show two rows with a +N overflow; closed pickers do not
mount their option trees. Native thumbnail completion does not update React
state. Google requests remain behind the existing authenticated, bounded caches.

Always also check a production build: React Scan is excluded there. Validate
cold loads, complete filter labels in server HTML, and immediate typing and
filtering; a fast first paint alone is insufficient.
