# Linux launcher testing (#523)

Linux launch profiles now ship in Atlas Nightly. Unlike the isolated preview build, Nightly uses your normal Atlas data directory, so back up your library and use a disposable test game or prefix when testing.

1. Install the current Nightly AppImage and import a local test game as usual.
2. Open the game's details, choose **Linux launch options** from the Play dropdown, select a runner, save and click **Play**.
3. Wine can use the system command or a specific executable. Proton requires `umu-run` on PATH and an installed Proton folder. Gamescope is optional and uses its default settings.
4. Try saving, closing Atlas, and reopening it. Then try a second game with a different runner or prefix. Report your distro, runner version, whether playtime stops on exit, and visible errors.

Automatic preserves the existing emulator/launcher routing. Launch failures and warnings are visible from both Play and the library context menu.
