import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { isExcalidrawFileName, type ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { PenToolIcon } from "lucide-react";
import { use, useState } from "react";

import { m } from "~/i18n/messages";
import { useRightPanelStore } from "../../rightPanelStore";
import { boardEnvironment } from "../../state/board";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ChatFileAttachment } from "../../types";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { TimelineRowCtx } from "./timelineRowContext";

export function OpenAttachmentOnBoard({ file }: { file: ChatFileAttachment }) {
  const { threadRef } = use(TimelineRowCtx);
  if (threadRef === null || file.downloadable === false || !isExcalidrawFileName(file.name))
    return null;
  return <OpenBoardButton threadRef={threadRef} attachmentId={file.id} />;
}

function OpenBoardButton({
  threadRef,
  attachmentId,
}: {
  threadRef: ScopedThreadRef;
  attachmentId: string;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const canImport = useAtomValue(boardEnvironment.importAttachment.permissionAtom(environmentId));
  const importAttachment = useAtomCommand(boardEnvironment.importAttachment, {
    reportFailure: false,
  });
  const [importing, setImporting] = useState(false);
  if (!canImport) return null;
  const label = gt("Open on board");
  const open = async () => {
    setImporting(true);
    const result = await importAttachment({ environmentId, input: { threadId, attachmentId } });
    setImporting(false);
    if (result._tag === "Success") {
      useRightPanelStore.getState().open(threadRef, "excalidraw");
    } else {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not open on board"),
          description: thrownErrorMessage(squashAtomCommandFailure(result), m),
        }),
      );
    }
  };
  return (
    <SharedTooltipTrigger
      label={gt("Open on board (replaces the current drawing)")}
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={label}
          disabled={importing}
          onClick={() => void open()}
        />
      }
    >
      <PenToolIcon />
    </SharedTooltipTrigger>
  );
}
