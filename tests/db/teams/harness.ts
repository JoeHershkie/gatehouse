import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, addTeamMember, buildEvent, buildOrg, buildTeam, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one, type Pool } from "../../../src/shared/db.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import type { EventRow, OrgRow, TeamRow, UserRow } from "../../../src/shared/serialize.ts";
import type { TeamRole } from "../../../src/shared/types.ts";

export type Json = Record<string, unknown> & { error?: { code: string } };
export interface Reply {
  status: number;
  body: Json;
}

export interface Harness {
  app: FastifyInstance;
  call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, token: string | null, payload?: unknown): Promise<Reply>;
  close(): Promise<void>;
}

export async function startApp(db: Pool): Promise<Harness> {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  const app = await buildApp({ db, config: { ...loadConfig(), logLevel: "silent" } }, await loadModules());
  return {
    app,
    async call(method, url, token, payload) {
      const res = await app.inject({
        method,
        url,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });
      return { status: res.statusCode, body: (res.body === "" ? {} : JSON.parse(res.body)) as Json };
    },
    close: () => app.close(),
  };
}

export interface Person {
  user: UserRow;
  token: string;
}

export interface Org {
  org: OrgRow;
  owner: Person;
  staff(): Promise<Person>;
  team(parent?: TeamRow | null, name?: string): Promise<TeamRow>;
  join(team: TeamRow, who: Person, role: TeamRole): Promise<void>;
  event(teamId?: string | null, status?: EventRow["status"]): Promise<EventRow>;
}

export async function person(db: Pool): Promise<Person> {
  const user = await buildUser(db);
  return { user, token: await issueToken(db, user.id) };
}

export async function buildTenant(db: Pool): Promise<Org> {
  const owner = await person(db);
  const org = await buildOrg(db, owner.user);
  return {
    org,
    owner,
    async staff() {
      const p = await person(db);
      await addMember(db, org.id, p.user.id, "staff");
      return p;
    },
    team: (parent = null, name = "Team") => buildTeam(db, org.id, parent, name),
    join: (team, who, role) => addTeamMember(db, team, who.user.id, role),
    async event(teamId = null, status = "draft") {
      const e = await buildEvent(db, org.id, { status });
      if (teamId !== null) await db.query("UPDATE events SET team_id = $2 WHERE id = $1", [e.id, teamId]);
      return { ...e, team_id: teamId };
    },
  };
}
