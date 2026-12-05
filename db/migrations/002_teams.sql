CREATE TABLE teams (
  id             text PRIMARY KEY,
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id         text NOT NULL REFERENCES orgs(id),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  parent_team_id text,
  depth          integer NOT NULL CHECK (depth BETWEEN 1 AND 5),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT teams_org_id_id UNIQUE (org_id, id),
  CONSTRAINT teams_parent_same_org FOREIGN KEY (org_id, parent_team_id) REFERENCES teams(org_id, id),
  CONSTRAINT teams_not_own_parent CHECK (parent_team_id IS NULL OR parent_team_id <> id),
  CONSTRAINT teams_root_depth CHECK ((parent_team_id IS NULL) = (depth = 1))
);
CREATE INDEX teams_org ON teams(org_id, seq);
CREATE INDEX teams_parent ON teams(parent_team_id);

CREATE TABLE team_memberships (
  team_id    text NOT NULL,
  org_id     text NOT NULL,
  user_id    text NOT NULL,
  role       text NOT NULL CHECK (role IN ('lead', 'member')),
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id),
  CONSTRAINT team_memberships_team FOREIGN KEY (org_id, team_id) REFERENCES teams(org_id, id) ON DELETE CASCADE,
  CONSTRAINT team_memberships_org_member FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX team_memberships_user ON team_memberships(org_id, user_id);

ALTER TABLE events ADD COLUMN team_id text;
ALTER TABLE events ADD CONSTRAINT events_team_same_org FOREIGN KEY (org_id, team_id) REFERENCES teams(org_id, id);
CREATE INDEX events_team ON events(team_id) WHERE team_id IS NOT NULL;

ALTER TABLE webhooks ADD COLUMN lead_user_id text REFERENCES users(id);
CREATE INDEX webhooks_lead ON webhooks(org_id, lead_user_id);
