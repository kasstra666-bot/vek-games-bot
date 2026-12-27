#!/usr/bin/env python3
"""Execute the production district-contribution SQL against SQLite fixtures."""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / "workers" / "api" / "index.js").read_text(encoding="utf-8")
match = re.search(
    r'const contributionRows=await env\\.DB\\.prepare\\("([^"]+)"\\)\\.all\\(\\);',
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
  ('factory','public-f','Сана');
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
  ('factory','factory',2,-2,-1,150);
""")
rows = db.execute(match.group(1)).fetchall()
station = [row for row in rows if row[0] == "station"]
factory = [row for row in rows if row[0] == "factory"]

assert [(row[2], row[3], row[4]) for row in station] == [
    ("Ирма", 2, 10),
    ("Янек", 1, 5),
], station
assert len(factory) == 1 and factory[0][2:5] == ("Сана", 1, 5), factory
assert all(row[1] not in {"public-h", "public-m", "public-o"} for row in rows), rows
assert all(row[5] <= 3 for row in rows), rows
print("District contribution SQL: positive restoration, harmful actions and old cycles verified.")
