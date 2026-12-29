"""Seed only a newly created, closed disposable Atlas package's real SQLite schema."""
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
    connection.execute("UPDATE atlas_data SET original_name = 'Our Bright Days' WHERE atlas_id = 4")
    connection.execute("UPDATE atlas_data SET original_name = 'Original Library Name' WHERE atlas_id = 1")
    connection.executemany("INSERT INTO games (record_id,title,creator,engine,is_favorite) VALUES (?,?,?,?,?)", [
        (101, "QA Installed Update", "QA Team", "Unknown", 1),
        (102, "QA Installed Current", "QA Team", "Unknown", 0),
        (103, "QA Owned Missing", "QA Team", "Unknown", 0),
    ])
    connection.executemany("INSERT INTO atlas_mappings (record_id,atlas_id) VALUES (?,?)",
                           [(101,1),(102,2),(103,3)])
    connection.executemany("INSERT INTO versions (record_id,version,game_path,exec_path) VALUES (?,?,?,?)", [
        (101,"1.0",str(game_path),str(fake_exe)),
        (102,"2.0",str(game_path),str(fake_exe)),
        (103,"1.0",str(root / "missing"),""),
    ])
    connection.executemany("INSERT INTO f95_zone_data (f95_id,atlas_id) VALUES (?,?)", [(900001,4),(900002,6)])
    connection.executemany("INSERT INTO lewdcorner_data (lc_id,atlas_id,tier) VALUES (?,?,?)", [(900003,4,"Free"),(900004,5,"VIP")])
    connection.execute("INSERT INTO catalog_index_meta (key,value) VALUES ('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
