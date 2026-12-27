#!/usr/bin/env python3
"""Execute the production district-contribution SQL against SQLite fixtures."""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / "workers" / "api" / "index.js").read_text(encoding="utf-8")
match = re.search(
    r'const contributionRows=await env\.DB\.prepare\("([^"]+)"\)(?:\.bind\(playerId\))?\.all\(\);',
    SOURCE,
)
if not match:
    raise SystemExit("Could not locate the live district contribution query")

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE players (
  telegram_id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL,
  first_name TEXT NOT NULL
);
CREATE TABLE world_regions (
  region_id TEXT PRIMARY KEY,
  event_started_at INTEGER NOT NULL,
  event_expires_at INTEGER NOT NULL
);
CREATE TABLE world_region_history (
  region_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  stability_delta INTEGER NOT NULL,
  threat_delta INTEGER NOT NULL,
  salvage_delta INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT INTO players VALUES
  ('restore-a','public-a','Ирма'),
  ('restore-b','public-b','Янек'),
  ('harmful','public-h','Вредитель'),
  ('mixed','public-m','Нестабильный'),
  ('old','public-o','Старый цикл'),
  ('factory','public-f','Сана'),
  ('other','public-x','Следопыт'),
  ('current','public-current','Выживший');
INSERT INTO world_regions VALUES
  ('station',100,200),
  ('factory',100,200);
INSERT INTO world_region_history VALUES
  ('station','restore-a',2,-2,-1,110),
  ('station','restore-a',2,-2,-1,120),
  ('station','restore-b',2,-2,-1,130),
  ('station','harmful',-1,2,2,140),
  ('station','mixed',2,-2,-1,145),
  ('station','mixed',-1,2,2,146),
  ('station','old',2,-2,-1,99),
  ('station','other',2,0,0,150),
  ('station','current',1,0,0,155),
  ('factory','factory',2,-2,-1,150);
""")
rows = db.execute(match.group(1), ("current",)).fetchall()
station = [row for row in rows if row[0] == "station"]
factory = [row for row in rows if row[0] == "factory"]

assert [(row[3], row[4], row[5], row[6]) for row in station if row[6] <= 3] == [
    ("Ирма", 2, 10, 1),
    ("Янек", 1, 5, 2),
    ("Следопыт", 1, 2, 3),
], station
personal = [row for row in station if row[1] == "current"]
assert len(personal) == 1 and personal[0][3:7] == ("Выживший", 1, 1, 4), personal
assert len(factory) == 1 and factory[0][3:7] == ("Сана", 1, 5, 1), factory
assert all(row[2] not in {"public-h", "public-m", "public-o"} for row in rows), rows
assert all(row[6] <= 3 or row[1] == "current" for row in rows), rows
print("District contribution SQL: positive restoration, personal rank, harmful actions and old cycles verified.")
