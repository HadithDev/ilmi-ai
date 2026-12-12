/**
 * Who owns a conversation, and the rule for looking one up.
 *
 * This exists because the rule was written down in a comment and then not
 * applied. `resolveConversation` in the ask route documented "ownership is
 * part of the lookup" and matched on the id alone, so anyone who knew (or
 * guessed) a conversation id could append their question and the answer to
 * somebody else's thread — and then read the whole thread back, because the
 * history route *did* scope correctly and would now hand over a conversation
 * the caller had made themselves a participant in.
 *
 * So ownership is a value with one function that turns it into a predicate,
 * and every conversation query takes that predicate. A new channel cannot
 * forget to scope: it has nothing else to pass.
 */

import { and, eq, isNull, type SQL } from "drizzle-orm";
import { conversations } from "../db/schema.ts";

/**
 * An Ilmi account, or a subject vouched for by a channel.
 *
 * `external` is already namespaced by its channel when it arrives here
 * (`mt:<id>`); this type does not do the namespacing, because the channel
 * adapter is the only thing that knows which channel it is.
 */
export type ConversationOwner =
  | { kind: "user"; userId: string }
  | { kind: "external"; subject: string };

/**
 * The WHERE clause that scopes a conversation query to its owner.
 *
 * Note that an external owner also requires `user_id IS NULL`, and a user
 * owner requires `external_subject IS NULL`. Without those, a row that somehow
 * carried both would be reachable from two directions, and the cheapest way to
 * be sure that never matters is to make a mixed row match neither.
 */
export function ownedBy(owner: ConversationOwner): SQL {
  return owner.kind === "user"
    ? (and(
        eq(conversations.userId, owner.userId),
        isNull(conversations.externalSubject),
      ) as SQL)
    : (and(
        eq(conversations.externalSubject, owner.subject),
        isNull(conversations.userId),
      ) as SQL);
}

/** The owner columns to write when opening a conversation. */
export function ownerColumns(
  owner: ConversationOwner,
): { userId: string | null; externalSubject: string | null } {
  return owner.kind === "user"
    ? { userId: owner.userId, externalSubject: null }
    : { userId: null, externalSubject: owner.subject };
}
