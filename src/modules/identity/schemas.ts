import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { ROLES } from "../../shared/types.ts";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 1024;
export const EMAIL_MAX = 254;
export const NAME_MAX = 200;
export const SLUG_PATTERN = "^[a-z0-9-]{3,40}$";
export const EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";

const Email = Type.String({ minLength: 3, maxLength: EMAIL_MAX, pattern: EMAIL_PATTERN });
const Name = Type.String({ minLength: 1, maxLength: NAME_MAX, pattern: "\\S" });
const Role = Type.Union(ROLES.map((r) => Type.Literal(r)));

const storablePassword = Compile(Type.String({ maxLength: PASSWORD_MAX }));

export function mayBeStoredPassword(password: string): boolean {
  return storablePassword.Check(password);
}

export const RegisterBody = Type.Object({
  email: Email,
  password: Type.String({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX }),
  name: Name,
});

export const LoginBody = Type.Object({
  email: Type.String(),
  password: Type.String(),
});

export const CreateOrgBody = Type.Object({
  name: Name,
  slug: Type.String({ pattern: SLUG_PATTERN }),
});

export const AddMemberBody = Type.Object({
  email: Type.String(),
  role: Role,
});

export const UpdateMemberBody = Type.Object({
  role: Role,
});

export const OrgParams = Type.Object({ orgId: Type.String() });
export const MemberParams = Type.Object({ orgId: Type.String(), userId: Type.String() });
export const PageQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1 })),
  cursor: Type.Optional(Type.String()),
});
