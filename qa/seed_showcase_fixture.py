"""Seed an empty, closed, explicitly prepared disposable release package.

Original geometric sample illustrations are rendered with the Python standard
library. No title metadata, artwork or game files are fetched from anywhere.
"""
import json
import math
import pathlib
import sqlite3
import struct
import sys
import zlib
from datetime import datetime, timezone

ROOT = pathlib.Path(sys.argv[1]).resolve()
APP = ROOT / "application"
DB = APP / "data" / "data.db"
assert ROOT.name == "atlas-browse-disposable-qa"
assert (ROOT / "showcase-provenance.json").is_file()
assert (APP / "portable.txt").is_file() and DB.is_file()

TITLES = [
    ("Northbound", "Boreal Sample Studio", "Adventure,Exploration,Story Rich"),
    ("Glass Harbor", "Harbor Sample Studio", "Adventure,Puzzle,Atmospheric"),
    ("Orbit Relay", "Aster Sample Studio", "Sci-fi,Strategy,Exploration"),
    ("Copper Valley", "Boreal Sample Studio", "Adventure,Exploration,Atmospheric"),
    ("Lantern Grove", "Fern Sample Studio", "Puzzle,Nature,Adventure"),
    ("Tidebound", "Harbor Sample Studio", "Adventure,Exploration,Story Rich"),
    ("Moonlight Cartographer", "Aster Sample Studio", "Sci-fi,Puzzle,Exploration"),
    ("Amber Circuit", "Tern Sample Studio", "Arcade,Puzzle,Strategy"),
    ("Bluebird Station", "Aster Sample Studio", "Sci-fi,Story Rich,Adventure"),
    ("Paper Comet", "Tern Sample Studio", "Puzzle,Arcade,Exploration"),
    ("Silent Ridge", "Boreal Sample Studio", "Adventure,Nature,Atmospheric"),
    ("Cloud Atlas Expedition", "Fern Sample Studio", "Adventure,Exploration,Story Rich"),
    ("The Coast of Dawn", "Harbor Sample Studio", "Adventure,Nature,Atmospheric"),
    ("Solstice Outpost", "Aster Sample Studio", "Sci-fi,Exploration,Story Rich"),
    ("Fernwood Crossing", "Fern Sample Studio", "Nature,Adventure,Puzzle"),
    ("Prism Courier", "Tern Sample Studio", "Arcade,Strategy,Puzzle"),
    ("Last Beacon", "Harbor Sample Studio", "Adventure,Exploration,Story Rich"),
    ("Saffron Summit", "Boreal Sample Studio", "Adventure,Nature,Exploration"),
    ("Celestial Garden", "Fern Sample Studio", "Nature,Sci-fi,Puzzle"),
    ("Silver Compass", "Boreal Sample Studio", "Adventure,Exploration,Atmospheric"),
    ("Reef Observatory", "Harbor Sample Studio", "Nature,Exploration,Strategy"),
    ("Cobalt Dawn", "Aster Sample Studio", "Sci-fi,Adventure,Exploration"),
    ("Mosslight", "Fern Sample Studio", "Nature,Puzzle,Atmospheric"),
    ("Echoes of the Sky", "Boreal Sample Studio", "Adventure,Exploration,Story Rich"),
]
PALETTES = [
    ((28, 44, 65), (190, 137, 83), (63, 83, 103), (31, 49, 64), (12, 28, 37), (255, 218, 142)),
    ((16, 55, 78), (117, 207, 194), (56, 120, 131), (25, 79, 91), (13, 37, 53), (247, 221, 160)),
    ((28, 23, 58), (120, 74, 125), (71, 72, 128), (41, 37, 88), (16, 20, 46), (225, 173, 228)),
    ((87, 41, 40), (241, 173, 103), (181, 100, 69), (102, 52, 53), (44, 31, 43), (255, 226, 174)),
    ((16, 56, 46), (145, 183, 104), (61, 110, 79), (27, 70, 57), (16, 35, 33), (242, 213, 131)),
    ((22, 42, 72), (99, 151, 199), (56, 99, 143), (26, 53, 96), (17, 31, 66), (224, 233, 246)),
]

def lerp(a, b, t):
    return tuple(int(x + (y - x) * t) for x, y in zip(a, b))

