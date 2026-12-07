import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { startOpeningEnvironmentThread } from "../../../state/threads";
import { beginBoatUse } from "../../connection/boatUse";
import {
  selectWorkspaceDetail,
  type WorkspaceDetail,
  type WorkspaceDetailSheet,
} from "./workspace-detail-selection";

const first = (value: string | readonly string[] | undefined) =>
  typeof value === "string" ? value : value?.[0];

/** Starts loading a selected thread before navigation commits; see `startOpeningEnvironmentThread`. */
export function startOpeningDetail(detail: WorkspaceDetail, interactive = false) {
  if (detail.name !== "Thread") return;
  const environmentId = first(detail.params?.environmentId);
  const threadId = first(detail.params?.threadId);
  if (environmentId && threadId) {
    const id = EnvironmentId.make(environmentId);
    if (interactive) void beginBoatUse(id);
    startOpeningEnvironmentThread(id, ThreadId.make(threadId));
  }
}

/**
 * Shows a page in the detail column the way selecting its list row does. Inside the workspace
 * layout this also settles its panes; outside it, the root stack's router still does the rest.
 */
export function useSelectWorkspaceDetail() {
  const navigation = useNavigation();
  const { selectDetail } = useAdaptiveWorkspaceLayout();
  return (
    selectDetail ??
    ((detail: WorkspaceDetail, sheet?: WorkspaceDetailSheet) => {
      startOpeningDetail(detail, true);
      navigation.dispatch(selectWorkspaceDetail(detail, sheet));
    })
  );
}
