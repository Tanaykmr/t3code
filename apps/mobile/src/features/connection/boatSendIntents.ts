import type { MessageId } from "@t3tools/contracts";

export const boatSendIntents = new Map<MessageId, (fenced: boolean) => Promise<boolean> | null>();

export function resolveBoatSendIntent(messageId: MessageId, fenced: boolean) {
  return boatSendIntents.get(messageId)?.(fenced) ?? null;
}
