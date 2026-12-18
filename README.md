# AI Bootcamp Whiteboard

A simple classroom for teaching AI: a native Canvas whiteboard, shared class chat and lesson resources. No student account or email required. Teacher creates a classroom and shares its access code. Students join, view lesson boards, and send messages if enabled.

## What's included (v1.0)

- Teacher-only whiteboard editing with pen, arrows, circles, rectangles, text, sticky notes, code blocks, image uploads, object selection/movement, undo/redo, pan/zoom, presentation mode, PNG and editable JSON export/import.
- Multiple classrooms and named lesson boards; periodic saving and local draft recovery.
- Student read-only board viewing and class chat (approximately 12-second foreground polling, not WebSockets).
- Text messages, URLs, copyable code, teacher attachments (up to 5 MB), an older-message reader and teacher message removal.
- Teacher password; signed, expiring session tokens; random classroom codes; server-enforced room membership and roles.
- Local browser-only whiteboard demo, plus a separate local in-memory test server for testing the classroom flow without EasyDB. No shared data is saved to EasyDB in either demo.
- No external frontend framework, CDN or JavaScript dependencies. Azure Functions v4 runs the backend. Node.js 22 is configured for managed APIs.

## Azure deployment (GitHub Actions)

1. Create an **Azure Static Web App** in the Azure portal, using the **Free** plan for a test/small bootcamp.
2. Select **GitHub** as deployment source, authorize the repo, choose **HashimsGitHub / Bootcamp_WhiteBoard / main**, and select the **Custom** build preset.
3. Configure:
   - App location: `web`
   - API location: `api`
   - Output location: leave blank
4. Create the resource. Azure generates a GitHub Actions workflow and its deployment configuration. Do not create a second deployment workflow.
5. If editing the generated workflow, use the following values in the upload step under `with:` (keep the Azure-generated deployment token/identity settings):
   ```yaml
   app_location: "web"
   api_location: "api"
   output_location: ""
   skip_app_build: true
   skip_api_build: false
   ```
   The static frontend requires no build. The API must still be built to install Azure Functions.
