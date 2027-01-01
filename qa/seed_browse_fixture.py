"""Seed only a newly created, closed disposable Atlas package's real SQLite schema."""
import base64
import pathlib
import sqlite3
import sys

root = pathlib.Path(sys.argv[1]).resolve()
db = root / "application" / "data" / "data.db"
assert root.name == "atlas-browse-disposable-qa"
assert (root / "application" / "portable.txt").is_file()
assert db.is_file()
if "--creator-refine" in sys.argv:
    # Late fixture only, so the existing acquisition and preview counts stay
    # intact. Reuse neutral packaged QA artwork, but mark these as downloaded
    # source previews (creator highlights intentionally exclude custom uploads).
    image = db.parent / "images" / "102" / "qa-preview-1.png"
    pixel = image.read_bytes()
    game_path = root / "synthetic-install"
    fake_exe = game_path / "fixture.exe"
    assert fake_exe.is_file()
    with sqlite3.connect(db) as connection:
        for index in range(4):
            record_id, atlas_id = 992100 + index, 992200 + index
            title = f"QA Creator Extra {index:02d}"
            connection.execute("INSERT INTO games(record_id,title,creator,engine) VALUES(?,?,?,?)",
                               (record_id, title, "QA Team", "Unknown"))
            connection.execute("INSERT INTO atlas_data(atlas_id,title,creator,version) VALUES(?,?,?,?)",
                               (atlas_id, title, "QA Team", "1.0"))
            connection.execute("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)", (record_id, atlas_id))
            connection.execute("INSERT INTO versions(record_id,version,game_path,exec_path) VALUES(?,?,?,?)",
                               (record_id, "1.0", str(game_path if index % 2 == 0 else root / "missing"),
                                str(fake_exe) if index % 2 == 0 else ""))
        for record_id in [101, 102, 103, 992100, 992101, 992102, 992103]:
            preview_dir = db.parent / "images" / str(record_id)
            preview_dir.mkdir(parents=True, exist_ok=True)
            for index in range(3):
                preview = preview_dir / f"qa-creator-source-{index}.png"
                preview.write_bytes(pixel)
                connection.execute("INSERT INTO previews(record_id,path,is_custom) VALUES(?,?,0)",
                                   (record_id, preview.relative_to(db.parent.parent).as_posix()))
        connection.executemany("INSERT INTO atlas_data(atlas_id,title,creator,version) VALUES(?,?,?,?)",
                               [(992300 + i, f"QA Overview Title {i:02d}", f"QA Overview Studio {i:02d}", "1.0") for i in range(32)])
        connection.execute("INSERT INTO catalog_index_meta(key,value) VALUES('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
    sys.exit(0)
if "--metadata-rules" in sys.argv:
    # Late disposable rule fixture, leaving earlier native counts untouched.
    # 2 = local+public, 4 = public only, 5 = restricted, store value inferred.
    with sqlite3.connect(db) as connection:
        connection.execute("UPDATE atlas_data SET language='English',censored='No'")
        connection.execute("UPDATE atlas_data SET language='Japanese',censored='Yes' WHERE atlas_id IN(2,4,5)")
        connection.execute("INSERT INTO steam_data(steam_id,title,language,censored) VALUES(991000,'QA Inferred Store','Japanese','yes')")
        connection.execute("INSERT INTO catalog_index_meta(key,value) VALUES('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
    sys.exit(0)
if "--changelog-bulk" in sys.argv:
    # End-of-run cache-presence fixture, including a positively checked empty
    # history. It never initiates a network request or needs credentials.
    with sqlite3.connect(db) as connection:
        connection.execute("INSERT INTO f95_zone_data(f95_id,atlas_id) VALUES(900006,2)")
        connection.execute("INSERT INTO creator_link_observations(site,thread_id,url,service,observed_at) VALUES(?,?,?,?,?)",
                           ("f95", 900006, "https://github.com/qa-creator-fixture", "GitHub", 1700000000000))
        connection.execute("INSERT OR IGNORE INTO f95_changelog_cache(f95_id,changelog,version,fetched_at) SELECT CAST(f95_id AS TEXT),'','',1700000000000 FROM f95_zone_data")
    sys.exit(0)
if "--update-queue" in sys.argv:
    with sqlite3.connect(db) as connection:
        connection.execute("UPDATE atlas_data SET version='3.0' WHERE atlas_id=2")
        connection.execute("UPDATE games SET playstate='finished' WHERE record_id=101")
        connection.execute("UPDATE games SET total_playtime=1000000 WHERE record_id=102")
        connection.execute("INSERT INTO catalog_index_meta(key,value) VALUES('last_tracked_atlas_id','1') ON CONFLICT(key) DO UPDATE SET value='1'")
        connection.execute("INSERT INTO catalog_index_meta(key,value) VALUES('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
    sys.exit(0)
if "--related-grid" in sys.argv:
    # Only after the ordinary disposable-app checks and clean shutdown.
    # A unique match tag keeps earlier browse/queue fixtures isolated.
    with sqlite3.connect(db) as connection:
        connection.execute("UPDATE atlas_data SET tags=? WHERE atlas_id=1",
                           (",".join(["qa-row-fill"] + [f"qa-tag-{i}" for i in range(15)]),))
        connection.executemany("INSERT INTO atlas_data(atlas_id,title,creator,tags,version) VALUES(?,?,?,?,?)",
                               [(99001+i, f"QA Grid Match {i:02d}", "QA Grid Guest", "qa-row-fill", "1.0") for i in range(20)])
        # Extend the offline mixed-media title only after its earlier four-item
        # viewer checks. Eight total: one trailer, six screenshots, one cover.
        preview_dir = db.parent / "images" / "102"
        for i in range(3, 7):
            image = preview_dir / f"qa-preview-{i}.png"
            image.write_bytes((preview_dir / "qa-preview-1.png").read_bytes())
            connection.execute("INSERT INTO previews(record_id,path,is_custom) VALUES(?,?,1)",
                               (102, image.relative_to(db.parent.parent).as_posix()))
        connection.execute("UPDATE atlas_data SET overview=?, tags=? WHERE atlas_id=2",
                           ("<br>".join(f"QA description line {i:02d}." for i in range(1, 27)),
                            ",".join(["arcade"] + [f"qa-media-tag-{i}" for i in range(15)])))
        # Seed one already-observed synthetic mod listing; the parser itself
        # is exercised by offline mocked-thread tests. No external URL is fetched.
        connection.execute("INSERT INTO mods(id,name,type,url) VALUES(?,?,?,?)",
                           (8001, "QA Cached Guide", "Walkthrough", "https://example.test/mod-guide"))
        connection.execute("INSERT INTO f95_mod_listings(f95_id,mod_id,advertised_version,fetched_at) VALUES(?,?,?,?)",
                           ("900005", 8001, "3.0", 1700000000000))
        # A late-stage Cleanup deletion fixture has a dedicated directory,
        # never the shared synthetic-install path of the earlier titles.
        cleanup_library = root / "qa-cleanup-library"
        cleanup_path = cleanup_library / "qa-cleanup-only"
        cleanup_path.mkdir(parents=True)
        untouched = cleanup_library / "untouched"
        untouched.mkdir()
        (untouched / "sentinel.txt").write_text("Must survive Cleanup deletion.", encoding="utf-8")
        cleanup_exe = cleanup_path / "fixture.exe"
        cleanup_exe.write_text("Disposable Cleanup queue test only.", encoding="utf-8")
        connection.execute("INSERT INTO games(record_id,title,creator,engine,playstate) VALUES(?,?,?,?,?)",
                           (104, "QA Cleanup Only", "QA Cleanup Guest", "Unknown", "dropped"))
        connection.execute("INSERT INTO versions(record_id,version,game_path,exec_path,folder_size) VALUES(?,?,?,?,?)",
                           (104, "1.0", str(cleanup_path), str(cleanup_exe), 1024**4))
        # Two records for the same physical folder, one separate folder: only
        # synthetic cached sizes (no huge files are created or recursively read).
        cleanup_second = cleanup_library / "qa-cleanup-second"
        cleanup_second.mkdir()
        second_exe = cleanup_second / "fixture.exe"
        second_exe.write_text("Disposable second version only.", encoding="utf-8")
        connection.execute("INSERT INTO versions(record_id,version,game_path,exec_path,folder_size) VALUES(?,?,?,?,?)",
                           (104, "1.1", str(cleanup_path), str(cleanup_exe), 1024**4))
        connection.execute("INSERT INTO versions(record_id,version,game_path,exec_path,folder_size) VALUES(?,?,?,?,?)",
                           (104, "2.0", str(cleanup_second), str(second_exe), 512*1024**3))
        cleanup_art = db.parent / "images" / "104"
        cleanup_art.mkdir(parents=True, exist_ok=True)
        (cleanup_art / "custom.txt").write_text("Disposable optional artwork fixture.", encoding="utf-8")
        connection.execute("INSERT INTO game_personal_ratings(record_id,story) VALUES(?,?)", (104, 1))
        connection.execute("INSERT INTO catalog_index_meta(key,value) VALUES('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
    sys.exit(0)
game_path = root / "synthetic-install"
game_path.mkdir()
fake_exe = game_path / "fixture.exe"
fake_exe.write_text("Not executable; filesystem existence fixture only.", encoding="utf-8")
with sqlite3.connect(db) as connection:
    assert connection.execute("SELECT COUNT(*) FROM games").fetchone()[0] == 0
    assert connection.execute("SELECT COUNT(*) FROM atlas_data").fetchone()[0] == 0
    connection.executemany("INSERT INTO atlas_data (atlas_id,title,creator,version) VALUES (?,?,?,?)", [
        (1, "QA Installed Update", "QA Team", "2.0"),
        (2, "QA Installed Current", "QA Team", "2.0"),
        (3, "QA Owned Missing", "QA Team", "2.0"),
        (4, "QA Discovery Shared", "QA Guest", "2.0"),
        (5, "QA Restricted", "QA Guest", "2.0"),
        (6, "QA Discovery Other", "QA Other", "2.0"),
    ])
    connection.execute("UPDATE atlas_data SET engine = 'QA Special Engine' WHERE atlas_id = 4")
    connection.execute("INSERT INTO f95_changelog_cache (f95_id,changelog,version,fetched_at) VALUES (?,?,?,?)",
                       ("900001", "QA cached offline changelog", "2.0", 1700000000000))
    connection.execute("INSERT INTO f95_changelog_cache (f95_id,changelog,version,fetched_at) VALUES (?,?,?,?)",
                       ("900005", "v2.0\nNew menu\n\nv1.0\nFixed saves\n\nv0.5\nFirst release", "2.0", 1700000000000))
    connection.execute("INSERT INTO f95_changelog_cache (f95_id,changelog,version,fetched_at) VALUES (?,?,?,?)",
                       ("900002", "2026-12-28\nAdded winter update\n\nFinal\nN/A\n\nEpilogue\nN/A\n\nEpisode 1-29\nQuality improvement\n\n2020-12-27\nAdded\nChristmas Special: 2020", "Xmas Special 2026", 1700000000000))
    # Synthetic affinities: a favorited adventure title should rank its unseen
    # counterpart over an ordinary arcade acquisition, independent of Browse order.
    connection.execute("UPDATE atlas_data SET tags='adventure' WHERE atlas_id IN (1,5,6)")
    connection.execute("UPDATE atlas_data SET tags='arcade' WHERE atlas_id IN (2,4)")
    connection.execute("UPDATE atlas_data SET original_name = 'Our Bright Days' WHERE atlas_id = 4")
    connection.execute("UPDATE atlas_data SET original_name = 'Original Library Name' WHERE atlas_id = 1")
    connection.executemany("INSERT INTO games (record_id,title,creator,engine,is_favorite) VALUES (?,?,?,?,?)", [
        (101, "QA Installed Update", "QA Team", "Unknown", 1),
        (102, "QA Installed Current", "QA Team", "Unknown", 0),
        (103, "QA Owned Missing", "QA Team", "Unknown", 0),
    ])
    # Real local previews served by the packaged atlas-media protocol.
    preview_dir = db.parent / "images" / "102"
    preview_dir.mkdir(parents=True, exist_ok=True)
    pixel = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAACAAAAASCAIAAAC1qksFAAAAIUlEQVR4nGP0rTrCQEvARFPTRy0YtWDUglELRi0YtQAKAAS0Aa9Xi3tmAAAAAElFTkSuQmCC")
    for number in (1, 2):
        image = preview_dir / f"qa-preview-{number}.png"
        image.write_bytes(pixel)
        connection.execute("INSERT INTO previews (record_id,path,is_custom) VALUES (?,?,1)",
                           (102, image.relative_to(db.parent.parent).as_posix()))
    # A silent synthetic WebM via a data URL tests the existing streaming
    # trailer path while keeping the local artwork protocol raster-only.
    trailer = "data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJLEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggI17AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WI1k1MVmiMR3GcgQAitZyDdW5kiIEAhoVWX1ZQOYOBASPjg4QL68IA4JCwgUC6gSSagQJVsIRVuYEBElTDZ0B/c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3Nz2mPAi2PFiNZNTFZojEdxZ8ilRaOHRU5DT0RFUkSHmExhdmM2MS4xOS4xMDEgbGlidnB4LXZwOWfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnVAh+eBAKOugQAAgIJJg0IAA/ACNgA4JBwYQgAAMGAAABO///bQ0AAj////4GqP////7aGgAKOTgQDIAIYAQJKcAElAAAMgAABUcKOTgQGQAIYAQJKcAErAAAMgAABUcKOTgQJYAIYAQJKcAEnAAAMgAABUcKOTgQMgAIYAQJKcAEigAAMgAABUcBxTu2uRu4+zgQC3iveBAfGCAajwgQM=#qa-trailer.webm"
    connection.execute("INSERT INTO previews (record_id,path,remote_url,is_custom) VALUES (?,?,?,1)",
                       (102, "data/images/102/qa-unavailable-trailer.webm", trailer))
    cover = preview_dir / "qa-cover.png"
    cover.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAACAAAAAwCAIAAAD/zu84AAAAMklEQVR4nO3NMQEAMAjAsDGXWEEZ8jABXyqgiep8l/3TOwAAAAAAAAAAAAAAAAAAYLkBihwB6xYJv9EAAAAASUVORK5CYII="))
    connection.execute("UPDATE atlas_data SET cover = ?, overview = ? WHERE atlas_id = 2",
                       (cover.as_posix(), "QA description for the mixed media title."))
    connection.execute("UPDATE atlas_data SET cover = ? WHERE atlas_id = 1",
                       ((preview_dir / "missing-cover.png").as_posix(),))
    # Deliberately leave the favorite unrated: favoriting alone conveys taste.
    connection.executemany("INSERT INTO atlas_mappings (record_id,atlas_id) VALUES (?,?)",
                           [(101,1),(102,2),(103,3)])
    connection.executemany("INSERT INTO versions (record_id,version,game_path,exec_path) VALUES (?,?,?,?)", [
        (101,"1.0",str(game_path),str(fake_exe)),
        (102,"2.0",str(game_path),str(fake_exe)),
        (102,"1.5",str(game_path),str(fake_exe)),
        (103,"1.0",str(root / "missing"),""),
    ])
    connection.execute("UPDATE versions SET folder_size=107374182400 WHERE record_id=102")
    # Recorded but uninstalled Steam season must appear in the version chooser.
    connection.execute("INSERT INTO versions (record_id,version,game_path,exec_path,source,source_app_id) VALUES (?,?,?,?,?,?)",
                       (102,"QA Steam Season",str(root / "missing-steam"),"","steam","900099"))
    connection.execute("UPDATE games SET selected_version_id = (SELECT rowid FROM versions WHERE record_id = 102 AND version = '2.0') WHERE record_id = 102")
    # An unrelated perfect-rated title with many likes must still lose to a
    # coherent favorite match. Neither forum rating has verified vote counts.
    connection.executemany("INSERT INTO f95_zone_data (f95_id,atlas_id,rating,likes) VALUES (?,?,?,?)",
                           [(900001,4,"5","100000"),(900002,6,"0.5","2"),(900005,1,"0","0")])
    connection.execute("UPDATE games SET last_played_version = '0.5' WHERE record_id = 101")
    connection.executemany("INSERT INTO lewdcorner_data (lc_id,atlas_id,tier) VALUES (?,?,?)", [(900003,4,"Free"),(900004,5,"VIP")])
    connection.execute("INSERT INTO catalog_index_meta (key,value) VALUES ('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
