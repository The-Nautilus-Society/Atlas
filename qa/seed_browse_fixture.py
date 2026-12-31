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
    # Deliberately leave the favorite unrated: favoriting alone conveys taste.
    connection.executemany("INSERT INTO atlas_mappings (record_id,atlas_id) VALUES (?,?)",
                           [(101,1),(102,2),(103,3)])
    connection.executemany("INSERT INTO versions (record_id,version,game_path,exec_path) VALUES (?,?,?,?)", [
        (101,"1.0",str(game_path),str(fake_exe)),
        (102,"2.0",str(game_path),str(fake_exe)),
        (102,"1.5",str(game_path),str(fake_exe)),
        (103,"1.0",str(root / "missing"),""),
    ])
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
