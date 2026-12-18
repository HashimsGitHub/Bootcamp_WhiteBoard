# AI Bootcamp Whiteboard v2.2.1

A simple classroom workspace for teaching AI: a native Canvas whiteboard, shared class chat and lesson resources. No student account or email required. A teacher creates a classroom and shares its access code. Students join, view lesson boards and send messages if enabled.

The live application uses Azure Static Web Apps managed Azure Functions and **MongoDB Atlas**. All classroom data, drawings, chat and attachments are stored in the dedicated `bootcamp_whiteboard` database.

## Features

- Teacher-only editing with pen, rectangles, circles, arrows, text, sticky notes, code blocks, images, selection/movement, undo/redo, pan/zoom and presentation mode.
- Multiple classrooms and named lesson boards, autosave, PNG and editable JSON import/export.
- Student read-only viewing and shared chat; message moderation, teacher attachments up to 5 MB and older-message reader.
- Individual teacher registration with unique names, salted scrypt password hashes, classroom ownership checks and signed 12-hour sessions. Students use classroom codes or scan a classroom QR invite, not accounts.
- Browser-only demo and separate local mock classroom server, neither connected to the production database.

## User accounts and administrator control

- Teacher: choose **Teacher → Create teacher account**, enter a unique teacher name and a password (12–160 characters). Anyone may submit an application, but no teacher session is issued until the administrator approves it. Before approval, teacher sign-in and classroom creation are blocked. Each approved teacher sees and manages only classrooms assigned to that account.
- Student: continue to join with class code or QR and a display name. Students are temporary session identities, not registered accounts.
- Administrator: choose **Admin** and enter the password configured in Azure as `ADMIN_PASSWORD`. The administrator is not a database user account. The control panel shows a Pending approvals notification with a count refreshed every 30 seconds while the administrator panel is visible. Select it to review, approve or reject applicants. A rejected applicant cannot sign in; the administrator may reconsider the application. The control panel also lists teachers and classrooms, supports disabling/re-enabling teachers, resetting passwords, deleting accounts after their classrooms are removed/reassigned, transferring classroom ownership, exporting boards to JSON and permanently deleting boards or classrooms. Classroom deletion removes saved scenes, messages and attachments. A disabled teacher's existing students can still access a classroom until it is deleted.
- For upgrades, the previous shared teacher login is retired. Existing classrooms with the legacy owner remain intact; use the admin panel to assign them to a newly registered teacher. Any teacher account registered before v2.1 without an explicit approval is moved to the pending queue, with all classroom data preserved. Approve known teachers in the admin panel before they can sign in again. Preserve `SESSION_SECRET` so classroom codes remain valid.
- Remove the obsolete `TEACHER_PASSWORD` setting after deployment. Admin access is unavailable until `ADMIN_PASSWORD` is set; teacher registration and student joining do not require this setting.
- Deletion is permanent. Close the class first and export required board backups before cleanup. Cleanup is scoped and retryable but not a multi-document transaction; rare interrupted writes may leave orphaned records. Admin lists show up to 1,000 records per list. For public institutional use, consider verified identities, invitation-only applications and stronger shared rate limiting.

## Classroom invites

Teachers select **Code / QR** to display a classroom QR code, copy the class code, or copy a join link. Students scan the QR code with their phone camera, enter a display name and join on a dedicated student-only screen. The QR is generated locally in the browser and uses the current website domain; no third-party QR service or database changes are needed. Share invite codes and QR links only with your class.

## Azure configuration (existing Static Web App)

Existing GitHub Actions deployment remains unchanged. In Azure Portal, open your Static Web App > Settings > Environment variables > Production:

| Name | Value |
|---|---|
| MONGODB_URI | MongoDB Atlas connection URI from Connect > Drivers (server-side secret) |
| MONGODB_DB | bootcamp_whiteboard (default if absent) |
| ADMIN_PASSWORD | Your private administrator password, 12+ characters |
| SESSION_SECRET | Existing randomly generated session secret, at least 32 characters |

Remove the legacy database API key variable when the migration is verified. Do not commit any connection string, database password, administrator password, or session secret to the public repository.

**Atlas:** Ensure the cluster is running; grant the dedicated database user `readWrite` access to `bootcamp_whiteboard`; allow the Azure API's outbound addresses in Atlas Network Access. Do not expose the database with broad network access if a narrower allowlist is available. Managed Azure Functions may use changing outbound IPs; check the hosting/networking capabilities and use approved egress rules. Use a unique strong credential, rotate it if shared, and encode reserved URI characters as MongoDB documents.

