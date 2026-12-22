import { ObjectId } from "mongodb";

export function betterAuthUserFilter(authUserId, constraints = {}) {
  const matches = [{ id: authUserId }, { _id: authUserId }];
  if (typeof authUserId === "string" && ObjectId.isValid(authUserId)) {
    matches.push({ _id: new ObjectId(authUserId) });
  }

  return {
    $and: [{ $or: matches }, constraints],
  };
}
