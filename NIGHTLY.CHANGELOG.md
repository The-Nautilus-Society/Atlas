# Changelog

Nightly builds. Stable releases are tracked in [CHANGELOG.md](./CHANGELOG.md).
Sections run back to 0.9.0-nightly.325; the 0.1.0 nightlies before that are kept
in [LEGACY.CHANGELOG.md](./LEGACY.CHANGELOG.md). From 0.9.14 a build is named for
the release it heads to; earlier labels mix the cycle and the candidate, as
[legacy-tag-history.md](./legacy-tag-history.md) records.

## Unreleased

- Browser extension 1.2.7: apply the active Atlas theme's colors to the inline thread buttons, the download status card, the link-selection highlight and the extension popup, not only the optional floating panel, and refresh them when the forum tab becomes visible again. Download in Atlas now accepts F95Zone's `/dl/` bot-gate links and resolves them through the same visible resolver the desktop client uses; mirrors on hosts Atlas cannot download (for example MixDrop) now say so explicitly (#660, #662).

- Creator highlights have a directly accessible settings gear with global remembered visibility, automatic or one-to-three preview columns, and an option to fill available vertical space with a larger bounded preview selection. Auto favors two larger columns, adapts to narrow windows, and hiding highlights releases the full title-grid width without requesting preview metadata (#646).

- Creator pages use larger responsive title cards and a bounded mix of cached preview highlights from the creator's titles, beside the library on wider windows. Creator membership is cached per database revision; only matching game paths are validated. Creator Settings lists accessible source credits with instant filtering, sorting, and a virtualized list. Bundled spelling suggestions require an exact mapped title and explicit review; no identities are merged automatically (#646).

- Browser extension 1.2.6: select a supported mirror directly from a game thread using Download in Atlas, with confirmation only after the real queue row exists; compact AtlasDB refresh icon, consistent action sizing on both forums, and separate active-theme sync for the floating panel (#662).

- Browser extension 1.2.5: safely reload outdated unpacked extensions after a paired Atlas version check, and style Open in Atlas and the optional maintainer Refresh as one coordinated toolbar group at the left of the thread actions on both F95Zone and LewdCorner (#660). Optional theme-colored fixed bottom-right thread actions panel. Reload 1.2.5 once to enable future automatic reloads; existing forum tabs are not force-refreshed.

- Install an exact signed update from the changelog with a single explicit Install & restart click; close the changelog while the main updater shows progress, preserving validation, cold backup and restart safeguards (#630).

- Browser extension 1.2.4: place Open in Atlas in the real thread toolbar beside the official library action, even when the header action area is empty, with the optional maintainer refresh action alongside it (#514).

- Add an opt-in Contains operator for text metadata rules, retaining existing exact matches and verified censorship requirements (#657).

- Find named catalog mods throughout the original F95 post, keep multiple source links per title, and refresh links independently of manual URLs and installed tracking.
- Use direct, neutral definitions in the bundled tag glossary instead of content-warning labels.
- Display all filtered tags in one scrollable Settings list, with alphabetical, instance-count and personal-rating sorting (#657).

- Mute embedded download and thread-fetch windows before they load, so queued downloads do not play provider-page sounds. Download progress and any manual browser handoff remain visible (#655).

- Prepare the Atlas GitHub Pages showcase: feature overview, genuine reviewed native sample-library captures, theme examples, and verified Stable/Nightly download cards. Automatic refresh follows official releases after the site is promoted to main (#647).

- Browser extension 1.2.3: recognize the full official forum library button label, place Open in Atlas directly beside it, and use a distinct high-contrast style. The opt-in hide setting remains reversible (#514).

- Add opt-in metadata tag rules in Tags settings: combine exact metadata conditions with AND/OR, review affected unique Library and Browse titles before saving, and display generated tags separately from manual/source tags. Rules are reversible and inferred storefront content ratings do not count as verified censorship (#637).
- Keep the metadata rule save confirmation visible when the same revision completes its index refresh.

- Add a Wishlist Download Queue under Queues to review uninstalled wishlisted titles with the existing floating mirror chooser, skipping installed, already queued or inaccessible titles. Wishlist flags remain until successful installation, including matched provider aliases.
- Place recommendation weight controls first (left on wide windows, above on narrow windows) and the live preview second (#632).

- Collect recognized creator-account links from explicitly labeled developer fields during existing authenticated F95/LC thread refreshes. Review source/thread provenance and confirm links before displaying them as creator links; title/product/download/forum links are excluded. No additional provider requests.

- Add a dedicated creator page from the title developer name, separating physically installed games from owned-but-uninstalled and other accessible catalog titles. Use exact source credits or confirmed identities rather than name guesses.

- Add a Creators settings page for explicit same-source or cross-provider aliases, stable identity leaders, title-specific homonym exceptions, manual merge and undo. Creator display, search, Same Creator and recommendations use confirmed identities while raw provider and local credits stay unchanged. Publisher credits stay separate.

- Improve F95 artwork processing: correct legacy AVIF filename extensions using validated local bytes, preserve native animated WebP and convert animated GIFs only when smaller and verified lossless. Stop safely during scan or refresh; retain original files on interrupted or failed replacement.

- Add a dedicated Tags settings page with searchable canonical tag identities, source-scoped aliases, crown-selected personal leader spelling, reusable tag descriptions and ratings/favorites. Reviewed exact defaults and separate size categories use a local read-only baseline; preview semantic changes, choose conflicting preferences explicitly and undo without rewriting provider tags or discarding personal notes. Catalog, library filters/search and recommendations share normalized identities; a display-only leader change does not rebuild the tag index (#636).

- Preserve source-discovered-only mod associations when editing global metadata with an empty title-specific link; attaching, marking installed, adding a title-specific URL and clearing an existing link retain their independent behavior (#614).

- Add ten clarified provider tag definitions and improve nine existing factual glossary explanations without merging tag identities or changing personal descriptions (#601 follow-up).

- Bundle an Atlas-authored glossary of reviewed provider tags. Detail tag tooltips and tag-preference settings show these definitions by default; personal descriptions take precedence and can be reset without clearing favorite/rating preferences. Defaults are never written to the user database; unresolved tags remain undefined (#601 follow-up).

- Open in Atlas from the paired extension popup or a separate forum thread action, using exact local or Browse identities and clear missing-title/connection feedback. The official F95Zone Library button remains visible unless explicitly hidden in extension settings (#514).

- Manage reusable mods in a dedicated searchable Settings > Mods page. Global metadata edits share across titles, without changing their individual URLs or installed-version tracking (#614 follow-up).

- Search the reusable mod catalog in Add mod and filter local Library titles by a specific mod, linked/listed mods, genuinely installed-version marks, or listings with no installed-version marks (#614 follow-up).

- Mods on the detail page can be marked for any physically installed game version, defaulting to the latest installed build; Properties retains its selected-version scope. Reusable mods support independent global and per-title instructions links without modifying files or previous installation marks (#614 follow-up).

- Split named and decimal Episode changelog releases into individual cards while retaining body notes and comparing only unambiguous version formats (#596).
- Check maintenance before staging an exact changelog update and discard only its unchanged, unscheduled workspace after rejected activation, avoiding repeated large leftover payloads while preserving pending or interrupted updates (#630).
- Keep tag-based Update Queue ranking complete across all linked F95Zone and LewdCorner threads, and release Home’s temporary download-tracking set if the initial list request fails.

- Add per-release Install this version actions in the client changelog for verified newer same-channel Windows x64 releases, including non-latest builds. Confirm the exact release, download its signed package, back up and restart with the existing safe updater; archived releases and unverified downgrades remain unavailable (#630).

- Scroll fitted Preview panels from their empty grid gaps and background as well as their thumbnails, while preserving normal detail-page scrolling outside the panel.

- Keep the visual Update Queue chooser compact, with title details still visible and clickable alongside the floating panel; the ordinary single-title download dialog is unchanged (#628).
- Cleanup Review remembers the optional artwork-deletion checkbox for the active queue, with Enter to confirm the focused dialog and Escape to cancel, still requiring explicit confirmation per title. Show combined installed storage from physically present, deduplicated version folders, clearly marking unknown or partial cached sizes (#623 follow-up).

- Update Queue and Update all games now prepare an authoritative full-library snapshot independently of gallery filters or library startup loading; the settings preview uses the same rank and eligibility (#628, #632).

- Preview the top eligible titles while editing draft recommendation weights, without changing saved preferences, Browse rankings or queue history. Add a separate Cleanup priority for On Hold releases (distinct from personal playstate) (#632).

- Validate physical installed versions before counting or ordering the Update Queue, including an older real installation when a newer saved path is missing (#628).

- Add global favorite tags, signed personal ratings and optional descriptions in Recommendations or from a detail tag’s right-click menu; explicit tag preferences are a bounded editable Discovery/Browse weight, never a blacklist, and Related Titles retains objective similarity (#601).

- Add a visual Update Queue from Queues and Update all games: review each title on its normal detail page with a docked mirror chooser, previous/skip navigation and editable personal-priority presets with rated/favorite tags as final default tie-break. Existing downloads require explicit selection; leaving the queue restores the previous view (#628).

- Open Home from the Atlas logo instead of a separate navigation button, polish the dashboard with responsive compact statistics and a measured live download-speed graph, fill incoming-title rows with additional genuine recommendations, and remember the incoming recommendation preset independently across restarts (#631).

- Bulk F95 changelog refresh now fetches missing checks only by default, including cached empty checks in the skipped count. Right-click Force check all re-fetches every linked thread; automatic new-version and per-title refreshes still work as before (#596).

- Add an optional Mods detail panel and a collapsed Mods section in Properties > Versions with reusable global mod IDs, shared types and links, and explicit per-installed-version mod version and notes. Discover named mod thread listings from existing authenticated F95 thread snapshots without extra requests; discovery never implies installation. Removing tracking never removes mod files (#614).

- Add an explicit Delete Title and Game Files button to Cleanup Review, reusing the existing confirmation and safe deletion flow. A confirmed successful deletion advances to the next title and records a separate queue outcome; cancellation or failure leaves the current title in place (#623 follow-up).

- Add opt-in Show full description and adaptive Preview thumbnail columns to fill useful spare neighboring height, respecting finite width caps, mixed-media order, and existing fit-height behavior (#626).

- Include the split-action theme dependency in the packaged maintenance/update splash so native cold upgrades can load their saved theme (#624).

- Add a separate Home dashboard with compact library and locally synced catalog snapshots, collapsible source and volume breakdowns, durable session/day/week/month/year activity and queue outcomes, and a recent incoming-title panel ranked by recommendation presets. Historical activity is never invented; existing detail/Library layouts are unchanged (#624).

- Add a permanent Queues menu in both navigation layouts with direct Discovery preset selection, unfinished installed Play Queue presets, and a safe Cleanup Review queue for ranking local titles by storage, personal taste, progress and weak optional source signals. Edit and save all mode-specific weights in Recommendations; no automatic deletes. Record queue activity locally, separating requested downloads, verified transfers and confirmed installs for the upcoming Home dashboard (#623).

- Add a Recommendations settings tab with editable, reusable weight presets for Browse and Discovery Queue. Favorites First, Highly Rated, Close Matches, Fresh Finds and the original Balanced order are built in; custom weights can be saved, reset or renamed by saving a new preset (#588).

- Add a same-creator icon to matching cards in the combined Related Titles panel (#606).

- Let fitted detail panels expand naturally when no visible full-width panel follows, including Discovery Queue and titles without related matches (#606).

- Add an optional Show all tags setting to the Tags panel, preserving compact mode by default (#606).
- Fill the last wrapping Related Titles row with additional ranked matches when available, adapting to the column width without changing horizontal/vertical list limits (#606, #588).

- Add an opt-in per-panel height setting in the detail layout editor: fit to neighboring column panels, scroll overflowing content, and bring the next full-width row up without changing panel placement or width (#606).

- Fix the global New to me filter across combined, tabbed, and split Related Titles: exclude acquired library records (including owned but uninstalled Steam titles) and wishlist aliases before ranking, with a persistent, clearly labelled pill switch (#606, #588).

- Add an optional combined Related Titles list that displays same-creator titles first and similar titles afterward in the same panel; retain tabbed and separate-panel modes, individual display preferences, and the New to me filter for similar titles (#606, #588).

- Fix detail panel settings dropdowns so selected values and native option lists use theme foreground and background colors (#606).
- Hide unavailable portrait covers and empty descriptions outside the layout editor, without losing their saved positions; collapse columns that have no visible content (#606).
- Enable or disable individual detail panels in the existing editor; add disabled panels back from a filtered dropdown without losing positions, panel settings, or column widths (#606).
- Add independent Show videos and Show cover options to Previews, with videos first, screenshots next and portrait covers last, using the same responsive thumbnail maximum. Navigate the combined media in both directions in the viewer while retaining standalone panels as optional (#606).
- Recognize date-based, episode-range and special release changelog headings, including Final and Epilogue, as individual cards while retaining uncertain notes and version filters (#596).

- Introduce a shared animated Play/Update control with independent click targets, compact Play when no update is available, and consistent Running/Launching + Update states (#606).
- Add a Play / Update tab to Theme Builder with ten built-in presets, including Vertical Spring (default), motion-free Vertical 90° and Classic Split, adjustable spring/rotation/label geometry and colors, theme-matched divider and dropdown, and reusable custom presets saved with the theme (#606).
- Close the quick version selector two seconds after the pointer leaves, while preserving keyboard navigation and the larger version overlay (#606).

- Move About and its community links, license notices, and tour into an About tab in the client changelog; click the version number to open it. Remove the separate header information button (#606).

- Add a New to me toggle on Similar Titles that excludes installed and wishlisted games before ranking, making room for genuinely new suggestions (#588).

- Make preview and related-banner thumbnail widths responsive maximums, separate Same Creator and Similar Titles into independently movable panels with their own matching size presets and vertical scrolling, and move pencil controls below panel content (#606, #588).

- Redesign title detail controls with compact online and personal ratings, bundled offline provider favicons with dark contrast tiles and a viewport-sized links overflow in the banner, and a single hoverable icon per provider with precise links and DLC parents, and an advanced action menu; retain the existing layout editor (#606).
- Add movable description and portrait-cover panels, compact tags, a Details field whitelist, and editor-only panel heading and preview thumbnail width options (#606).
- Select installed and owned uninstalled Steam versions from the Play dropdown or a scrollable overlay for six or more versions; retain Download Version and Manual Install and move Steam actions to each version; selecting an uninstalled Steam season installs its exact app rather than playing another season (#606).
- Refresh saved F95 thread changelogs in the background when a genuinely new title update is detected, using the existing rate limits and cancellation (#596).
- Split saved season/chapter/episode changelog versions into individual cards, improve toggle interaction, and initially expand up to five cards that fit the available space (#596).

- Open saved F95 title changelogs from a dedicated detail-action button in a release-history overlay with collapsible version cards, with filters for changes since the installed or last-played version, without refetching cached changes (#596).

- Ignore online rating averages in Recommended Browse and Discovery because the catalog lacks reliable vote counts; keep personal favorites and ratings dominant and use likes only as a small, diminishing popularity bonus starting at three likes. Refresh old ranking scores automatically without changing online rating display, sorting or filters (#586).

- Prioritize coherent matches to favorite titles (even unrated favorites) in Recommended Browse and Discovery; keep weaker library/wishlist signals and give source review quality more meaningful weight. Refresh prior score generations automatically without changing Similar Titles (#586, #603).

- Enable verified return from authenticated developer-only Windows test origins to a compatible official Nightly or Stable; keep test packages off the public update feed (#600).

- Add a persistent, privacy-conscious notification history and unread Windows taskbar indicator (#593). Inspired by [adzzse/Atlas](https://github.com/adzzse/Atlas).
- Add configurable global Browse exclusions without changing the synced catalog (#594), inspired by adzzse.
- Allow opting collections out of the main Library gallery while keeping their titles available in the collection itself (#590, Stage 1), inspired by adzzse.
- Cache F95 changelogs locally and refresh them with a cancellable, rate-limited background task (#596), inspired by adzzse.
- Choose the exact runnable installed version from the Play picker and context menu (#595, Stage 1), inspired by adzzse.
- Add read-only Client Check diagnostics, conservative generated-cache estimates and cancellation (#591, Stage 1), inspired by adzzse.
- Optional Recommended for you sort in Browse and Discovery uses a shared, compact daily score cache, local tag/creator affinities, stronger favorites and personal ratings, gentle blacklist feedback, bounded community quality and newest-release bonuses, plus faster queued navigation (#586, #603).

- Detail pages show other titles from the same creator or similar tags in a faster, movable detail-grid panel with banner sizing, horizontal/wrapping views, optional split rows and Back to the parent title (#588).

- Move ordinary detail-gallery position into a compact counter beside Back, keeping Left/Right keyboard navigation and leaving Discovery Queue actions intact (#587).

- Fix Navigate Back so a mapped middle mouse click, side button or keyboard shortcut closes the preview viewer before a second action leaves the title (#583).

- Review unseen titles in a Discovery Queue using the existing Detail page with explicit Wishlist, Download, Skip and Blacklist decisions (#579).

- Navigate adjacent titles from the original filtered Library, Browse, Wishlist or Favorites result in detail view with Left/Right arrow keys (#569).

- Show a distinct Original Name beneath the title or logo on game detail pages (#580).

- Browse Quick Filters distinguish actual installed titles, uninstalled titles and Discovery (not in your library or wishlist); filter installed titles with updates available, using live local versions and matching counts (#354).
- Browse reuses recent install-path checks while scrolling and filtering large libraries, and avoids checking an executable's existing parent folder again (#354).

- Fix a white Settings window caused by production minification of the update action label. Test the actual compiled Settings renderer before publishing each package (#567).

- Prune older authenticated runtime manifest cache pairs after a successful update; retain the installed version and latest rollback inventory, and leave unknown or incomplete files alone (#567).

- Remove the duplicate Windows update confirmation: the explicit install button now says it will back up and restart. The cold backup splash uses your saved Atlas theme and last window position; new backup histories retain five verified backups by default (#567).

- Version-only signed updater verification release for actual Stable and Nightly client transitions (#567).

- Enable signed per-installation Windows ZIP updates for writable installs, with cold verified library backup, restart health checks and rollback safeguards. Support Stable and Nightly switching and direct upgrades without NSIS. Older clients need a one-time manual bridge; protected installations can migrate to a writable directory or continue manual updates (#561, #567).

- Prepare Stable publication of the Windows manual ZIP with mandatory Atlas Ed25519 signature/inventory and immutable version tags. Windows and Linux publish ready platform manifests independently; live Windows installer activation stays disabled. Stable signing environment and explicit version promotion are still required (#507, #567).

- Correct Atlas application and repository identity for The Nautilus Society while preserving the existing Windows installer registration, portable library storage and Firefox add-on identity. Existing taskbar pins may need to be recreated.

- Publish each complete Nightly platform independently, uploading and verifying packages before exposing that platform's manifest. If the latest release is incomplete for this OS, look for the newest ready package on the chosen channel (#507).

- Add Settings > Database backup controls for manual backup on next startup, backup history, configurable retention and verified database-only restore with a mandatory rollback backup (#319).

- Add opt-in Ed25519 signing for Windows staged-update packages, verifying the archive and complete runtime inventory before publication. A dedicated Atlas signing key and native activation testing are still required (#567).

- Windows: temporarily require a manual ZIP update to protect separate Atlas installations. The legacy installer update path is refused before removing another installation; signed staged replacement is under development (#561, #567).

- Add a cold maintenance-mode private rollback archive with verified raw library database and configuration; use `--atlas-library-backup` while Atlas is closed. Settings, automatic retention and live restore integration remain under development (#319).

- Share trusted launch dispatch, destructive title confirmations and Steam artwork matching rules; make SQLite test setup deterministic (#562, #563, #565, #566).

- Remove eight unused interface components and obsolete code in the renderer and Electron processes.

- Count folder setup toward the two-download limit and show a retryable failure if Atlas cannot prepare the download folder (#551).

- Keep each imported GOG version's product ID and use Galaxy when the scanner offers Launch via GOG without an executable (#552, #553).

- Keep the current Library filter after startup repairs and ignore late responses from earlier searches (#554, #555). Apply Wishlist filters using linked Library versions (#556).

- Preserve collection memberships when merging duplicate titles (#557) and keep the previous settings if a save fails (#558).

- Keep retained archives when removing completed downloads from the list (#547) and use manually selected files without deleting them on retry (#548).

- Preserve local versions when checking whether a mapped Steam game has finished installing (#549).

- Keep the left filter overlay clear of the navigation rail and use the theme accent for the selected top navigation label (#177).

- Restore the last-used Library, Browse and Wishlist filters when switching views in the same window (#151).

- Find Library titles with mixed version playstates under each matching filter (#245).

- Prevent the same link from being added twice to the active download queue (#313).

- Configure a Windows launcher and arguments per title under Properties → Versions, including Locale Emulator for translated games.
- Open a manually mapped F95 thread from the Detail Website button when the title has no stored website (#235).

- Clear the navigation button glow after using Settings or Updates (#228).

- Refresh previews for all mapped Steam seasons, including seasons whose metadata has never been cached (#222).

- Skip Steam trailer manifests when choosing a screenshot to replace a failed banner (#206).

- Resolve Steam library logos from app-info when the store omits the logo and the usual CDN filenames are missing (#275).

- Fetch missing Steam artwork metadata when saving a manual mapping in Download mode (#84).

- Restore the saved version when reopening a Library title from a stale tile (#215).

- Keep downloaded animated GIF banners and previews in their original format to avoid a slow conversion (#229).

- Speed up Update Matches in large importer scans by batching progress updates (#114).

- Avoid listing downloaded screenshots twice when older preview rows lack their source URLs (#415).

- Sort Wishlist titles by current likes, community ratings, and thread updates. Show sort options that apply to saved titles (#336).

- Open the Library detail from Wishlist when a saved entry matches a local title (#336).

- Show the poster for the selected Steam version in the About panel (#307).

- Use the mapped Steam game for screenshot downloads when the catalog still links a different app (#223).

- **Browse (#465)** The date slider counts today as the first day and displays the selected range consistently across time zones and daylight-saving changes.

- **Bulk import (#230)** Compact archive versions use the matched catalog label when their release digits agree, keeping older builds distinct.

- **Extension (#513)** Open Atlas on a forum thread now opens the matching Library or Browse title, including when launching Atlas on Windows.

- **Updates (#411)** A title installed at v0.08 or v0.08 Demo now shows an available update to v0.1.

- **Steam (#303)** Installing a second Steam version now updates its own library path so it can be launched.

- **Imports (#305)** Dropping a Windows game EXE into Browse or a local title also copies its sibling files and folders.

- Import Steam seasons with a shared, unambiguous F95 thread under the existing title and keep the Steam app ID on each version (#224).

- Keep the next queued install prompt open when the previous install finishes.

- Record download completion, install prompt waits and extraction stages in the application log.

- Navigate back with middle click and record mouse shortcuts by name (#520).
- **Imports (#230)** Recognize zero-major versions such as 0-6-7 and v2-0.43 in filenames. Match a compact build such as v0331 to a catalog label only when the digits agree.
- **Browse (#231)** Installing a local game from Browse now fetches missing artwork in Download mode.
- **Properties (#289)** Show readable release dates in the source preview and reset confirmation.
- **Imports (#413)** Password-protected archives now prompt for a password. Retry or cancel without leaving the archive locked.
- **Scanner (#155)** Manually resized columns retain their widths when the scanner reopens.
- Resolve pixeldrain.net share links and flag HTML responses before installation.
- Show Gofile direct-file shares in the update dialog.
- Preserve search between Library and Browse (#196), let banner layouts control the install-state badge and its colors (#346), and apply compatible saved sort orders in Browse (#352).

- **Linux (#523)** Set global Wine/Proton runner and managed-prefix defaults in Settings > Emulators, discover versions from chosen folders, and override them per title. Existing emulator mappings, native launches and previously created prefixes are retained.

- **Library (#424)** Prevent new titles from reusing deleted game IDs or pre-existing artwork folders. Title removal and deletion offer an unchecked option to remove leftover artwork, while retaining folders still referenced by other titles.

- **Linux (#523)** Per-title native, Wine and Proton launch profiles are available from the Play dropdown, with persistent prefixes, arguments, working directory and optional Gamescope. The existing emulator setup and Automatic launch behavior remain unchanged.

- **Navigation (#92)** Leaving a game page with Back, Esc or Backspace returns to the Library or Browse grid it was opened from, with its sort, saved filter and scroll position as they were. Back no longer steps through every title opened in a row first; mouse Back and Ctrl+Left still go one page at a time.

- **Database (#519)** Windows artwork repair avoids leaving its own image handles open while deleting a successfully replaced original, and reports why any old copies were retained. Previously retained files are not removed automatically.

- **Database (#519)** Bulk artwork repair restores a missing mapped F95 file only if F95 is the preferred available source for that cover or screenshot. It keeps the original filename stem and uses the downloaded format.

- **Database (#519)** Bulk F95 artwork repair can upgrade existing F95 files, but only adds screenshots when F95 is the preferred available screenshot source. Covers are not imported as screenshots. Locked old files get one safe removal retry.

- **Media (#519)** Directly mapped F95 titles use their current AtlasDB artwork in normal refreshes and imports. Wishlist F95 artwork follows the synced catalog without overriding another provider’s saved art.

- **Database (#519)** F95 artwork repair now uses the synced AtlasDB artwork list used by normal media downloads, without opening each forum thread. Sync AtlasDB before checking for newly cataloged artwork.

- **Database (#519)** Bulk F95 artwork repair checks saved AVIF and GIF attachments before fetching, skips byte-identical copies, and remembers the forum’s screenshot order without overriding custom sorting.

- **Database (#519)** F95Zone artwork repair skips lightbox thumbnails and low-resolution copies, keeps higher-resolution originals, and shows why a refresh stopped early.

- **Database** F95Zone artwork repair uses Atlas’s browser session and offers a single window for user verification if the site asks.

- **Database** F95Zone artwork repair reuses format results from the last 24 hours for unchanged files, including when a previous run was blocked by sign-in. Progress and results survive navigating away from Database settings.

- **Database** Asset Processing distinguishes a read-only format scan from repair and shows progress through saved artwork and the refresh queue.

- **Updates (#34)** The in-app changelog shows one card per published release, with a date, channel, installed badge, GitHub link, and a filter for notes from the installed version onward.

- **Database** Asset Processing audits local F95Zone images, refreshes artwork for Library and Wishlist titles, and keeps each old image until a verified original AVIF is saved. Newly found artwork is added without scanning Browse.

- **Updates (#34)** The version opens the in-app changelog, right-click checks for updates, and middle-click opens the installed release. The header update box offers an Update button and What’s New since the installed build.

- **Filters (#92)** Library, Browse, Wishlist, and Favorites remember their default sort and direction. Save tags and other criteria as the view default without changing saved presets.

- **Importer (#207)** The Scan Scheme list has a JDownloader 2 preset for F95 package names such as `Completed - Title [v1.0] [Creator]`.
- **Library (#206)** When a banner fails to load (common on LewdCorner), the tile shows the game's first preview instead of staying empty.
- **Theme (#261)** A translucent banner side panel now shows the page behind it instead of a dark box.
- **Filters (#149)** The multiple-installed-versions filter takes a number, so you can show games with at least 3 installed versions.
- **Filters (#111)** Quick Filters can hide favorites and hide games with updates available.
- **Filters (#348)** A new Version Source section filters the Library by where installed versions came from: local import, Steam, GOG or itch.io. Each source can be included or excluded.
- **Game details (#197)** Update / Import Files has a Use latest version checkbox that files the import under the catalog's latest version string.
- **Game details (#259)** Add Version in the Versions tab can delete the source archive after import.
- **Media (#84)** In Download mode, linking a title to an Atlas entry or saving its manual ids now downloads, in the background, any art the new link brings that is not stored yet.
- **Database (#232)** After a full snapshot from the server is applied, older update files in the updates folder are deleted.

- **Media (#244)** F95 artwork downloads keep the original AVIF, JPEG, PNG, WebP, or GIF bytes at full size, using the detected format rather than the URL's suffix. Existing cached files still work. Other providers keep the existing resize policy.
- **Media (#275)** Steam logos use the current library logo from the Steam store API, so newer titles no longer get a broken logo.png link.
- **Search (#192, #226)** Underscores and dashes in a search split it into words, so `Temptations_of_Love` finds Temptations of Love in Library and Browse. A leading dash still excludes.
- **Search (#400)** In the tag filter, tags that start with what you type are listed first, so "male" lists male tags before female ones.
- **Browse (#196)** Your search text is kept when switching from the Library to Browse.
- **Navigation (#148)** Escape or Backspace on the Library, Browse or Wishlist grid clears the filters when no text field is focused.
- **Importer (#119)** Shift+click to select a range of scan rows no longer highlights the text between them.
- **Imports (#254)** Executables inside a `__MACOSX` folder or macOS `._` metadata files are no longer picked as the game's launcher.
- **Theme (#228)** Button glow now shows for keyboard focus only, so a clicked button no longer keeps glowing after the window it opened closes.
- **Linux (#362)** On desktops Chromium does not recognise (Hyprland, Sway, i3), Atlas asks for the system keyring through libsecret, so accounts can be saved.

- **Accounts (#496)** A LewdCorner shop page with no rank cards (an expired session or changed markup) is now treated as inconclusive instead of caching the account as Free for 30 days.
- **Downloads (#497)** The watch folder no longer hands a file that another queue item is already writing to a waiting item.
- **Downloads (#498)** Closing the update dialog while a mirror resolves no longer queues that download or advances an Update all run.
- **Browse (#499)** A catalog sync now records Steam app and DLC links for the titles it touched, and hides the matching standalone Steam tile. When a sync removes a title, Atlas rebuilds the catalog index in the background so linked store entries get their own tiles back.
- **Browse (#500)** A catalog index rebuild that overlaps a sync no longer skips titles or reports the index as ready when the sync marked it stale.

- **Importer (#501)** Hide Matches now clears hidden selections so Delete and wishlist changes only affect visible rows.
- **Game details (#502)** Leaving Media or closing game details now releases the associated progress listeners.
- **Browse (#503)** Changing searches or filters keeps late errors from the old search out of the new results and avoids duplicate page requests.
- **Library (#505)** Removed an unused delete command that could leave related records behind.

- **Library edits (#487)** Editing a game or marking it as a favorite now waits for ongoing database transactions so a rollback cannot silently discard the edit.
- **Imports (#490, #491)** Atlas keeps nested replacement files and skips moving folders onto or into themselves.
- **Storage (#492, #493)** Failed startup table copies roll back, and settings are saved by replacing the file only after a successful write.
- **Local files (#494, #495, #504)** Open Folder reveals files safely, local artwork requests stay under the image directory, and pasted image downloads validate the game ID, protocol, size and image format.

- **Downloads (#486)** Atlas checks host filenames and saved paths before writing, resuming or cleaning up downloads.
- **Database (#487)** Tag edits, deletions, repairs, season merges, store scans and preview changes now take turns with catalog updates. A failed game deletion keeps the media files intact.
- **Imports (#488, #489)** A failed 7-Zip lookup no longer blocks later imports. Folder matching keeps sequel numbers and years in titles when a version follows.

- **changed**: Atlas now publishes and checks for updates directly at The Nautilus Society. The installed app identity and data paths are unchanged.

- **fix**: The packaged app could not read its own update repository. electron-builder strips the `build` field from the package.json inside `app.asar`, so the value was only ever present in dev; packaged builds silently fell back to `app-update.yml`. It now ships in `build.extraMetadata.atlasRepo`, which survives packaging, and `npm run check` fails if that drifts from `build.publish`.

- **changed**: The update feed is now derived from `package.json`'s `build.publish` instead of a hardcoded owner/repo in `electron/main.js`. The two were independent copies, so they could disagree and leave the app checking a repository nothing was published to. Atlas now updates from `CuddleBear92/Atlas`.
- **feat**: New "What's New" modal, shown once after Atlas updates to a version the developer wrote release notes for. Notes live in `release-notes.json`; a version with no entry shows nothing, which is the default. Settings > Interface has a "Show release notes after an update" toggle, and past notes stay reachable from About.


## 0.9.16-nightly.528

- **fix(ui)**: the Add Game menu opens upward from the side rail and stays on screen.


## 0.9.16-nightly.527

- **feat(settings)**: "Show Games+ content" on the LewdCorner login in Settings > Accounts (switchable for Plus accounts, off by default: Games+ and AI+ are opt-in). Games+ content needs a signed-in Plus account with it on. Otherwise games+ titles are hidden from Browse, their links are refused before the thread is fetched, and no games+ LewdCorner image is loaded: streamed requests are cancelled at the network layer unless the URL is known Free-thread art, image downloads are refused, and earlier downloads on disk are not served. Turning access off refreshes open windows' lists (no reload, no cache wipe); a re-login re-checks the tier first. lewdcorner.com requests from the app are paced to 4 at a time, 100 ms apart, so a Browse page of LC titles no longer fires every image at once. Images Chromium already has cached skip that queue (the network hook runs before the cache, so cached images used to crawl back in like fresh downloads); cache hits are counted in the lc-traffic log as servedFromCache. lewdcorner.com request counts are written to atlas.log once a minute (lc-traffic).
- **feat(browse)**: a title also listed on F95, Steam or GOG stays in Browse without Games+ access, even when its LewdCorner thread is Games+: the setting is about LewdCorner content, not those listings. Its LewdCorner side is withheld: no LC art, thread link, tags, rating or dates, no LewdCorner tab in the download dialog, and the LewdCorner source filter shows only Free threads. No catalog index rebuild.
- **feat(accounts)**: optional LewdCorner API key under the LewdCorner login in Settings > Accounts, with a "Get an API key" link while none is saved and a "Clear key" button once one is. The key is checked against LewdCorner before it is saved and stored encrypted. With a key, Plus access comes from LewdCorner's own `can_view_plus` answer (which counts Plus bought with forum points) instead of scraping forum pages: one call at startup, at most hourly, backing off on a 429. A key works without the forum login for the Plus check, but the API has no download links and does not open the forum attachments AtlasDB lists as LC art, so images and download links still need the LewdCorner login; the card says so. The key is only ever sent to lu-api.

## 0.9.16-nightly.526

- **feat(downloads)**: newest-first queue, collapsible sections and drag reorder.
- **feat(shortcuts)**: configurable bindings with defaults for views, search, sidebars and Settings.
- **feat(navigation)**: Back and Forward view history, plus a Downloads view in the side rail.
- **changed(navigation)**: reordered side rail, sticky active bar and 300px game list.
- **feat(shortcuts)**: Settings shortcuts switch tabs in an open Settings window.
- **feat(settings)**: game list and filter sidebar visibility persist across views and restarts.
- **changed(themes)**: accent strip follows the active theme's setting.
- **fix(media)**: show all linked Steam trailers and merge season previews on installed titles.
- **revert(media)**: games+ titles are no longer blocked. Their media, links and catalog listings are back, gated only by the LewdCorner account tier check (VIP sees games+, others see Free threads).
- **changed(edit)**: Allow edit external links in Game Details as well as Edit Details -> Mappings 
- **feat(media)**: revise media upload panel UI in Media Tab & support batch upload urls
- **feat(media)**: support paste from clipboard media upload & its shortcut

## 0.9.15-nightly.525

- **changed**: The "Release Date" sort and the "Recently released" saved filter are replaced by a single "New Releases" sort in Browse and Library. It orders titles by when they appeared in the Atlas catalog, which doesn't get rewritten.
- **feat**: New "Only new tiles" filter in the sidebar (Browse and Library):
  - **Since last startup**: titles that entered the catalog since you last opened the client
  - **Since last tracked**: titles that entered the catalog since you last pressed "Clear last tracked"
- **feat**: After a full catalog update, the game index rebuilds in the background and the library refreshes when it finishes, instead of waiting for the next launch.
- **feat**: Settings > Database shows the index rebuilding state while a background rebuild is running, and the Rebuild button stays disabled until it finishes.
- **fix**: A failed background index rebuild no longer leaves Browse stuck on the "building" state; the progress UI clears and the index stays stale for the next launch.
- **fix**: Schema setup no longer aborts the whole process when a single index statement fails.

## 0.9.15-nightly.524

- **fix**: F95 captcha detection now looks for the hCaptcha container the gate page owns. The old check read inside hCaptcha's iframe, which a page script cannot reach. It never fired.
- **fix**: after the resolver hands the window over for a captcha, a failed-check reload no longer restarts the auto-clicking, and the resolver window no longer opens a DevTools console over the page.
- **feat**: New "Do not auto-resolve masked link" toggle in Settings > Accounts, right below "Do not hide resolve window". When on, the resolver opens the window and leaves every click to you, with a 5-minute window to finish.

## 0.9.15-nightly.523

- **fix**: F95 download gate no longer auto-clicks when a captcha is present. The window opens so you can solve it, with a 5-minute window to do so.

## 0.9.15-nightly.522

- **feat**: New "Do not hide resolve window" toggle in Settings > Accounts. When on, the resolve window stays open so you can watch it and step in if it stalls.
- **changed**: Stuck link resolves now time out in 2 minutes instead of 5.

## 0.9.15-nightly.521
- **enhancement**: improve LewdCorner account membership checking stability.

## 0.9.15-nightly.520

- **fix**: LewdCorner account check regex change due to site change (#474).

## 0.9.15-nightly.519

- **fix**: F95 or LewdCorner previews now display correctly in Download mode when F95/LC is set as the priority source. We previously add a new table for f95zone/LC screens for both Stream and Download modes (seem to be empty), but only Stream mode had a fallback to the old screen data when the new data is empty — Download mode does not and will fail f95/LC and fallback to Steam instead -> this change will fix this behavior (#467).
- **fix**: LewdCorner account check regex change due to site change (#469).


## 0.9.15-nightly.518

- **fix**: The date range slider in Browse mode now filters results — the `custom` range was silently ignored. Add fallback options for date filters and sorts to match catalog index's fallback chains to correct ordering (#465).
- **fix**: Deleting a game now removes its rows from the download queue, collection, sort, GOG mapping, and media cache tables, and the startup sweep and database audit cover those tables too. The Downloads view is notified on both delete paths (#424).
- **fix**: Deleting a game or version no longer steals keyboard focus from the window. Confirm and alert dialogs on the detail page now use Atlas style instead of native, and the delete runs in the background (#216).

## 0.9.12-nightly.517

- **changed**: Cloudflare handling (part 4): the download resolve window no longer appears while the page is still making progress. It stays hidden through a Cloudflare challenge that clears on its own and through the `/dl/` countdown, and appears only after about 4 seconds with no progress.
  - The hidden window is no longer throttled like a background tab, which could freeze F95's own scripts.
  - A funding or social page opened from a shown window is no longer accepted as the resolved link.
- **changed**: Update dialog: a game linked to only one site now shows its source tab, which carries the fetched version.

## 0.9.12-nightly.516

- **fix**: Serve banner previews in the order custom, downloaded, remote, and probe the image path so an invalid one is skipped.
- **feat**: Add a Metadata setting that clears the web image cache, for images cached from a transient 404.

## 0.9.12-nightly.515

- **chore**: Add debug logs for Cloudflare and masked-resolve handling in the downloader popup, sent to the devtools console.

## 0.9.12-nightly.514

- **changed**: When both sources hit a challenge, the F95 and LewdCorner fallback windows now run in parallel, and each tab fetches its own version instead of sharing the single latest version.
  - LewdCorner parsing: handle LC entries where a `<b></b>` wraps the entire Downloads section.
  - F95 and LewdCorner parsing: add base plus fixture handling for the known templates.
- **fix**: Restore LewdCorner's Plus member check so eligible Plus titles are available again.
- **fix**: Cloudflare handling (part 3): LewdCorner thread links now open the real-browser window on a 403 or challenge page instead of failing outright, and a grant solved during account login carries over to downloads while it is still valid.

## 0.9.12-nightly.513

- **fix**: Update F95 parsing and link fetching for the site's current structure.

## 0.9.12-nightly.512

- **fix**: Follow-up fix for F95 Cloudflare challenges on the non-challenge fetch path, so solved cookies are reused there too.

## 0.9.10-nightly.511

- **changed**: Solved F95 Cloudflare checks are remembered and reused for thread fetches, through the real browser stack instead of a faked user agent.
  - F95 tightened its Cloudflare settings, so this shipped as a hotfix and may be revisited.

## 0.9.10-nightly.510

- **feat**: Version source chips (Steam, GOG, Itch) appear in the Edit Game Details version list for remote games (#345).
- **feat**: Game detail metadata is clickable (#130). Tags, categories, engines and statuses jump to filtered searches, while developers and languages run text searches.
  - A plain click follows the Browse or Library mode set in Settings > Interface; Shift-click switches modes.
- **feat**: Esc exits the game entry page and unfocuses the search bar, filter sidebar search and tag search (#130).
- **fix**: Filter sidebar badge counts reflect all results, including exclusive filters for tags, categories, engines and statuses (#130).
- **fix**: Switching between Browse and Library without the sidebar buttons no longer double-highlights a mode (#130).

## 0.9.10-nightly.509

- **feat**: Original Name is exposed in Edit Game Details and is searchable in library and Browse search (#365).

## 0.9.10-nightly.508

- **fix**: Added a rate limit to the install-time image download, which was hammering the image service, broken in 0.9.10-nightly.507.

## 0.9.10-nightly.507

- **fix**: Installing a game with download mode on now fetches the title's media assets in the background once the install finishes (#421).

## 0.9.10-nightly.506

- **feat**: Choose which browser Atlas opens external links with (#420). Windows and macOS are supported; Linux still needs live testing.

## 0.9.10-nightly.505

- **fix**: Steam-version previews no longer render twice in download mode, and Steam previews, banners, trailers and logos stay inside their own season (#301).

## 0.9.10-nightly.504

- **feat**: LewdCorner is now a download source beside F95, including when the entry does not exist on F95 (#414).
  - Requires an eligible LewdCorner account.

## 0.9.10-nightly.503

- **fix**: Buzzheavier and Mega downloads broke after the Gofile support landed; fixed.

## 0.9.9-nightly.501

- **feat**: Added a Browse blacklist. Titles can be blacklisted from the right-click menu or the detail page, stay hidden across restarts, and are listed in Settings > Blacklist with a Remove button.
- **feat**: Added Gofile as a download host. One-file folders queue directly, multi-file folders show a picker, and free usage needs no login; the rotating token salt is re-fetched automatically.
- **feat**: Atlas detects your LewdCorner membership tier (Standard, Plus or logged out) and filters Browse to what the account allows, rechecking periodically and on re-link.
- **feat**: Importer and Library folder schemes accept `{atlasId}`, so installs can be matched back to AtlasDB on re-import or rebuild.
- **feat**: Clicking a cover in Downloads opens the game entry, and clicking the build label opens the source thread in the browser.
- **changed**: Search in Catalog Browse and Library waits for a pause before filtering, so typing on a large library no longer lags.
- **changed**: Removed the restart popup from the Show debug console toggle; the setting applies to open windows immediately.
- **chore**: DevTools no longer opens automatically in dev mode unless it is enabled in config.

## 0.9.9-nightly.494

- **feat**: Added Date Added sorting and a date filter (last 7, 30, 90 days or a custom range) to the filter sidebar for library and wishlist entries.
- **fix**: Wishlist entries now use `flagged_at` as their Date Added, so uninstalled and wishlisted titles sort and filter correctly.

## 0.9.9-nightly.493

- **fix**: Catalog tag filtering now matches Library exactly: same token rule, and an indexed tag table instead of a substring scan on every click.

## 0.9.9-nightly.492

- **chore**: Raised the MEGA v1 test timeout; legacy key derivation is intentionally slow.

## 0.9.9-nightly.491

- **feat**: Folder and program locations accept a typed or pasted path, with the path highlighted red or green as it validates.
- **fix**: The executable chooser lists its candidates again; the renderer listened on a different event name than the main process sent.
- **fix**: `.bat` and `.cmd` launchers run on Windows again; the shell spawn split the path at the first space.

## 0.9.9-nightly.488

- **changed**: Windows download links are offered on Linux alongside the native builds, since Wine can run them.

## 0.9.9-nightly.487

- **feat**: Custom preview images can be added from a file, drag-and-drop or an image URL, with live progress. Previews reorder by drag and the order survives re-downloads and metadata refreshes.
- **fix**: Custom previews accept images only; the picker, drop zone and main process each reject other files.
- **fix**: A missing-only media refresh no longer re-downloads previews and banners already on disk.

## 0.9.9-nightly.486

- **fix**: Downloads and Collections scroll past the first screen again; neither had a scroll container of its own in the shared overflow-hidden pane.

## 0.9.9-nightly.485

- **feat**: Added Buzzheavier (`buzzheavier.com`, `bzzhr.to`, `bzzhr.co`). The Cloudflare challenge is solved in a persistent browser window, one resolve at a time, and only challenge cookies are kept.

## 0.9.9-nightly.484

- **feat**: The version readout in the topnav and sidebar opens that version's GitHub release page.

## 0.9.9-nightly.483

- **feat**: The game detail split-button offers Download Version beside Manual Install, opening the downloads modal for titles with an F95zone thread.
- **fix**: Download lists no longer drop whole sections or mislabel builds. An Extras heading no longer swallows the rest of a post, and Part 1/2/3 read as build names instead of archive fragments.

## 0.9.9-nightly.481

- **fix**: The Banner Editor's colour pickers stay open while you drag the slider or shade square.

## 0.9.9-nightly.480

- **fix**: Playtime is minutes everywhere with ceiling rounding, so the detail page and banner badge no longer show `1h 60m` or 0.4 minutes as Not played.

## 0.9.9-nightly.479

- **feat**: Browse rows can be added to or removed from the wishlist from the right-click menu, with the row updating immediately.

## 0.9.9-nightly.478

- **perf**: Wishlist-only filtering is faster, through indexes on the filtered columns and separate EXISTS clauses.

## 0.9.9-nightly.477

- **fix**: Wishlist state is read from the wishlist table, so a title no longer shows a stale flag that was never cleared.

## 0.9.9-nightly.476

- **changed**: Removed the Has Steam mapping quick filter.

## 0.9.9-nightly.475

- **fix**: A season label no longer outranks a bare semver. A game holding `0.11.1` is offered `v0.12.0` even with a `Season 1 & 2 - 0.8.3` folder present.

## 0.9.9-nightly.474

- **fix**: Entering Browse fetches the catalog once. Results no longer render, blank into a spinner and render again.

## 0.9.9-nightly.473

- **fix**: The F95 thread parser reads OS tags that wrap the label in a different `<b>` element, so those downloads are listed again (#326).

## 0.9.9-nightly.472

- **fix**: Removed the second scroll container from the library grid, so one scrollbar sits at the right edge and status banners stay pinned.
- **fix**: Settings > Database no longer nests a second scroll container inside the Settings shell.
- **fix**: Scrollbars are visible again at 4K and fractional Windows scaling; Chromium ignored the themed scrollbar once `scrollbar-width` was also set.

## 0.9.9-nightly.471

- **fix**: A pasted Steam, store or thread URL searches by the id extracted from it, including several DLC ids. The indexed URL is no longer the search term (#358).

## 0.9.9-nightly.470

- **chore**: Restored extension comments removed by the previous commit.

## 0.9.9-nightly.469

- **feat**: AtlasDB admins can queue the current thread from the extension in one click, behind a new checkbox (#363).

## 0.9.9-nightly.468

- **fix**: Saved Browse filters keep their sort order; twelve of the sixteen sorts were rewritten to Name A-Z on save, including the default Last Thread Update.

## 0.9.9-nightly.467

- **fix**: The Personal Rating on the game detail page no longer counts unrated categories as zero, so it matches the rating modal.

## 0.9.9-nightly.466

- **fix**: Installing no longer re-validates every library path on the main process. That pass locked the app on a large library on a mechanical drive.

## 0.9.9-nightly.465

- **fix**: Executable scans run async, and windows no longer freeze during an install. MEGA's alternate error shape is read.

## 0.9.9-nightly.464

- **feat**: The Updates button opens a chooser with Update all games, and install prompts become optional.

## 0.9.9-nightly.463

- **chore**: README logo switched to SVG.

## 0.9.9-nightly.461

- **fix**: README logo resource path.

## 0.9.9-nightly.460

- **changed**: The media lightbox is a global control, so images opened anywhere use the same viewer.

## 0.9.9-nightly.459

- **chore**: `runner.test` path updated.

## 0.9.8-nightly.456

- **fix**: Extension thread matching is isolated per site, so F95 and LewdCorner ids can no longer cross-match.
- **chore**: Added `.gitattributes` to hold CRLF line endings.

## 0.9.8-nightly.454

- **fix**: Download card captions and banner links work for rows with no library record.

## 0.9.8-nightly.453

- **feat**: Pixeldrain `/d/` links are parsed as a filesystem path (#328).

## 0.9.8-nightly.452

- **fix**: Open Game Folder opens the selected version's folder rather than its parent, and it appears for Steam and GOG titles again.
- **feat**: Each version card gets its own folder button, and missing versions are listed disabled instead of hidden.
- **fix**: Play and Open Game Folder are built from separate version lists, so one rule no longer hides the other.

## 0.9.8-nightly.451

- **fix**: A MEGA hashcash retry reuses its request id. A fresh challenge no longer makes the proof fail.

## 0.9.8-nightly.450

- **fix**: The MEGA hashcash worker loads from `app.asar.unpacked`. Sign-in works in packaged builds now, where it timed out before.

## 0.9.8-nightly.449

- **fix**: The library count is re-read after changes. The grid no longer treats a non-empty library as empty because the count was cached from mount.

## 0.9.8-nightly.448

- **fix**: `{engine}` and `{f95Id}` are filled during downloads-install, not only during a normal import.

## 0.9.8-nightly.447

- **feat**: Emulator mappings can match an exact file name as well as an extension (#324).
- **fix**: Download card text is no longer muted (#313).

## 0.9.8-nightly.446

- **chore**: ESLint ignores gitignored paths. The generated extension copy is no longer linted as main-process code.

## 0.9.8-nightly.445

- **chore**: The generated `electron/data/extension` copy is excluded from lint.

## 0.9.8-nightly.444

- **chore**: CONTRIBUTING and the PR template ask for AI assistance, the tool and model, and what the author verified.

## 0.9.8-nightly.443

- **fix**: The rating modal keeps its draft through background metadata updates and library refreshes.

## 0.9.8-nightly.442

- **feat**: A queued download records the build it came from and shows it as a chip. Rows no longer repeat the latest version for every build.

## 0.9.8-nightly.441

- **fix**: Rating displays on library and catalog cards use the `/10` scale consistently.

## 0.9.8-nightly.440

- **fix**: The extension copy targets `data/extension`; the previous target sat in the install directory and failed with EPERM.
- **changed**: Extension functions return the failure reason, and Settings shows it instead of "directory does not exist".

## 0.9.8-nightly.439

- **feat**: The INSTALL button opens a source picker when more than one source can install a title.
- **fix**: The browser extension reaches disk: unpacked from the asar and copied to a writable directory.
- **fix**: Installing from the wishlist now removes the entry, and download art no longer depends on the loaded library list.
- **feat**: The first install asks for the library folder layout, and an empty library folder is set inline instead of ending at a settings pointer.
- **fix**: The install dialog says when a download can never install, instead of leaving it to be discovered by pressing the button.

## 0.9.8-nightly.438

- **chore**: Nightly publishing creates one draft release before the matrix builds. The legs no longer race to create it.

## 0.9.8-nightly.431 - 0.9.8-nightly.437

- **feat**: MEGA is a download host. Public-link downloads, AES-CBC decryption, resumable transfers, and no account needed.
- **feat**: MEGA accounts can be signed in, with quota in Settings, 2FA, and hashcash proof of work on worker threads.
- **perf**: MEGA's chunk MAC runs one AES-CBC pass per chunk, measured at 5 MB/s to 188 MB/s.
- **fix**: MEGA keeps the response body on non-2xx, names the failing call, and never reports a 402 as a wrong password.
- **fix**: Version replace had never succeeded: `replaceInstalledVersionAfterImport` was shadowed by a ctx destructure, so every outcome was silent.
- **fix**: A replace picks the version that is actually installed, refuses to guess between several, and shows the choice in the install dialog.
- **feat**: The game detail caret carries Manual Install, portalled so it paints above the sidebar.
- **feat**: A download started from Browse creates its library record at install, using catalog refs that survive the enqueue boundary.
- **fix**: Browse downloads no longer fail as "game no longer in your library"; synthetic `catalog:` ids are normalised and a download without a record is queued as add.
- **fix**: Install failures name their step, run one at a time, and report a promotion that landed on a title match.
- **feat**: External library import for XLibrary, with playtime, ratings, playstate and journal notes.
- **fix**: External library imports send every row to exactly one destination, and show the plan before importing.
- **perf**: Import matching resolves ID-bearing rows first in chunks of 50, and Import is disabled while matching runs.
- **fix**: External library rows no longer stay in "matching" forever; rows key off the source tool's own id.
- **feat**: Download links are grouped by the post's own headings, so builds are not offered as mirrors of each other.
- **fix**: `Update Only`, `Split` and patch sections are no longer offered as full games.
- **changed**: Buzzheavier is disabled behind the plugin flag.
- **fix**: The Open thread button uses a real thread id and the stored URL instead of building `threads//`.
- **fix**: The install prompt pre-fills the library version, not the filename guess.
- **refactor**: Removed nine unreachable functions from the importer and made `no-undef` an error.
- **fix**: A context submenu no longer closes when the import progress ticks.

## 0.9.8-nightly.415 - 0.9.8-nightly.429

- **feat**: Tag lists union every catalog tag source instead of ranking them.
- **feat**: Read-only catalog tags on Browse rows.
- **feat**: Editable tag lists in the properties window and the detail page.
- **feat**: User tag edits are stored as a resettable override.
- **feat**: Bulk tag every game in a collection.
- **feat**: Tag filtering, bulk edits and autocomplete, with tag helpers imported directly.
- **fix**: Installer adopts an existing install path from `customInit`, not `preInit`.
- **fix**: Linux keeps data in the per-user directory, not the install tree.
- **fix**: Startup table-rebuild migrations take the write lock.
- **feat**: Linux launches games correctly from deb, pacman and AppImage.
- **fix**: The installer honours an existing install location; the library grid stops flashing and showing blank rows.
- **feat**: The emulator and wrapper path works for Wine and friends.
- **feat**: Rating card reworked into Online and Personal ratings.
- **fix**: Context menu submenus are visible and nestable.
- **feat**: Custom React context menu for game rows.
- **fix**: Context menu versions are ordered newest first.
- **fix**: Linux uses the Atlas icon instead of the Electron default.
- **fix**: Compound tarballs extract fully.
- **fix**: Pacman depends sit at the top level of the build config, with the stale default list overridden.
- **chore**: Smooth downscaling for game artwork.
- **feat**: Configurable search scope, shared across all three search paths.
- **feat**: Browse shows only Free-tier LewdCorner entries.
- **feat**: Links submenu in the context menu, with nested submenu clipping fixed.
- **fix**: Favorites in the context menu is wired to the `setFavorite` dispatch case.
- **fix**: The updater no longer passes `/S`, so the installer window shows and the app relaunches afterwards.

## 0.9.7-nightly.398 - 0.9.7-nightly.414

- **fix**: Native programs run on Linux again.

## 0.9.7-nightly.394

- **feat**: Steam-style collections for the local library: collections and collection_games tables, a derived Uncategorized bucket, a tile screen, a grouped library tree with persisted expand state, and a collection filter chip.
- **feat**: Collection tiles use a cropped art mosaic. Cells zoom 40% (50% for one image) and art is capped at 8.
- **feat**: The importer adds a game by store ID or Steam/GOG search, with a local folder option, cover art, and support for delisted titles.
- **feat**: Installed Steam games missing from GetOwnedGames appear in the wizard with a Local only badge.
- **fix**: The import wizard closes once a run commits, per-game failures raise an import-failed toast, and extraction shows the title with its percentage.
- **fix**: The games folder is read live during an import, so setting it mid-run no longer errors, and deleteLinkedGameFolders no longer throws a ReferenceError.
- **fix**: PLAY stays on RUNNING for the process lifetime through explicit run-state broadcasts, with a fast-exit guard and a get-running-games call for late windows.
- **fix**: Hover-to-cycle banner previews works again: the isCatalog test is a shared helper, and a failed preview fetch no longer latches no-preview for the card.
- **perf**: The stale-executable repair runs 4s after the window opens, probes each drive root once, and uses an async folder walk with bounds.
- **chore**: dateFilter and versionCompare are real vitest suites.

## 0.9.6-nightly.385

- **fix**: updateGame writes only the keys in the payload, so one edited field no longer blanked every other field through COALESCE, and the importer no longer wiped tags.
- **perf**: Override repair uses one transaction and set-based UPDATEs per column; 3,000 rows drop from 7.2s to 86ms, and slow startup work gets a lazily created progress window.
- **feat**: A startup metadata repair surfaces as a sticky toast naming fields, titles, and the blank versus duplicate split, through get-startup-repair-summary.
- **feat**: Overridden fields show a pencil with an sr-only label instead of a Custom pill, and a single-field reset confirms through ConfirmModal before it runs.
- **feat**: Title, Engine and Developer show the same marker and reset control, and Reset all fields is always present, disabled with a tooltip when there is nothing to reset.
- **fix**: Base-field edits are tracked in game_metadata_overrides.base_field_originals, so an edited Engine with no source value is marked and can be reverted.
- **perf**: Browse excludes Steam appids through atlas_external_steam instead of five correlated LIKE patterns; the first tile drops from over 120s to 870ms on a 32k catalog.
- **feat**: The local catalog index backs Browse, alongside a config sanitizer and the full client check; the first tile reaches 10.7ms with all three fixes.
- **fix**: Browse renders catalogLoadingMore as a sibling of the grid, polls index status, and says Preparing Browse... with progress while the index builds.
- **fix**: SQLite transactions serialize through writeLock.js, so a catalog sync no longer rolls back a chunked index build.
- **fix**: Config cleanup drops only the two verified-unused Interface keys and reports unknown keys with their size; banner layout moves to its own file.
- **fix**: The catalog index build selects steam release_state rather than the missing status column, drops the nonexistent rating columns, and matches the date index collation to the ORDER BY.
- **fix**: The library grid gets a loading state from get-library-stats and distinguishes loading, empty, filtered-empty, and a failed load with Reload.

## 0.9.5-nightly.379

- **feat**: Nightly builds update on their own channel instead of pulling stable, set through autoUpdater.channel rather than only the feed URL, with allowDowngrade reset.
- **fix**: A mid-session channel switch clears the cached release provider, so the next check resolves against the new channel without a restart.
- **fix**: A manifest 404 (no release on this channel) is separated from a download-asset 404, reported as an up-to-date notice, and kept out of the startup check.
- **fix**: Updater errors are normalized by electron-updater's real codes, with a raw-error log line in the main process.
- **fix**: The per-channel baseline is assigned as a SemVer object, not a string, so checks no longer fail before the network with "format is not a function".
- **fix**: The baseline is built from autoUpdater.currentVersion.constructor, because electron-updater rejects SemVer instances from another module.
- **chore**: Packaged builds write updater diagnostics to atlas-updater.log.

## 0.9.4-nightly.378

- **feat**: Multi-appid Steam games merge into one record through an audit-then-apply migration; versions move with their playtime, steam_mappings repoint to the survivor, and selected_version_id is repaired.
- **feat**: The catalog tile takes its Steam banner assets from the first appid, and previews and movie thumbnails accept a sourceAppId so each season shows its own media.
- **feat**: A newly imported appid attaches as a version under the record for its atlas, labeled with its own Steam season title, instead of creating a duplicate tile.
- **fix**: External links stored in external_ids show on the detail page in Browse mode, including every appid in steam_appids[], with exact duplicate URLs filtered.
- **fix**: Catalog seasons list every appid in steam_appids[] before its metadata is fetched, and installing any season attaches to the correct record.
- **fix**: Steam import resolves the atlas through external_ids and reuses its title; preview URLs that failed to load are excluded from the media tab.
- **fix**: The Browse Steam filter reads steam_appids[] and steam_ids[] as well as the scalar ids, so manual links and uninstalled titles count as Steam.
- **fix**: The detail page fetches previews and trailers for the selected Steam season and merges movie thumbnails instead of replacing them.
- **fix**: Atlas sync uses a coalescing upsert, so an empty incoming field keeps the local value, and unknown columns are dropped with a warning instead of aborting the ingest.
- **fix**: normalized_title is computed by the same JS normalizer as import matching, with an idempotent recompute at startup, so accented and non-Latin titles link to their atlas row.
- **feat**: Settings, Theme Builder, Banner Editor, Importer, Importer Help and Game Details move to native OS chrome, and the decorative border and theme window radius are removed.
- **chore**: Take the tour moves to the bottom of the Settings sidebar.
- **fix**: Update channel switching compares each channel against the version last installed from it instead of forcing allowDowngrade.

## 0.9.3-nightly.361

- **feat**: GOG is a first-class metadata and import source, using the v2 API for full metadata and art, with a store-page link, info-panel art and description, and manual mapping.
- **fix**: GOG import visibility, executable resolution, the store button, the main-process source normalizer, and release-date parsing.
- **feat**: Steam OpenID sign-in and owned-library browsing.
- **feat**: Steam install handoff with a post-action refresh.
- **feat**: Bulk Steam import for all, installed, or not-installed titles.
- **feat**: Versions carry Steam source identity through source and source_app_id.
- **fix**: Steam artwork comes from GetItems; the transparent logo resolves under library_logo, and duplicate screenshots are deduped by content hash.
- **fix**: Steam trailers refresh for real, URLs are read from any mp4/webm quality key, and the movies row is no longer dropped.
- **feat**: A horizontal video strip with shorter tiles and Steam thumbnail posters.
- **feat**: Steam games get an automatic image source, a videos section, and a hero logo placement; Uninstall is hidden when the game is not installed.
- **feat**: Per-version and per-title playstates, and the playstate filter applies to the local library (#245).
- **feat**: Uninstalled games show by default, banners and hero art stay saturated, and the library refreshes when a Steam title is added.
- **feat**: The importer takes a configurable library folder structure.
- **perf**: The import wizard closes on commit, and image conversion is faster.
- **feat**: A toast system replaces the update bar, with rate-limit handling and non-blocking refresh.
- **fix**: Real GOG logos replace the fa-gg glyph, and f95/steam/lc links show ids only.
- **perf**: Media refresh is id-gated, compressed images are not re-encoded, and fetches are conditional.
- **chore**: CI scans release artifacts with ClamAV.
- **chore**: Vitest regression suites cover importer, game properties and game editing, wired into CI.
- **fix**: The date filter keeps compact YYYYMMDD dates, and version update detection is consistent.
- **fix**: Stable to nightly switching no longer refuses the semver-prerelease downgrade.

## 0.9.2-nightly.343

- **fix**: The extract worker guards null stdout and stderr, wraps the 7-Zip spawn in try/catch, treats exit code 1 as a warning, and tolerates ERAR_END_ARCHIVE when files were already extracted.
- **feat**: extractArchiveWithFallback offers to locate 7-Zip on a bundled RAR failure, persists Library.sevenZipPath, and routes single, local and batch imports through it.
- **fix**: The layout editor's drag element wraps panel content in normal flow, with the edit outline on the wrapper and content inert while editing.
- **fix**: Database migration adds the floating and edited flags to existing tables.
- **chore**: README adds the F95Zone thread link.

## 0.9.1-nightly.340 - 0.9.1-nightly.342

- **chore**: The remove-file-attachments workflow gets the permissions it needs to delete files.

## 0.9.1-nightly.338 - 0.9.1-nightly.339

- **feat**: The detail layout editor moves to full-width rows and 1-5 column bands, with per-column auto, flex or fixed widths, spans for right-column panels, and migration from the old items/columns layout.
- **feat**: Panels get 4-wide previews, column stacking, a Steam-style About, a styled Back button, and reset to defaults.
- **fix**: Drop handling derives its target from the panel, duplicate keys no longer break drag identity, and an end-of-column drop indicator appears.
- **fix**: Large drag handles and drop targets for 4K, tighter panel spacing, a 600px cap on single-column panels, a 2-column default, and a px width input.
- **fix**: userData, session data, cache and logs move under dataDir/chrome, with a portable.txt marker and a configurable image cache size.
- **chore**: Remove-file-attachments workflow added, and the Discord invite link updated.

## 0.9.0-nightly.330 - 0.9.0-nightly.337

- **feat**: A settings tour covers emulators, sources, media mode and accounts, with an onboarding note and a larger About that drops the catalog-update note.
- **fix**: The importer always requires a games folder before an import.

## 0.9.0-nightly.326

- **feat**: The importer gets a help window with a live preview, a fixed footer, and background sizing.

## 0.9.0-nightly.325

- **chore**: package.json moves to 0.9.0, the first build under the 0.9 line; the same commit is the v0.9.0 tag.
