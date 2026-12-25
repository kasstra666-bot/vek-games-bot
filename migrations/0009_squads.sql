CREATE TABLE IF NOT EXISTS player_squads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 3 AND 32),
  leader_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS player_squad_members (
  squad_id INTEGER NOT NULL REFERENCES player_squads(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL UNIQUE REFERENCES players(telegram_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('leader','member')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (squad_id,player_id)
);
CREATE INDEX IF NOT EXISTS idx_squad_members_squad ON player_squad_members(squad_id,joined_at);

CREATE TABLE IF NOT EXISTS player_squad_invites (
  squad_id INTEGER NOT NULL REFERENCES player_squads(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  invited_by TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','declined')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (squad_id,player_id)
);
CREATE INDEX IF NOT EXISTS idx_squad_invites_player_status ON player_squad_invites(player_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_squad_invites_leader_status ON player_squad_invites(invited_by,status,created_at DESC);

-- A squad and its leader membership are created as one SQLite statement.
CREATE TRIGGER IF NOT EXISTS trg_player_squad_leader_member
AFTER INSERT ON player_squads
BEGIN
  INSERT INTO player_squad_members (squad_id,player_id,role,joined_at)
  VALUES (NEW.id,NEW.leader_id,'leader',NEW.created_at);
END;