def render_art(file, seed, width=720, height=405):
    """Gradient sky, sun/moon and layered procedural landscape or orbit."""
    sky, horizon, far, near, foreground, glow = PALETTES[seed % len(PALETTES)]
    mode = seed % 4
    cx = width * (0.28 + (seed % 5) * 0.10)
    cy = height * (0.34 + (seed % 3) * 0.035)
    radius = height * (0.11 + (seed % 4) * 0.025)
    sky_rows = [lerp(sky, horizon, min(1, y / (height * .78))) for y in range(height)]
    ridges = []
    for layer, level in enumerate((.61, .72, .85)):
        amplitude = .07 if mode == 1 else .09 + layer * .015
        ridges.append([int(height * (level + amplitude *
            (math.sin(x / width * (9 + layer * 3) + seed + layer) +
             .36 * math.sin(x / width * (23 + layer * 4) - seed)) ))
            for x in range(width)])
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # PNG row filter
        for x in range(width):
            color = sky_rows[y]
            distance = math.hypot(x-cx, y-cy)
            if distance < radius * 2.1:
                shade = max(0, 1-distance/(radius*2.1)) * .52
                color = lerp(color, glow, shade)
            if distance < radius:
                color = lerp(glow, horizon, .14 * distance/radius)
            if mode == 2:
                # Orbit scene: subtle stars, several planetary bands and a
                # dark curved foreground silhouette, no recognizable brand.
                if (x * 92821 + y * 68917 + seed * 1013) % 15437 < 9 and distance > radius:
                    color = glow
                q = ((x-cx)/radius)**2 + ((y-cy)/(radius*.25))**2
                if (.97 < q/1.75 < 1.10) and y > cy:
                    color = lerp(near, glow, .6)
                if y >= height * .77 + (x-width*.5)**2/(width*8):
                    color = lerp(near, foreground, min(1,(y-height*.77)/(height*.23)))
            else:
                for ridge, base in zip(ridges, (far, near, foreground)):
                    if y >= ridge[x]:
                        color = lerp(base, foreground, .20 * (y-ridge[x])/height)
                if mode == 1 and y > height*.72 and (y + int(3*math.sin(x/28+seed))) % 19 < 2:
                    color = lerp(color, glow, .16)
                if mode == 3:
                    # Stylized silhouettes of a woodland tree line.
                    tree_x = x % max(18, width//17)
                    trunk = (x//max(18,width//17)+seed)%4
                    top = height*(.69+.025*trunk)
                    if y > top and y < height*.9 and abs(tree_x-max(18,width//17)/2) < (y-top)*.19:
                        color = foreground
            grain = ((x*73+y*37+seed*101) % 7)-3
            raw.extend(max(0,min(255,v+grain)) for v in color)
    def chunk(kind, data):
        return struct.pack(">I", len(data))+kind+data+struct.pack(">I", zlib.crc32(kind+data)&0xffffffff)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    file.write_bytes(b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",header)+chunk(b"IDAT",zlib.compress(raw,6))+chunk(b"IEND",b""))

def seed():
    now = int(datetime.now(timezone.utc).timestamp())
    with sqlite3.connect(DB) as con:
        for table in ("games", "atlas_data", "wishlist_entries", "downloads", "f95_zone_data", "lewdcorner_data", "steam_data", "gog_data"):
            assert con.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0, f"Nonempty {table}: refusing showcase seed"
        for idx,(name,creator,tags) in enumerate(TITLES,1):
            title = f"{name} [Sample]"
            record = 1000+idx
            local = idx <= 12
            image_dir = APP/"data"/"images"/(str(record) if local else "showcase_catalog")
            image_dir.mkdir(parents=True, exist_ok=True)
            banner = image_dir / (f"banner_custom_showcase_{idx}.png" if local else f"sample_{idx}.png")
            render_art(banner,idx-1)
            overview = "Fictional showcase title and original sample artwork. Explore a stylized landscape, find hidden paths and piece together an expedition map."
            latest = "2.0" if idx%4==1 else "1.0"
            release_date = datetime.fromtimestamp(now-idx*86400,timezone.utc).date().isoformat()
            con.execute("""INSERT INTO atlas_data(atlas_id,title,creator,developer,engine,category,version,status,tags,overview,
                release_date,language,banner,banner_wide) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (idx,title,creator,creator,"Other","Adventure",latest,"Ongoing",tags,overview,release_date,"English",str(banner),str(banner)))
            if not local:
                continue
            # Harmless existence files, never launched. Folder size comes from
            # the actual seeded payload, not a fabricated disk-capacity metric.
            game = ROOT/"sample-games"/str(record)
            game.mkdir(parents=True)
            fixture = game/"sample.exe"
            fixture.write_bytes(b"Sample existence fixture, not executable.\n")
            (game/"sample-data.bin").write_bytes(bytes(1024*1024*(idx%4+1)))
            size = sum(f.stat().st_size for f in game.iterdir())
            con.execute("INSERT INTO games(record_id,title,creator,engine,is_favorite,description) VALUES(?,?,?,?,?,?)",
                        (record,title,creator,"Other",int(idx in (1,4,6,8)),overview))
            con.execute("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)",(record,idx))
            con.execute("INSERT INTO versions(record_id,version,game_path,exec_path,folder_size,date_added) VALUES(?,?,?,?,?,?)",
                        (record,"1.0",str(game),str(fixture),size,now-idx*60))
            con.execute("INSERT INTO banners(record_id,path,type) VALUES(?,?,?)",
                        (record,banner.relative_to(APP).as_posix(),"large"))
            if idx in (1,4,6):
                con.execute("INSERT INTO game_personal_ratings(record_id,story,graphics) VALUES(?,?,?)",(record,8,9))
            if idx==1:
                # Real file-backed preview grid and portrait cover; all art is
                # original geometric sample illustration, not game footage.
                for n in range(1,9):
                    preview=image_dir/f"sample-preview-{n}.png"
                    render_art(preview,27+n,720,405)
                    con.execute("INSERT INTO previews(record_id,path,is_custom) VALUES(?,?,1)",(record,preview.relative_to(APP).as_posix()))
                cover=image_dir/"sample-cover.png"
                render_art(cover,28,360,540)
                con.execute("UPDATE atlas_data SET cover=? WHERE atlas_id=?",(str(cover),idx))
        # Illustrative queue records only: no real URL, transfer or claimed bytes.
        for n, state in enumerate(("paused", "awaiting_file", "awaiting_file", "canceled"), 1):
            title, creator, _ = TITLES[n - 1]
            con.execute("""INSERT INTO downloads(record_id,title,creator,version,state,queue_order,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?)""", (1000+n, f"{title} [Sample]", creator, "2.0", state, n, now, now))
        con.execute("INSERT INTO catalog_index_meta(key,value) VALUES('stale','1') ON CONFLICT(key) DO UPDATE SET value='1'")
    # Install ordinary user theme files into this fresh fixture; the actual
    # Appearance picker applies them. These are original showcase examples,
    # not presets claimed to be shipped by the Atlas release.
    theme_dir = APP / "data" / "templates" / "theme"
    theme_dir.mkdir(parents=True, exist_ok=True)
    for slug, theme in {
        "sample-midnight": {
            "name": "Sample Midnight", "buttonRadius": "lg", "cardRadius": "lg",
            "font": "Segoe UI, sans-serif",
            "nav": {"layout": "topnav", "displayMode": "iconsAndText", "accentBarEnabled": False,
                    "filterSidebar": {"side": "right", "mode": "inline"}},
            "colors": {"canvas": "#070d20", "primary": "#101b36", "secondary": "#172646",
                       "tertiary": "#213456", "library": "#0b142d", "border": "#394c78",
                       "selected": "#293c71", "accent": "#8e72ed", "accentBar": "#8e72ed",
                       "accentHover": "#7357cc", "accentMuted": "#a49cda", "text": "#e9ebff",
                       "highlight": "#474078", "muted": "#b7c1e4", "button": "#283858",
                       "buttonHover": "#344b71", "progressBackground": "#29384e", "progressForeground": "#a28cf5",
                       "atlasLogo": "#c4b3ff"}
        },
        "sample-paper": {
            "name": "Sample Paper", "buttonRadius": "sm", "cardRadius": "md",
            "font": "Georgia, serif",
            "nav": {"layout": "sidebar", "displayMode": "iconsAndText", "accentBarEnabled": True},
            "colors": {"canvas": "#f1e9da", "primary": "#e2d5bc", "secondary": "#f8f2e6",
                       "tertiary": "#eee2ce", "library": "#faf4e9", "border": "#b8a58a",
                       "selected": "#e0c5a0", "accent": "#87452e", "accentBar": "#87452e",
                       "accentHover": "#693622", "accentMuted": "#97654e", "text": "#352c24",
                       "highlight": "#b97956", "muted": "#6a5c4d", "button": "#dfcdb3",
                       "buttonHover": "#d2b38d", "progressBackground": "#dfcdb3", "progressForeground": "#87452e",
                       "atlasLogo": "#ffffff"}
        },
    }.items():
        (theme_dir / f"{slug}.json").write_text(json.dumps(theme), encoding="utf-8")


if __name__ == "__main__":
    seed()