6. In the Static Web App, go to **Settings > Environment variables** (Production), and add:
   | Name | Value |
   |---|---|
   | EASYDB_API_KEY | Your newly rotated EasyDB key |
   | TEACHER_PASSWORD | Your own strong private teacher password, 12+ characters |
   | SESSION_SECRET | A randomly generated secret, at least 32 characters; keep it stable |
   
   Generate a secret locally with: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` .
   Never put credentials into this public repository, frontend files, or GitHub workflow YAML. The server uses the fixed EasyDB API endpoint.
7. Save the settings; verify the Actions run is green. Browse the Azure-generated HTTPS URL. Choose **Teacher**, enter your name and teacher password, create a classroom, copy the code, create a board and save a drawing. Open a private browser window and join as a student. Confirm the student sees the saved objects and can send messages. Test both text and file sharing. If API calls return HTTP 502 with EasyDB HTTP 403, verify your Cloudflare/API access policy for the Azure managed API rather than exposing the EasyDB key or weakening access globally.

Official Azure docs:
- https://learn.microsoft.com/azure/static-web-apps/add-api
- https://learn.microsoft.com/azure/static-web-apps/build-configuration
- https://learn.microsoft.com/azure/static-web-apps/application-settings

## EasyDB schema

The following three SQL tables have already been created by the setup script; **do not recreate or drop existing tables**. The API only accesses these fixed names.

| Table | Purpose |
| --- | --- |
| bootcamp_wb_classrooms | ID, title, classroom code hash, teacher ID, student chat setting, timestamp |
| bootcamp_wb_boards | Classroom ID, title, scene document pointer, revision, timestamp |
| bootcamp_wb_messages | Auto-generated integer sequence, message UUID, classroom ID, sender, content, optional file metadata, timestamp |

The NoSQL collection `bootcamp_wb_scenes` is created on first save. Each successful scene write is published through a conditional SQL revision update; the previous unreferenced scene is then removed, so outdated versions are not intentionally retained. Cross-store writes are not atomic: interrupted saves can leave an unreferenced scene. The active revision remains associated with the SQL board row. EasyDB `azureSynced:false` is treated as failure to publish.

Files are stored in EasyDB Media with server-generated names prefixed by `bootcamp_wb_<classroom UUID>_` and downloaded through an authorized API. Deleting a chat message hides it and removes access through the app; it does not delete the underlying media object. Remove orphaned media via a separate reviewed administrative cleanup if needed.

The application does not grant access to other EasyDB tables, documents or media. This is logical isolation within the same tenant, not a separate tenant or separate scoped API key. If EasyDB adds per-application credentials, use one scoped to this application.

## Local testing

No npm install is needed for the in-memory local test server or backend unit tests (Node 22+):

```bash
node --test tests/core.test.js
node tests/local-server.js
```

Open http://127.0.0.1:4173/ . Teacher password for this **local-only**, temporary, memory-backed server: `local-demo-teacher`. This server listens on loopback and is intentionally not deployed. All test server data resets on restart. The separate browser-only demo button persists demo objects in local browser storage.

To test the deployed Azure Functions runtime using the real EasyDB tenant, configure local.settings.json (ignored by Git) and use Azure Functions Core Tools with a private test classroom:
```bash
cd api
npm install
func start
```
Use Azure Static Web Apps CLI for local proxying if desired. The frontend expects the same-origin path `/api/classroom/{action}`.

## Practical operating limits

- Intended for a small, supervised class, with one teacher actively editing a board; simultaneous student editing is not included. Students can pan, zoom and download a board.
- Chat and read-only board updates use polling rather than instant WebSockets. Polling pauses in hidden tabs and on EasyDB quota errors. Click Save after quota recovery or reload to resume. Use short teaching sessions; monitor EasyDB quota and SQL storage. For example, 20 foreground students refreshing every 12 seconds for one hour generate ~6,000 app poll requests, each potentially requiring multiple EasyDB reads; caching reduces some calls but is not guaranteed across Azure instances.
- Each editable board scene capped at 800 KB; attachments capped at 5 MB and 1,500 scene objects. Split larger diagrams across boards. PNG is exported at up to 4,000 pixels on the longest edge.
- Browser local drafts are best effort, not a guaranteed backup. Export JSON before browser resets, signing out with an unsaved scene, or rotating credentials. The server stores the current revision, not a full revision history.
- Session tokens expire after 12 hours; no individual student registration. Keep class codes private, use nicknames, supervise student chat and avoid sharing sensitive student data. No public discovery or direct messaging. Teacher password and in-memory rate limits are suitable for a supervised pilot, not institutional identity management or a comprehensive abuse-prevention solution. For larger deployments use institutional auth, distributed throttling, moderation and formal retention controls.
- Chat shows the latest 80 messages, with older pages available. Resources are shared through the chat rather than a separate file-management module.
- Rotate the EasyDB key after setup. Keep SESSION_SECRET stable: rotating it invalidates active sessions and existing generated classroom codes. Existing boards remain; create new classrooms for student access after rotating that secret.

## Validation

The backend tests use an in-memory database and mock EasyDB HTTP responses; they exercise role boundaries, isolated classroom access, board saves/conflicts, chat, attachments, quota errors and durable-sync failures. The actual Azure/EasyDB integration still requires a deployment smoke test with the real service.

### Azure session-header compatibility (v1.0.1)
The frontend sends its signed application session in `X-Bootcamp-Session`; managed Functions can replace the standard Authorization header. The API authenticates only the dedicated session header. All frontend calls are same-origin, so no additional CORS setting is needed. EasyDB outbound bearer authentication is unchanged. Hard-refresh the app if an older script is cached after deployment.
