import { Type, type Static } from "typebox";
import { TEAM_ROLES } from "../../shared/types.ts";

const Name = Type.String({ minLength: 1, maxLength: 200 });
const TeamRef = Type.Union([Type.String(), Type.Null()]);

export const CreateTeamBody = Type.Object({ name: Name, parent_team_id: Type.Optional(TeamRef) });
export type CreateTeamBody = Static<typeof CreateTeamBody>;

export const PatchTeamBody = Type.Object({ name: Type.Optional(Name), parent_team_id: Type.Optional(TeamRef) });
export type PatchTeamBody = Static<typeof PatchTeamBody>;

export const AddTeamMemberBody = Type.Object({
  user_id: Type.String(),
  role: Type.Union(TEAM_ROLES.map((r) => Type.Literal(r))),
});
export type AddTeamMemberBody = Static<typeof AddTeamMemberBody>;
