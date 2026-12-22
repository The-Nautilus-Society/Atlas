# Linux launcher preview (#523)

This branch builds a Linux x64 AppImage without publishing an update. It uses an isolated Atlas data directory. Use a disposable game folder and a fresh Wine prefix when testing to avoid changing your regular game data.

1. Sign into GitHub and download `atlas-linux-launcher-preview-x64` from the branch workflow run's **Artifacts** section. Extract the ZIP, make the AppImage executable, and run it.
2. Import a local test game. Open its details, expand **Linux launch options**, choose a runner, then save and click **Play**.
3. Wine can use the system command or a specific executable. Proton requires `umu-run` on PATH and an installed Proton folder. Gamescope is optional and uses the installed default settings.
4. Try saving, closing Atlas, and reopening it. Then try a second game with a different runner or prefix. Let us know your distro, runner version, whether playtime stops on exit, and any visible error.

The Apps settings in your regular Atlas installation aren't used. Do not point the preview at the only copy of a game or existing prefix.

## Preview updates

- Launch failures and warnings are visible from both Play and the library context menu.
- Preview packaging now runs the full Atlas check first. No changes to the Nightly changelog or channel.
