import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";

// Workspace roles. Keep in sync with backend/src/auth/permissions.ts.
// owner/admin manage people; member does the work; viewer only reads.
const statement = {
  ...defaultStatements,
  project: ["create", "update", "delete"],
} as const;

export const ac = createAccessControl(statement);

const workRights = { project: ["create", "update", "delete"] } as const;

export const roles = {
  owner: ac.newRole({ ...ownerAc.statements, ...workRights }),
  admin: ac.newRole({ ...adminAc.statements, ...workRights }),
  member: ac.newRole({ ...memberAc.statements, ...workRights }),
  viewer: ac.newRole({ ...memberAc.statements }),
};
