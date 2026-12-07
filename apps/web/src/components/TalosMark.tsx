import type { ComponentPropsWithoutRef } from "react";
import markUrl from "../../../../assets/talos-mark.svg?url";

export function TalosMark({ style, ...props }: ComponentPropsWithoutRef<"span">) {
  return (
    <span
      {...props}
      style={{
        ...style,
        display: "inline-block",
        backgroundColor: "currentColor",
        mask: `url("${markUrl}") center / contain no-repeat`,
      }}
    />
  );
}