On the first successful API connection MongoDB creates required collections/indexes automatically. No separate schema initialization script is required. Data stored in the previous backend is not migrated or deleted by this release. Export any old board JSON before switching and import it into a new board if needed.

After GitHub Actions succeeds, hard-refresh the website, log in as teacher, create a new classroom and board, draw and save, then join from a private student window. Verify classroom chat, attachment download and persistence after reload. If an old session refers to a classroom that does not exist in the new database, sign out and log back in.

For a new deployment: Free plan, GitHub source, `main`, custom build, app location `web`, API location `api`, output location blank. In generated workflow, `skip_app_build: true` and `skip_api_build: false`. Node 22 Azure managed Functions are configured.

## Classroom interaction

Students can raise or lower a hand on the board even if student chat is disabled. Teachers see the named raised-hand notification on the canvas and can dismiss each request. Stale raised hands expire after approximately two hours. Chat uses Enter to send and Shift+Enter for a new line.

## MongoDB data model

| Collection | Purpose |
|---|---|
| hand_raises | Temporary classroom-scoped raised hands; cleared by student, teacher, classroom deletion or TTL expiry |
| teachers | Individual teacher identities, salted password hashes, approval and access status, session version |
| classrooms | Classroom ID, title, join-code hash, teacher and chat settings |
| boards | Board metadata and authoritative scene revision pointer |
| board_scenes | Current editable board snapshot |
| messages | Chat, sender, sequence and optional attachment metadata |
| attachments | Binary file contents (up to 5 MB) |
| counters | Atomic sequence counter for ordered chat history |

Indexes cover classroom IDs/codes, board IDs and classroom update time, message identifiers and classroom sequence. All queries use scoped filters; students cannot access other classrooms. Board saves use conditional revision updates. Previous unreferenced scene snapshots are removed after publishing, so this is not a full revision history. Failure between scene insert and pointer update can leave an orphan snapshot. Deleted chat attachments are removed from the database; classroom cleanup also removes historical orphaned attachment binaries.

One reusable MongoClient pool per Azure Functions process, maxPoolSize 8 per server in the MongoDB topology, minPoolSize 0, bounded connection and queue timeouts. Multiple function instances each have a pool. No direct database access from browser code. Application session uses the same-origin X-Bootcamp-Session header (Azure SWA may rewrite standard Authorization). No CORS change is needed.

## Local testing

Run the mocked tests (Node 22+):
```bash
node --test tests/*.test.js
node tests/local-server.js
```
The test server runs on http://127.0.0.1:4173 and uses in-memory storage only. Register a teacher using any unique name and a password of at least 12 characters. Its local administrator password is `local-demo-admin`. Data resets when stopped. For the real API, install dependencies in `api` and use Azure Functions Core Tools with local environment settings (never commit local.settings.json). The frontend expects same-origin API paths.

## Limits and considerations

- Atlas Free cluster has shared resources, storage and connection limits. Monitor database storage and active connections in Atlas. Images and file uploads count against storage.
- Visible student tabs poll every 1.2 seconds, teacher tabs every three seconds (with error backoff). Board revisions are always read fresh; updated student scenes are included in the same poll response when needed. Immutable scene snapshots are briefly shared in a bounded per-instance cache, and chat is cached for up to two seconds. Completed drawing edits schedule a save after approximately 300 ms without postponing saves during continuous drawing. Students follow the teacher’s selected board by default; they can select another board and use Follow teacher to return. Polling is near real time, not WebSocket streaming; latency depends on network and database response times. Background polling pauses, and rate limits apply.
- Board scene limit: 800 KB and 1,500 objects, image files compressed before insertion. Attachment maximum 5 MB. Export JSON backups periodically.
- Teacher edits, students view; simultaneous student drawing is not included.
- Use a supervised classroom, nicknames and private room codes. No private messages. Pilot-level authentication and per-instance rate limiting are not comprehensive institutional identity or abuse-prevention controls.
- Existing SESSION_SECRET must remain stable for classroom code and token validity.
- Mock tests validate the adapter contract, permissions, revision saves, ordering, file retrieval and connection pooling. The production deployment still needs a smoke test with the actual Atlas connection and Azure network access.

Official references:
- https://www.mongodb.com/docs/atlas/security/ip-access-list/
- https://www.mongodb.com/docs/drivers/node/current/connect/connection-options/connection-pools/
- https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/
