import { msg, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTime } from "../../timestampFormat";

export function RelativeTimeLabel({ timestamp }: { readonly timestamp: string | null }) {
  const nowMinute = useNowMinute();
  const resolve = useMessages();
  if (timestamp === null) return null;
  const parts = formatRelativeTime(timestamp, Date.parse(`${nowMinute}:00.000Z`), resolve);
  if (parts === null) return null;
  return parts.suffix === null ? resolve(msg("now", { $context: "relative time" })) : parts.value;
}
