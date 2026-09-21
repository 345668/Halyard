# Halyard / Anker notetaker implementation

Date: 2026-09-21
Branch: `feat/anker-notetaker-ui`
Base: `feat/anker-private-sync` at `c20cdf01b7978aa264be43f64893fd5aaa6c10a6`

## Delivered

- Anker silver logo, editorial typography, light/deep-blue dark themes, persisted theme choice, responsive notebook layout and reduced motion. Existing packaged identity and user-data locations are preserved.
- Resume → **Organization brief**; JD → **Meeting agenda**. Interview prep becomes evidence, counterparty context, meeting objective, decision principles, discussion terms and open questions.
- Founder, fund-manager, LP and general meeting perspectives. These personalize wording only and cannot alter device-token or workspace authorization.
- Runtime prompts now cover venture meetings and explicitly reject invented facts/commitments and instructions inside reference material. The legacy interview modules remain for compatibility but are no longer invoked by the assistant entry point.
- One-time reference-field migration respects explicitly cleared fields. Old salary/behavioral fields are retained in legacy settings but never injected into meeting prompts.
- New encrypted notebook: copy a stopped capture (including all segments), paste transcripts, create/edit/search/delete local records. Existing capture recovery and upload queue remain independent.
- AI-generated draft summary, key points, decisions, actions and follow-up. No screenshot. The complete bounded transcript is sent to the configured provider. Drafts are reviewed in the editor before saving.
- Markdown, text and PDF exports include notes and the source transcript. Native dialogs own file paths; PDF HTML escapes source content and disables script/network access.
- Atomic encrypted persistence, immutable returned records and revision checks. A corrupt or locked archive cannot be replaced by an empty one. Failed saves preserve editor content and the prior persisted record.
- Generation rejects empty/oversized transcripts and unconfigured providers. Requests have a 60-second deadline, bounded output and provider cancellation. Transcripts above 60,000 characters are not silently truncated; local records/export support up to 1,000,000 characters.
- Notebook uses a native modal dialog. Closing or changing meeting saves first; a failed save keeps the editor open. Cancel/Escape returns focus to the opener. Existing Settings now waits for successful persistence before closing, traps Tab, and returns focus.
- Removed the stale postinstall reference to a missing script, so a normal dependency install no longer invokes it.

## Validation

- `npm test`: **192 tests, 191 passed, 1 failed due to environment permissions**.
- Blocked existing test: `answers Iris over the link` in `test/applink.test.js`; Unix-domain socket `listen` returns `EPERM`. This is retained as a visible failure, not disabled.
- All new notebook, migration, prompt, cancellation and renderer workflow tests pass.
- The renderer tests execute the actual HTML and scripts in jsdom with a simulated Electron IPC bridge. Verified initial boot/selectors, theme persistence, context save, capture import, edited note persistence, review-before-save generation, cancelled export messaging, Escape/focus return and failed-save retention. They do **not** establish native dialog focus trapping, audio capture, provider connectivity or visual rendering.
- `npm run pack -- --linux --x64`: unpacked Linux x64 app produced in `dist/linux-unpacked`. Whisper was not bundled, because `CUE_BUNDLE_WHISPER` was not enabled.
- JavaScript syntax checks and `git diff --check` passed.
- Browser preview verification was attempted but this environment blocked both local preview URLs with `ERR_BLOCKED_BY_CLIENT`. No screenshot or native UI verification is claimed.

## Release checks still required

1. Run on macOS and Windows (and supported Linux desktops) with real microphone/system audio permissions, installed Whisper runtime/model and OS credential storage.
2. Verify the light/dark layouts, native Tab containment/Escape/focus return, stop/drain/restart, import and all three export formats on a real desktop. PDF construction is tested for escaping, but native print-to-PDF and save dialogs were not exercised here.
3. Exercise paid/real chat providers, long meetings and failure/retry behavior. Automated tests use provider stubs and no real customer transcript.
4. Verify existing Anker pairing, workspace revocation and transcript upload against a test workspace. No production upload was made.
5. Build/sign/notarize platform-specific installers and publish via Anker’s private release manifest. This work does not publish a signed installer or deploy Anker.

## Deliberate boundaries

Notebook entries are local. The existing explicit Anker sync workflow uploads the original reviewed transcript, not edited notebook notes. There is no automatic meeting upload, note synchronization, new database migration or remote workspace mutation in this change. Exports are ordinary unencrypted files chosen by the user. Meeting-reference settings remain plaintext locally and are sent to the selected chat provider when used; notebook and secret stores use OS-backed encryption.
